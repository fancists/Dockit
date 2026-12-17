'use strict';
/* ============================================================
   DocKit — core state, import, page grid
   Page model
     {id, kind:'img'|'pdf', name, rotate:0|90|180|270, overlays:[],
      img:{blob,w,h,enh:{mode,bright,contrast},crop:null|[[x,y]x4]},
      pdf:{srcId,idx,w,h},
      thumb:dataURL}
   Overlay model (normalized to the page's VISIBLE box, y down, 0..1)
     {kind:'sig'|'wm', type:'img'|'text', x,y,w,h, rot, opacity,
      color, text, dataUrl, layout}
   ============================================================ */

const App = {
  pages: [],
  srcs: {},          // srcId -> {bytes:Uint8Array, doc:pdfjsDoc}
  sel: new Set(),
  sig: null,         // {dataUrl, ratio}
  seq: 0,
  scanId: null,      // page id being edited in scan view
  placeIdx: 0,       // index of page shown in placement view
  view: 'pages'
};

const MAXDIM = 3200;   // downscale imported photos (memory guard on phones)
const THUMB = 420;     // ภาพย่อในตะแกรง — ต้องพอกับการ์ดกว้าง ~110–150px × DPR 2–3 ไม่งั้นเบลอ

/* ---------- tiny helpers ---------- */
function $(id){ return document.getElementById(id); }
function uid(){ return 'p' + (++App.seq); }

let _toastT = null;
function toast(msg, ms){
  const t = $('toast');
  t.textContent = msg; t.classList.add('on');
  clearTimeout(_toastT);
  _toastT = setTimeout(() => t.classList.remove('on'), ms || 2200);
}
function busy(on, txt){
  $('busyTxt').textContent = txt || 'กำลังทำงาน…';
  $('busy').classList.toggle('on', !!on);
}
// yield to the UI thread. setTimeout only: requestAnimationFrame never fires in a
// hidden/backgrounded tab, which would freeze import/export mid-run.
const nextFrame = () => new Promise(r => setTimeout(r, 0));

/* หน้าที่เป็น "flow" ซ่อนแท็บล่างและมีปุ่มย้อนกลับของตัวเอง (ตาม design draft) */
const FLOW_VIEWS = new Set(['scan', 'wm', 'sign', 'place', 'photo', 'idcard', 'idcrop',
                            'redactPick', 'redact', 'export', 'done', 'viewer']);   // คลัง/ประวัติ อยู่บน tab bar ไม่ใช่ flow

/* เครื่องมือที่ทำงานกับหน้าเอกสาร — เปิดตอนยังไม่มีไฟล์ = ตายอยู่ตรงนั้น
   จึงคั่นด้วยขั้น "เลือกไฟล์" ให้นำเข้าได้จากในเครื่องมือเลย */
const NEEDS_PAGES = {
  wm:         'เลือกไฟล์ที่จะใส่ลายน้ำก่อน',
  sign:       'เลือกไฟล์ที่จะเซ็นก่อน',
  redactPick: 'เลือกไฟล์ที่จะปกปิดข้อมูลก่อน',
  export:     'เลือกไฟล์ที่จะส่งออกก่อน'
};
function needFiles(v){
  const why = NEEDS_PAGES[v];
  const show = !!why && App.pages.length === 0;
  if (show){ $('nfTitle').textContent = 'ยังไม่มีเอกสารให้ทำงานด้วย'; $('nfWhat').textContent = why; }
  $('needFiles').classList.toggle('on', show);
  return show;
}

function showView(v){
  App.view = v;
  document.querySelectorAll('.view').forEach(s => s.classList.remove('active'));
  const el = $('view-' + v);
  if (el) el.classList.add('active');
  document.body.classList.toggle('flow', FLOW_VIEWS.has(v));
  const tabV = (v === 'libFolder' || v === 'history') ? 'library' : v;      // เปิดโฟลเดอร์ในคลัง = ยังอยู่ tab คลัง
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.v === tabV));
  if (v === 'sign' && typeof Sig !== 'undefined' && Sig.fit) Sig.fit();
  if (v === 'wm' && typeof wmDraw === 'function') wmDraw();
  if (v === 'history' && typeof renderHistory === 'function') renderHistory();
  if (v === 'library' && typeof renderLib === 'function') renderLib();
  // ออกจากคลังกลับหน้าแรก = เลิกโหมดเลือกไฟล์ ไม่ให้ค้างไปโหมดถัดไป
  if (v === 'home' && typeof exitLibPick === 'function') exitLibPick();
  if (v === 'home') renderHome();
  renderPickers();
  if (typeof scopeAutoOpen === 'function' && TOOL_BY_VIEW[v]) scopeAutoOpen(v);
  needFiles(v);
}

function updateHeader(){
  const n = App.pages.length, s = App.sel.size;
  $('tbSub').textContent = n === 0 ? 'ยังไม่มีหน้า'
    : (s ? n + ' หน้า · เลือก ' + s : n + ' หน้า');
  const files = new Set(App.pages.map(p => p.kind === 'pdf' ? p.pdf.srcId : p.id)).size;
  $('homeSub').textContent = n === 0 ? 'ยังไม่มีเอกสาร · ไฟล์อยู่ในเครื่องคุณเท่านั้น'
    : n + ' หน้า · ' + files + ' ไฟล์';
  $('resumeSub').textContent = n + ' หน้า · ' + files + ' ไฟล์ — แตะเพื่อเปิดดูและทำต่อ';
  $('homeRecent').hidden = n === 0;
  const tc = $('tabCount');
  tc.hidden = n === 0; tc.textContent = n > 99 ? '99+' : n;
  tc.parentElement.parentElement.setAttribute('aria-label', 'เอกสาร' + (n ? ' ' + n + ' หน้า' : ''));
  // แถบล่าง: ปกติ = ปุ่มส่งออก · โหมดเลือก = คำสั่งของหน้าที่เลือก (ดู stage.js)
  const sm = App.selMode;
  $('selDock').hidden = !n;
  $('dockMain').hidden = sm;
  $('dockSel').hidden = !sm;
  $('btnDockExport').textContent = 'ส่งออก PDF · ' + n + ' หน้า';
  $('btnSelMode').textContent = sm ? 'เสร็จ' : 'เลือก';
  $('btnSelMode').setAttribute('aria-pressed', sm ? 'true' : 'false');
  $('btnSelMode').hidden = !n;
  $('btnSelAll').hidden = !sm; $('btnSelNone').hidden = !sm;
  $('pgBar').classList.toggle('selmode', sm);
  $('selTools').style.display = s ? '' : 'none';      // เลือกแล้ว = แถวคำสั่ง · ยังไม่เลือก = แค่ข้อความบอกให้แตะ (จำนวนที่เลือกอยู่ที่หัวหน้า)
  $('selLabel').style.display = s ? 'none' : '';
  $('selLabel').textContent = 'แตะหน้าที่ต้องการเลือก';
  $('pgBar').hidden = !n;
  const one = s === 1 ? App.pages.find(p => App.sel.has(p.id)) : null;
  $('btnEdit').disabled = !(one && one.kind === 'img');
}

/* หน้าแรก: รายการหน้าล่าสุด (แถวแบบ design draft) */
function renderHome(){
  const box = $('recentList');
  const recent = App.pages.slice(-2).reverse();
  box.innerHTML = recent.map(p => {
    const i = App.pages.indexOf(p) + 1;
    return '<div class="row" data-id="' + p.id + '">' +
      '<div class="badge" style="background:var(--' +
        (p.kind === 'pdf' ? 't-blue' : 't-cyan') + ')">' +
        (p.thumb ? '<img src="' + p.thumb + '" alt="">' : (p.kind === 'pdf' ? 'PDF' : 'IMG')) + '</div>' +
      '<div class="meta"><div class="nm">' + escHtml(p.name) + '</div>' +
      '<div class="sz">หน้า ' + i + ' · ' + (p.kind === 'pdf' ? 'PDF' : 'รูป') + '</div></div></div>';
  }).join('');
  updateHeader();
}
/* ---------- ตารางเครื่องมือ — ชื่อ/ไอคอน/หน้าจอ/ปุ่มหลัก "ที่เดียว" ----------
   ทุกที่ที่โชว์เครื่องมือ (ไทล์หน้าแรก, แถบล่างของเอกสาร, ตัวดู, แผ่น "ทำอะไรต่อดี", หัวหน้า, ปุ่มหลัก)
   อ่านจากที่นี่ ชื่อจึงตรงกันโดยโครงสร้าง — เพิ่ม/เปลี่ยนชื่อเครื่องมือ แก้ที่นี่ที่เดียว
   key = ค่า data-tool บนหน้าแรก · view = id ของหน้าจอ (view-xxx) · seg = ปุ่มสลับ "ทุกหน้า/เฉพาะที่เลือก"
   verb = ข้อความปุ่มหลัก (ฟังก์ชัน เพราะลายน้ำเปลี่ยนตามโหมด) */
const TOOLS = {
  wm:     { scope0: 'all', label: 'ลายน้ำ',      icon: 'drop',   view: 'wm',         seg: 'wmScopeSeg',  btn: 'btnWmApply',  verb: () => (typeof WM !== 'undefined' && WM.kind === 'stamp') ? 'ใส่ตราคร่อมสำเนา' : 'ใส่ลายน้ำ' },
  sign:   { scope0: 'sel', label: 'ลายเซ็น',     icon: 'pen',    view: 'sign',       seg: 'sigScopeSeg', btn: 'btnSigPlace', verb: () => 'วางลายเซ็น' },
  redact: { scope0: 'sel', label: 'ปกปิดข้อมูล', icon: 'eyeoff', view: 'redactPick', seg: 'rdScopeSeg',  btn: 'btnRdStart',  verb: () => 'เริ่มปกปิด' },
  export: { scope0: 'all', label: 'ส่งออก PDF',  icon: 'down',   view: 'export',     seg: 'exScopeSeg',  btn: 'btnExport',   verb: () => 'สร้าง PDF' }
};
const TOOL_BY_VIEW = {};
Object.values(TOOLS).forEach(t => { TOOL_BY_VIEW[t.view] = t; });

/* ---------- "ทำอะไรต่อดี?" — โผล่หลังใส่ลายน้ำ/ลายเซ็น/ปกปิดข้อมูลเสร็จ
   กันงงว่าจะไปเครื่องมือถัดไปยังไง (ต้องกลับหน้าแรกเองทุกรอบ) ---------- */
const NEXT_STEP_TOOLS = Object.values(TOOLS).map(t => ({ v: t.view, label: t.label }));
function offerNextStep(title, sub, excludeView, extraBtnHtml){
  $('nsTitle').textContent = title;
  $('nsSub').textContent = sub;
  $('nsBtns').innerHTML = (extraBtnHtml || '') + NEXT_STEP_TOOLS
    .filter(t => t.v !== excludeView)
    .map((t, i) => '<button class="btn ' + (i === 0 && !extraBtnHtml ? 'primary' : 'ghost') + '" data-ns="' + t.v + '">' + t.label + '</button>').join('')
    + '<button class="btn ghost" data-ns="stay">อยู่ตรงนี้ต่อ</button>';
  $('nextStep').classList.add('on');
}

/* ยืนยันในแอป (แทน confirm() ของเบราว์เซอร์): ปุ่มยืนยันบอกการกระทำจริง เช่น "ลบ 3 หน้า"
   คืนค่า Promise<boolean> · แตะฉากหลัง/กด Esc = ยกเลิก · งานลบโฟกัสที่ปุ่มยกเลิกก่อน กันกดพลาด */
function askConfirm(opt){
  return new Promise(res => {
    const sheet = $('confirmSheet'), ok = $('cfOk'), no = $('cfCancel');
    $('cfTitle').textContent = opt.title;
    $('cfBody').textContent = opt.body || '';
    $('cfBody').style.display = opt.body ? '' : 'none';
    ok.textContent = opt.ok || 'ตกลง';
    ok.className = 'btn ' + (opt.danger ? 'destructive' : 'primary');
    no.textContent = opt.cancel || 'ยกเลิก';
    no.dataset.autofocus = opt.danger ? '1' : '';
    ok.dataset.autofocus = opt.danger ? '' : '1';
    const done = v => {
      sheet.classList.remove('on');
      ok.onclick = no.onclick = sheet.onclick = null;
      res(v);
    };
    ok.onclick = () => done(true);
    no.onclick = () => done(false);
    sheet.onclick = e => { if (e.target === sheet) done(false); };
    sheet.classList.add('on');
  });
}

function escHtml(s){
  return String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
}

/* ---------- geometry: convex hull + minimum-area bounding rectangle ----------
   ใช้หามุมสี่เหลี่ยม (บัตร/เอกสาร) จากกลุ่มพิกเซล — แม่นกว่าวิธีหาจุดสุดขั้วตาม
   แนวทแยงเดิม (เอาพิกเซลเดียวที่ x+y / x-y มากสุด) ซึ่งโดนจุดรบกวนเบี่ยงง่าย
   โดยเฉพาะตอนถ่ายเอียง ขอบเงา/แสงสะท้อนทำให้พิกเซลปลายทางกระโดดออกนอกตัวบัตรจริง */
function convexHull(points){
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const n = pts.length;
  if (n < 3) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts){
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = n - 1; i >= 0; i--){
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop(); upper.pop();
  return lower.concat(upper);
}

/* rotating calipers: สี่เหลี่ยมพื้นที่น้อยสุดที่ครอบฮัลทั้งหมด รองรับทุกมุมเอียง */
function minAreaRect(hull){
  if (hull.length < 3) return null;
  let best = null;
  for (let i = 0; i < hull.length; i++){
    const p1 = hull[i], p2 = hull[(i + 1) % hull.length];
    const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) || 1;
    const ux = (p2[0] - p1[0]) / len, uy = (p2[1] - p1[1]) / len;
    const vx = -uy, vy = ux;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const [x, y] of hull){
      const u = x * ux + y * uy, v = x * vx + y * vy;
      if (u < minU) minU = u; if (u > maxU) maxU = u;
      if (v < minV) minV = v; if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (!best || area < best.area){
      best = { area, corners: [
        [minU * ux + minV * vx, minU * uy + minV * vy],
        [maxU * ux + minV * vx, maxU * uy + minV * vy],
        [maxU * ux + maxV * vx, maxU * uy + maxV * vy],
        [minU * ux + maxV * vx, minU * uy + maxV * vy]
      ] };
    }
  }
  return best.corners;
}

/* จัดลำดับมุมสี่เหลี่ยมให้เป็น TL,TR,BR,BL เสมอ ไม่ว่า minAreaRect จะคืนมาเริ่มจากมุมไหน/วนทางไหน */
function orderQuadTLFirst(corners){
  let si = 0, best = Infinity;
  corners.forEach(([x, y], i) => { const s = x + y; if (s < best){ best = s; si = i; } });
  const n = corners.length;
  const fwd = [0, 1, 2, 3].map(k => corners[(si + k) % n]);
  const bwd = [0, 1, 2, 3].map(k => corners[(si - k + n) % n]);
  // มุมถัดจาก TL ควรเป็น TR (x-y มากสุด) — เทียบสองทิศแล้วเลือกทางที่ใช่
  return (fwd[1][0] - fwd[1][1]) >= (bwd[1][0] - bwd[1][1]) ? fwd : bwd;
}

/* ตั้งแคนวาสพรีวิวให้คมตามความละเอียดจอจริง — ถ้าตั้ง width เท่า CSS px เฉยๆ
   บนจอ 2x/3x จะเบลอ ตัวอักษรไทยเสียสระ/วรรณยุกต์จนดูเหมือนตัวหนังสือไม่ครบ
   คืน ctx ที่ scale ไว้แล้ว ผู้เรียกจึงวาดด้วยหน่วย logical (W,H) ได้เหมือนเดิม */
function fitCanvas(cv, W, H){
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  cv.style.width = W + 'px';
  cv.style.height = H + 'px';
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

/* ---------- canvas utils ---------- */
function mkCanvas(w, h){
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}
function canvasToBlob(cv, type, q){
  return new Promise(res => cv.toBlob(res, type || 'image/jpeg', q === undefined ? 0.9 : q));
}
function blobToBitmap(blob){
  if (window.createImageBitmap) return createImageBitmap(blob);
  return new Promise((res, rej) => {
    const im = new Image(), u = URL.createObjectURL(blob);
    im.onload = () => { URL.revokeObjectURL(u); res(im); };
    im.onerror = rej; im.src = u;
  });
}
function thumbOf(cv){
  const s = THUMB / Math.max(cv.width, cv.height);
  const t = mkCanvas(cv.width * Math.min(1, s), cv.height * Math.min(1, s));
  t.getContext('2d').drawImage(cv, 0, 0, t.width, t.height);
  return t.toDataURL('image/jpeg', 0.75);
}

/* ---------- import: images ---------- */
/* quiet = ไม่ต้อง toast เอง (ผู้เรียกจะสรุปให้ทีเดียว — ดู addFiles)
   คืนรายชื่อไฟล์ที่อ่านไม่ได้ · try/catch อยู่ในลูป "ต่อไฟล์" เพราะรูปเสียใบเดียว
   (blob ที่ผ่าน IndexedDB มาแล้วอ่านไบต์ไม่ได้ — ดู CLAUDE.md) ไม่ควรล้มทั้งชุด */
async function addImageFiles(files, quiet){
  if (!files || !files.length) return [];
  busy(true, 'กำลังนำเข้ารูป…');
  const bad = [];
  try{
    for (const f of files){
      if (f.type && !/^image\//.test(f.type)) continue;
      try{
        const bm = await blobToBitmap(f);
        const sc = Math.min(1, MAXDIM / Math.max(bm.width, bm.height));
        const cv = mkCanvas(bm.width * sc, bm.height * sc);
        cv.getContext('2d').drawImage(bm, 0, 0, cv.width, cv.height);
        if (bm.close) bm.close();
        const blob = await canvasToBlob(cv, 'image/jpeg', 0.95);
        const p = {
          id: uid(), kind: 'img', name: f.name || 'รูป', rotate: 0, overlays: [],
          img: { blob, w: cv.width, h: cv.height,
                 enh: { mode: 'orig', bright: 0, contrast: 0 }, crop: null },
          thumb: null
        };
        App.pages.push(p);
        await refreshPageRaster(p);          // apply default enhance + thumb
        await nextFrame();
      } catch(e){ console.error('addImageFiles', f && f.name, e); bad.push((f && f.name) || 'รูป'); }
    }
    renderGrid();
    if (!quiet){
      if (bad.length) toast('นำเข้าไม่ได้: ' + bad.join(', '), 3500);
      else toast('เพิ่มแล้ว ' + files.length + ' รูป');
    }
  } catch(e){ console.error(e); toast('นำเข้ารูปไม่สำเร็จ ลองเลือกรูปใหม่อีกครั้ง', 3500); }
  finally { busy(false); }
  return bad;
}

/* ---------- import: pdf ---------- */
/* try/catch อยู่ในลูป "ต่อไฟล์" ไม่ใช่ครอบทั้งก้อน — เดิมไฟล์เสียไฟล์เดียวทำให้ throw
   หลุดออกจาก for ทั้งลูป ไฟล์ที่เหลือในชุดเดียวกันจึงไม่ถูกเพิ่มไปด้วย */
async function addPdfFiles(files, quiet){
  if (!files || !files.length) return [];
  busy(true, 'กำลังอ่าน PDF…');
  const bad = [];
  try{
    for (const f of files){
      try{
        const bytes = new Uint8Array(await f.arrayBuffer());
        const srcId = 's' + (++App.seq);
        // pdf.js consumes (detaches) the buffer it is given -> hand it a copy
        const doc = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
        App.srcs[srcId] = { bytes, doc };
        for (let i = 1; i <= doc.numPages; i++){
          const pg = await doc.getPage(i);
          const vp = pg.getViewport({ scale: 1 });
          const p = {
            id: uid(), kind: 'pdf', name: (f.name || 'PDF') + ' น.' + i,
            rotate: 0, overlays: [],
            pdf: { srcId, idx: i - 1, w: vp.width, h: vp.height },
            thumb: null
          };
          p.thumb = await renderPdfThumb(pg);
          App.pages.push(p);
          await nextFrame();
        }
      } catch(e){ console.error('addPdfFiles', f && f.name, e); bad.push((f && f.name) || 'ไฟล์'); }
    }
    renderGrid();
    if (!quiet){
      if (bad.length) toast('อ่านไม่ได้: ' + bad.join(', '), 3500);
      else toast('เพิ่ม PDF แล้ว');
    }
  } catch(e){ console.error(e); toast('อ่าน PDF ไม่สำเร็จ ไฟล์อาจเสียหรือมีรหัสผ่าน ลองไฟล์อื่น', 3500); }
  finally { busy(false); }
  return bad;
}

/* ---------- import: ประตูเดียวสำหรับ "เพิ่มไฟล์เข้าหน้าเอกสาร" ----------
   แหล่งไฟล์หลายทาง (ประวัติ, คลังของฉัน, ปุ่ม "ใส่ลายน้ำต่อ") มี PDF กับรูปปนกันได้
   เดิมยิงเข้า addPdfFiles() ตรงๆ รูปจึงพัง — ใช้ตัวนี้เมื่อไม่รู้ชนิดไฟล์ล่วงหน้า
   ดูชนิดจาก mime ก่อน แล้ว fallback ไปนามสกุล (blob ที่ผ่าน IndexedDB มา type อาจว่าง)
   เรียกเป็นช่วงๆ ตามชนิดที่ติดกัน เพื่อคงลำดับที่ผู้ใช้เลือกมา */
const isPdfFile = f => /pdf/i.test((f && f.type) || '') ||
                       /\.pdf$/i.test((f && f.name) || '');
async function addFiles(files){
  const list = (files || []).filter(Boolean);
  if (!list.length) return;
  const before = App.pages.length;
  const bad = [];
  let i = 0;
  while (i < list.length){
    const pdf = isPdfFile(list[i]);
    let j = i;
    while (j < list.length && isPdfFile(list[j]) === pdf) j++;
    const run = list.slice(i, j);
    const b = pdf ? await addPdfFiles(run, true) : await addImageFiles(run, true);
    if (b && b.length) bad.push(...b);
    i = j;
  }
  // สรุปเป็น toast อันเดียว — ถ้าปล่อยให้แต่ละตัวเตือนเอง อันหลังจะทับอันหน้า
  // ผู้ใช้จะไม่เห็นเลยว่าไฟล์ไหนอ่านไม่ได้
  const n = App.pages.length - before;
  const msg = [];
  if (n) msg.push('เพิ่มแล้ว ' + n + ' หน้า');
  if (bad.length) msg.push('อ่านไม่ได้: ' + bad.join(', '));
  if (msg.length) toast(msg.join(' · '), bad.length ? 4000 : 2200);
}

async function renderPdfThumb(pg, px){
  const vp0 = pg.getViewport({ scale: 1 });
  const sc = (px || THUMB) / Math.max(vp0.width, vp0.height);
  const vp = pg.getViewport({ scale: sc });
  const cv = mkCanvas(vp.width, vp.height);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
  await pg.render({ canvasContext: ctx, viewport: vp }).promise;
  return cv.toDataURL('image/jpeg', 0.8);
}

/* render a page (any kind) to a canvas at a target long-edge size, rotation applied */
async function renderPageCanvas(p, px){
  let cv;
  if (p.kind === 'img'){
    cv = await buildImageCanvas(p, px);
  } else {
    const src = App.srcs[p.pdf.srcId];
    const pg = await src.doc.getPage(p.pdf.idx + 1);
    const vp0 = pg.getViewport({ scale: 1 });
    const sc = px ? px / Math.max(vp0.width, vp0.height) : 1.6;
    const vp = pg.getViewport({ scale: sc });
    cv = mkCanvas(vp.width, vp.height);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    await pg.render({ canvasContext: ctx, viewport: vp }).promise;
    if (p.rotate) cv = rotateCanvas(cv, p.rotate);
  }
  return cv;
}

function rotateCanvas(cv, deg){
  deg = ((deg % 360) + 360) % 360;
  if (!deg) return cv;
  const sw = (deg === 90 || deg === 270);
  const out = mkCanvas(sw ? cv.height : cv.width, sw ? cv.width : cv.height);
  const ctx = out.getContext('2d');
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate(deg * Math.PI / 180);
  ctx.drawImage(cv, -cv.width / 2, -cv.height / 2);
  return out;
}

/* visible size of a page in PDF points (after rotation) */
function pageVisibleSize(p){
  if (p.kind === 'pdf'){
    const sw = (p.rotate === 90 || p.rotate === 270);
    return { w: sw ? p.pdf.h : p.pdf.w, h: sw ? p.pdf.w : p.pdf.h };
  }
  const sw = (p.rotate === 90 || p.rotate === 270);
  const w = p.img.outW || p.img.w, h = p.img.outH || p.img.h;
  return { w: sw ? h : w, h: sw ? w : h };
}

/* ---------- rebuild raster + thumb for an image page ---------- */
async function refreshPageRaster(p){
  await refreshThumb(p);          // defined in wm.js (page raster + overlays)
}

/* ---------- grid ---------- */
function renderGrid(){
  const g = $('grid');
  g.innerHTML = '';
  g.classList.toggle('selmode', !!App.selMode);
  $('emptyHint').style.display = App.pages.length ? 'none' : 'block';
  App.pages.forEach((p, i) => {
    const d = document.createElement('div');
    d.className = 'card' + (App.selMode && App.sel.has(p.id) ? ' sel' : '');
    d.dataset.id = p.id;
    d.tabIndex = 0;
    d.setAttribute('role', App.selMode ? 'checkbox' : 'button');
    if (App.selMode) d.setAttribute('aria-checked', App.sel.has(p.id) ? 'true' : 'false');
    d.setAttribute('aria-label', 'หน้า ' + (i + 1) + (p.kind === 'img' ? ' รูป' : ' PDF') + (App.selMode ? '' : ' — เปิดดู'));
    const mk = n => '<b><svg class="ic" viewBox="0 0 24 24"><use href="#i-' + n + '"/></svg></b>';
    const marks = [];
    if (p.overlays.some(o => o.kind === 'wm')) marks.push(mk('drop'));
    if (p.overlays.some(o => o.kind === 'sig')) marks.push(mk('pen'));
    d.innerHTML =
      '<img src="' + (p.thumb || '') + '" alt="">' +
      '<div class="no">' + (i + 1) + '</div>' +
      '<div class="tag">' + (p.kind === 'img' ? 'รูป' : 'PDF') + '</div>' +
      (marks.length ? '<div class="marks">' + marks.join('') + '</div>' : '');
    g.appendChild(d);
  });
  updateHeader();
  if (App.view === 'home') renderHome();
  renderPickers();
  attachGridGestures();
  if (typeof saveWorkspaceSoon === 'function') saveWorkspaceSoon();
}

function toggleSel(id){
  if (App.sel.has(id)) App.sel.delete(id); else App.sel.add(id);
  const card = document.querySelector('.card[data-id="' + id + '"]');
  if (card){ card.classList.toggle('sel', App.sel.has(id)); card.setAttribute('aria-checked', App.sel.has(id) ? 'true' : 'false'); }
  updateHeader();
}
function selectedPages(){
  return App.pages.filter(p => App.sel.has(p.id));
}
function scopePages(scope){
  return scope === 'sel' ? selectedPages() : App.pages;
}

/* ค่า "ทุกหน้า / เลือกหน้า" ของเครื่องมือแต่ละตัว (อ่านจากปุ่ม seg ที่ active) */
function segScope(id){
  const b = $(id) && $(id).querySelector('button.on');
  return b ? b.dataset.sc : 'all';
}

/* ---------- ตัวเลือกหน้าในตัวเครื่องมือ (ใช้ App.sel ร่วมกับแท็บเอกสาร) ---------- */
function renderPickers(except){
  document.querySelectorAll('[data-picker]').forEach(box => {
    if (box === except) return;      // อันที่เพิ่งแตะ อัปเดต class เอง ไม่ต้องสร้าง DOM ใหม่
    const seg = box.parentElement.querySelector('.seg[id$="ScopeSeg"]');
    const on = seg && seg.querySelector('button.on');
    if (on && on.dataset.sc === 'all'){ box.innerHTML = ''; return; }
    // ปุ่ม "เพิ่มหน้า" ติดไว้เสมอ — เผื่อรูปที่อยากทำยังไม่ได้นำเข้ามา จะได้ไม่ต้องออกไปแท็บเอกสารเอง
    const addTile = '<div class="pk pk-add" data-add title="เพิ่มหน้าเอกสาร"><svg class="ic" viewBox="0 0 24 24"><use href="#i-plus"/></svg></div>';
    if (!App.pages.length){ box.innerHTML = addTile + '<div class="pk-empty">ยังไม่มีหน้าเอกสาร</div>'; return; }
    box.innerHTML = addTile + App.pages.map((p, i) =>
      '<div class="pk' + (App.sel.has(p.id) ? ' on' : '') + '" data-pid="' + p.id + '">' +
      '<img src="' + (p.thumb || '') + '" alt=""><div class="n">' + (i + 1) + '</div></div>').join('');
  });
  // พรีวิวหน้าใหญ่ของปกปิด/ส่งออก ตามหน้าที่แตะและ scope ล่าสุด (stage.js) — งานเก่าที่ยังวาดอยู่ถูกยกเลิกด้วย token
  if (typeof updateScopeUI === 'function') updateScopeUI();
  if (typeof renderPagePreview === 'function' && (App.view === 'redactPick' || App.view === 'export')) renderPagePreview(App.view);
}

function wirePickers(){
  document.querySelectorAll('[data-picker]').forEach(box => {
    if (box._wired) return;
    box._wired = true;
    box.addEventListener('click', e => {
      if (e.target.closest('[data-add]')){
        $('nfTitle').textContent = 'เพิ่มหน้าเอกสาร';
        $('nfWhat').textContent = 'เลือกไฟล์ที่จะเพิ่มเข้ามา';
        $('needFiles').querySelector('[data-nf="pdf"]').style.display = '';
        $('needFiles').querySelector('[data-nf="hist"]').style.display = '';
        $('needFiles').querySelector('[data-nf="lib"]').style.display = '';
        $('needFiles').classList.add('on');
        return;
      }
      const el = e.target.closest('.pk');
      if (!el) return;
      const id = el.dataset.pid;
      App.focus = id;                 // พรีวิวขึ้นหน้าที่เพิ่งแตะ
      if (App.sel.has(id)) App.sel.delete(id); else App.sel.add(id);
      el.classList.toggle('on', App.sel.has(id));
      updateHeader();
      renderPickers(box);
      if (App.view === 'wm' && typeof wmDraw === 'function') wmDraw();
    });
  });
}

/* ---------- gestures: tap = select, double-tap / ปุ่ม "แต่งภาพ" = edit, long-press = drag reorder ----------
   แตะสองครั้งจับเองจากเวลา+การ์ดใบเดิม (ไม่พึ่ง e.detail/dblclick: pointerup ไม่ได้ค่า detail=2
   และ dblclick บนมือถือไม่ยิงเสมอไป — เดิมเลยเปิดแต่งภาพไม่ติด หรือยิงซ้ำสองทาง) */
let _g = null;
let _lastTap = null;          // { id, t } ของแตะเลือกครั้งล่าสุด
const DBL_MS = 350;
function attachGridGestures(){
  const g = $('grid');
  if (g._wired) return;
  g._wired = true;

  g.addEventListener('pointerdown', e => {
    const card = e.target.closest('.card');
    if (!card) return;
    _g = { id: card.dataset.id, card, x0: e.clientX, y0: e.clientY, moved: false, drag: false, t: null };
    _g.t = setTimeout(() => {
      if (!_g || _g.moved) return;
      _g.drag = true;
      _g.card.classList.add('drag');
      if (navigator.vibrate) navigator.vibrate(15);
    }, 380);
  });

  g.addEventListener('pointermove', e => {
    if (!_g) return;
    if (Math.abs(e.clientX - _g.x0) > 8 || Math.abs(e.clientY - _g.y0) > 8) _g.moved = true;
    if (!_g.drag) return;
    e.preventDefault();
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const over = el && el.closest ? el.closest('.card') : null;
    g.querySelectorAll('.card.over').forEach(c => c.classList.remove('over'));
    if (over && over !== _g.card) over.classList.add('over');
  }, { passive: false });

  const end = e => {
    if (!_g) return;
    clearTimeout(_g.t);
    if (_g.drag){
      _lastTap = null;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const over = el && el.closest ? el.closest('.card') : null;
      if (over && over !== _g.card) movePage(_g.id, over.dataset.id);
      _g.card.classList.remove('drag');
      g.querySelectorAll('.card.over').forEach(c => c.classList.remove('over'));
      renderGrid();
    } else if (!_g.moved){
      if (App.selMode) toggleSel(_g.id);
      else openViewer(_g.id);       // แตะ = เปิดดูหน้านั้น (เลือกหลายหน้าต้องกด "เลือก" ก่อน)
    }
    _g = null;
  };
  g.addEventListener('keydown', e => {                      // คีย์บอร์ด/โปรแกรมอ่านหน้าจอ: Enter/Space = แตะ
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('.card');
    if (!card) return;
    e.preventDefault();
    if (App.selMode) toggleSel(card.dataset.id); else openViewer(card.dataset.id);
  });
  g.addEventListener('pointerup', end);
  g.addEventListener('pointercancel', () => { _lastTap = null; if (_g){ clearTimeout(_g.t); _g.card.classList.remove('drag'); _g = null; } });

}

function movePage(fromId, toId){
  const a = App.pages.findIndex(p => p.id === fromId);
  const b = App.pages.findIndex(p => p.id === toId);
  if (a < 0 || b < 0 || a === b) return;
  const [p] = App.pages.splice(a, 1);
  App.pages.splice(b, 0, p);
}

/* ---------- page ops ---------- */
async function rotateSelected(){
  const list = selectedPages();
  if (!list.length){ toast('ยังไม่ได้เลือกหน้า แตะหน้าที่ต้องการก่อน', 3000); return; }
  busy(true, 'กำลังหมุน…');
  try {
    for (const p of list){
      p.rotate = (p.rotate + 90) % 360;
      if (p.kind === 'img') await refreshPageRaster(p);
      else await refreshThumb(p);
    }
  } catch(e){ console.error(e); toast('หมุนไม่สำเร็จ ลองใหม่อีกครั้ง', 3000); }
  finally { busy(false); }
  renderGrid();
}
function rotateThumb(dataUrl, deg){
  return new Promise(res => {
    const im = new Image();
    im.onload = () => {
      const cv = mkCanvas(im.width, im.height);
      cv.getContext('2d').drawImage(im, 0, 0);
      res(rotateCanvas(cv, deg).toDataURL('image/jpeg', 0.8));
    };
    im.src = dataUrl;
  });
}
async function deleteSelected(){
  const n = App.sel.size;
  if (!n){ toast('ยังไม่ได้เลือกหน้า แตะหน้าที่ต้องการก่อน', 3000); return; }
  if (!await askConfirm({ title: 'ลบ ' + n + ' หน้าที่เลือก?', body: 'ลบแล้วกู้คืนไม่ได้ (ไฟล์ต้นฉบับในเครื่องคุณไม่ถูกลบ)',
                          ok: 'ลบ ' + n + ' หน้า', danger: true })) return;
  App.pages = App.pages.filter(p => !App.sel.has(p.id));
  App.sel.clear();
  renderGrid();
  toast('ลบแล้ว ' + n + ' หน้า');
}
