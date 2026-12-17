/* ---------- stage.js — ตัวดูหน้า · พรีวิวในเครื่องมือ · โหมดเลือก ----------
   แนวคิด: เปิดดูหน้าก่อน แล้วสั่งงานกับสิ่งที่เห็น
   - แตะหน้าในตะแกรง = เปิดตัวดูเต็มจอ (ไม่ใช่เลือก) · เลือกหลายหน้าต้องกด "เลือก" ก่อน
   - ปกปิดข้อมูล / ส่งออก มีพรีวิวหน้าใหญ่อยู่บนสุด (แตะภาพย่อเพื่อเปลี่ยนหน้าที่ดู)       */

App.selMode = false;     // โหมดเลือกหลายหน้าในแท็บเอกสาร
App.focus = null;        // id หน้าที่พรีวิวอยู่ (ในเครื่องมือ)
App.vw = null;           // id หน้าที่ตัวดูเปิดอยู่
App.retTo = null;        // ปุ่มย้อนกลับของเครื่องมือกลับไปที่นี่แทนหน้าแรก (ตั้งตอนมาจากตัวดู/แถบล่าง)

const SCOPE_SEG_OF = {};
Object.values(TOOLS).forEach(t => { SCOPE_SEG_OF[t.view] = t.seg; });   // จากตารางเครื่องมือ (core.js)

/* วาดหน้าหนึ่งลงแคนวาสแบบคม (× DPR) ภายในกรอบ maxW × maxH · คืน false ถ้าถูกแทนที่ด้วยงานใหม่ก่อนเสร็จ */
async function drawPageInto(cv, p, maxW, maxH, token, tokenKey){
  const full = await renderPageCanvas(p, 1500);
  for (const o of p.overlays) await hydrateOverlay(o);
  paintOverlays(full.getContext('2d'), p, full.width, full.height);
  if (token !== undefined && token !== tokenKey()) return false;
  const s = Math.min(maxW / full.width, maxH / full.height, 1);
  const W = Math.max(1, Math.round(full.width * s)), H = Math.max(1, Math.round(full.height * s));
  const ctx = fitCanvas(cv, W, H);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(full, 0, 0, W, H);
  return true;
}

/* ---------- พรีวิวในเครื่องมือ (ปกปิด / ส่งออก) ---------- */
let _pvTok = 0;
function pvwScope(v){ return segScope(SCOPE_SEG_OF[v]); }
function pvwTarget(v){
  const list = scopePages(pvwScope(v));
  if (!list.length) return null;
  return list.find(p => p.id === App.focus) || list[0];
}
function mountPreview(v){
  const view = $('view-' + v), sc = view && view.querySelector('.scroll');
  if (!sc || sc.querySelector('.pvw')) return;
  const d = document.createElement('div');
  d.className = 'pvw';
  d.innerHTML = '<canvas aria-label="พรีวิวหน้าที่จะทำงานด้วย"></canvas><div class="pvw-cap"></div>';
  sc.insertBefore(d, sc.firstChild);
}
async function renderPagePreview(v){
  v = v || App.view;
  if (!SCOPE_SEG_OF[v] || v === 'wm' || v === 'sign') return;
  const box = document.querySelector('#view-' + v + ' .pvw');
  if (!box) return;
  const p = pvwTarget(v), cap = box.querySelector('.pvw-cap'), cv = box.querySelector('canvas');
  box.hidden = !p;
  if (!p) return;
  cap.textContent = 'หน้า ' + (App.pages.indexOf(p) + 1) + ' จาก ' + App.pages.length;
  const tok = ++_pvTok;
  try {
    const maxW = Math.min(window.innerWidth - 40, 420);
    await drawPageInto(cv, p, maxW, Math.round(window.innerHeight * 0.34), tok, () => _pvTok);
  } catch(e){ console.error('preview', e); }
}

/* ---------- ตัวดูหน้า ---------- */
let _vwTok = 0;
function openViewer(id){
  if (!App.pages.some(p => p.id === id)) return;
  App.vw = id;
  showView('viewer');
  setTimeout(renderViewer, 0);       // รอให้ view แสดงก่อน จะได้วัดขนาดกรอบได้
}
async function renderViewer(){
  const i = App.pages.findIndex(p => p.id === App.vw);
  if (i < 0){ showView('pages'); return; }
  const p = App.pages[i], st = $('vwStage'), cv = $('vwCv');
  $('vwTitle').textContent = 'หน้า ' + (i + 1) + ' / ' + App.pages.length;
  $('vwPrev').disabled = i === 0;
  $('vwNext').disabled = i === App.pages.length - 1;
  renderStrip(i);
  $('vwBar').querySelector('[data-vw="edit"]').disabled = p.kind !== 'img';
  const tok = ++_vwTok;
  try {
    await drawPageInto(cv, p, st.clientWidth - 24, st.clientHeight - 24, tok, () => _vwTok);
  } catch(e){ console.error('viewer', e); toast('เปิดหน้านี้ไม่สำเร็จ', 3000); }
}
/* แถบภาพย่อใต้ตัวดู — กระโดดไปหน้าไหนก็ได้ · สร้างใหม่เมื่อจำนวนหน้าเปลี่ยน ไม่งั้นแค่ย้ายตัวเลือก */
function renderStrip(cur){
  const box = $('vwStrip');
  const sig = App.pages.map(p => p.id + (p.thumb ? p.thumb.length : 0)).join();
  if (box._sig !== sig){
    box._sig = sig;
    box.innerHTML = App.pages.map((p, i) =>
      '<button class="vs" role="tab" data-i="' + i + '" aria-label="หน้า ' + (i + 1) + '"><img alt="" src="' + (p.thumb || '') + '"></button>').join('');
  }
  box.querySelectorAll('.vs').forEach((b, i) => {
    b.classList.toggle('on', i === cur);
    b.setAttribute('aria-selected', i === cur ? 'true' : 'false');
  });
  const on = box.querySelector('.vs.on');
  if (on) box.scrollLeft = on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2;
}
function vwStep(d){
  const i = App.pages.findIndex(p => p.id === App.vw), j = i + d;
  if (i < 0 || j < 0 || j >= App.pages.length) return;
  App.vw = App.pages[j].id;
  renderViewer();
}
/* ให้คำสั่งเดิมที่ทำกับ "หน้าที่เลือก" ทำกับหน้าที่กำลังดูแทน แล้วคืนการเลือกเดิม */
async function withOnly(id, fn){
  const prev = App.sel;
  App.sel = new Set([id]);
  try { await fn(); } finally {
    // คืนการเลือกเดิม (ตัดหน้าที่เพิ่งถูกลบออก)
    if (App.sel.size === 0 || App.sel.has(id)) App.sel = new Set([...prev].filter(x => App.pages.some(p => p.id === x)));
  }
}
function goTool(v, ids){
  App.sel = new Set(ids);
  App.focus = ids[0] || null;
  App.retTo = App.view;                 // ย้อนกลับจากเครื่องมือ = กลับมาที่เดิม (ตัวดู/เอกสาร) ไม่ใช่หน้าแรก
  selectSeg(SCOPE_SEG_OF[v], 'sel');
  showView(v);
}

function wireStage(){
  ['redactPick', 'export'].forEach(mountPreview);
  wireNeedFilesMore();
  renderToolChips();
  mountScopeRows();
  updateScopeUI();

  /* โหมดเลือก */
  const openAdd = () => {
    $('nfTitle').textContent = 'เพิ่มหน้าเอกสาร';
    $('nfWhat').textContent = 'เลือกไฟล์ที่จะเพิ่มเข้ามา';
    const nf = $('needFiles');
    ['pdf', 'hist', 'lib'].forEach(k => { nf.querySelector('[data-nf="' + k + '"]').style.display = ''; });
    nf.classList.add('on');
  };
  $('btnAdd').onclick = openAdd;
  $('btnAddEmpty').onclick = openAdd;
  $('btnSelMode').onclick = () => setSelMode(!App.selMode);
  $('btnDockExport').onclick = () => {
    if (!App.pages.length) return;
    App.sel = new Set();
    App.retTo = 'pages';
    selectSeg('exScopeSeg', 'all');
    showView('export');
  };

  /* ตัวดู */
  $('vwStrip').addEventListener('click', e => {
    const b = e.target.closest('.vs');
    if (!b) return;
    App.vw = App.pages[+b.dataset.i].id;
    renderViewer();
  });
  $('vwPrev').onclick = () => vwStep(-1);
  $('vwNext').onclick = () => vwStep(1);
  let sx = null;
  const stg = $('vwStage');
  stg.addEventListener('pointerdown', e => { sx = e.clientX; });
  stg.addEventListener('pointerup', e => {
    if (sx === null) return;
    const dx = e.clientX - sx; sx = null;
    if (Math.abs(dx) > 50) vwStep(dx < 0 ? 1 : -1);     // ปัดซ้าย = หน้าถัดไป
  });
  stg.addEventListener('pointercancel', () => { sx = null; });
  window.addEventListener('resize', () => { if (App.view === 'viewer') renderViewer(); });

  $('view-viewer').addEventListener('click', async e => {
    const b = e.target.closest('[data-vw]');
    if (!b || b.disabled) return;
    const id = App.vw, k = b.dataset.vw;
    if (!App.pages.some(p => p.id === id)) return;
    if (k === 'edit'){ App.retTo = null; openScan(id); App.scanBack = id; }   // แต่งเสร็จ/ย้อน กลับมาตัวดูหน้าเดิม
    else if (k === 'rot'){ await withOnly(id, rotateSelected); renderViewer(); }
    else if (k === 'del'){
      const i = App.pages.findIndex(p => p.id === id);
      await withOnly(id, deleteSelected);
      if (App.pages.some(p => p.id === id)) return;          // ผู้ใช้กดยกเลิก
      if (!App.pages.length){ showView('pages'); return; }
      App.vw = App.pages[Math.min(i, App.pages.length - 1)].id;
      renderViewer();
    }
    else goTool(k, [id]);
  });
}

function setSelMode(on){
  App.selMode = !!on;
  App.sel.clear();
  renderGrid();
}

/* ---------- UI ที่สร้างจากตารางเครื่องมือ (TOOLS ใน core.js) ---------- */
const icoHtml = n => '<svg class="ic" viewBox="0 0 24 24"><use href="#i-' + n + '"/></svg>';
function renderToolChips(){
  // แถบล่างของเอกสาร + ตัวดู: ปุ่ม "ส่งต่อไปเครื่องมือ" (สไตล์ .go แยกจากปุ่มแก้ไขหน้า)
  $('dockGo').innerHTML = Object.values(TOOLS).map(t =>
    '<button class="chip-btn go" data-selgo="' + t.view + '">' + icoHtml(t.icon) + ' ' + t.label + '</button>').join('');
  $('vwGo').innerHTML = Object.values(TOOLS).map(t =>
    '<button class="chip-btn go" data-vw="' + t.view + '">' + icoHtml(t.icon) + '<span>' + t.label + '</span></button>').join('');
  // ไทล์หน้าแรก + หัวหน้าเครื่องมือ อ่านชื่อจากตารางเดียวกัน
  Object.entries(TOOLS).forEach(([key, t]) => {
    const tile = document.querySelector('.tool-tile[data-tool="' + key + '"] .t');
    if (tile) tile.textContent = t.label;
    const h = document.querySelector('#view-' + t.view + ' .flow-head h2');
    if (h) h.textContent = t.label;
  });
}

/* ---------- ขอบเขตงาน: บรรทัดสรุป + ปุ่ม "เปลี่ยน" (แทนกล่องเลือกหน้าที่กินที่ใต้จอ) ----------
   ย้าย "หัวข้อ + กล่อง" เดิมเข้า panel ที่พับไว้ (ย้าย DOM เดิม ไม่สร้างใหม่ — listener/ID เดิมใช้ต่อได้)
   ปุ่มหลักบอกจำนวนหน้าที่จะถูกทำ เช่น "ใส่ลายน้ำ · 4 หน้า" */
function mountScopeRows(){
  Object.values(TOOLS).forEach(t => {
    const view = $('view-' + t.view), seg = $(t.seg), sc = view && view.querySelector('.scroll');
    if (!sc || !seg || sc.querySelector('.scope-row')) return;
    const box = seg.closest('.box'), head = box && box.previousElementSibling;
    const row = document.createElement('div');
    row.className = 'scope-row';
    row.dataset.tool = t.view;
    row.innerHTML = '<span class="scope-t" role="status"></span>' +
      '<button class="chip-btn quiet" aria-expanded="false">เปลี่ยน</button>';
    const panel = document.createElement('div');
    panel.className = 'scope-panel'; panel.hidden = true;
    if (head && head.classList.contains('sec')) panel.appendChild(head);
    panel.appendChild(box);
    const anchor = sc.querySelector('.pvw, .stage');
    if (anchor) anchor.after(row); else sc.insertBefore(row, sc.firstChild);
    row.after(panel);
    row.querySelector('button').onclick = () => setScopePanel(row, panel.hidden);
  });
}
function setScopePanel(row, open){
  const panel = row.nextElementSibling;
  panel.hidden = !open;
  const b = row.querySelector('button');
  b.setAttribute('aria-expanded', open ? 'true' : 'false');
  b.textContent = open ? 'ปิด' : 'เปลี่ยน';
}
function scopeAutoOpen(v){          // เปิดเครื่องมือโดยยังไม่ได้เลือกหน้า (ขอบเขต = เฉพาะที่เลือก) → กางตัวเลือกให้เลือกเลย
  const row = document.querySelector('.scope-row[data-tool="' + v + '"]');
  if (!row) return;
  const t = TOOL_BY_VIEW[v];
  setScopePanel(row, segScope(t.seg) === 'sel' && !App.sel.size && App.pages.length > 0);
}
function updateScopeUI(){
  Object.values(TOOLS).forEach(t => {
    const row = document.querySelector('.scope-row[data-tool="' + t.view + '"]');
    if (!row) return;
    const scope = segScope(t.seg), n = scopePages(scope).length, total = App.pages.length;
    const txt = !total ? 'ยังไม่มีหน้า'
      : scope === 'all' ? (total === 1 ? 'ใช้กับหน้านี้' : 'ใช้กับทุกหน้า · ' + total + ' หน้า')
      : n ? 'ใช้กับ ' + n + ' หน้าที่เลือก' : 'ยังไม่ได้เลือกหน้า';
    const el = row.querySelector('.scope-t');
    el.textContent = txt;
    el.classList.toggle('warn', total > 0 && n === 0);
    const b = $(t.btn);
    if (b) b.textContent = t.verb() + (n ? ' · ' + n + ' หน้า' : '');
  });
  // ตัวอย่างเลขหน้าในหน้าส่งออก ใช้จำนวนจริง (เดิมตายตัว "จาก 9")
  const n = scopePages(segScope('exScopeSeg')).length || App.pages.length || 1;
  document.querySelectorAll('#exNoFmt button').forEach(b => {
    b.textContent = b.dataset.fmt === 'full' ? 'หน้า 1 จาก ' + n : '1 / ' + n;
  });
}

/* เปิดเครื่องมือจากไทล์หน้าแรก = เริ่มใหม่: ไม่เอาการเลือก/ขอบเขตที่ค้างจากครั้งก่อนมาใช้
   (เดิมใช้ลายน้ำจากตัวดูแล้ว กลับมากดจากหน้าแรก ยังโชว์ "ใช้กับ 1 หน้าที่เลือก" หน้าเดิม)
   ขอบเขตตั้งต้นเหมือนค่าเริ่มต้นเดิมของแต่ละเครื่องมือ (TOOLS.scope0) */
function openToolFromHome(key){
  const t = TOOLS[key];
  App.sel = new Set(); App.focus = null; App.retTo = null;
  selectSeg(t.seg, t.scope0);
  showView(t.view);
}
/* แผ่นเลือกไฟล์: "แหล่งอื่น…" กางแล้วพับกลับทุกครั้งที่แผ่นปิด */
function wireNeedFilesMore(){
  const nf = $('needFiles'), btn = $('nfMoreBtn');
  btn.onclick = () => { nf.classList.add('more'); btn.setAttribute('aria-expanded', 'true'); };
  new MutationObserver(() => {
    if (!nf.classList.contains('on') && nf.classList.contains('more')){ nf.classList.remove('more'); btn.setAttribute('aria-expanded', 'false'); }   // เช็ก more ก่อน ไม่งั้น remove วนเรียก observer ไม่จบ
  }).observe(nf, { attributes: true, attributeFilter: ['class'] });
}
