// ============================================================
//  NINH BÌNH AI — Tính năng bổ sung
//  File: extras.js  (nạp SAU app.js; phụ thuộc app.js + places.js)
//
//  • applyDataLang   — dịch phần giao diện viết sẵn trong HTML (data-vi / data-en, nhãn truy cập, <html lang>)
//  • Danh sách địa điểm (KHÔNG cần API key): tìm tên, lọc loại + mức giá, chỉ đường, bản đồ, hỏi AI
//  • Chia sẻ / in lịch trình, liên kết chia sẻ combo vòng quay
// ============================================================

const tt = (vi, en) => (lang === 'vi' ? vi : en);

// ── Dịch giao diện viết sẵn ───────────────────────────────
function applyDataLang() {
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-vi]').forEach(el => { const t = el.dataset[lang]; if (t !== undefined) el.textContent = t; });
  const key = lang === 'vi' ? 'ariaVi' : 'ariaEn';
  document.querySelectorAll('[data-aria-vi]').forEach(el => el.setAttribute('aria-label', el.dataset[key]));
  const s = document.getElementById('browseSearch');
  if (s) s.placeholder = tt('Tìm theo tên, địa chỉ, món…', 'Search by name, address, dish…');
  const scr = document.getElementById('browseScreen');
  if (scr && scr.style.display !== 'none') renderBrowse(true);
}

// ── Thông báo nhỏ + sao chép ─────────────────────────────
let _toastTimer;
function toast(msg) {
  const t = document.getElementById('toast'); if (!t) return;
  t.textContent = msg; t.classList.add('show');
  clearTimeout(_toastTimer); _toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch (e) {
    try {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return !!ok;
    } catch (e2) { return false; }
  }
}

// ═════════════════════════════════════════════════════════
//  DANH SÁCH ĐỊA ĐIỂM
// ═════════════════════════════════════════════════════════
const BROWSE_PAGE = 60;
const CAT_ORDER = ['attr', 'hotel', 'food', 'snack', 'cafe', 'shop'];
const CAT_LABEL = {
  attr:  ['🏞️ Tham quan', '🏞️ Attraction'], hotel: ['🏨 Lưu trú', '🏨 Stay'], food: ['🍜 Nhà hàng', '🍜 Restaurant'],
  snack: ['🍡 Ăn vặt / ăn đêm', '🍡 Snack / night'], cafe: ['☕ Cafe', '☕ Cafe'], shop: ['🛍️ Mua sắm', '🛍️ Shopping'],
};
const _browse = { cat: 'all', price: 0, q: '', limit: BROWSE_PAGE, items: null, view: [] };
const _bvn = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');

// Gom MỌI địa điểm (kể cả priority:false — là phần "chỉ hiện trên bản đồ"), bỏ bản trùng
function browseItems() {
  if (_browse.items) return _browse.items;
  const tag = (arr, f) => arr.map(p => ({ p, cat: typeof f === 'function' ? f(p) : f }));
  const all = [
    ...tag(ATTRACTIONS, 'attr'), ...tag(HOTELS, 'hotel'), ...tag(CAFES, 'cafe'),
    ...tag(RESTAURANTS, p => p.type === 'shop' ? 'shop' : p.type === 'latenight' ? 'snack' : p.type === 'cafe' ? 'cafe' : 'food'),
    ...tag(SNACKS, p => ['asian', 'western', 'food'].includes(p.type) ? 'food' : 'snack'),
  ];
  const keep = new Set(_dedupe(all.map(x => x.p)));
  return (_browse.items = all.filter(x => keep.has(x.p)));
}
function priceMin(p) {                         // giá thấp nhất ghi trong chuỗi, đơn vị đồng; 0 = không rõ
  const m = String(p.price || p.ticket || '').match(/(\d{1,3}(?:[.,]\d{3})+|\d{4,})/);
  return m ? parseInt(m[1].replace(/[.,]/g, ''), 10) : 0;
}
function priceTier(x) {                        // 1 rẻ · 2 vừa · 3 cao · 0 không rõ
  if (x.cat === 'attr') return 0;
  const v = priceMin(x.p); if (!v) return 0;
  return x.cat === 'hotel' ? (v < 1e6 ? 1 : v < 2.5e6 ? 2 : 3) : (v < 1e5 ? 1 : v < 3e5 ? 2 : 3);
}
function browseFilter() {
  const q = _bvn(_browse.q).trim();
  return browseItems().filter(x => {
    if (_browse.cat !== 'all' && x.cat !== _browse.cat) return false;
    if (_browse.price && priceTier(x) !== _browse.price) return false;
    if (q && !_bvn([x.p.name, x.p.nameEn, x.p.location, x.p.locationEn, x.p.style, x.p.note].join(' ')).includes(q)) return false;
    return true;
  }).sort((a, b) => CAT_ORDER.indexOf(a.cat) - CAT_ORDER.indexOf(b.cat) || a.p.name.localeCompare(b.p.name, 'vi'));
}
function browseCard(x, i) {
  const p = x.p, vi = lang === 'vi';
  const name  = vi ? p.name : (p.nameEn || p.name);
  const loc   = (vi ? p.location : p.locationEn) || p.location || '';
  const price = (vi ? (p.price || p.ticket) : (p.priceEn || p.ticketEn || p.price || p.ticket)) || '';
  const note  = (vi ? p.note : (p.noteEn || p.note)) || '';
  return `<article class="bcard"><div class="bcard-top"><span class="bcard-cat">${escHtml(CAT_LABEL[x.cat][vi ? 0 : 1])}</span><span class="bcard-price">${escHtml(price)}</span></div>`
    + `<h3>${escHtml(name)}</h3>${loc ? `<p class="bcard-loc">${escHtml(loc)}</p>` : ''}${note ? `<p class="bcard-note">${escHtml(note)}</p>` : ''}`
    + `<div class="bcard-actions"><a href="${mapsDirUrl(p)}" target="_blank" rel="noopener noreferrer">📍 ${tt('Chỉ đường', 'Directions')}</a>`
    + `<button type="button" onclick="browseMap(${i})">🗺️ ${tt('Bản đồ', 'Map')}</button>`
    + `<button type="button" onclick="browseAsk(${i})">💬 ${tt('Hỏi AI', 'Ask AI')}</button></div></article>`;
}
function renderBrowse(keepLimit) {
  if (!keepLimit) _browse.limit = BROWSE_PAGE;
  const view = browseFilter(); _browse.view = view;
  const shown = view.slice(0, _browse.limit);
  document.getElementById('browseList').innerHTML = shown.length
    ? shown.map((x, i) => browseCard(x, i)).join('')
    : `<div class="browse-empty">${tt('Không có địa điểm phù hợp. Thử bỏ bớt bộ lọc nhé.', 'No matching places. Try removing a filter.')}</div>`;
  document.getElementById('browseCount').textContent = tt(`${view.length} địa điểm`, `${view.length} places`)
    + (view.length > shown.length ? tt(` — đang hiện ${shown.length}`, ` — showing ${shown.length}`) : '');
  const more = document.getElementById('browseMore');
  more.hidden = view.length <= shown.length; more.textContent = tt('Xem thêm', 'Show more');
}
function openBrowse()  { document.getElementById('browseScreen').style.display = 'block'; document.body.style.overflow = 'hidden'; applyDataLang(); renderBrowse(); }
function closeBrowse() { document.getElementById('browseScreen').style.display = 'none'; document.body.style.overflow = ''; }
function browseMore()  { _browse.limit += BROWSE_PAGE; renderBrowse(true); }
function browseMap(i)  { const x = _browse.view[i]; if (x) openMap([x.p]); }
function browseAsk(i) {
  const x = _browse.view[i]; if (!x) return;
  const name = lang === 'vi' ? x.p.name : (x.p.nameEn || x.p.name);
  closeBrowse();
  sendMessage(tt(`Cho mình biết thêm về ${name}: điểm nổi bật, giá, nên đến lúc nào, và đi từ trung tâm TP Ninh Bình mất bao lâu?`,
                `Tell me more about ${name}: highlights, prices, best time to go, and how long it takes from Ninh Binh city center?`), name);
}
(function initBrowse() {
  const bind = (id, attr, key, conv) => {
    const box = document.getElementById(id); if (!box) return;
    box.addEventListener('click', e => {
      const b = e.target.closest('.bchip'); if (!b) return;
      box.querySelectorAll('.bchip').forEach(c => c.classList.toggle('active', c === b));
      _browse[key] = conv(b.dataset[attr]); renderBrowse();
    });
  };
  bind('browseCats', 'cat', 'cat', v => v); bind('browsePrices', 'price', 'price', Number);
  const s = document.getElementById('browseSearch'); let t;
  if (s) s.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { _browse.q = s.value; renderBrowse(); }, 120); });
})();

// ═════════════════════════════════════════════════════════
//  CHIA SẺ / IN LỊCH TRÌNH
// ═════════════════════════════════════════════════════════
function addExtraActions(actions, text) {          // được addMsgActions (app.js) gọi cho tin nhắn lịch trình
  const mk = (label, fn) => { const b = document.createElement('button'); b.className = 'map-btn'; b.textContent = label; b.onclick = fn; return b; };
  actions.appendChild(mk(tt('🔗 Chia sẻ', '🔗 Share'), () => shareText(text)));
  actions.appendChild(mk(tt('🖨️ In / PDF', '🖨️ Print / PDF'), () => printMsg(text)));
}
async function shareText(text) {
  const url = location.origin + location.pathname;
  const msg = text + '\n\n— Ninh Bình AI: ' + url;
  if (navigator.share) {
    try { await navigator.share({ title: tt('Lịch trình Ninh Bình', 'Ninh Binh itinerary'), text: msg }); return; }
    catch (e) { if (e && e.name === 'AbortError') return; }
  }
  toast(await copyText(msg) ? tt('Đã sao chép lịch trình', 'Itinerary copied') : tt('Không sao chép được', 'Could not copy'));
}
function printMsg(text) {
  const area = document.getElementById('printArea'); if (!area) return;
  area.innerHTML = `<h2>Ninh Bình AI — ${tt('Lịch trình', 'Itinerary')}</h2>${md(text)}<p class="print-foot">${escHtml(location.origin + location.pathname)}</p>`;
  document.body.classList.add('printing');
  const done = () => document.body.classList.remove('printing');
  window.addEventListener('afterprint', done, { once: true });
  window.print();
  setTimeout(done, 1500);                          // dự phòng nếu trình duyệt không bắn afterprint
}

// ═════════════════════════════════════════════════════════
//  LIÊN KẾT CHIA SẺ COMBO VÒNG QUAY  (#c=...)
// ═════════════════════════════════════════════════════════
const COMBO_KEYS = ['A', 'F', 'S', 'C', 'H'];
function comboHash() {
  const res = (_multiDayResults.length ? _multiDayResults : [{ ..._spinResults }]);
  const rows = res.map(d => COMBO_KEYS.map(k => (d[k] ? d[k].name : '')));
  return '#c=' + encodeURIComponent(JSON.stringify({ d: _selectedDays, r: rows }));
}
async function shareCombo() {
  const first = _multiDayResults[0] || _spinResults;
  if (!COMBO_KEYS.some(k => first && first[k])) { toast(tt('Hãy quay trước đã nhé 🎲', 'Spin first 🎲')); return; }
  const url = location.origin + location.pathname + comboHash();
  if (navigator.share) {
    try { await navigator.share({ title: tt('Combo Ninh Bình ngẫu nhiên', 'Random Ninh Binh combo'), url }); return; }
    catch (e) { if (e && e.name === 'AbortError') return; }
  }
  toast(await copyText(url) ? tt('Đã sao chép liên kết combo', 'Combo link copied') : tt('Không sao chép được', 'Could not copy'));
}
function restoreComboFromHash() {
  const m = location.hash.match(/^#c=(.+)$/); if (!m) return false;
  try {
    const o = JSON.parse(decodeURIComponent(m[1]));
    if (!o || !Array.isArray(o.r)) return false;
    const results = o.r.slice(0, 3).map(row => {
      const d = {};
      if (Array.isArray(row)) COMBO_KEYS.forEach((k, i) => { const p = typeof row[i] === 'string' && PLACES.find(q => q.name === row[i]); if (p) d[k] = p; });
      return d;
    }).filter(d => Object.keys(d).length);
    if (!results.length) return false;
    applyComboState(results, Math.min(3, Math.max(1, Number(o.d) || results.length)));
    return true;
  } catch (e) { return false; }
}

// ── Khởi động ────────────────────────────────────────────
applyDataLang();
if (restoreComboFromHash()) openSpinner();
