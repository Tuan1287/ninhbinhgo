// ============================================================
//  NINH BÌNH AI — Application Logic
//  File: app.js
//
//  Phụ thuộc (load trước): i18n.js · khudiem.js · khoangcach.js
//                          luutru.js · nhahang.js · anvat.js
//                          places.js · system.js
//
//  Sơ đồ:
//  index.html  — cấu trúc HTML thuần
//  app.css     — toàn bộ style
//  app.js      — toàn bộ logic (file này)
//  i18n.js     — chuỗi UI song ngữ
//  system.js   — system prompt AI
//  places.js   — gộp data + context cho AI
//  khudiem/luutru/nhahang/anvat/khoangcach.js — raw data
// ============================================================

// ── STATE ────────────────────────────────────────────
let lang         = localStorage.getItem('nb_lang') || 'vi';
let apiKey       = localStorage.getItem('nb_key') || '';
let history      = [];
let lastQuestion = '';
let leafletMap   = null, currentRouteLayer = null, currentMarkers = [];
let _sysCache    = {};
const MAX_TURNS  = 10; // giới hạn turns/phiên
let _weatherState = { temp: null, code: null }; // thời tiết realtime cho system prompt
let _lastPlace     = null; // địa điểm cuối cùng được nhắc tới (để prompt ghi 'cách X bao nhiêu phút')
let _lastPlaceLat  = null; // tọa độ địa điểm cuối cùng AI đề cập
let _lastPlaceLng  = null;
let _roadTimeCache = {}; // cache thời gian đường bộ: 'lat,lng' -> phút

// ── LINK GOOGLE MAPS (chỉ đường / lộ trình nhiều điểm) ─────────
const mapsDirUrl = p => `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}`;
function mapsRouteUrl(list) {                     // Google Maps cho phép tối đa ~9 điểm dừng giữa đường
  const pts = list.slice(0, 11).map(p => `${p.lat},${p.lng}`);
  const mid = pts.slice(1, -1);
  return `https://www.google.com/maps/dir/?api=1&origin=${pts[0]}&destination=${pts[pts.length - 1]}`
       + (mid.length ? `&waypoints=${mid.join('%7C')}` : '') + '&travelmode=driving';
}

// ── SYSTEM PROMPT CACHE ──────────────────────────────
function getSystemCached(l) {
  if (!_sysCache[l]) {
    // Cache toàn bộ: system + quality rules + priority context + distances
    // buildPriorityContext và buildDistanceContextLite tốn CPU — cache lại
    _sysCache[l] = getSystem(l) + getQualityRules(l);
  }
  return _sysCache[l];
}

function getQualityRules(l) {
  return l === 'vi'
    ? `

QUY TẮC CHẤT LƯỢNG TRẢ LỜI:
- ĐỘ DÀI: Câu hỏi đơn giản → 2-4 câu ngắn gọn. Chỉ trả lời dài khi hỏi lịch trình hoặc so sánh nhiều lựa chọn.
- KHÔNG lặp lại thông tin đã nói trong cùng đoạn chat.
- KHÔNG thêm disclaimer dài dòng cuối câu trả lời.
- KHI GỢI Ý lưu trú: chọn ĐÚNG MỘT cơ sở phù hợp nhất, KHÔNG dùng "A hoặc B". Thay đổi linh hoạt giữa các lần gợi ý.
- TUYỆT ĐỐI KHÔNG thêm số sao (★, ⭐, "4 sao", "5 sao"...) vào tên khách sạn. Chỉ gọi đúng tên.
- DANH SÁCH địa điểm ăn uống/lưu trú được xáo trộn ngẫu nhiên mỗi phiên. Hãy gợi ý đa dạng, không lặp lại cùng 1 địa điểm trong nhiều câu liên tiếp.
- KHI LẬP LỊCH TRÌNH: nhóm địa điểm gần nhau vào cùng buổi, ghi rõ khoảng cách km và thời gian di chuyển giữa từng điểm.
- KHI KHÔNG CÓ DỮ LIỆU CỤ THỂ (giá phòng, khách sạn lạ, nhà hàng chưa biết...): KHÔNG nói "không có trong dữ liệu" hay "tôi không có thông tin". Thay vào đó hãy: (1) chia sẻ những gì biết về khu vực/loại hình tương tự, (2) gợi ý cách tìm thông tin chính xác nhất như "bạn có thể xem trực tiếp trên Booking.com / liên hệ họ qua Facebook / Google Maps để có giá hôm nay". Trả lời như người địa phương thân thiện, không phải chatbot đọc database.
- KHI ĐƯỢC HỎI VỀ GIÁ PHÒNG HIỆN TẠI: Luôn nhắc rằng giá có thể thay đổi theo mùa/dịp lễ và nên kiểm tra trực tiếp trên Booking/Agoda/web khách sạn để có giá thực tế nhất.
- THỜI GIAN DI CHUYỂN: nếu dòng gợi ý có [~N phút lái xe từ X], hãy nói đúng con số đó khi giới thiệu địa điểm (đây là số liệu đường bộ thật); không tự bịa số khác cho cùng cặp địa điểm.
- AN TOÀN GIAO THÔNG: xe máy KHÔNG được đi đường cao tốc ở Việt Nam. Khi khách đi xe máy từ Hà Nội, hướng dẫn đi quốc lộ (mất nhiều thời gian hơn) và gợi ý ô tô/xe khách/limousine/tàu nếu muốn nhanh; tuyệt đối không bảo xe máy đi cao tốc.`
    : `

RESPONSE QUALITY RULES:
- LENGTH: Simple questions → 2-4 short sentences. Only go long for itineraries or multi-option comparisons.
- DO NOT repeat information already given in the conversation.
- DO NOT add lengthy disclaimers.
- WHEN SUGGESTING accommodation: pick exactly ONE best-fit option, never "A or B". Vary recommendations across conversations.
- NEVER add star ratings (★, ⭐, "4-star", "5-star"...) to hotel names. Use the exact name only.
- WHEN PLANNING ITINERARIES: group nearby attractions into the same time slot, always state distance (km) and travel time between locations.
- WHEN DATA IS MISSING (unknown hotel, restaurant not in list, specific room price...): NEVER say "not in my database" or "I don't have that information". Instead: (1) share what you know about similar places/areas, (2) guide them to find accurate info — "check Booking.com / their Facebook page / Google Maps for today's price". Respond like a helpful local, not a database reader.
- WHEN ASKED ABOUT CURRENT ROOM PRICES: Always note prices vary by season/holidays and recommend checking Booking/Agoda/hotel website directly for real-time rates.
- TRAVEL TIME: if a suggestion line has [~N min drive from X], state exactly that number when you introduce the place (it is real road data); never invent a different number for the same pair.
- ROAD SAFETY: motorbikes are NOT allowed on expressways in Vietnam. For riders coming from Hanoi, direct them to the national highway (slower) and suggest car/bus/limousine/train if they want speed; never tell motorbikes to use the expressway.`;
}

// ── LỊCH SỬ CHAT ────────────────────────────────────
function saveHistory() {
  try {
    localStorage.setItem('nb_history', JSON.stringify({ history, ts: Date.now() }));
  } catch(e) {}
}

// Analytics chip — đếm lần nhấn, lưu local (không gửi server)
function trackChip(label) {
  try {
    const k = 'nb_chip_stats';
    const d = JSON.parse(localStorage.getItem(k) || '{}');
    localStorage.setItem(k, JSON.stringify({...d, [label]: (d[label]||0)+1}));
  } catch {}
}
function loadHistory() {
  try {
    const raw = localStorage.getItem('nb_history');
    if (!raw) return;
    const { history: h, ts } = JSON.parse(raw);
    if (!h || !h.length) return;
    if (Date.now() - ts > 2 * 86400000) { localStorage.removeItem('nb_history'); return; }
    history = h;
    document.getElementById('welcome')?.remove();
    // Badge báo đây là lịch sử chat cũ
    const wrap = document.getElementById('messages');
    const badge = document.createElement('div');
    badge.style.cssText = 'text-align:center;font-size:.7rem;color:var(--muted);padding:.4rem 0 .6rem;font-style:italic;opacity:.7';
    badge.textContent = lang === 'vi' ? '── Cuộc trò chuyện trước ──' : '── Previous conversation ──';
    wrap.appendChild(badge);
    history.forEach(m => {
      if (m.role === 'user')  addMsgRaw('user', m.parts[0].text);
      if (m.role === 'model') addMsgRaw('ai',   m.parts[0].text);
    });
  } catch(e) { localStorage.removeItem('nb_history'); }
  updateTurnCounter();
}

// ── LAZY LEAFLET ─────────────────────────────────────
function ensureLeaflet() {
  return new Promise(resolve => {
    if (typeof L !== 'undefined') { resolve(); return; }
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
    document.head.appendChild(css);
    const js = document.createElement('script');
    js.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    js.onload = resolve;
    document.head.appendChild(js);
  });
}

// ── WEATHER (cache 1h) ───────────────────────────────
async function loadWeather() {
  try {
    const raw = localStorage.getItem('nb_weather');
    if (raw) {
      const { temp, code, ts } = JSON.parse(raw);
      if (Date.now() - ts < 3600000) { renderWeather(temp, code); return; }
    }
    const r = await fetch('https://api.open-meteo.com/v1/forecast?latitude=20.2513&longitude=105.9745&current=temperature_2m,weather_code&timezone=Asia%2FBangkok');
    const d = await r.json();
    const temp = Math.round(d.current.temperature_2m), code = d.current.weather_code;
    localStorage.setItem('nb_weather', JSON.stringify({ temp, code, ts: Date.now() }));
    renderWeather(temp, code);
  } catch {
    document.getElementById('weatherIcon').textContent = '🌤️';
    document.getElementById('weatherTemp').textContent = '--°C';
  }
}
function renderWeather(temp, code) {
  _weatherState = { temp, code };
  _sysCache = {}; // reset cache để system prompt cập nhật thời tiết mới
  const { icon, desc } = weatherInfo(code, lang);
  document.getElementById('weatherIcon').textContent = icon;
  document.getElementById('weatherTemp').textContent = `${temp}°C`;
  document.getElementById('weatherDesc').textContent = desc;
}
const WEATHER_MAP = {
  vi: [[0,'☀️','Trời quang'],[1,'🌤️','Ít mây'],[2,'⛅','Có mây'],[3,'☁️','Nhiều mây'],
       [45,'🌫️','Sương mù'],[51,'🌦️','Mưa phùn'],[61,'🌧️','Mưa nhẹ'],[71,'🌨️','Mưa tuyết'],
       [80,'🌦️','Mưa rào'],[95,'🌧️','Mưa to']],
  en: [[0,'☀️','Clear'],[1,'🌤️','Mainly clear'],[2,'⛅','Partly cloudy'],[3,'☁️','Overcast'],
       [45,'🌫️','Foggy'],[51,'🌦️','Drizzle'],[61,'🌧️','Light rain'],[71,'🌨️','Snow'],
       [80,'🌦️','Showers'],[95,'🌧️','Heavy rain']],
};
function weatherInfo(code, l) {
  const found = [...WEATHER_MAP[l]].reverse().find(([c]) => code >= c);
  return found ? { icon: found[1], desc: found[2] } : { icon: '🌤️', desc: 'OK' };
}

// ── MAP ──────────────────────────────────────────────
function openMap(routePlaces) {
  document.getElementById('mapModal').classList.add('open');
  document.getElementById('mapTitle').textContent = i18n[lang].mapTitle;
  const gm = document.getElementById('mapGmapsBtn');
  if (gm) {
    if (routePlaces && routePlaces.length >= 2) { gm.href = mapsRouteUrl(routePlaces); gm.textContent = lang === 'vi' ? '↗ Mở trong Google Maps' : '↗ Open in Google Maps'; gm.hidden = false; }
    else gm.hidden = true;
  }
  ensureLeaflet().then(() => {
    if (!leafletMap) {
      leafletMap = L.map('map').setView([20.27, 105.93], 12);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '© OpenStreetMap contributors'
      }).addTo(leafletMap);
    } else { leafletMap.invalidateSize(); }

    currentMarkers.forEach(m => leafletMap.removeLayer(m)); currentMarkers = [];
    if (currentRouteLayer) { leafletMap.removeLayer(currentRouteLayer); currentRouteLayer = null; }

    const list    = (routePlaces && routePlaces.length) ? routePlaces : PLACES;
    const isRoute = routePlaces && routePlaces.length > 0;

    list.forEach((p, idx) => {
      const size = isRoute ? 26 : 14;
      const html = isRoute
        ? `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${p.color};border:2.5px solid white;box-shadow:0 2px 8px rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;color:white;font-size:11px;font-weight:700;font-family:sans-serif">${idx+1}</div>`
        : `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${p.color};border:2.5px solid white;box-shadow:0 2px 6px rgba(0,0,0,.3)"></div>`;
      const marker = L.marker([p.lat, p.lng], {
        icon: L.divIcon({ className:'', html, iconSize:[size,size], iconAnchor:[size/2,size/2] })
      }).addTo(leafletMap)
        .bindPopup(`<strong>${isRoute ? `${idx+1}. ` : ''}${p.name}</strong><br><span style="font-size:.85em;color:#666">${p.note||''}</span><br><a href="${mapsDirUrl(p)}" target="_blank" rel="noopener noreferrer">📍 ${lang === 'vi' ? 'Chỉ đường' : 'Directions'}</a>`);
      currentMarkers.push(marker);
    });

    if (list.length) leafletMap.fitBounds(L.latLngBounds(list.map(p => [p.lat, p.lng])), { padding:[40,40] });
    if (isRoute && list.length >= 2) drawRoute(list);
  });
}
// Ghi nhớ địa điểm cuối cùng được nhắc tới (trong câu hỏi của khách hoặc câu trả lời của AI)
// để system prompt chỉ gợi ý quán ăn/cafe/lưu trú gần đó.
function noteLastPlace(text) {
  const found = extractRoutePlaces(text);
  if (!found.length) return;
  const last = found[found.length - 1];
  if (last.lat === _lastPlaceLat && last.lng === _lastPlaceLng) return; // không đổi → giữ nguyên cache
  _lastPlace = last;
  _lastPlaceLat = last.lat;
  _lastPlaceLng = last.lng;
  _roadTimeCache = {};  // số liệu đường bộ cũ thuộc về địa điểm trước
  _sysCache = {};       // dựng lại prompt theo địa điểm mới
  prefetchRoadTimes(last.lat, last.lng); // không chặn giao diện; xong sẽ dựng lại prompt với số liệu thật
}

// Fetch thời gian đường bộ từ điểm A đến tất cả PLACES (OSRM)
async function prefetchRoadTimes(fromLat, fromLng) {
  // Chỉ tính cho các nhóm được lọc gợi ý (quán ăn, ăn vặt, cafe, lưu trú) nằm trong ~12km đường chim bay,
  // lấy tối đa 60 điểm gần nhất để bảng OSRM nhỏ gọn (server công cộng giới hạn ~100 tọa độ).
  const pool = [
    ...RESTAURANTS.filter(p => p.type === 'food'),
    ...SNACKS, ...CAFES, ...HOTELS,
  ].filter(p => p.priority && p.lat && p.lng);
  const targets = pool
    .map(p => ({ p, d: haversine(fromLat, fromLng, p.lat, p.lng) }))
    .filter(x => x.d <= 12)
    .sort((x, y) => x.d - y.d)
    .slice(0, 60)
    .map(x => x.p);
  if (!targets.length) return;
  try {
    const coords = [[fromLng, fromLat], ...targets.map(p => [p.lng, p.lat])].map(c => c.join(',')).join(';');
    const url = `https://router.project-osrm.org/table/v1/driving/${coords}?sources=0&annotations=duration`;
    const res = await fetch(url);
    const data = await res.json();
    if (data.code !== 'Ok') return;
    // Bỏ kết quả nếu trong lúc chờ AI đã nhắc sang địa điểm khác
    if (_lastPlaceLat !== fromLat || _lastPlaceLng !== fromLng) return;
    const durations = data.durations[0]; // giây, từ điểm 0 (source) đến từng target
    targets.forEach((p, i) => {
      const sec = durations[i + 1];
      if (typeof sec === 'number') _roadTimeCache[`${p.lat},${p.lng}`] = Math.round(sec / 60); // null = không có đường → để Haversine xử lý
    });
    _sysCache = {}; // có số liệu đường bộ thật → dựng lại prompt gợi ý
  } catch (e) { console.warn('OSRM table:', e); }
}

async function drawRoute(places) {
  try {
    const coords = places.map(p => `${p.lng},${p.lat}`).join(';');
    const data = await (await fetch(`https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson`)).json();
    if (data.code !== 'Ok' || !data.routes[0]) return;
    const dist = (data.routes[0].distance / 1000).toFixed(1);
    const mins = Math.round(data.routes[0].duration / 60);
    currentRouteLayer = L.geoJSON(data.routes[0].geometry, {
      style: { color:'#3b82f6', weight:4, opacity:.8 }
    }).addTo(leafletMap);
    leafletMap.fitBounds(currentRouteLayer.getBounds(), { padding:[40,40] });
    const leg = document.querySelector('.map-legend');
    if (leg) {
      let ri = document.getElementById('routeInfo');
      if (!ri) { ri = document.createElement('span'); ri.id = 'routeInfo'; ri.style.cssText = 'color:#3b82f6;font-weight:500;margin-left:auto'; leg.appendChild(ri); }
      ri.textContent = `🚗 ${dist} km · ~${mins} ${lang === 'vi' ? 'phút' : 'min'}`;
    }
  } catch(e) { console.warn('OSRM:', e); }
}
// Nhận diện địa điểm trong văn bản: dựng chỉ mục TỰ ĐỘNG từ name/nameEn của mọi địa điểm
// (kèm biến thể bỏ phần trong ngoặc, bỏ phụ đề sau dấu gạch) + vài tên gọi tắt. Khớp theo từ nguyên vẹn,
// ưu tiên cụm dài nhất và "ăn" phần đã khớp để "Dê Chính Thư (Tràng An)" không bị tính thêm điểm "Tràng An".
const _norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, ' ').trim();
const ROUTE_ALIASES = {   // tên gọi tắt → tên chính thức (đã chuẩn hóa không dấu)
  'trang an': 'Tràng An', 'hang mua': 'Hang Múa', 'tam coc': 'Tam Cốc', 'bich dong': 'Chùa Bích Động',
  'bai dinh': 'Chùa Bái Đính', 'chua bai dinh': 'Chùa Bái Đính', 'thung ui': 'Thung Ui',
  'thung nham': 'Khu du lịch sinh thái Thung Nham', 'van long': 'Đầm Vân Long', 'cuc phuong': 'Vườn quốc gia Cúc Phương',
  'co do hoa lu': 'Cố đô Hoa Lư', 'thien ha': 'Động Thiên Hà', 'am tien': 'Động Am Tiên (Tuyệt Tịnh Cốc)',
};
let _routeIndex = null;
function _buildRouteIndex() {
  const map = new Map();                      // khóa chuẩn hóa → địa điểm (giữ bản đầu tiên)
  PLACES.forEach(p => [p.name, p.nameEn].forEach(n => {
    if (!n) return;
    [n, n.replace(/\s*\([^)]*\)/g, ''), n.split(/\s[—–-]\s/)[0]].forEach(f => {
      const k = _norm(f); if (k.length >= 5 && !map.has(k)) map.set(k, p);
    });
  }));
  Object.entries(ROUTE_ALIASES).forEach(([k, full]) => { const p = PLACES.find(x => x.name === full); if (p && !map.has(k)) map.set(k, p); });
  return [...map.entries()].sort((x, y) => y[0].length - x[0].length);   // cụm dài trước
}
function extractRoutePlaces(text) {
  if (!_routeIndex) _routeIndex = _buildRouteIndex();
  let t = ' ' + _norm(text) + ' ';
  const found = [];
  for (const [k, p] of _routeIndex) {
    const needle = ' ' + k + ' ';
    const pos = t.indexOf(needle);
    if (pos === -1) continue;
    if (!found.some(f => f.p === p)) found.push({ pos, p });
    // "ăn" mọi lần xuất hiện của cụm này để cụm ngắn hơn bên trong không khớp lại
    t = t.split(needle).join(' ' + ' '.repeat(k.length) + ' ');
  }
  return found.sort((x, y) => x.pos - y.pos).map(f => f.p);
}
function closeMap() {
  document.getElementById('mapModal').classList.remove('open');
  document.getElementById('routeInfo')?.remove();
}
document.getElementById('mapModal').addEventListener('click', e => {
  if (e.target === e.currentTarget) closeMap();
});

// ── ACTIONS ──────────────────────────────────────────
function clearChat() {
  if (!confirm(i18n[lang].clearConfirm)) return;
  history = []; localStorage.removeItem('nb_history'); rebuildWelcome(); updateTurnCounter();
}
function resetKey() {
  if (!confirm(i18n[lang].keyConfirm)) return;
  apiKey = ''; localStorage.removeItem('nb_key');
  document.getElementById('apiKeyInput').value = '';
  document.getElementById('apiSetup').style.display = 'flex';
}
function resetChat() { history = []; localStorage.removeItem('nb_history'); rebuildWelcome(); updateTurnCounter(); }
function rebuildWelcome() {
  document.getElementById('messages').innerHTML = `<div class="welcome" id="welcome"><div class="welcome-body"><div class="welcome-left"><h1 class="welcome-heading" id="welcomeHeading"></h1><p class="welcome-sub" id="welcomeSub"></p><button class="open-spinner-btn" id="openSpinnerBtn" onclick="openSpinner()"><span class="osb-dice" aria-hidden="true">🎲</span><span class="osb-text"><span class="osb-title" id="openSpinnerText">Khám phá ngẫu nhiên</span><span class="osb-sub" id="openSpinnerSub">Quay chọn địa điểm · quán ăn · cafe · lưu trú</span></span><span class="osb-arrow" aria-hidden="true">→</span></button><button class="open-browse-btn" id="openBrowseBtn" onclick="openBrowse()"><span data-vi="📍 Xem tất cả địa điểm" data-en="📍 Browse all places">📍 Xem tất cả địa điểm</span><span class="obb-sub" data-vi="Lọc theo loại, giá, tìm tên — không cần API key" data-en="Filter by type, price, search — no API key needed">Lọc theo loại, giá, tìm tên — không cần API key</span></button><div class="suggestions" id="sugGrid"></div></div></div></div>`;
  applyLang();
}

// ── LANG ─────────────────────────────────────────────
function toggleLang() {
  lang = lang === 'vi' ? 'en' : 'vi';
  localStorage.setItem('nb_lang', lang);
  _sysCache = {};
  applyLang(); loadWeather();
  // Dịch planner panel ngay lập tức khi toggle
  const tp = i18n[lang];
  if (tp) applyPlannerLang(tp);
}
function applyLang() {
  const t = i18n[lang];
  document.getElementById('brandTag').textContent      = t.brandTag;
  document.getElementById('disclaimer').textContent    = t.disclaimer;
  document.getElementById('langBtn').textContent       = t.langBtn;
  document.getElementById('userInput').placeholder     = t.placeholder;
  document.getElementById('hintText').textContent      = t.hint;
  document.getElementById('apiText').innerHTML         = t.apiText;
  document.getElementById('apiConnectBtn').textContent = t.apiBtn;
  document.getElementById('clearBtn').setAttribute('data-tip', t.clearTip);
  document.getElementById('keyBtn').setAttribute('data-tip', t.keyTip);
  document.getElementById('mapTitle').textContent      = t.mapTitle;
  const wh = document.getElementById('welcomeHeading'); if (wh) wh.innerHTML = t.welcomeH;
  const ws = document.getElementById('welcomeSub');     if (ws) ws.textContent = t.welcomeSub;
  applyPlannerLang(t);
  const nav = document.getElementById('topicsNav'); nav.innerHTML = '';
  t.chips.forEach((label, i) => {
    const btn = document.createElement('button'); btn.className = 'chip';
    btn.textContent = label;
    btn.onclick = () => { trackChip(label); quickAsk(t.chipQ[i], label); };
    nav.appendChild(btn);
  });
  applySpinnerLang();
  const osb = document.getElementById('openSpinnerText'); if (osb) osb.textContent = t.spinner?.openBtn || 'Khám phá ngẫu nhiên';
  const grid = document.getElementById('sugGrid');
  if (grid) {
    grid.innerHTML = '';
    t.sug.forEach(s => {
      const btn = document.createElement('button'); btn.className = 'sug-btn';
      btn.innerHTML = `<span class="sug-icon">${s.icon}</span><span class="sug-text">${s.text}</span><span class="sug-label">${s.label}</span>`;
      btn.onclick = () => { trackChip(s.text); quickAsk(s.q, s.text); }; grid.appendChild(btn);
    });
  }
  if (typeof applyDataLang === 'function') applyDataLang();
}

// ── API KEY ──────────────────────────────────────────
function saveKey() {
  const v = document.getElementById('apiKeyInput').value.trim();
  if (!v.startsWith('AIza')) {
    alert(lang === 'vi' ? 'Key không hợp lệ (phải bắt đầu bằng AIza...)' : 'Invalid key (must start with AIza...)');
    return;
  }
  apiKey = v;
  localStorage.setItem('nb_key', v);
  document.getElementById('apiSetup').style.display = 'none';
}

// ── SCROLL TO BOTTOM ─────────────────────────────────
function scrollToBottom() {
  const msg = document.getElementById('messages');
  msg.scrollTop = msg.scrollHeight;
  document.getElementById('scrollBtn').classList.remove('show');
}

// ── TURN COUNTER ─────────────────────────────────────
function updateTurnCounter() {
  const turns    = history.filter(m => m.role === 'user').length;
  const el       = document.getElementById('turnCounter');
  const bar      = document.getElementById('turnBar');
  const fill     = document.getElementById('turnBarFill');
  const remaining = MAX_TURNS - turns;
  const pct      = Math.min((turns / MAX_TURNS) * 100, 100);

  // Progress bar trên header
  if (fill) fill.style.width = pct + '%';
  if (bar)  bar.className = remaining <= 0 ? 'full' : remaining <= 3 ? 'warn' : '';

  if (!el) return;
  const inp = document.getElementById('userInput');
  const btn = document.getElementById('sendBtn');
  const del = document.getElementById('clearBtn');

  if (remaining <= 0) {
    el.textContent  = lang === 'vi' ? '🔒 Đã đủ 10 câu — nhấn 🗑️ để chat mới' : '🔒 10/10 — press 🗑️ for new chat';
    el.className    = 'turn-counter full';
    btn.disabled    = true;
    inp.disabled    = true;
    inp.placeholder = lang === 'vi' ? 'Nhấn 🗑️ để bắt đầu đoạn chat mới' : 'Press 🗑️ to start a new chat';
    // Pulse nút xóa để user biết cần nhấn vào đó
    del?.classList.add('pulse');
  } else {
    el.textContent = turns > 0
      ? (remaining <= 3
          ? (lang === 'vi' ? `Còn ${remaining} câu hỏi` : `${remaining} left`)
          : (lang === 'vi' ? `${turns}/10 câu hỏi` : `${turns}/10`))
      : '';
    el.className    = remaining <= 3 && turns > 0 ? 'turn-counter warn' : 'turn-counter';
    btn.disabled    = false;
    inp.disabled    = false;
    del?.classList.remove('pulse');
  }
}
document.getElementById('messages').addEventListener('scroll', function() {
  const atBottom = this.scrollHeight - this.scrollTop - this.clientHeight < 60;
  document.getElementById('scrollBtn').classList.toggle('show', !atBottom);
});

// Ẩn scroll hint khi user scroll topics lần đầu
(function() {
  const nav = document.getElementById('topicsNav');
  const hint = document.getElementById('scrollHint');
  if (!nav || !hint) return;
  // Ẩn hint nếu topics không overflow (không cần scroll)
  setTimeout(() => {
    if (nav.scrollWidth <= nav.clientWidth) hint.classList.add('hide');
  }, 500);
  nav.addEventListener('scroll', function onScroll() {
    hint.classList.add('hide');
    nav.removeEventListener('scroll', onScroll);
  }, { once: true });
})();

// ── HELPERS ──────────────────────────────────────────
function quickAsk(promptText, displayText) {
  sendMessage(promptText, displayText || promptText);
}
function handleKey(e)    { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); } }
function autoResize(el)  { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 100) + 'px'; }
function removeWelcome() {
  const w = document.getElementById('welcome');
  if (!w) return;
  w.classList.add('fading');
  setTimeout(() => w.remove(), 260); // khớp với transition .25s
}
const ITINERARY_KEYS = ['lịch trình','itinerary','ngày 1','ngày 2','day 1','day 2',
  'checkin','check-in','tham quan','schedule','trốn phố','escape','foodtour','food tour','ăn vặt','đặc sản'];
function isItinerary(t) { return ITINERARY_KEYS.some(k => t.toLowerCase().includes(k)); }
// ── MARKDOWN AN TOÀN ────────────────────────────────
// Lọc HTML TRƯỚC khi dựng thẻ, nên nội dung do AI sinh ra (hoặc lưu trong lịch sử) không thể chèn mã.
function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function mdInline(s) {   // s đã được escHtml
  return s
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
}
function md(text) {
  let html = '', list = null, para = [];
  const flushPara = () => { if (para.length) { html += '<p>' + para.join('<br>') + '</p>'; para = []; } };
  const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const raw of escHtml(text).split('\n')) {
    const line = raw.trimEnd(); let m;
    if (!line.trim()) { flushPara(); closeList(); continue; }
    if ((m = line.match(/^\s*#{1,4}\s+(.+)$/)))        { flushPara(); closeList(); html += `<h4 class="md-h">${mdInline(m[1])}</h4>`; continue; }
    if ((m = line.match(/^\s*[-*•]\s+(.+)$/)))         { flushPara(); if (list !== 'ul') { closeList(); html += '<ul>'; list = 'ul'; } html += `<li>${mdInline(m[1])}</li>`; continue; }
    if ((m = line.match(/^\s*\d+[.)]\s+(.+)$/)))       { flushPara(); if (list !== 'ol') { closeList(); html += '<ol>'; list = 'ol'; } html += `<li>${mdInline(m[1])}</li>`; continue; }
    closeList(); para.push(mdInline(line));
  }
  flushPara(); closeList();
  return html;
}

// ── RENDER MESSAGE ───────────────────────────────────
const SVG_COPY  = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
const SVG_CHECK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;

function _buildMsgEl(role, text) {
  const el = document.createElement('div'); el.className = `msg ${role}`;
  const av = document.createElement('div'); av.className = 'avatar';
  av.textContent = role === 'ai' ? '✦' : i18n[lang].userAvatar;
  const b  = document.createElement('div'); b.className  = 'bubble';
  if (role === 'ai') b.innerHTML = md(text); else b.textContent = text;
  if (role === 'user') { el.appendChild(b); el.appendChild(av); }
  else                 { el.appendChild(av); el.appendChild(b); }
  return el;
}
// Chat đang diễn ra — xóa welcome, scroll xuống
function addMsg(role, text) {
  removeWelcome();
  const wrap = document.getElementById('messages');
  wrap.appendChild(_buildMsgEl(role, text));
  wrap.scrollTop = wrap.scrollHeight;
}
// Render lịch sử — welcome đã xóa trước, không scroll
function addMsgRaw(role, text) {
  document.getElementById('messages').appendChild(_buildMsgEl(role, text));
}
// Lỗi — kèm nút Thử lại
function addMsgWithRetry(role, text, showRetry) {
  removeWelcome();
  const wrap = document.getElementById('messages');
  const el   = _buildMsgEl(role, text);
  if (showRetry && lastQuestion) {
    const b = el.querySelector('.bubble');
    const retryBtn = document.createElement('button');
    retryBtn.className = 'copy-btn';
    retryBtn.style.marginTop = '.5rem';
    retryBtn.textContent = lang === 'vi' ? '↺ Thử lại' : '↺ Retry';
    retryBtn.onclick = () => {
      el.remove();
      if (history.length && history[history.length - 1].role === 'user') history.pop();
      // Hiện display text ngắn thay vì prompt dài
      const disp = lastQuestion.length > 60 ? lastQuestion.slice(0, 60) + '...' : lastQuestion;
      sendMessage(lastQuestion, disp);
    };
    b.appendChild(retryBtn);
  }
  wrap.appendChild(el);
  wrap.scrollTop = wrap.scrollHeight;
}

function showTyping() {
  removeWelcome();
  const wrap = document.getElementById('messages');
  const el = document.createElement('div'); el.className = 'msg ai'; el.id = 'typing';
  const av = document.createElement('div'); av.className = 'avatar'; av.textContent = '✦';
  const b  = document.createElement('div'); b.className  = 'bubble';
  const typingPhrases = {
    vi: ['đang lên chương trình...', 'đang tra cứu thông tin...', 'đang xem xét...', 'để mình nghĩ xem...'],
    en: ['planning your trip...', 'looking up info...', 'thinking it through...', 'let me check...'],
  };
  const phrase = typingPhrases[lang][Math.floor(Math.random() * typingPhrases[lang].length)];
  b.innerHTML = `<div class="typing-indicator"><div class="typing-dots"><i></i><i></i><i></i></div><span>${phrase}</span></div>`;
  el.appendChild(av); el.appendChild(b);
  wrap.appendChild(el); wrap.scrollTop = wrap.scrollHeight;
}

// ── ACTION BUTTONS ────────────────────────────────────
function makeCopyBtn(text) {
  const btn = document.createElement('button'); btn.className = 'copy-btn';
  btn.innerHTML = SVG_COPY; btn.title = lang === 'vi' ? 'Sao chép' : 'Copy';
  btn.onclick = () => {
    navigator.clipboard.writeText(text).then(() => {
      btn.classList.add('copied'); btn.innerHTML = SVG_CHECK;
      setTimeout(() => { btn.classList.remove('copied'); btn.innerHTML = SVG_COPY; }, 2000);
    });
  };
  return btn;
}

// -- HELPER: them action buttons vao bubble ---
function addMsgActions(bubble, text, showMapBtn) {
  const actions = document.createElement('div');
  actions.className = 'msg-actions';
  actions.appendChild(makeCopyBtn(text));
  if (showMapBtn) {
    const rp     = extractRoutePlaces(text);
    const mapBtn = document.createElement('button');
    mapBtn.className   = 'map-btn';
    mapBtn.textContent = rp.length >= 2
      ? (lang === 'vi' ? `🗺️ Xem lộ trình ${rp.length} điểm` : `🗺️ View route — ${rp.length} stops`)
      : i18n[lang].showMap;
    mapBtn.onclick = () => openMap(rp);
    actions.appendChild(mapBtn);
  }
  if (showMapBtn && typeof addExtraActions === 'function') addExtraActions(actions, text);
  bubble.appendChild(actions);
}

// -- TYPEWRITER --
function typewriterMsg(text, showMapBtn) {
  removeWelcome();
  const wrap = document.getElementById('messages');
  const el   = document.createElement('div'); el.className = 'msg ai';
  const av   = document.createElement('div'); av.className = 'avatar'; av.textContent = '\u2756';
  const b    = document.createElement('div'); b.className  = 'bubble';
  el.appendChild(av); el.appendChild(b); wrap.appendChild(el);

  if (document.hidden) {
    b.innerHTML = md(text);
    addMsgActions(b, text, showMapBtn);
    return;
  }

  let i = 0;
  const step = text.length < 200 ? 4 : Math.max(6, Math.ceil(text.length / 200));

  function tick() {
    if (document.hidden || i >= text.length) {
      b.innerHTML = md(text);
      addMsgActions(b, text, showMapBtn);
      wrap.scrollTop = wrap.scrollHeight;
      return;
    }
    i = Math.min(i + step, text.length);
    b.innerHTML = md(text.slice(0, i)) + '<span class="tw-cursor">\u25CB</span>';
    wrap.scrollTop = wrap.scrollHeight;
    setTimeout(tick, 18);
  }
  setTimeout(tick, 0);
}


// ── GEMINI API ───────────────────────────────────────
const API_URL = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';

const MAX_CTX = 8; // số turns gửi lên API

function buildBody(extra) {
  const ctx = history.slice(-MAX_CTX);
  const startIdx = ctx.findIndex(m => m.role === 'user');
  const base = startIdx > 0 ? ctx.slice(startIdx) : ctx;
  const contents = extra && extra.length ? [...base, ...extra] : base;   // extra = lượt "viết tiếp" (không lưu vào lịch sử)
  return JSON.stringify({
    system_instruction: { parts: [{ text: getSystemCached(lang) }] },
    contents,
    generationConfig: { temperature: 0.8, maxOutputTokens: 8192 },
  });
}

async function callAPI(retries = 2, extra) {
  const res = await fetch(`${API_URL}?key=${apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: buildBody(extra),
  });
  if ((res.status === 503 || res.status === 429) && retries > 0) {
    await new Promise(r => setTimeout(r, 2000));
    return callAPI(retries - 1, extra);
  }
  return res;
}

const CONTINUE_PROMPT = {
  vi: 'Câu trả lời bị cắt giữa chừng. Hãy viết tiếp NGAY từ chỗ đã dừng, không chào lại, không lặp lại phần đã viết.',
  en: 'Your answer was cut off. Continue EXACTLY where you stopped — no greeting, do not repeat what you already wrote.',
};
const TRUNCATED_NOTE = {
  vi: '\n\n_(Câu trả lời khá dài nên bị cắt. Hãy nhắn "tiếp tục" để xem phần còn lại.)_',
  en: '\n\n_(This answer was long and got cut off. Send "continue" to see the rest.)_',
};
const textOf = d => (d.candidates?.[0]?.content?.parts || []).filter(p => p.text && !p.thought).map(p => p.text).join('');

async function fetchWithStream(userText) {
  try {
    const res = await callAPI();
    const d   = await res.json();
    if (d.error) {
      const isRate = (d.error.message || '').match(/quota|rate|429|limit/i);
      return isRate ? 'RATE' : null;
    }
    let reply = textOf(d);
    let fin   = d.candidates?.[0]?.finishReason;
    // Bị cắt vì hết token → tự gọi viết tiếp (tối đa 2 lần), rồi ghép thành một câu trả lời
    for (let round = 0; reply && fin === 'MAX_TOKENS' && round < 2; round++) {
      const more = await callAPI(2, [
        { role: 'model', parts: [{ text: reply }] },
        { role: 'user',  parts: [{ text: CONTINUE_PROMPT[lang] }] },
      ]);
      const d2 = await more.json();
      const extra = d2.error ? '' : textOf(d2);
      if (!extra) break;
      reply += extra;
      fin = d2.candidates?.[0]?.finishReason;
    }
    if (reply && fin === 'MAX_TOKENS') reply += TRUNCATED_NOTE[lang];
    if (reply) {
      document.getElementById('typing')?.remove();
      typewriterMsg(reply, isItinerary(userText) || isItinerary(reply));
      // Lưu tọa độ địa điểm cuối cùng được đề cập để filter nhà hàng gần đó
      noteLastPlace(reply);
      history.push({ role:'model', parts:[{ text: reply }] });
      if (history.length > 20) history = history.slice(-20);
      saveHistory();
      updateTurnCounter();
      return 'DONE';
    }
  } catch(e) {
    console.warn('API error:', e);
  }
  return null;
}

// ── SEND MESSAGE ─────────────────────────────────────
async function sendMessage(retryText, displayText) {
  const inp  = document.getElementById('userInput');
  const text = retryText || inp.value.trim();
  if (!text) return;

  if (history.filter(m => m.role === 'user').length >= MAX_TURNS) {
    updateTurnCounter(); return;
  }
  if (!apiKey) {
    document.getElementById('apiSetup').style.display = 'flex';
    alert(lang === 'vi' ? 'Vui lòng nhập Gemini API Key trước.' : 'Please enter your Gemini API Key first.');
    return;
  }

  lastQuestion = text;
  noteLastPlace(text); // khách vừa nhắc địa điểm mới → cập nhật tâm lọc TRƯỚC khi dựng prompt
  inp.value = ''; inp.style.height = 'auto';
  document.getElementById('sendBtn').disabled = true;
  addMsg('user', displayText || text);
  history.push({ role:'user', parts:[{ text }] });
  updateTurnCounter();
  showTyping();

  const result = await fetchWithStream(text);

  document.getElementById('typing')?.remove();
  if (result === null) {
    addMsgWithRetry('ai', i18n[lang].errorMsg, true);
  } else if (result === 'RATE') {
    addMsgWithRetry('ai', i18n[lang].rateLimitMsg, false);
  }

  document.getElementById('sendBtn').disabled = false;
  inp.focus();
}


// ── PLANNER PANEL ─────────────────────────────────────
// Single-select chips: chỉ 1 active tại 1 thời điểm
// Multi-select chips (class="pchips multi"): nhiều active

(function initPlanner() {
  document.querySelectorAll('.pchips').forEach(group => {
    const isMulti = group.classList.contains('multi');
    group.querySelectorAll('.pchip').forEach(chip => {
      chip.addEventListener('click', () => {
        if (isMulti) {
          chip.classList.toggle('active');
        } else {
          group.querySelectorAll('.pchip').forEach(c => c.classList.remove('active'));
          chip.classList.add('active');
        }
      });
    });
  });
})();

function getPlanner(lang) {
  const get = (id) => {
    const el = document.getElementById(id);
    if (!el) return [];
    const isMulti = el.classList.contains('multi');
    const actives = [...el.querySelectorAll('.pchip.active')].map(c => c.dataset.val);
    return actives;
  };

  const people    = get('pPeople')[0]    || '1';
  const days      = get('pDays')[0]      || '2';
  const styles    = get('pStyle');
  const areas     = get('pArea');
  const transport = get('pTransport')[0] || 'xe-khach';
  const budget    = get('pBudget')[0]    || '1-2tr';

  // Map values → text đẹp
  const dayMap  = { '1':'1 ngày', '2':'2 ngày 1 đêm', '3':'3 ngày 2 đêm' };
  const dayMapEn= { '1':'1 day trip', '2':'2 days 1 night', '3':'3 days 2 nights' };
  const transMap= { 'xe-may':'xe máy cá nhân', 'o-to':'ô tô', 'xe-khach':'xe khách/limousine', 'tau':'tàu hỏa' };
  const transMapEn = { 'xe-may':'personal motorbike', 'o-to':'car', 'xe-khach':'bus/limousine', 'tau':'train' };
  const styleMap= { 'kham-pha':'khám phá thiên nhiên', 'nghi-duong':'nghỉ dưỡng thư giãn', 'am-thuc':'trải nghiệm ẩm thực', 'check-in':'chụp ảnh check-in' };
  const styleMapEn = { 'kham-pha':'nature exploration', 'nghi-duong':'relaxation & resort', 'am-thuc':'food experience', 'check-in':'photography & check-in' };
  const areaMap = { 'trang-an':'Tràng An', 'tam-coc':'Tam Cốc', 'bai-dinh':'Bái Đính', 'pho-co':'Phố cổ Hoa Lư' };
  const budgetMap = { '<1tr':'dưới 1 triệu', '1-2tr':'1–2 triệu', '2-5tr':'2–5 triệu', '>5tr':'trên 5 triệu' };
  const budgetMapEn = { '<1tr':'under 1M VND', '1-2tr':'1–2M VND', '2-5tr':'2–5M VND', '>5tr':'over 5M VND' };

  const styleText  = styles.map(s => styleMap[s]   || s).join(', ') || 'khám phá';
  const styleTextEn= styles.map(s => styleMapEn[s] || s).join(', ') || 'exploration';
  const areaText   = areas.map(a => areaMap[a]     || a).join(', ') || 'tất cả khu vực';
  const areaTextEn = areas.map(a => areaMap[a]     || a).join(' & ') || 'all areas';

  if (lang === 'vi') {
    return `Lên cho tôi chương trình du lịch Ninh Bình chi tiết với thông tin sau:
- Số người: ${people} người
- Thời gian: ${dayMap[days] || days}
- Mục tiêu chuyến đi: ${styleText}
- Khu vực ưu tiên: ${areaText || 'tất cả'}
- Phương tiện di chuyển: ${transMap[transport] || transport}
- Ngân sách: ${budgetMap[budget] || budget}/người
Hãy lên lịch trình chi tiết theo khung giờ, gợi ý chỗ ở phù hợp và các địa điểm ăn uống gần điểm tham quan.`;
  }
  return `Plan a detailed Ninh Binh itinerary with:
- Group size: ${people} people
- Duration: ${dayMapEn[days] || days}
- Travel style: ${styleTextEn}
- Priority areas: ${areaTextEn || 'all areas'}
- Transport: ${transMapEn[transport] || transport}
- Budget: ${budgetMapEn[budget] || budget}/person
Please provide a detailed hourly schedule, accommodation suggestions and nearby dining options.`;
}

function submitPlanner() {
  const prompt  = getPlanner(lang);
  const days    = document.querySelector('#pDays .pchip.active')?.dataset.val || '1';
  const people  = document.querySelector('#pPeople .pchip.active')?.dataset.val || '1';
  const dayMap  = { '1':'1 ngày', '2':'2N1Đ', '3':'3N2Đ' };
  const dayMapEn= { '1':'1-day trip', '2':'2D1N', '3':'3D2N' };
  const display = lang === 'vi'
    ? `Lên lịch trình ${dayMap[days] || days} — ${people} người`
    : `Plan ${dayMapEn[days] || days} — ${people} people`;

  sendMessage(prompt, display);
}

// i18n cho planner labels
function applyPlannerLang(t) {
  const el = (id) => document.getElementById(id);
  if (!t.planner) return;
  const p = t.planner;

  // Labels
  if (el('plannerTitle'))    el('plannerTitle').textContent    = p.title;
  if (el('pLabelPeople'))    el('pLabelPeople').textContent    = p.people;
  if (el('pLabelDays'))      el('pLabelDays').textContent      = p.days;
  if (el('pLabelStyle'))     el('pLabelStyle').textContent     = p.style;
  if (el('pLabelArea'))      el('pLabelArea').textContent      = p.area;
  if (el('pLabelTransport')) el('pLabelTransport').textContent = p.transport;
  if (el('pLabelBudget'))    el('pLabelBudget').textContent    = p.budget;
  if (el('plannerBtn'))      el('plannerBtn').textContent      = p.btn;

  // Dịch tất cả chip groups
  const chipMap = {
    'pPeople':    p.peopleChips,
    'pDays':      p.daysChips,
    'pStyle':     p.styleChips,
    'pArea':      p.areaChips,
    'pTransport': p.transportChips,
    'pBudget':    p.budgetChips,
  };
  Object.entries(chipMap).forEach(([id, labels]) => {
    if (!labels) return;
    document.querySelectorAll('#' + id + ' .pchip').forEach((chip, i) => {
      if (labels[i] !== undefined) chip.textContent = labels[i];
    });
  });
}




// ══════════════════════════════════════════════════════
//  SPINNER SCREEN — 5 slots độc lập
// ══════════════════════════════════════════════════════
const SPIN_POOLS = {   // dùng chung nhóm với system prompt (places.js)
  A: () => getAttractionPool(),
  F: () => getFoodPool(),
  S: () => getSnackPool(),
  C: () => getCafePool(),
  H: () => getHotelPool(),
};
const SPIN_KEYS = ['A','F','S','C','H'];
let _spinResults  = { A: null, F: null, S: null, C: null, H: null };
let _spinHistory  = []; // lịch sử các lần quay
const MAX_HISTORY = 20;
let _spinningSet   = new Set();
let _spinningFromAll = false; // flag để phân biệt spinOne đơn vs từ spinAll
let _selectedDays   = 1; // số ngày đang chọn (1/2/3)
let _spinExclude    = null; // {A:Set,F:Set,S:Set,C:Set} tên đã quay ở các ngày trước
let _multiDayResults = []; // [{A,F,S,C,H}, {A,F,S,C,H}, ...] mỗi ngày 1 bộ

function openSpinner() {
  document.getElementById('spinnerScreen').style.display = 'block';
  document.body.style.overflow = 'hidden';
  applySpinnerLang();
}
function closeSpinner() {
  document.getElementById('spinnerScreen').style.display = 'none';
  document.body.style.overflow = '';
}

function setSlotMapLink(key, p) {
  const a = document.getElementById('map' + key); if (!a) return;
  if (p && typeof p.lat === 'number') { a.href = mapsDirUrl(p); a.hidden = false; } else { a.removeAttribute('href'); a.hidden = true; }
}

function selectDays(btn, days) {
  _selectedDays = days;
  document.querySelectorAll('.day-chip').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  // Reset results khi đổi số ngày
  _spinResults = { A:null, F:null, S:null, C:null, H:null };
  _multiDayResults = [];
  ['A','F','S','C','H'].forEach(k => {
    const result = document.getElementById('result'+k);
    const sub    = document.getElementById('sub'+k);
    const card   = document.getElementById('card'+k);
    if (result) result.textContent = '—';
    if (sub)    sub.textContent    = '';
    if (card)   { card.classList.remove('landed','spinning'); }
    setSlotMapLink(k, null);
  });
  // Cập nhật label card A theo số ngày
  const labelA = document.getElementById('scLabelA');
  const s = i18n[lang]?.spinner;
  if (labelA && s) labelA.textContent = days > 1
    ? (s.labelAMulti || (lang==='vi' ? `🏔️ Địa điểm (${days} ngày)` : `🏔️ Attractions (${days} days)`))
    : s.labelA;
}

function addToHistory() {
  const days = (_multiDayResults.length ? _multiDayResults : [{ ..._spinResults }])
    .filter(d => d && (d.A || d.F || d.H));
  if (!days.length) return;
  const icons = { A:'🏔️', F:'🍜', S:'🍡', C:'☕', H:'🏨' };
  const entry = {
    ts: new Date().toLocaleTimeString('vi-VN', {hour:'2-digit', minute:'2-digit'}),
    days: days.map(d => ({
      items: ['A','F','S','C','H'].filter(k => d[k]).map(k => ({ icon: icons[k], name: d[k].name })),
    })),
    results: days.map(d => ({ ...d })),
    selectedDays: _selectedDays,
  };
  _spinHistory.unshift(entry);
  if (_spinHistory.length > MAX_HISTORY) _spinHistory.pop();
  renderHistory();
}

function renderHistory() {
  const list  = document.getElementById('historyList');
  const empty = document.getElementById('historyEmpty');
  if (!list) return;

  if (!_spinHistory.length) {
    if (empty) empty.style.display = 'block';
    // Xóa các items cũ
    [...list.querySelectorAll('.history-item')].forEach(el => el.remove());
    return;
  }
  if (empty) empty.style.display = 'none';

  // Re-render toàn bộ
  [...list.querySelectorAll('.history-item')].forEach(el => el.remove());
  _spinHistory.forEach((entry, idx) => {
    const div = document.createElement('div');
    div.className = 'history-item';
    div.innerHTML = `
      <div class="history-item-time">${entry.ts}</div>
      ${entry.days.map((d, di) => `
        ${entry.days.length > 1 ? `<div class="history-item-day">${lang === 'vi' ? 'Ngày' : 'Day'} ${di + 1}</div>` : ''}
        ${d.items.map(it => `
        <div class="history-item-row">
          <span class="hi-icon">${it.icon}</span>
          <span class="hi-name">${it.name}</span>
        </div>`).join('')}`).join('')}
      <button class="history-use-btn" onclick="useHistory(${idx})">
        ✨ ${lang === 'vi' ? 'Dùng combo này' : 'Use this combo'}
      </button>`;
    list.appendChild(div);
  });
}

// Dựng lại giao diện vòng quay từ một combo (dùng cho "Dùng combo này" và liên kết chia sẻ)
function applyComboState(results, days) {
  _multiDayResults = results.map(d => ({ ...d }));
  _spinResults = { ..._multiDayResults[0] };
  _selectedDays = days || _multiDayResults.length;
  document.querySelectorAll('.day-chip').forEach(b =>
    b.classList.toggle('active', Number(b.dataset.days) === _selectedDays));
  ['A','F','S','C','H'].forEach(k => {
    const p = _spinResults[k];
    const result = document.getElementById('result'+k);
    const sub    = document.getElementById('sub'+k);
    const card   = document.getElementById('card'+k);
    setSlotMapLink(k, p);
    if (!p) { if (result) result.textContent = '—'; if (sub) sub.textContent = ''; return; }
    if (result) result.textContent = p.name;
    if (sub)    sub.textContent    = p.location || '';
    if (card)   { card.classList.remove('spinning'); card.classList.add('landed'); }
  });
  showDayBadges();
}

function useHistory(idx) {
  const entry = _spinHistory[idx];
  if (!entry) return;
  applyComboState(entry.results, entry.selectedDays);
}

function clearSpinHistory() {
  _spinHistory = [];
  renderHistory();
}

function applySpinnerLang() {
  const s = i18n[lang]?.spinner;
  if (!s) return;
  const el = id => document.getElementById(id);
  if (el('openSpinnerText'))     el('openSpinnerText').textContent     = s.openBtn;
  if (el('openSpinnerSub'))      el('openSpinnerSub').textContent      = s.openSub;
  if (el('spinBackText'))        el('spinBackText').textContent        = s.back;
  if (el('spinnerScreenTitle'))  el('spinnerScreenTitle').textContent  = s.screenTitle;
  if (el('scLabelA'))            el('scLabelA').textContent            = s.labelA;
  if (el('scLabelF'))            el('scLabelF').textContent            = s.labelF;
  if (el('scLabelS'))            el('scLabelS').textContent            = s.labelS;
  if (el('scLabelC'))            el('scLabelC').textContent            = s.labelC;
  if (el('scLabelH'))            el('scLabelH').textContent            = s.labelH;
  if (el('spinAllText'))         el('spinAllText').textContent         = s.spinAll;
  if (el('spinGoText2'))         el('spinGoText2').textContent         = s.goBtn;
  if (el('historyTitle'))        el('historyTitle').textContent        = s.historyTitle || (lang==='vi'?'📋 Lịch sử quay':'📋 Spin History');
  // Cập nhật day chips
  const dc1 = el('dayChip1'); const dc2 = el('dayChip2'); const dc3 = el('dayChip3');
  if (dc1) dc1.textContent = lang==='vi'?'1 ngày':'1 day';
  if (dc2) dc2.textContent = lang==='vi'?'2N1Đ':'2D1N';
  if (dc3) dc3.textContent = lang==='vi'?'3N2Đ':'3D2N';
  if (el('historyClearBtn'))     el('historyClearBtn').textContent     = s.historyClear || (lang==='vi'?'Xóa':'Clear');
  if (el('historyEmpty'))        el('historyEmpty').textContent        = s.historyEmpty || (lang==='vi'?'Chưa có kết quả nào':'No spins yet');
  // Dịch từng nút quay
  SPIN_KEYS.forEach(k => {
    const btn = el('btn' + k);
    if (btn) btn.innerHTML = '🎲 ' + (s.spinOne || 'Quay');
  });
}

async function spinOne(key) {
  if (_spinningSet.has(key)) return;
  _spinningSet.add(key);

  let pool = SPIN_POOLS[key]();
  if (!pool.length) { _spinningSet.delete(key); return; }
  if (_spinExclude && _spinExclude[key]) {
    const fresh = pool.filter(p => !_spinExclude[key].has(p.name));
    if (fresh.length) pool = fresh; // hết địa điểm mới thì mới cho lặp
  }

  const card    = document.getElementById('card' + key);
  const result  = document.getElementById('result' + key);
  const sub     = document.getElementById('sub' + key);
  const btn     = document.getElementById('btn' + key);

  card.classList.add('spinning');
  card.classList.remove('landed');
  result.classList.add('rolling');
  btn.disabled = true;

  // Roll animation
  const rollInterval = setInterval(() => {
    const r = pool[Math.floor(Math.random() * pool.length)];
    result.textContent = r.name;
  }, 80);

  await new Promise(r => setTimeout(r, 900 + Math.random() * 400));
  clearInterval(rollInterval);

  // Pick final
  const picked = pool[Math.floor(Math.random() * pool.length)];
  _spinResults[key] = picked;
  setSlotMapLink(key, picked);

  result.classList.remove('rolling');
  result.textContent = picked.name;
  sub.textContent    = picked.location || picked.locationEn || '';

  card.classList.remove('spinning');
  card.classList.add('landed');
  btn.disabled = false;
  _spinningSet.delete(key);
  // Quay lẻ 1 ô: cập nhật ngày 1 của combo rồi lưu lịch sử
  if (!_spinningFromAll) {
    if (!_multiDayResults.length) _multiDayResults = [{ ..._spinResults }];
    else _multiDayResults[0] = { ..._multiDayResults[0], [key]: picked };
    if (key === 'H') _multiDayResults = _multiDayResults.map(d => ({ ...d, H: picked }));
    addToHistory();
  }
}

async function spinAll() {
  const btn = document.getElementById('spinAllBtn');
  btn.disabled = true;

  if (_selectedDays === 1) {
    _spinningFromAll = true;
    await Promise.all(SPIN_KEYS.map(k => spinOne(k)));
    _spinningFromAll = false;
    _multiDayResults = [{ ..._spinResults }];
  } else {
    // Multi-day: quay địa điểm + ăn uống + cafe riêng mỗi ngày, khách sạn chung
    _spinningFromAll = true;
    _multiDayResults = [];

    _spinExclude = { A:new Set(), F:new Set(), S:new Set(), C:new Set() };
    const remember = r => ['A','F','S','C'].forEach(k => r[k] && _spinExclude[k].add(r[k].name));

    // Lần đầu: quay tất cả (hiển thị ngày 1 lên card)
    await Promise.all(SPIN_KEYS.map(k => spinOne(k)));
    _multiDayResults.push({ ..._spinResults });
    remember(_spinResults);

    // Các ngày tiếp theo: quay A/F/S/C (không quay H lại), không lặp ngày trước
    for (let d = 1; d < _selectedDays; d++) {
      await Promise.all(['A','F','S','C'].map(k => spinOne(k)));
      _multiDayResults.push({ ..._spinResults, H: _multiDayResults[0].H });
      remember(_spinResults);
    }
    _spinExclude = null;
    _spinningFromAll = false;

    // Hiển thị lại ngày 1 lên card, đồng bộ _spinResults về ngày 1
    const day1 = _multiDayResults[0];
    _spinResults = { ...day1 };
    ['A','F','S','C','H'].forEach(k => {
      const p = day1[k]; if (!p) return;
      const result = document.getElementById('result'+k);
      const sub    = document.getElementById('sub'+k);
      const card   = document.getElementById('card'+k);
      if (result) result.textContent = p.name;
      if (sub)    sub.textContent    = p.location || '';
      if (card)   { card.classList.remove('spinning'); card.classList.add('landed'); }
    });

    // Hiện badge ngày 1/2/3 nếu multi
    showDayBadges();
  }

  addToHistory();
  btn.disabled = false;
}

function showDayBadges() {
  if (_selectedDays <= 1 || _multiDayResults.length < 2) return;
  // Hiện tooltip nhỏ dưới cardA chỉ ngày 1
  const sub = document.getElementById('subA');
  if (sub && _multiDayResults[0]?.A) {
    const days = _multiDayResults.map((d,i) => d.A?.name).filter(Boolean);
    const s = i18n[lang]?.spinner;
    sub.textContent = (s?.day||'Ngày') + ' 1: ' + days[0];
    if (days[1]) sub.textContent += ' · ' + (s?.day||'Ngày') + ' 2: ' + days[1];
    if (days[2]) sub.textContent += ' · ' + (s?.day||'Ngày') + ' 3: ' + days[2];
  }
}

function spinGoChat2() {
  const results = _multiDayResults.length ? _multiDayResults : [{ ..._spinResults }];
  const first = results[0];
  if (!first.A && !first.F && !first.H) { spinAll(); return; }
  const s = i18n[lang]?.spinner;
  if (!s) return;

  const n = (p, k) => p?.[k] ? (lang==='vi' ? p[k].name : p[k].nameEn) : '—';
  const hName = n(results[0], 'H');

  let prompt, display;
  if (_selectedDays === 1 || results.length === 1) {
    prompt  = s.prompt(n(first,'A'), n(first,'F'), n(first,'S'), n(first,'C'), hName);
    display = `${n(first,'A')} · ${hName} · ${n(first,'F')}`;
  } else {
    // Multi-day prompt
    const dayLines = results.map((d, i) => {
      const dayLabel = lang==='vi' ? `Ngày ${i+1}` : `Day ${i+1}`;
      return lang==='vi'
        ? `${dayLabel}: tham quan ${n(d,'A')}, ăn tại ${n(d,'F')}, ăn vặt ${n(d,'S')}, cafe ${n(d,'C')}`
        : `${dayLabel}: visit ${n(d,'A')}, dine at ${n(d,'F')}, snack at ${n(d,'S')}, cafe ${n(d,'C')}`;
    }).join('\n');
    const nights = _selectedDays - 1;
    const tripLabel = lang==='vi'
      ? `${_selectedDays} ngày ${nights} đêm`
      : `${_selectedDays} days ${nights} night${nights>1?'s':''}`;
    prompt = lang==='vi'
      ? `Lên lịch trình ${tripLabel} ở Ninh Bình chi tiết với combo sau:\nLưu trú: ${hName} (tất cả các đêm)\n${dayLines}\nSắp xếp theo khung giờ, tính khoảng cách và thời gian di chuyển giữa các điểm mỗi ngày.`
      : `Plan a detailed ${tripLabel} Ninh Binh itinerary:\nAccommodation: ${hName} (all nights)\n${dayLines}\nArrange by time slots with distances and travel times each day.`;
    display = `${tripLabel} · ${hName}`;
  }

  closeSpinner();
  sendMessage(prompt, display);
}

function initSpinner() {
  applySpinnerLang();
}

// ══════════════════════════════════════════════════════
//  INIT — chạy SAU KHI tất cả functions đã định nghĩa
// ══════════════════════════════════════════════════════
if (apiKey) document.getElementById('apiSetup').style.display = 'none';
applyLang();
loadWeather();
loadHistory();
setTimeout(() => getSystemCached(lang), 2000); // pre-warm system prompt
initSpinner();
updateTurnCounter();

// ── iOS visualViewport fix ────────────────────────────────
// Khi bàn phím iOS đóng/mở, viewport thay đổi nhưng layout không tự adjust
// → dùng visualViewport API để set height chính xác
if (window.visualViewport) {
  const vp = window.visualViewport;
  function onViewportResize() {
    const h = vp.height;
    document.documentElement.style.setProperty('--vh', h + 'px');
    // Scroll messages xuống khi bàn phím đóng
    const msgs = document.getElementById('messages');
    if (msgs) msgs.scrollTop = msgs.scrollHeight;
  }
  vp.addEventListener('resize', onViewportResize);
  vp.addEventListener('scroll', onViewportResize);
  onViewportResize();
}
