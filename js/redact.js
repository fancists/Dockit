'use strict';
/* ============================================================
   DocKit — ปกปิดข้อมูล (ขีดดำ)
   หน้าที่มาจาก PDF จะถูก "แปลงเป็นรูป" ก่อนเสมอ ไม่ใช่แค่วางกล่องดำทับ
   เพราะกล่องทับใน PDF ไม่ได้ลบตัวอักษรข้างใต้ — คนรับยัง copy ออกไปได้
   ============================================================ */

const Redact = { list: [], idx: 0, sel: null, undo: [], snap: [] };

async function startRedact(){
  const list = scopePages(segScope('rdScopeSeg'));
  if (!list.length){ toast('ยังไม่ได้เลือกหน้า แตะหน้าที่ต้องการก่อน หรือสลับเป็น “ทุกหน้า”', 3000); return; }
  Redact.list = list; Redact.idx = 0; Redact.sel = null;
  Redact.undo = []; Redact.snap = snapOverlays(list);
  showView('redact');
  await drawRedact();
}

/* PDF -> รูป (200dpi) เพื่อให้การขีดดำลบข้อมูลจริง */
async function flattenPage(p){
  if (p.kind !== 'pdf') return p;
  const cv = await renderPageCanvas(p, 1700);
  const blob = await canvasToBlob(cv, 'image/jpeg', 0.92);
  const keep = p.overlays;
  p.kind = 'img';
  p.rotate = 0;
  p.img = { blob, w: cv.width, h: cv.height,
            enh: { mode: 'orig', bright: 0, contrast: 0 }, crop: null };
  delete p.pdf;
  p.overlays = keep;
  p.name = (p.name || 'หน้า') + ' (แปลงเป็นรูป)';
  return p;
}

async function drawRedact(){
  const p = Redact.list[Redact.idx];
  if (!p){ showView('pages'); return; }
  $('rdLbl').textContent = 'หน้า ' + (App.pages.indexOf(p) + 1) +
                           ' (' + (Redact.idx + 1) + '/' + Redact.list.length + ')';
  $('rdFlat').style.display = p.kind === 'pdf' ? '' : 'none';

  const cv = $('rdCv');
  const maxW = Math.min(window.innerWidth - 40, 640);
  const maxH = window.innerHeight * 0.52;
  const full = await renderPageCanvas(p, 1100);
  const s = Math.min(maxW / full.width, maxH / full.height, 1);
  cv.width = Math.round(full.width * s); cv.height = Math.round(full.height * s);
  const ctx = cv.getContext('2d');
  ctx.drawImage(full, 0, 0, cv.width, cv.height);
  for (const o of p.overlays) await hydrateOverlay(o);
  paintOverlays(ctx, p, cv.width, cv.height);
  cv.style.width = cv.width + 'px'; cv.style.height = cv.height + 'px';

  // กรอบไฮไลต์กล่องที่เลือกอยู่
  if (Redact.sel && p.overlays.includes(Redact.sel)){
    const o = Redact.sel;
    ctx.strokeStyle = '#ff5a5a'; ctx.lineWidth = 2; ctx.setLineDash([5, 4]);
    ctx.strokeRect(o.x * cv.width, o.y * cv.height, o.w * cv.width, o.h * cv.height);
    ctx.setLineDash([]);
  }
  $('btnRdDel').disabled = !Redact.sel;
  $('btnRdUndo').disabled = !Redact.undo.length;
  const n = p.overlays.filter(o => o.kind === 'redact').length;
  $('rdCount').textContent = n ? n + ' จุดบนหน้านี้' : 'ลากบนหน้าเพื่อขีดทับ';
}

/* เลิกทำ: เก็บสถานะ overlay ของหน้าก่อนแก้ทุกครั้ง (วาด/ย้าย/ลบกล่อง) */
function redactPushUndo(p){
  Redact.undo.push({ p: p, ov: p.overlays.map(o => Object.assign({}, o)) });
  if (Redact.undo.length > 60) Redact.undo.shift();
}
async function redactUndo(){
  const u = Redact.undo.pop();
  if (!u) return;
  u.p.overlays = u.ov.map(o => Object.assign({}, o));
  Redact.sel = null;
  // ไปที่หน้าที่ถูกแก้ ให้เห็นผลที่เลิกทำ
  const i = Redact.list.indexOf(u.p);
  if (i >= 0) Redact.idx = i;
  await drawRedact();
}

function wireRedactCanvas(){
  const cv = $('rdCv');
  const MOVE_PX = 6;                 // ขยับเกินนี้ถึงนับว่า "ลาก" ไม่ใช่ "แตะ"
  let st = null;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const norm = e => {
    const r = cv.getBoundingClientRect();
    return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1)];
  };
  const startDraw = (p, x, y) => {
    redactPushUndo(p);
    const o = { kind: 'redact', type: 'rect', x, y, w: 0, h: 0, color: '#000000', opacity: 100 };
    p.overlays.push(o); Redact.sel = o;
    return { mode: 'draw', x, y, ref: o, p: p, undone: false };
  };
  cv.addEventListener('pointerdown', e => {
    const p = Redact.list[Redact.idx];
    if (!p) return;
    const [x, y] = norm(e);
    const inside = o => o.kind === 'redact' && x >= o.x && x <= o.x + o.w && y >= o.y && y <= o.y + o.h;
    const sel = Redact.sel && p.overlays.includes(Redact.sel) ? Redact.sel : null;
    const hit = [...p.overlays].reverse().find(inside);
    if (sel && inside(sel)){
      // ลากกล่องที่เลือกอยู่ = ย้ายกล่อง
      redactPushUndo(p);
      st = { mode: 'move', x, y, o: Object.assign({}, sel), ref: sel, p: p, moved: false };
    } else if (hit){
      // แตะกล่องอื่น = เลือก · ลากเริ่มจากในกล่อง = วาดกล่องใหม่ (ไม่ย้ายกล่องเดิมโดยไม่ตั้งใจ)
      st = { mode: 'pending', x, y, cx: e.clientX, cy: e.clientY, ref: hit, p: p };
    } else {
      st = startDraw(p, x, y);
    }
    cv.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  cv.addEventListener('pointermove', e => {
    if (!st) return;
    const [x, y] = norm(e);
    if (st.mode === 'pending'){
      if (Math.hypot(e.clientX - st.cx, e.clientY - st.cy) < MOVE_PX) return;
      st = startDraw(st.p, st.x, st.y);
    }
    const o = st.ref;
    if (st.mode === 'draw'){
      o.x = Math.min(st.x, x); o.y = Math.min(st.y, y);
      o.w = Math.abs(x - st.x); o.h = Math.abs(y - st.y);
    } else {
      o.x = clamp(st.o.x + (x - st.x), 0, 1 - o.w);     // กล่องไม่หลุดขอบหน้า
      o.y = clamp(st.o.y + (y - st.y), 0, 1 - o.h);
      if (o.x !== st.o.x || o.y !== st.o.y) st.moved = true;
    }
    drawRedact();
    e.preventDefault();
  }, { passive: false });
  const up = async () => {
    if (!st) return;
    const s = st; st = null;
    if (s.mode === 'pending'){            // แตะกล่อง = เลือกกล่องนั้น
      Redact.sel = s.ref;
    } else if (s.mode === 'draw' && (s.ref.w < 0.012 || s.ref.h < 0.008)){
      s.p.overlays = s.p.overlays.filter(x => x !== s.ref);   // แตะเฉยๆ ไม่ได้ลาก ไม่ต้องมีกล่อง
      Redact.undo.pop();
      Redact.sel = null;
    } else if (s.mode === 'move' && !s.moved){
      Redact.undo.pop();                  // แตะกล่องที่เลือกอยู่ แต่ไม่ได้ย้าย
    }
    await drawRedact();
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
}

async function redactDeleteSel(){
  const p = Redact.list[Redact.idx];
  if (!Redact.sel) return;
  redactPushUndo(p);
  p.overlays = p.overlays.filter(o => o !== Redact.sel);
  Redact.sel = null;
  await drawRedact();
}
/* ปุ่มย้อนกลับ: ถ้ามีการวาด/ย้าย/ลบกล่องในรอบนี้ ถามก่อนทิ้ง ไม่ให้งานหายเงียบๆ */
async function redactBack(){
  if (Redact.undo.length){
    if (!await askConfirm({ title: 'ออกโดยไม่บันทึก?', body: 'กล่องที่วาดหรือแก้ไว้รอบนี้จะหายไป ถ้าจะเก็บไว้ให้กด “เสร็จ”',
                            ok: 'ออกโดยไม่บันทึก', cancel: 'อยู่ต่อ', danger: true })) return;
    busy(true, 'กำลังยกเลิก…');
    try{
      for (const sn of Redact.snap) sn.p.overlays = sn.ov.map(o => Object.assign({}, o));
      for (const p of Redact.list) await refreshThumb(p);
    } catch(e){ console.error(e); }
    finally { busy(false); }
    renderGrid();
  }
  Redact.undo = []; Redact.sel = null;
  showView('redactPick');
}
async function redactNav(d){
  Redact.idx = Math.max(0, Math.min(Redact.list.length - 1, Redact.idx + d));
  Redact.sel = null;
  await drawRedact();
}
async function redactFlatten(){
  const p = Redact.list[Redact.idx];
  busy(true, 'กำลังแปลงหน้าเป็นรูป…');
  try{
    await flattenPage(p);
    await refreshThumb(p);
  } catch(e){
    console.error(e); busy(false); renderGrid();
    toast('แปลงหน้าเป็นรูปไม่สำเร็จ ลองใหม่อีกครั้ง หรือเลือกทีละหน้า', 3500);
    return;
  }
  busy(false);
  renderGrid();
  await drawRedact();
  toast('แปลงเป็นรูปแล้ว ข้อมูลใต้กล่องดำจะถูกลบจริงตอนส่งออก');
}
async function redactDone(){
  busy(true, 'กำลังอัปเดต…');
  try{
    // หน้าที่ยังเป็น PDF และมีกล่องดำ = ข้อความข้างใต้ยังอยู่ ต้องแปลงก่อน
    for (const p of Redact.list){
      if (p.kind === 'pdf' && p.overlays.some(o => o.kind === 'redact')) await flattenPage(p);
      await refreshThumb(p);
    }
  } catch(e){
    console.error(e); busy(false); renderGrid();
    toast('อัปเดตไม่สำเร็จ ลองใหม่อีกครั้ง', 3500);
    return;
  }
  busy(false);
  Redact.undo = [];
  renderGrid();
  showView('pages');
  offerNextStep('ปกปิดข้อมูลแล้ว', Redact.list.length + ' หน้า — ทำอะไรต่อดี?', 'redactPick');
}
