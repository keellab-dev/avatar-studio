'use strict';
// 编辑器：实时预览合成画面（与导出一致）、时间轴剪辑、IP 形象替换、导出
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const st = window.studio;
const ID = new URLSearchParams(location.search).get('id') || 'demo';
const fileUrl = (p) => (st.__mock ? p : 'file://' + p.split('/').map(encodeURIComponent).join('/'));
const fmt = (s) => { s = Math.max(0, s || 0); const m = Math.floor(s / 60); return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const BGS = [
  ['#1e3c72', '#2a5298'], ['#2b3a67', '#b5647f'], ['#0f2027', '#2c5364'], ['#42275a', '#734b6d'],
  ['#ff7e5f', '#feb47b'], ['#c9d6ff', '#e2e2e2'], ['#134e5e', '#71b280'], ['#232526', '#414345'],
  ['#654ea3', '#eaafc8'], ['#0b486b', '#f56217'], ['#141e30', '#243b55'], ['#373b44', '#4286f4'],
  ['#2c3e50', '#4ca1af'], ['#d3cce3', '#e9e4f0'], ['#5f2c82', '#49a09d'], ['#1f4037', '#99f2c8'],
  ['#20002c', '#cbb4d4'], ['#e6dada', '#274046'], ['#4568dc', '#b06ab3'],
];

const S = {
  data: null, P: null,
  history: [], future: [],
  playing: false, zoom: 1, sel: null,
  motion: null, zsel: -1,   // 光标与运镜数据；当前选中的运镜片段
  ssel: -1, msel: -1,       // 当前选中的变速区间、打码区域
  bgImg: null, thumbImgs: [], panel: 'canvas',
  builtinWallpapers: [], customWallpapers: [], wpExpanded: false,
  avatarBusy: false, health: null,
  avSrc: null,              // 形象来源：gpu = GPU 服务器（头像），vrm = 本机 3D 模型（全身）；null = 跟着上次生成的来
  tsEngine: 'local',        // 转录引擎：local = 本机语音识别，gpu = GPU Whisper
};
const V = { screen: $('#vScreen'), cam: $('#vCam'), avatar: $('#vAvatar'), mic: $('#aMic'), sys: $('#aSys') };

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : '');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), 3500);
}

// ================================================================ 时间映射（剪辑时间 ↔ 素材时间）
// segments = 保留的素材片段；speed = 变速区间（素材时间 {a,b,rate}）。两者相交得到 pieces [素材起, 素材止, 倍速]，
// 成片里每段长 (止-起)/倍速。导出时把 pieces 交给引擎，算法与 Export.swift 的 insert/sourceTime 一致。
const segs = () => S.P.segments;
let piecesKey = '', piecesCache = [];
function pieces() {
  const sp = S.P.speed || [];
  const key = JSON.stringify([segs(), sp]);
  if (key === piecesKey) return piecesCache;
  const out = [];
  for (const [a, b] of segs()) {
    let x = a;
    for (const r of sp) {
      if (r.b <= x || r.a >= b) continue;
      const ra = Math.max(r.a, x), rb = Math.min(r.b, b);
      if (ra > x) out.push([x, ra, 1]);
      if (rb > ra) out.push([ra, rb, r.rate]);
      x = rb;
    }
    if (x < b) out.push([x, b, 1]);
  }
  piecesKey = key; piecesCache = out;
  return out;
}
const total = () => pieces().reduce((t, [x, y, r]) => t + (y - x) / r, 0);
const e2s = (e) => e2sIn(pieces(), e);
const s2e = (s) => s2eIn(pieces(), s);
function e2sIn(ps, e) {
  let acc = 0;
  for (const [a, b, r] of ps) {
    const len = (b - a) / r;
    if (e <= acc + len + 1e-6) return a + Math.max(0, e - acc) * r;
    acc += len;
  }
  const l = ps[ps.length - 1];
  return l ? l[1] : 0;
}
function s2eIn(ps, s) {
  let acc = 0;
  for (const [a, b, r] of ps) {
    if (s < a) return acc;
    if (s <= b) return acc + (s - a) / r;
    acc += (b - a) / r;
  }
  return acc;
}
/** 素材时间处的倍速 */
const rateAt = (s) => (S.P.speed || []).find((r) => s >= r.a && s < r.b)?.rate || 1;
function segAt(s) { return segs().findIndex(([a, b]) => s >= a - 1e-3 && s < b - 1e-3); }

// ================================================================ 工程与历史
let saveT = null;
function save() { clearTimeout(saveT); saveT = setTimeout(() => st.save(ID, S.P), 350); }
// 主进程在关闭 / 切换编辑器前调用，确保最后的修改已写盘
window.flushSave = () => { clearTimeout(saveT); return S.P ? st.save(ID, S.P) : null; };
function snapshot() {
  return JSON.stringify({
    segments: S.P.segments, speed: S.P.speed, masks: S.P.masks,
    layoutSegs: S.P.layoutSegs, audioSegs: S.P.audioSegs, subtitle: S.P.subtitle,
    canvas: S.P.canvas, camera: S.P.camera, audio: S.P.audio, cursor: S.P.cursor, zoom: S.P.zoom, name: S.P.name,
  });
}
function commit() {
  const snap = snapshot();
  if (S.history[S.history.length - 1] !== snap) { S.history.push(snap); S.future = []; }
  if (S.history.length > 200) S.history.shift();
  save(); syncUndo();
}
function restore(snap) { Object.assign(S.P, JSON.parse(snap)); S.zsel = S.ssel = S.msel = -1; rebuildMotion(); renderAll(); save(); }
function undo() { if (S.history.length < 2) return; S.future.push(S.history.pop()); restore(S.history[S.history.length - 1]); syncUndo(); }
function redo() { if (!S.future.length) return; const s = S.future.pop(); S.history.push(s); restore(s); syncUndo(); }
function syncUndo() { $('#undo').disabled = S.history.length < 2; $('#redo').disabled = !S.future.length; }
let commitT = null;
const commitSoon = () => { clearTimeout(commitT); commitT = setTimeout(commit, 400); };

// ================================================================ 预览绘制
const cv = $('#cv');
const ctx = cv.getContext('2d');
const srcSize = () => ({ w: V.screen.videoWidth || S.data.session?.source?.pixelSize?.[0] || 1920, h: V.screen.videoHeight || S.data.session?.source?.pixelSize?.[1] || 1080 });
const activeCrop = () => {
  const cr = S.P?.canvas?.crop;
  return cr && cr.w > 0.05 && cr.h > 0.05 ? cr : { x: 0, y: 0, w: 1, h: 1 };
};
const effSrcSize = () => { const s = srcSize(), cr = activeCrop(); return { w: Math.round(s.w * cr.w), h: Math.round(s.h * cr.h) }; };

function layoutWeights(t, hasBubble) {
  const segs = S.P?.layoutSegs || [];
  const target = (m) => (!hasBubble ? { screen: 1, cam: 0, hero: 0 } : m === 'screen' ? { screen: 1, cam: 0, hero: 0 } : m === 'cam' ? { screen: 0, cam: 0, hero: 1 } : { screen: 1, cam: 1, hero: 0 });
  if (!segs.length) return target('both');
  const modeAt = (x) => segs.find((s) => x >= s.a && x < s.b)?.mode || 'both';
  const fade = 0.25;
  let best = fade, edge = null;
  for (const s of segs) for (const e of [s.a, s.b]) { const d = Math.abs(t - e); if (d < fade / 2 && d < best) { best = d; edge = e; } }
  if (edge == null) return target(modeAt(t));
  const m0 = modeAt(edge - 0.001), m1 = modeAt(edge + 0.001);
  if (m0 === m1) return target(m0);
  const k = clamp((t - (edge - fade / 2)) / fade, 0, 1);
  const w0 = target(m0), w1 = target(m1);
  return { screen: w0.screen + (w1.screen - w0.screen) * k, cam: w0.cam + (w1.cam - w0.cam) * k, hero: w0.hero + (w1.hero - w0.hero) * k };
}

function bubbleVideo() {
  const c = S.P.camera;
  if (c.useAvatar && S.P.tracks.avatar && V.avatar.readyState >= 2) return V.avatar;
  return S.P.tracks.camera && V.cam.readyState >= 2 ? V.cam : null;
}

function sizeCanvas() {
  const { w, h } = effSrcSize();
  const c = Layout.canvasSize(w, h, S.P.canvas.aspect, 1080);
  const box = $('#stage').getBoundingClientRect();
  const maxW = box.width - 44, maxH = box.height - 44;
  const s = Math.min(maxW / c.w, maxH / c.h);
  const dw = Math.max(50, c.w * s), dh = Math.max(50, c.h * s);
  cv.style.width = `${dw}px`; cv.style.height = `${dh}px`;
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(dw * dpr); cv.height = Math.round(dh * dpr);
  draw();
}

function rr(x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, Math.max(0, Math.min(r, w / 2, h / 2))); }

function draw() {
  if (!S.P) return;
  const W = cv.width, H = cv.height, k = Math.min(W, H) / 1080;
  const c = S.P.canvas;
  const beautify = c.beautify !== false;
  // 背景
  if (!beautify) {
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  } else if (c.bg === 'image' && S.bgImg?.complete && S.bgImg.naturalWidth) {
    const im = S.bgImg, s = Math.max(W / im.naturalWidth, H / im.naturalHeight);
    ctx.drawImage(im, (W - im.naturalWidth * s) / 2, (H - im.naturalHeight * s) / 2, im.naturalWidth * s, im.naturalHeight * s);
  } else {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, c.colors[0]); g.addColorStop(1, c.colors[1]);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }
  const st0 = V.screen.currentTime;
  const cam = S.P.camera;
  const bv = bubbleVideo();
  const hasBubble = beautify && cam.visible && !!bv && bubbleInRange();
  const lw = layoutWeights(st0, hasBubble);
  const crop = activeCrop();
  // 屏幕
  const { w: sw, h: sh } = effSrcSize();
  const pad = beautify ? c.padding : 0;
  const cr = Layout.contentRect(W, H, sw, sh, pad);
  const r = beautify ? c.radius * k : 0;
  if (lw.screen > 0.005) {
    ctx.save();
    ctx.globalAlpha = lw.screen;
    if (beautify && c.shadow > 0.01) {
      ctx.save();
      ctx.shadowColor = `rgba(0,0,0,${0.55 * c.shadow})`; ctx.shadowBlur = 44 * k * c.shadow; ctx.shadowOffsetY = 18 * k * c.shadow;
      rr(cr.x, cr.y, cr.w, cr.h, r); ctx.fillStyle = '#000'; ctx.fill();
      ctx.restore();
    }
    ctx.save(); rr(cr.x, cr.y, cr.w, cr.h, r); ctx.clip();
    const view = S.motion && !fullView() ? Motion.viewAt(S.motion, st0) : { x: 0, y: 0, w: 1, h: 1, s: 1 };
    if (V.screen.readyState >= 2) {
      const vw = V.screen.videoWidth, vh = V.screen.videoHeight;
      const sx = (crop.x + view.x * crop.w) * vw, sy = (crop.y + view.y * crop.h) * vh;
      const sW = view.w * crop.w * vw, sH = view.h * crop.h * vh;
      ctx.drawImage(V.screen, sx, sy, sW, sH, cr.x, cr.y, cr.w, cr.h);
      drawMasks(cr, view, st0, crop);
    } else { ctx.fillStyle = '#222'; ctx.fillRect(cr.x, cr.y, cr.w, cr.h); }
    drawPointer(cr, view, st0, crop);
    ctx.restore();
    ctx.restore();
  }
  drawShotFrame(cr);
  drawMaskFrame(cr);
  const useBeauty = !!cam.beauty && bv === V.cam;
  // 全屏人像模式（layoutSegs mode === 'cam'）
  if (lw.hero > 0.005 && bv) {
    const hr = beautify ? Layout.contentRect(W, H, W, H, c.padding) : { x: 0, y: 0, w: W, h: H };
    ctx.save();
    ctx.globalAlpha = lw.hero;
    rr(hr.x, hr.y, hr.w, hr.h, r); ctx.clip();
    if (useBeauty) ctx.filter = 'brightness(1.04) contrast(1.03) saturate(1.06)';
    const vw = bv.videoWidth, vh = bv.videoHeight;
    const sc = Math.max(hr.w / vw, hr.h / vh);
    const dw = vw * sc, dh = vh * sc;
    const dx = hr.x + (hr.w - dw) / 2, dy = hr.y + (hr.h - dh) / 2;
    if (cam.mirror) { ctx.translate(hr.x + hr.w, hr.y); ctx.scale(-1, 1); ctx.drawImage(bv, 0, 0, vw, vh, (hr.w - dw) / 2, (hr.h - dh) / 2, dw, dh); }
    else ctx.drawImage(bv, 0, 0, vw, vh, dx, dy, dw, dh);
    ctx.restore();
  }
  // 气泡
  if (lw.cam > 0.005 && hasBubble) {
    const ca = (bv.videoWidth || 16) / (bv.videoHeight || 9);
    const b = Layout.bubbleRect(W, H, cam, ca);
    const bw = cam.border ? Math.max(2, 0.018 * b.h) : 0;
    ctx.save();
    ctx.globalAlpha = lw.cam;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 20 * k; ctx.shadowOffsetY = 6 * k;
    rr(b.x - bw, b.y - bw, b.w + 2 * bw, b.h + 2 * bw, b.r + bw);
    ctx.fillStyle = bw ? '#fff' : '#000'; ctx.fill();
    ctx.restore();
    ctx.save(); rr(b.x, b.y, b.w, b.h, b.r); ctx.clip();
    if (useBeauty) ctx.filter = 'brightness(1.04) contrast(1.03) saturate(1.06)';
    const vw = bv.videoWidth, vh = bv.videoHeight, want = b.w / b.h;
    const ff = Layout.faceFrame(cam, bv === V.avatar);
    const { x: sx, y: sy, w: sW, h: sH } = Layout.faceCrop(vw, vh, want, ff.face, ff.k, ff.fy);
    if (cam.mirror) { ctx.translate(b.x + b.w, b.y); ctx.scale(-1, 1); ctx.drawImage(bv, sx, sy, sW, sH, 0, 0, b.w, b.h); }
    else ctx.drawImage(bv, sx, sy, sW, sH, b.x, b.y, b.w, b.h);
    ctx.restore();
    ctx.restore();
  }
  // 烧录字幕实时预览
  if (S.P.subtitle?.burnIn) drawSubtitle(s2e(st0));
}

function drawSubtitle(editT) {
  const cues = buildSubtitleCues();
  const cue = cues.find((q) => editT >= q.start && editT < q.end);
  if (!cue) return;
  const sub = S.P.subtitle, W = cv.width, H = cv.height;
  const baseScale = sub.size === 'small' ? 0.032 : sub.size === 'large' ? 0.056 : 0.043;
  const fs = Math.max(16, Math.min(W, H) * baseScale);
  ctx.save();
  ctx.font = `700 ${Math.round(fs)}px -apple-system, "PingFang SC", sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const tw = Math.min(W * 0.86, ctx.measureText(cue.text).width);
  const padX = fs * 0.55, padY = fs * 0.28;
  const bw = tw + padX * 2, bh = fs * 1.25 + padY * 2;
  const margin = H * 0.06;
  const cy = sub.position === 'top' ? margin + bh / 2 : sub.position === 'center' ? H / 2 : H - margin - bh / 2;
  if (sub.bg !== false) {
    ctx.fillStyle = 'rgba(0,0,0,0.62)';
    rr((W - bw) / 2, cy - bh / 2, bw, bh, fs * 0.32);
    ctx.fill();
  }
  ctx.lineWidth = Math.max(2, fs * 0.09); ctx.strokeStyle = 'rgba(0,0,0,0.75)'; ctx.lineJoin = 'round';
  ctx.strokeText(cue.text, W / 2, cy, W * 0.86);
  ctx.fillStyle = '#fff';
  ctx.fillText(cue.text, W / 2, cy, W * 0.86);
  ctx.restore();
}
/** 光标与点击波纹（与引擎 Export.swift 的画法一致） */
const cursorHidden = () => !!S.data.session?.cursorHidden;
function drawPointer(cr, view, t, crop = { x: 0, y: 0, w: 1, h: 1 }) {
  const m = S.motion, c = S.P.cursor;
  if (!m?.hasEvents) return;
  const ch = Motion.cursorHeight(c.size, cr.h, view);
  const map = (x, y) => {
    const cx = (x - crop.x) / crop.w, cy = (y - crop.y) / crop.h;
    return [cr.x + ((cx - view.x) / view.w) * cr.w, cr.y + ((cy - view.y) / view.h) * cr.h];
  };
  if (c.ripple) {
    for (const rp of Motion.ripplesAt(m, t)) {
      const { r: rad, a } = Motion.ripple(rp.p, ch);
      const [px, py] = map(rp.x, rp.y);
      ctx.beginPath(); ctx.arc(px, py, rad, 0, Math.PI * 2);
      // 深色外圈 + 白色内圈：浅色、深色界面上都看得清
      ctx.fillStyle = `rgba(255,255,255,${0.22 * a})`; ctx.fill();
      ctx.lineWidth = 0.14 * rad; ctx.strokeStyle = `rgba(0,0,0,${0.35 * a})`; ctx.stroke();
      ctx.lineWidth = 0.06 * rad; ctx.strokeStyle = `rgba(255,255,255,${0.95 * a})`; ctx.stroke();
    }
  }
  if (c.show && cursorHidden()) {
    const [x, y] = Motion.cursorAt(m, t);
    const [px, py] = map(x, y);
    ctx.save();
    ctx.translate(px, py);
    ctx.beginPath();
    Motion.ARROW.forEach(([ax, ay], i) => (i ? ctx.lineTo(ax * ch, ay * ch) : ctx.moveTo(ax * ch, ay * ch)));
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 0.12 * ch; ctx.shadowOffsetY = 0.05 * ch;
    ctx.lineWidth = 0.14 * ch; ctx.strokeStyle = '#fff'; ctx.stroke();
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = '#000'; ctx.fill();
    ctx.restore();
  }
}

/** 选中一段运镜且没在播放时，预览显示全景，并用橙色框标出这段镜头推近后的画面 */
const shotEditing = () => S.zsel >= 0 && !S.playing && !!S.P.zoom.segments[S.zsel];
/** 编辑镜头框或打码区域时，预览显示不推近的全景，方便对位置 */
const fullView = () => shotEditing() || maskEditing();
let frameRect = null;   // 镜头框在画布上的位置（像素），用于拖动
function drawShotFrame(cr) {
  frameRect = null;
  if (!shotEditing()) return;
  const g = S.P.zoom.segments[S.zsel];
  const r = Motion.shotRect(S.motion, g);
  const x = cr.x + r.x * cr.w, y = cr.y + r.y * cr.h, w = r.w * cr.w, h = r.h * cr.h;
  const k = Math.min(cv.width, cv.height) / 1080;
  ctx.save();
  // 框外压暗，框内保持原样
  ctx.fillStyle = 'rgba(0,0,0,.28)';
  ctx.beginPath(); ctx.rect(cr.x, cr.y, cr.w, cr.h); ctx.roundRect(x, y, w, h, 10 * k); ctx.fill('evenodd');
  ctx.lineWidth = 3 * k; ctx.strokeStyle = '#ff6a3d';
  rr(x, y, w, h, 10 * k); ctx.stroke();
  // 角标：倍率；跟随光标的镜头加注
  const label = `${(g.scale || S.P.zoom.scale).toFixed(1)}×${g.focus ? '' : ' · 跟随光标'} · 滚轮调倍率`;
  ctx.font = `700 ${Math.round(22 * k)}px -apple-system, "PingFang SC", sans-serif`;
  const tw = ctx.measureText(label).width + 20 * k, th = 34 * k;
  ctx.fillStyle = '#ff6a3d'; rr(x + w - tw - 10 * k, y + h - th - 10 * k, tw, th, th / 2); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.fillText(label, x + w - tw, y + h - th / 2 - 10 * k);
  ctx.restore();
  frameRect = { x, y, w, h, cr };
}

/** 按点击生成自动镜头，并与要保留的镜头合并（自动镜头和保留的重叠时让位） */
function autoShots(keep) {
  const first = Motion.build(S.data.events || [], S.data.session, { duration: S.P.duration, cursor: S.P.cursor, zoom: { segments: [] } });
  const auto = Motion.autoZoom(first.clicks, S.P.duration, S.P.zoom.scale, S.P.zoom.strength)
    .filter((g) => !keep.some((k) => g.a < k.b && g.b > k.a));
  return [...keep, ...auto].sort((x, y) => x.a - y.a);
}
/** 手动加的、拖过或改过的镜头不算自动镜头，重新生成时保留 */
const keptShots = () => (S.P.zoom.segments || []).filter((g) => !g.auto);
function regenerateAuto(msg) {
  S.P.zoom.segments = S.P.zoom.auto ? autoShots(keptShots()) : keptShots();
  S.zsel = -1; rebuildMotion(); commit(); renderZoomPanel(); renderZoomTrack(); draw();
  if (msg) toast(msg());
}

/** 重新计算光标与运镜数据；运镜片段还没生成过时按点击自动生成 */
function rebuildMotion() {
  const ev = S.data.events || [];
  const opts = { duration: S.P.duration, cursor: S.P.cursor, zoom: S.P.zoom };
  if (!Array.isArray(S.P.zoom.segments)) {
    S.P.zoom.segments = [];
    if (S.P.zoom.auto) S.P.zoom.segments = autoShots([]);
  }
  S.motion = Motion.build(ev, S.data.session, opts);
}

// 气泡始终显示：摄像头轨之外的时间停在最近一帧（导出时同样处理）
function bubbleInRange() { return !!bubbleVideo(); }

// ================================================================ 播放
function applyRate(s) {
  const r = rateAt(s);
  if (V.screen.playbackRate !== r) V.screen.playbackRate = r;   // 默认保持音高；其他轨在 syncAux 里跟着屏幕轨调
}
function syncAux(s, force = false) {
  const items = [['cam', 'camera'], ['avatar', 'camera'], ['mic', 'mic'], ['sys', 'system']];
  const shown = bubbleVideo();
  for (const [k, track] of items) {
    const el = V[k];
    if (!el.src || el.readyState < 1) continue;
    // 摄像头和形象只播气泡里显示的那个：两路 1080p 同时解码会拖慢，气泡更容易掉帧不同步
    if ((k === 'cam' || k === 'avatar') && shown && el !== shown) { if (!el.paused) el.pause(); continue; }
    let t = s - (S.P.offsets[track] || 0);
    const inRange = t >= 0 && t < (el.duration || 0);
    if (!inRange) {
      if (!el.paused) el.pause();
      // 画面轨（摄像头 / 形象）超出范围时停在最近的一帧，气泡不消失（摄像头通常比屏幕晚启动零点几秒）
      if (el.tagName === 'VIDEO' && el.duration) {
        t = clamp(t, 0, el.duration - 0.05);
        if (force || Math.abs(el.currentTime - t) > 0.12) el.currentTime = t;
      }
      continue;
    }
    // 播放中：偏差大（>0.25 秒，比如刚跳过剪掉的片段）直接跳；小偏差用微调速度慢慢追上，
    // 不用频繁跳（跳一次视频要重新解码，会卡一下，反而更不同步）。目标是气泡、声音与屏幕差在 20 毫秒以内。
    const d = el.currentTime - t, base = V.screen.playbackRate || 1;
    if (force || !S.playing || Math.abs(d) > 0.25) { if (force || Math.abs(d) > 0.04) el.currentTime = t; el.playbackRate = base; }
    else if (Math.abs(d) > 0.02) el.playbackRate = base * (1 - clamp(d * 2, -0.12, 0.12));
    else if (el.playbackRate !== base) el.playbackRate = base;
    if (S.playing && el.paused) el.play().catch(() => {});
    if (!S.playing && !el.paused) el.pause();
  }
}
function seekSrc(s) {
  V.screen.currentTime = s;
  setTimeout(highlightWord, 0);
  syncAux(s, true);
  updateHead();
  // 新画面解码出来后再画（同一时间点的 seek 不会触发 seeked，所以多保险几道）
  V.screen.requestVideoFrameCallback?.(() => draw());
  setTimeout(draw, 80);
  setTimeout(draw, 300);
}
function seekEdit(e) { seekSrc(e2s(clamp(e, 0, total()))); }
async function play() {
  if (S.playing) return pause();
  let s = V.screen.currentTime;
  if (s2e(s) >= total() - 0.05) { s = segs()[0][0]; V.screen.currentTime = s; }
  if (segAt(s) < 0) { const nx = segs().find(([a]) => a > s); s = nx ? nx[0] : segs()[0][0]; V.screen.currentTime = s; }
  S.playing = true;
  applyRate(s);
  $('#play').innerHTML = icon('pause');
  await V.screen.play().catch(() => {});
  syncAux(s, true);
  loop();
}
function pause() {
  S.playing = false;
  V.screen.pause();
  Object.values(V).forEach((el) => el !== V.screen && !el.paused && el.pause());
  $('#play').innerHTML = icon('play');
  draw(); updateHead();
}
function loop() {
  if (!S.playing) return;
  const s = V.screen.currentTime;
  const i = segAt(s);
  if (i < 0 || s >= segs()[i][1] - 0.03) {
    const next = segs().find(([a]) => a > s + 0.01);
    if (next) { V.screen.currentTime = next[0]; applyRate(next[0]); syncAux(next[0], true); }
    else { pause(); seekSrc(segs()[segs().length - 1][1] - 0.01); return; }
  } else { applyRate(s); syncAux(s); }
  applyVolumes();
  draw(); updateHead(); highlightWord();
  requestAnimationFrame(loop);
}

// ================================================================ 时间轴
const pps = () => ((($('#tlScroll').clientWidth - 32) * S.zoom) / Math.max(total(), 0.1));
function updateHead() {
  const e = s2e(V.screen.currentTime);
  $('#head').style.left = `${e * pps()}px`;
  $('#tNow').textContent = fmt(e);
  if (S.playing) {
    const sc = $('#tlScroll'), x = e * pps();
    if (x > sc.scrollLeft + sc.clientWidth - 60) sc.scrollLeft = x - 60;
  }
}
function setupCanvas(el, w, h) {
  const dpr = window.devicePixelRatio || 1;
  el.style.width = `${w}px`; el.style.height = `${h}px`;
  el.width = Math.round(w * dpr); el.height = Math.round(h * dpr);
  const c = el.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0);
  return c;
}
function renderTimeline() {
  const T = total();
  const width = Math.max(1, T * pps());
  $('#tlInner').style.width = `${width}px`;
  $('#tTotal').textContent = fmt(T);
  // 刻度
  const rc = setupCanvas($('#ruler'), width, 24);
  const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
  const step = steps.find((x) => x * pps() >= 70) || 600;
  rc.fillStyle = '#80808c'; rc.strokeStyle = 'rgba(255,255,255,.18)'; rc.font = '11px "SF Mono", Menlo, monospace';
  for (let t = 0; t <= T + 1e-6; t += step / 5) {
    const x = Math.round(t * pps()) + 0.5, major = Math.abs(t / step - Math.round(t / step)) < 1e-6;
    rc.beginPath(); rc.moveTo(x, major ? 12 : 17); rc.lineTo(x, 22); rc.stroke();
    if (major) {
      const sec = t % 60, ss = step < 1 ? sec.toFixed(1).padStart(4, '0') : String(Math.floor(sec + 1e-6)).padStart(2, '0');
      rc.fillText(`${Math.floor(t / 60 + 1e-9)}:${ss}`, x + 3, 11);
    }
  }
  // 胶片
  const fh = 56;
  const fc = setupCanvas($('#film'), width, fh);
  fc.fillStyle = '#202026'; rr2(fc, 0, 0, width, fh, 8); fc.fill();
  fc.save(); rr2(fc, 0, 0, width, fh, 8); fc.clip();
  const tw = fh * 16 / 9;
  const imgs = S.thumbImgs, dur = S.P.duration;
  for (let x = 0; x < width; x += tw) {
    const s = e2s((x + tw / 2) / pps());
    const im = imgs[clamp(Math.floor((s / dur) * imgs.length), 0, imgs.length - 1)];
    if (im?.complete && im.naturalWidth) {
      const sc = Math.max(tw / im.naturalWidth, fh / im.naturalHeight);
      fc.drawImage(im, x + (tw - im.naturalWidth * sc) / 2, (fh - im.naturalHeight * sc) / 2, im.naturalWidth * sc, im.naturalHeight * sc);
    }
  }
  fc.restore();
  // 剪切点
  fc.fillStyle = '#131316';
  for (let i = 0; i < segs().length - 1; i++) fc.fillRect(s2e(segs()[i][1]) * pps() - 1.5, 0, 3, fh);
  // 声波
  const wc = setupCanvas($('#wave'), width, 30);
  const waves = ['mic', 'system'].map((k) => ({ w: S.data.waves[k], off: S.P.offsets[k] || 0 })).filter((x) => x.w);
  wc.fillStyle = 'rgba(184,184,194,.55)';
  for (let x = 0; x < width; x += 2) {
    const s = e2s(x / pps());
    let v = 0;
    for (const { w, off } of waves) {
      const t = s - off, i = Math.floor((t / w.duration) * w.peaks.length);
      if (i >= 0 && i < w.peaks.length) v = Math.max(v, w.peaks[i]);
    }
    const h = Math.max(1, v * 26);
    wc.fillRect(x, 15 - h / 2, 1.2, h);
  }
  // IP 形象轨
  const av = $('#avTrack');
  const showAv = !!(S.P.tracks.avatar && S.P.camera.useAvatar);
  av.classList.toggle('hidden', !showAv);
  if (showAv) { av.style.left = '0px'; av.style.width = `${width}px`; }
  renderZoomTrack();
  speedTrack.render(); maskTrack.render();
  renderSel();
  updateHead();
}
/** 运镜片段按素材时间存，这里映射到剪辑后的时间轴（被剪掉的部分不显示） */
function renderZoomTrack() {
  const box = $('#zoomTrack');
  box.innerHTML = '';
  (S.P.zoom.segments || []).forEach((g, idx) => {
    for (const [a, b] of segs()) {
      const x0 = Math.max(a, g.a), x1 = Math.min(b, g.b);
      if (x1 > x0) {
        const el = document.createElement('div');
        el.className = 'zb' + (idx === S.zsel ? ' on' : '');
        el.style.left = `${s2e(x0) * pps()}px`;
        el.style.width = `${Math.max(6, (s2e(x1) - s2e(x0)) * pps())}px`;
        el.innerHTML = `<i class="grip l"></i>${icon('focus')}<span>${(g.scale || S.P.zoom.scale).toFixed(1)}×</span><i class="grip r"></i>`;
        el.title = '运镜：点击选中，拖动移动，拖两端改长短，⌫ 删除';
        el.dataset.idx = idx;
        el.addEventListener('pointerdown', (ev) => startZoomDrag(ev, idx, ev.target.classList.contains('l') ? 'l' : ev.target.classList.contains('r') ? 'r' : 'move'));
        box.appendChild(el);
      }
    }
  });
  renderZoomBar();
}
/** 拖动运镜块（时间轴上是剪辑时间，片段存的是素材时间） */
let zd = null;
function startZoomDrag(ev, idx, mode) {
  ev.stopPropagation();
  if (S.playing) pause();
  if (S.zsel !== idx) selectZoom(idx);
  const g = S.P.zoom.segments[idx];
  zd = { idx, mode, x0: ev.clientX, a: g.a, b: g.b, ea: s2e(g.a), eb: s2e(g.b), moved: false };
  try { $('#zoomTrack').setPointerCapture(ev.pointerId); } catch { /* 合成事件没有真实指针 */ }
}
function initZoomDrag() {
  const box = $('#zoomTrack');
  box.addEventListener('pointermove', (ev) => {
    if (!zd) return;
    const dt = (ev.clientX - zd.x0) / pps();
    if (!zd.moved && Math.abs(ev.clientX - zd.x0) < 3) return;
    zd.moved = true;
    const list = S.P.zoom.segments, g = list[zd.idx];
    const prev = list[zd.idx - 1], next = list[zd.idx + 1];
    const lo = prev ? prev.b + 0.05 : 0, hi = next ? next.a - 0.05 : S.P.duration, MIN = 0.6;
    if (zd.mode === 'move') {
      const len = zd.b - zd.a;
      const a = clamp(e2s(Math.max(0, zd.ea + dt)), lo, hi - len);
      g.a = +a.toFixed(3); g.b = +(a + len).toFixed(3);
    } else if (zd.mode === 'l') g.a = +clamp(e2s(Math.max(0, zd.ea + dt)), lo, g.b - MIN).toFixed(3);
    else g.b = +clamp(e2s(Math.min(total(), zd.eb + dt)), g.a + MIN, hi).toFixed(3);
    delete g.auto;
    rebuildMotion(); renderZoomTrack(); renderZoomPanel();
    seekSrc(zd.mode === 'r' ? g.b - 0.05 : g.a + 0.05);
  });
  const end = () => { if (zd) { if (zd.moved) commit(); zd = null; } };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
}
/** 选中运镜上方的浮动工具条 */
function renderZoomBar() {
  const bar = $('#zoomBar'), g = S.P.zoom.segments[S.zsel];
  $('#delZoom').classList.toggle('hidden', !g);
  if (!g) { bar.classList.add('hidden'); return; }
  const ea = s2e(g.a), eb = s2e(g.b);
  bar.classList.remove('hidden');
  bar.style.left = `${((ea + eb) / 2) * pps()}px`;
  $('#zbVal').textContent = `${(g.scale || S.P.zoom.scale).toFixed(1)}×`;
  bar.querySelector('[data-zb=follow]').classList.toggle('on', !g.focus);
}
function setShotScale(v) {
  const g = S.P.zoom.segments[S.zsel];
  if (!g) return;
  g.scale = +clamp(v, 1.2, 3).toFixed(1);
  g.custom = true; delete g.auto;
  if (g.focus) { const half = 0.5 / g.scale; g.focus = { x: clamp(g.focus.x, half, 1 - half), y: clamp(g.focus.y, half, 1 - half) }; }
  rebuildMotion(); renderZoomPanel(); renderZoomTrack(); draw(); commitSoon();
}
function setShotFollow(follow) {
  const g = S.P.zoom.segments[S.zsel];
  if (!g) return;
  delete g.auto;
  // 切到跟随时记住原来的固定位置，切回来还用它
  if (follow) { if (g.focus) g.lastFocus = g.focus; delete g.focus; }
  else if (g.lastFocus) { g.focus = g.lastFocus; delete g.lastFocus; }
  else { const r = Motion.shotRect(S.motion, g); g.focus = { x: +r.cx.toFixed(4), y: +r.cy.toFixed(4) }; }
  rebuildMotion(); renderZoomPanel(); renderZoomTrack(); draw(); commit();
}
function selectZoom(i) {
  S.zsel = i; S.ssel = S.msel = -1; speedTrack.render(); maskTrack.render();
  showPanel('zoom');
  renderZoomPanel(); renderZoomTrack();
  if (i >= 0) { const g = S.P.zoom.segments[i]; seekSrc(Math.min(g.b, g.a + Math.min(1, (g.b - g.a) / 2))); }
}
function addZoomAtHead() {
  const t = V.screen.currentTime, dur = S.P.duration;
  const a = Math.max(0, Math.min(t, dur - 1)), b = Math.min(dur, a + 2.5);
  const list = S.P.zoom.segments;
  if (list.some((g) => a < g.b && b > g.a)) { toast('这里已经有运镜了，先选中它再调整', true); return; }
  list.push({ a: +a.toFixed(3), b: +b.toFixed(3), scale: S.P.zoom.scale });
  list.sort((x, y) => x.a - y.a);
  rebuildMotion(); commit();
  selectZoom(list.findIndex((g) => g.a === +a.toFixed(3)));
  draw();
}
function deleteZoom(i) {
  if (i < 0) return;
  S.P.zoom.segments.splice(i, 1);
  S.zsel = -1;
  rebuildMotion(); commit(); renderZoomPanel(); renderZoomTrack(); draw();
  toast('已删除这段运镜，⌘Z 可撤销');
}
function renderZoomPanel() {
  const Z = S.P.zoom, list = Z.segments || [];
  const hasEv = !!S.motion?.hasEvents;
  $('#zAutoOn').checked = !!Z.auto && hasEv; $('#zAutoOn').disabled = !hasEv;
  const sl = (id, v, txt) => { $(id).value = v; fill($(id)); return txt; };
  $('#zScaleVal').textContent = sl('#zScale', Z.scale, `${Number(Z.scale).toFixed(1)}×`);
  $('#zSpeedVal').textContent = sl('#zSpeed', Z.speed, `${Number(Z.speed).toFixed(2)}×`);
  $('#zBlurVal').textContent = sl('#zBlur', Z.blur, `${Math.round(Z.blur * 100)}%`);
  $$('#zStrength button').forEach((x) => { x.classList.toggle('on', x.dataset.s === Z.strength); x.disabled = !hasEv; });
  $('#zAuto').disabled = !hasEv;
  $('#zClear').disabled = !list.length;
  const autoN = list.filter((g) => g.auto).length;
  $('#zNote').textContent = !hasEv ? '这条录制没有鼠标轨迹，不能自动生成；可以用时间轴上的「加运镜」手动添加。'
    : list.length ? `共 ${list.length} 段镜头${autoN && autoN < list.length ? `（自动 ${autoN} 段，手动 ${list.length - autoN} 段）` : ''}。点时间轴上的橙色块可单独调整。`
      : '还没有镜头。打开「点击自动推近」，或在时间轴上点「加运镜」。';
  // 选中镜头
  const g = list[S.zsel];
  $('#zShot').classList.toggle('hidden', !g);
  if (g) {
    $('#zShotVal').textContent = sl('#zShotScale', g.scale || Z.scale, `${Number(g.scale || Z.scale).toFixed(1)}×`);
    $('#zShotHint').textContent = `只改这一段的推近程度，不影响其他镜头。${fmt(g.a)} – ${fmt(g.b)}（素材时间）`;
    $$('#zFocusSeg button').forEach((x) => x.classList.toggle('on', (x.dataset.focus === 'follow') === !g.focus));
    $('#zFocusHint').textContent = g.focus ? '在画面上拖动橙色框，可以改这段镜头推近的位置。' : '镜头跟着光标走；在画面上拖动橙色框会改成固定位置。';
  }
}
function renderCursorPanel() {
  const c = S.P.cursor, hidden = cursorHidden(), hasEv = !!S.motion?.hasEvents;
  $('#curShow').checked = !!(c.show && hidden); $('#curShow').disabled = !hidden;
  $('#curRipple').checked = !!c.ripple; $('#curRipple').disabled = !hasEv;
  $('#curSize').value = c.size; fill($('#curSize')); $('#curSizeVal').textContent = `${Number(c.size).toFixed(1)}×`;
  $('#curSmooth').value = c.smooth; fill($('#curSmooth')); $('#curSmoothVal').textContent = `${Math.round(c.smooth)}ms`;
  $('#curSizeField').classList.toggle('hidden', !hidden);
  $('#curSmoothField').classList.toggle('hidden', !hidden);
  $('#curNote').textContent = !hasEv ? '这条录制没有鼠标轨迹，光标和点击效果用不了。'
    : !hidden ? '这条录制是旧版录的，画面里已经带着系统光标，不能再重画；点击波纹和运镜照常可用。新录制会自动用可调的光标。' : '';
}
function bindMotionPanels() {
  const redraw = (rebuild) => { if (rebuild) rebuildMotion(); renderCursorPanel(); draw(); commitSoon(); };
  $('#curShow').onchange = (e) => { S.P.cursor.show = e.target.checked; redraw(); };
  $('#curRipple').onchange = (e) => { S.P.cursor.ripple = e.target.checked; redraw(); };
  $('#curSize').oninput = (e) => { S.P.cursor.size = Number(e.target.value); redraw(); };
  $('#curSmooth').oninput = (e) => { S.P.cursor.smooth = Number(e.target.value); redraw(true); };
  $('#curSize').ondblclick = (e) => { e.target.value = 1.3; e.target.oninput(e); };
  $('#curSmooth').ondblclick = (e) => { e.target.value = 67; e.target.oninput(e); };
  // 倍率：改的是默认倍率，单独调过倍率的镜头不跟着变
  $('#zScale').oninput = (e) => {
    const v = Number(e.target.value);
    S.P.zoom.scale = v;
    S.P.zoom.segments.forEach((x) => { if (!x.custom) x.scale = v; });
    rebuildMotion(); renderZoomPanel(); renderZoomTrack(); draw(); commitSoon();
  };
  $('#zScale').ondblclick = (e) => { e.target.value = 1.5; e.target.oninput(e); };
  $('#zShotScale').oninput = (e) => setShotScale(Number(e.target.value));
  $('#zSpeed').oninput = (e) => { S.P.zoom.speed = Number(e.target.value); rebuildMotion(); renderZoomPanel(); draw(); commitSoon(); };
  $('#zSpeed').ondblclick = (e) => { e.target.value = 1; e.target.oninput(e); };
  $('#zBlur').oninput = (e) => { S.P.zoom.blur = Number(e.target.value); renderZoomPanel(); commitSoon(); };
  $('#zBlur').ondblclick = (e) => { e.target.value = 0.08; e.target.oninput(e); };
  $('#zAutoOn').onchange = (e) => {
    S.P.zoom.auto = e.target.checked;
    regenerateAuto(() => (S.P.zoom.auto ? `按点击生成了 ${S.P.zoom.segments.filter((g) => g.auto).length} 段镜头` : '已去掉自动镜头，手动加的保留'));
  };
  $$('#zStrength button').forEach((b) => (b.onclick = () => {
    if (S.P.zoom.strength === b.dataset.s) return;
    S.P.zoom.strength = b.dataset.s;
    if (!S.P.zoom.auto) { S.P.zoom.auto = true; }
    regenerateAuto(() => `已按「${b.textContent}」重新生成：${S.P.zoom.segments.filter((g) => g.auto).length} 段自动镜头，⌘Z 可撤销`);
  }));
  $('#zDelete').onclick = () => deleteZoom(S.zsel);
  $('#delZoom').onclick = () => deleteZoom(S.zsel);
  $$('#zFocusSeg button').forEach((b) => (b.onclick = () => setShotFollow(b.dataset.focus === 'follow')));
  $('#zoomBar').addEventListener('pointerdown', (ev) => ev.stopPropagation());
  $$('#zoomBar button').forEach((b) => (b.onclick = () => {
    const g = S.P.zoom.segments[S.zsel];
    if (!g) return;
    const k = b.dataset.zb;
    if (k === 'minus') setShotScale((g.scale || S.P.zoom.scale) - 0.1);
    else if (k === 'plus') setShotScale((g.scale || S.P.zoom.scale) + 0.1);
    else if (k === 'del') deleteZoom(S.zsel);
    else if (k === 'follow') setShotFollow(!!g.focus);
  }));
  initZoomDrag();
  $('#zClear').onclick = () => { S.P.zoom.segments = []; S.zsel = -1; rebuildMotion(); commit(); renderZoomPanel(); renderZoomTrack(); draw(); };
  $('#zAuto').onclick = () => {
    S.P.zoom.auto = true;
    regenerateAuto(() => { const n = S.P.zoom.segments.filter((g) => g.auto).length; return n ? `按点击生成了 ${n} 段镜头` : '录制里没有点击，没生成镜头'; });
  };
  $('#addZoom').onclick = addZoomAtHead;
}
function rr2(c, x, y, w, h, r) { c.beginPath(); c.roundRect(x, y, w, h, r); }
function syncTsTimelineHighlight() {
  const box = $('#tsText');
  if (!box || !S.words?.length) return;
  const s0 = S.sel ? e2s(S.sel[0]) : -1, s1 = S.sel ? e2s(S.sel[1]) : -1;
  box.querySelectorAll('.w').forEach((el) => {
    const w = S.words[Number(el.dataset.i)];
    el.classList.toggle('in-sel', !!S.sel && w && w.t1 > s0 && w.t0 < s1);
  });
}
function renderSel() {
  const el = $('#sel'), bar = $('#selBar');
  if (!S.sel) {
    el.classList.add('hidden'); bar?.classList.add('hidden');
    $('#delSel').disabled = true; $('#tlHint').textContent = '在胶片上拖动可选取片段 · 双击运镜/打码轨空白处新增';
    syncTsTimelineHighlight();
    return;
  }
  const [a, b] = S.sel;
  const x0 = a * pps(), w = (b - a) * pps();
  el.classList.remove('hidden');
  el.style.left = `${x0}px`; el.style.width = `${w}px`;
  if (bar) {
    bar.classList.remove('hidden');
    bar.style.left = `${Math.max(180, x0 + w / 2)}px`;
  }
  $('#delSel').disabled = false;
  $('#tlHint').textContent = `已选 ${fmt(b - a)}，可按 ⌫ 删除或在悬浮栏一键变速/切布局/静音`;
  syncTsTimelineHighlight();
}
function initTimeline() {
  const inner = $('#tlInner'), scroll = $('#tlScroll');
  $$('#selBar button').forEach((b) => {
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    b.onclick = (e) => {
      e.stopPropagation();
      const k = b.dataset.sb;
      if (k === 'del') deleteSelection();
      else if (k === 'sp2') addSpeed(2);
      else if (k === 'sp3') addSpeed(3);
      else if (k === 'screen' || k === 'cam') {
        if (k === 'cam' && !S.P.tracks.camera) { toast('这段录制没有摄像头轨', true); return; }
        const [a, end] = newRange(3);
        S.P.layoutSegs = (S.P.layoutSegs || []).filter((s) => s.b <= a || s.a >= end);
        S.P.layoutSegs.push({ a: +a.toFixed(3), b: +end.toFixed(3), mode: k });
        S.P.layoutSegs.sort((x, y) => x.a - y.a);
        S.sel = null; renderSel(); commit(); renderLayoutSegs(); draw();
        toast(`这段已设为「${k === 'cam' ? '全屏出镜' : '仅屏幕'}」`);
      }
      else if (k === 'muteMic') { addAudioSeg('mic', 0); S.sel = null; renderSel(); }
      else if (k === 'muteSys') { addAudioSeg('sys', 0); S.sel = null; renderSel(); }
      else if (k === 'mask') addMask('solid');
    };
  });
  // 触控板双指捏合缩放时间轴
  scroll.addEventListener('wheel', (ev) => {
    if (!ev.ctrlKey) return;
    ev.preventDefault();
    const factor = Math.exp(-ev.deltaY * 0.01);
    S.zoom = clamp(S.zoom * factor, 1, 30);
    renderTimeline();
  }, { passive: false });
  // 双击运镜轨 / 打码轨空白处直接新增
  const eAt = (ev) => clamp((ev.clientX - inner.getBoundingClientRect().left) / pps(), 0, total());
  $('#zoomTrack').addEventListener('dblclick', (ev) => {
    if (ev.target.closest('.zb')) return;
    const s = e2s(eAt(ev));
    const a = clamp(s - 1, 0, Math.max(0, S.P.duration - 0.6));
    const b = clamp(a + 2.5, a + 0.6, S.P.duration);
    S.P.zoom.segments.push({ a: +a.toFixed(3), b: +b.toFixed(3), scale: null, focus: null, manual: true });
    S.P.zoom.segments.sort((x, y) => x.a - y.a);
    rebuildMotion(); commit(); renderZoomTrack();
    selectZoom(S.P.zoom.segments.findIndex((g) => Math.abs(g.a - a) < 0.01));
    toast('已加运镜——拖动取景框改焦点，滚轮调倍率');
  });
  $('#maskTrack').addEventListener('dblclick', (ev) => {
    if (ev.target.closest('.rb')) return;
    const s = e2s(eAt(ev));
    const a = clamp(s - 1, 0, Math.max(0, S.P.duration - 0.5));
    const b = clamp(a + 3, a + 0.5, S.P.duration);
    S.P.masks.push({ a: +a.toFixed(3), b: +b.toFixed(3), x: 0.35, y: 0.4, w: 0.3, h: 0.16, kind: 'solid', shape: 'rect', strength: 0.025, color: '#1c1c1e' });
    commit(); maskTrack.render();
    selectMask(S.P.masks.length - 1);
    toast('已加一块打码，拖动绿框盖住要遮的地方');
  });
  let d = null;
  inner.addEventListener('pointerdown', (ev) => {
    if (ev.target.closest('#selBar, #zoomBar')) return;
    inner.setPointerCapture(ev.pointerId);
    const wasPlaying = S.playing;
    if (wasPlaying) pause();
    d = { x: ev.clientX, e0: eAt(ev), moved: false, resume: wasPlaying };
  });
  inner.addEventListener('pointermove', (ev) => {
    if (!d) return;
    if (Math.abs(ev.clientX - d.x) > 4) d.moved = true;
    if (d.moved) { const e = eAt(ev); S.sel = [Math.min(d.e0, e), Math.max(d.e0, e)]; renderSel(); }
  });
  inner.addEventListener('pointerup', (ev) => {
    if (!d) return;
    const resume = d.resume;
    if (!d.moved) { S.sel = null; clearPicks(); renderSel(); seekEdit(eAt(ev)); if (resume) play(); }
    else seekEdit(S.sel[0]);
    d = null;
  });
}
function deleteSelection() {
  if (!S.sel) return;
  const [e1, e2] = S.sel;
  if (e2 - e1 < 0.05) return;
  if (e2 - e1 >= total() - 0.1) { toast('不能把整段都删掉', true); return; }
  // 剪辑时间和素材时间单调对应（变速只改快慢），选区换算成一段素材时间直接减掉
  if (cutSource([[e2s(e1), e2s(e2)]], '')) seekEdit(Math.min(e1, total() - 0.05));
}
function splitAtHead() {
  const s = V.screen.currentTime, i = segAt(s);
  if (i < 0) return;
  const [a, b] = segs()[i];
  if (s - a < 0.1 || b - s < 0.1) return;
  S.P.segments.splice(i, 1, [a, s], [s, b]);
  commit(); renderTimeline();
}

// ================================================================ 检查器
function fill(el) { el.style.setProperty('--p', `${((el.value - el.min) / (el.max - el.min)) * 100}%`); }
const SLIDERS = [
  ['#padding', () => S.P.canvas, 'padding', '#padVal', (v) => `${Math.round(v * 100)}%`],
  ['#radius', () => S.P.canvas, 'radius', '#radVal', (v) => `${Math.round(v)}`],
  ['#shadow', () => S.P.canvas, 'shadow', '#shVal', (v) => `${Math.round(v * 100)}%`],
  ['#camSize', () => S.P.camera, 'size', '#sizeVal', (v) => `${Math.round(v * 100)}%`],
  ['#micVol', () => S.P.audio, 'mic', '#micVal', (v) => `${Math.round(v * 100)}%`],
  ['#sysVol', () => S.P.audio, 'system', '#sysVal', (v) => `${Math.round(v * 100)}%`],
];
function renderInspector() {
  const P = S.P;
  for (const [sel, obj, key, vsel, f] of SLIDERS) { const el = $(sel); el.value = obj()[key]; fill(el); $(vsel).textContent = f(Number(el.value)); }
  $('#beautifyOn').checked = P.canvas.beautify !== false;
  // 裁剪状态
  const cr = P.canvas.crop;
  if (cr && (cr.w < 0.999 || cr.h < 0.999)) {
    const s = srcSize();
    $('#cropVal').textContent = `${Math.round(s.w * cr.w)}×${Math.round(s.h * cr.h)}`;
    $('#cropReset').classList.remove('hidden');
  } else {
    $('#cropVal').textContent = '完整';
    $('#cropReset').classList.add('hidden');
  }
  // 壁纸（20 张内置精美高清壁纸 + 可展开/收起 + 自定义壁纸）
  const sw = $('#swatches'); sw.innerHTML = '';
  const allWp = S.builtinWallpapers || [];
  const shownWp = S.wpExpanded ? allWp : allWp.slice(0, 9);
  const expBtn = $('#wpExpandBtn');
  if (expBtn) {
    expBtn.textContent = S.wpExpanded ? '收起壁纸' : `展开全部 ${allWp.length} 张`;
    expBtn.classList.toggle('hidden', allWp.length <= 9);
  }
  shownWp.forEach((wp) => {
    const b = document.createElement('button');
    b.className = 'swatch wp-img' + (P.canvas.bg === 'image' && P.canvas.image === wp.path ? ' on' : '');
    b.style.backgroundImage = `url("${fileUrl(wp.path)}")`;
    b.title = wp.name;
    b.innerHTML = `<span>${wp.name}</span>`;
    b.onclick = () => { P.canvas.bg = 'image'; P.canvas.image = wp.path; P.canvas.wallpaperId = wp.id; loadBgImage(); commit(); renderInspector(); };
    sw.appendChild(b);
  });
  const add = document.createElement('button');
  add.className = 'swatch add';
  add.innerHTML = icon('plus');
  add.title = '导入自己的图片作壁纸';
  add.onclick = async () => {
    const wp = await st.addWallpaper?.();
    if (!wp) return;
    const wps = await st.wallpapers();
    S.builtinWallpapers = wps?.builtin || S.builtinWallpapers;
    S.customWallpapers = wps?.custom || [];
    P.canvas.bg = 'image'; P.canvas.image = wp.path; loadBgImage(); commit(); renderInspector();
  };
  sw.appendChild(add);
  // 自定义壁纸
  const csw = $('#customSwatches'); csw.innerHTML = '';
  for (const wp of S.customWallpapers || []) {
    const wrap = document.createElement('div'); wrap.className = 'swatch-wrap';
    const b = document.createElement('button');
    b.className = 'swatch wp-img' + (P.canvas.bg === 'image' && P.canvas.image === wp.path ? ' on' : '');
    b.style.backgroundImage = `url("${fileUrl(wp.path)}")`;
    b.title = wp.name;
    b.innerHTML = `<span>${wp.name}</span>`;
    b.onclick = () => { P.canvas.bg = 'image'; P.canvas.image = wp.path; loadBgImage(); commit(); renderInspector(); };
    const del = document.createElement('button');
    del.className = 'swatch-del'; del.textContent = '×'; del.title = '删除这张壁纸';
    del.onclick = async (ev) => {
      ev.stopPropagation();
      const wps = await st.removeWallpaper(wp.id);
      S.customWallpapers = wps?.custom || [];
      if (P.canvas.image === wp.path) { P.canvas.bg = 'gradient'; P.canvas.image = null; }
      commit(); renderInspector(); draw();
    };
    wrap.append(b, del); csw.appendChild(wrap);
  }
  $$('#aspectSeg button').forEach((b) => b.classList.toggle('on', b.dataset.aspect === P.canvas.aspect));
  // 摄像头
  const hasCam = !!P.tracks.camera;
  $('#camVisible').checked = P.camera.visible && hasCam; $('#camVisible').disabled = !hasCam;
  $('#camMirror').checked = P.camera.mirror; $('#camBorder').checked = P.camera.border;
  $('#camBeauty').checked = !!P.camera.beauty; $('#camBeauty').disabled = !hasCam || !!P.camera.useAvatar;
  $('#camFace').checked = P.camera.frameFace !== false; $('#camFace').disabled = !hasCam;
  $$('#shapeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.shape === P.camera.shape));
  const corner = (P.camera.x < 0.5 ? 'l' : 'r'), vert = (P.camera.y < 0.5 ? 't' : 'b');
  $$('#corners button').forEach((b) => b.classList.toggle('on', b.dataset.c === vert + corner));
  renderLayoutSegs();
  renderAudioSegs();
  renderSubtitleOpts();
  renderAvatarPanel();
  renderCursorPanel();
  renderZoomPanel();
  // 顶栏
  $('#title').textContent = P.name;
  const hasAv = !!P.tracks.avatar;
  $$('#faceSeg button').forEach((b) => b.classList.toggle('on', (b.dataset.face === 'avatar') === !!(P.camera.useAvatar && hasAv)));
  $('#faceSeg button[data-face=avatar]').disabled = !hasAv;
  $('#faceSeg').classList.toggle('hidden', !hasCam);
}

function renderLayoutSegs() {
  const box = $('#layoutSegList'); if (!box) return;
  const list = S.P.layoutSegs || [];
  const names = { both: '屏幕 + 我', screen: '仅屏幕', cam: '全屏出镜' };
  box.innerHTML = list.map((s, i) => `<div class="seg-item"><b>${names[s.mode] || s.mode}</b><span class="mono">${fmt(s.a)}–${fmt(s.b)}</span><span class="grow"></span><button data-i="${i}">删除</button></div>`).join('');
  box.querySelectorAll('button').forEach((b) => (b.onclick = () => { S.P.layoutSegs.splice(Number(b.dataset.i), 1); commit(); renderLayoutSegs(); draw(); }));
}

function renderAudioSegs() {
  const box = $('#audioSegList'); if (!box) return;
  const list = S.P.audioSegs || [];
  box.innerHTML = list.map((s, i) => {
    const parts = [];
    if (s.mic != null) parts.push(`麦 ${Math.round(s.mic * 100)}%`);
    if (s.sys != null) parts.push(`系统 ${Math.round(s.sys * 100)}%`);
    return `<div class="seg-item"><b>${parts.join(' · ') || '默认'}</b><span class="mono">${fmt(s.a)}–${fmt(s.b)}</span><span class="grow"></span><button data-i="${i}">删除</button></div>`;
  }).join('');
  box.querySelectorAll('button').forEach((b) => (b.onclick = () => { S.P.audioSegs.splice(Number(b.dataset.i), 1); commit(); renderAudioSegs(); applyVolumes(); }));
}

function renderSubtitleOpts() {
  const sub = S.P.subtitle || { burnIn: false, position: 'bottom', size: 'medium', bg: true };
  $('#subBurn').checked = !!sub.burnIn;
  $('#subOpts').classList.toggle('hidden', !sub.burnIn);
  $$('#subPos button').forEach((b) => b.classList.toggle('on', b.dataset.p === (sub.position || 'bottom')));
  $$('#subSize button').forEach((b) => b.classList.toggle('on', b.dataset.s === (sub.size || 'medium')));
  $('#subBg').checked = sub.bg !== false;
  $$('#tsEngineSeg button').forEach((b) => b.classList.toggle('on', b.dataset.eng === S.tsEngine));
}
function renderAvatarPanel() {
  const P = S.P, hasAv = !!P.tracks.avatar, hasCam = !!P.tracks.camera;
  $('#useAvatar').checked = !!(P.camera.useAvatar && hasAv);
  $('#useAvatar').disabled = !hasAv;
  $('#useSub').textContent = !hasCam ? '这条录制没有摄像头画面' : hasAv ? '气泡里显示 IP 形象' : '先生成形象画面';
  const changed = hasAv && P.avatar.generatedWith && (Math.abs(P.avatar.generatedWith.lipGain - P.avatar.lipGain) > 0.01 || Math.abs(P.avatar.generatedWith.expGain - P.avatar.expGain) > 0.01);
  const live = hasAv && !!P.avatar.generatedWith?.live;   // 录制时实时生成的形象（画质低一些）
  const src = avSrc(), vrm = S.settings?.vrm || {}, l2 = S.settings?.live2d || {}, fsCfg = S.settings?.faceSwap || {}, wasVrm = P.avatar.generatedWith?.kind === 'vrm';
  $$('#avSrcSeg button').forEach((b) => b.classList.toggle('on', b.dataset.src === src));
  $$('.gpu-only').forEach((el) => el.classList.toggle('hidden', src !== 'gpu'));
  $('#avLive2dRow')?.classList.toggle('hidden', src !== 'live2d');
  $('#avFaceSwapRow')?.classList.toggle('hidden', src !== 'faceswap');
  $('#avVrmRow').classList.toggle('hidden', src !== 'vrm');
  $$('#avLive2dStyle button').forEach((b) => b.classList.toggle('on', b.dataset.st === (S.live2dStyle || 'studio')));
  $('#avLive2dStyle')?.classList.toggle('hidden', !!l2.model);
  if ($('#avLive2dName')) { $('#avLive2dName').textContent = l2.model ? l2.model.split('/').pop() : '使用内置 60fps 形象'; $('#avLive2dName').title = l2.model || ''; }
  $('#avLive2dClear')?.classList.toggle('hidden', !l2.model);
  if ($('#avFaceSwapName')) $('#avFaceSwapName').textContent = fsCfg.path ? fsCfg.path.split('/').pop() : '还没选目标人脸图片';
  const vPreset = vrm.preset || 'girl';
  const vPresetNames = { girl: '少女', boy: '少年', cool: '酷飒', cyber: '科技' };
  $('#avVrmPreset')?.classList.toggle('hidden', !!vrm.path);
  $$('#avVrmPreset button').forEach((b) => b.classList.toggle('on', b.dataset.vp === vPreset));
  $('#avVrmClear')?.classList.toggle('hidden', !vrm.path);
  $('#avVrmName').textContent = vrm.path ? vrm.path.split('/').pop() : `内置 3D 形象（${vPresetNames[vPreset] || '少女'}）`;
  $('#avVrmName').title = vrm.path || '内置 CC0 3D VRM 形象';
  $('#avVrmBg').value = vrm.bg || '#dfe6f0';
  $('#avSrcHint').textContent = src === 'live2d' ? '本机 60fps Live2D 形象（支持内置与导入 .model3.json），无需 GPU 服务器。'
    : src === 'faceswap' ? '本机 Deep-Live-Cam 换脸（Apple Silicon CoreML），一张照片替换人脸。'
    : src === 'vrm' ? '在本机识别表情、上半身和手，驱动 3D VRM 模型替换整个人（内置 CC0 形象，也可导入自定义模型）。' : '';
  if (src === 'live2d') {
    $('#genAvatar span').textContent = S.avatarBusy ? '生成中…' : hasAv ? '重新生成 Live2D 形象' : '生成 Live2D 形象';
    $('#genAvatar').disabled = S.avatarBusy || !hasCam;
    $('#genAvatar').className = 'btn wide primary';
    $('#avatarNote').className = 'note';
    $('#avatarNote').textContent = l2.model ? `使用已导入模型 ${l2.model.split('/').pop()}，100% 本机离线渲染。` : '100% 本机离线运行，几秒即可生成与口型对齐的 2D IP 形象。';
    return;
  }
  if (src === 'faceswap') {
    const wasFs = P.avatar.generatedWith?.kind === 'faceswap';
    const needInst = !S.faceSwapReady || S.fsInstalling;
    $('#avFsInstallBox')?.classList.toggle('hidden', !needInst);
    $('#avFsInstallBtn')?.classList.toggle('hidden', !!S.fsInstalling);
    $('#avFsInstallCancel')?.classList.toggle('hidden', !S.fsInstalling);
    $('#avFsBarWrap')?.classList.toggle('hidden', !S.fsInstalling);
    $('#genAvatar span').textContent = S.avatarBusy ? '超清换脸中…' : (live && wasFs) ? '生成 1080p 超清增强版' : hasAv ? '重新生成超清换脸' : '开始超清本机换脸';
    $('#genAvatar').disabled = S.avatarBusy || !hasCam || !fsCfg.path || !S.faceSwapReady;
    $('#genAvatar').className = 'btn wide primary';
    $('#avatarNote').className = 'note';
    $('#avatarNote').textContent = !S.faceSwapReady ? '点击上方「一键安装换脸组件」即可自动下载配置，无需终端操作。'
      : !fsCfg.path ? '请先选择一张清晰的正面人脸照片。'
      : (live && wasFs) ? '现在用的是录制时的实时换脸（已可直接导出）；点上方按钮可用 GFPGAN 生成 1080p 超清锐化版。'
      : 'Deep-Live-Cam + XSeg 防遮挡 + GFPGAN 超清增强已就绪（Apple Silicon CoreML）。';
    return;
  }
  if (src === 'vrm') {
    const vrmLabel = (vrm.path || 'default.vrm').split('/').pop();
    const same = wasVrm && P.avatar.generatedWith?.vrm === vrmLabel;
    $('#genAvatar span').textContent = S.avatarBusy ? '生成中…' : !hasAv ? '生成 3D 形象' : live && same ? '逐帧重新生成' : same ? '重新生成' : '用这个模型重新生成';
    $('#genAvatar').disabled = S.avatarBusy || !hasCam;
    $('#genAvatar').className = 'btn wide ' + (!hasAv || !same || live ? 'primary' : '');
    const note = $('#avatarNote');
    note.className = 'note';
    note.textContent = live && wasVrm ? '现在用的是录制时的实时形象，处理不过来的帧是用上一帧补的；逐帧重新生成会更流畅（耗时约为视频时长的 3 倍）。'
      : '已内置 CC0 3D 形象，也可点「换模型…」导入 VRoid Studio 制作的 .vrm；生成耗时约为视频时长的 3 倍。';
    $('.rail-avatar').querySelector('.busy-dot')?.remove();
    if (S.avatarBusy) $('.rail-avatar').insertAdjacentHTML('beforeend', '<span class="busy-dot"></span>');
    return;
  }
  $('#genAvatar span').textContent = S.avatarBusy ? '生成中…' : hasAv ? (live ? '生成高画质版本' : changed ? '按新参数重新生成' : '重新生成') : '生成 IP 形象';
  $('#genAvatar').disabled = S.avatarBusy || !hasCam;
  $('#genAvatar').className = 'btn wide ' + (!hasAv || changed || live ? 'primary' : '');
  const note = $('#avatarNote');
  note.className = 'note';
  note.textContent = live ? '现在用的是录制时的实时形象，可以直接剪辑导出；想要更清晰、口型更准，点上面生成高画质版本（约 1～2 分钟）。'
    : changed ? '嘴型或表情幅度改过了，重新生成后才会生效。' : hasAv && P.avatar.segments?.length ? `有 ${P.avatar.segments.length} 段人离开画面，形象会在这些片段保持自然神态。` : '';
  $('.rail-avatar').querySelector('.busy-dot')?.remove();
  if (S.avatarBusy) $('.rail-avatar').insertAdjacentHTML('beforeend', '<span class="busy-dot"></span>');
}
function bindInspector() {
  for (const [sel, obj, key] of SLIDERS) {
    const el = $(sel);
    el.oninput = () => { obj()[key] = Number(el.value); renderInspector(); draw(); commitSoon(); if (key === 'mic' || key === 'system') applyVolumes(); };
    el.ondblclick = () => { el.value = el.dataset.def; el.oninput(); };
  }
  $$('#aspectSeg button').forEach((b) => (b.onclick = () => { S.P.canvas.aspect = b.dataset.aspect; commit(); renderInspector(); sizeCanvas(); }));
  $$('#shapeSeg button').forEach((b) => (b.onclick = () => { S.P.camera.shape = b.dataset.shape; commit(); renderInspector(); draw(); }));
  $$('#corners button').forEach((b) => (b.onclick = () => {
    const c = b.dataset.c, cam = S.P.camera;
    cam.x = c[1] === 'l' ? 0.12 : 0.88; cam.y = c[0] === 't' ? 0.2 : 0.8;
    commit(); renderInspector(); draw();
  }));
  $('#beautifyOn').onchange = (e) => { S.P.canvas.beautify = e.target.checked; commit(); draw(); };
  $('#wpExpandBtn').onclick = () => { S.wpExpanded = !S.wpExpanded; renderInspector(); };
  $('#cropOpen').onclick = openCropModal;
  $('#cropReset').onclick = () => { S.P.canvas.crop = null; commit(); renderInspector(); sizeCanvas(); toast('已恢复完整画面（⌘Z 可撤销）'); };
  $('#camVisible').onchange = (e) => { S.P.camera.visible = e.target.checked; commit(); draw(); };
  $('#camMirror').onchange = (e) => { S.P.camera.mirror = e.target.checked; commit(); draw(); };
  $('#camBeauty').onchange = (e) => { S.P.camera.beauty = e.target.checked; commit(); draw(); };
  $('#camBorder').onchange = (e) => { S.P.camera.border = e.target.checked; commit(); draw(); };
  $('#camFace').onchange = (e) => { S.P.camera.frameFace = e.target.checked; commit(); draw(); };
  $$('#layoutModeBtns button').forEach((b) => (b.onclick = () => {
    if (!S.P.tracks.camera && b.dataset.lm !== 'screen') { toast('这段录制没有摄像头轨', true); return; }
    const [a, e] = newRange(3);
    const mode = b.dataset.lm;
    S.P.layoutSegs = (S.P.layoutSegs || []).filter((s) => s.b <= a || s.a >= e);
    if (mode !== 'both') S.P.layoutSegs.push({ a: +a.toFixed(3), b: +e.toFixed(3), mode });
    S.P.layoutSegs.sort((x, y) => x.a - y.a);
    commit(); renderLayoutSegs(); draw();
    toast(mode === 'both' ? '这段已恢复成「屏幕 + 我」' : `这段已设为「${mode === 'cam' ? '全屏出镜' : '仅屏幕'}」`);
  }));
  $('#auMuteMic').onclick = () => addAudioSeg('mic', 0);
  $('#auMuteSys').onclick = () => addAudioSeg('sys', 0);
  bindCropModal();
  $('#useAvatar').onchange = (e) => setFace(e.target.checked);
  $$('#faceSeg button').forEach((b) => (b.onclick = () => setFace(b.dataset.face === 'avatar')));
  $$('#rail button').forEach((b) => (b.onclick = () => showPanel(b.dataset.panel)));
  $('#genAvatar').onclick = generateAvatar;
  $$('#avSrcSeg button').forEach((b) => (b.onclick = () => { S.avSrc = b.dataset.src; renderAvatarPanel(); }));
  $$('#avLive2dStyle button').forEach((b) => (b.onclick = () => { S.live2dStyle = b.dataset.st; renderAvatarPanel(); }));
  $('#avLive2dPick')?.addEventListener('click', async () => {
    const f = await st.chooseLive2d?.();
    if (!f) return;
    S.settings = await st.settings({ live2d: { ...(S.settings?.live2d || {}), model: f } });
    renderAvatarPanel();
  });
  $('#avLive2dClear')?.addEventListener('click', async () => {
    S.settings = await st.settings({ live2d: { ...(S.settings?.live2d || {}), model: '' } });
    renderAvatarPanel();
  });
  $('#avFaceSwapPick').onclick = async () => {
    const f = await st.chooseImage?.();
    if (!f) return;
    S.settings = await st.settings({ faceSwap: { path: f } });
    renderAvatarPanel();
  };
  $('#avFsInstallBtn')?.addEventListener('click', async () => {
    if (S.fsInstalling) return;
    S.fsInstalling = true;
    $('#avFsMsg').textContent = '准备安装换脸组件…';
    $('#avFsPct').textContent = '2%';
    $('#avFsBar').style.width = '2%';
    renderAvatarPanel();
    const r = await st.faceSwapInstall?.();
    S.fsInstalling = false;
    if (r?.ok) {
      S.faceSwapReady = !!r.status?.ready;
      toast('本机换脸组件安装完成！');
    } else if (r?.error && !/取消/.test(r.error)) {
      toast('安装失败：' + r.error, true);
    }
    renderAvatarPanel();
  });
  $('#avFsInstallCancel')?.addEventListener('click', () => st.faceSwapInstallCancel?.());
  st.onFaceSwapInstallProgress?.((pr) => {
    if (!S.fsInstalling) return;
    $('#avFsMsg').textContent = pr.message || '正在安装…';
    const pct = `${Math.round((pr.progress || 0) * 100)}%`;
    $('#avFsPct').textContent = pct;
    $('#avFsBar').style.width = pct;
  });
  $$('#avVrmPreset button').forEach((b) => (b.onclick = async () => {
    S.settings = await st.settings({ vrm: { ...(S.settings?.vrm || {}), preset: b.dataset.vp, path: '' } });
    renderAvatarPanel();
  }));
  $('#avVrmPick').onclick = async () => {
    const f = await st.chooseVrm?.();
    if (!f) return;
    S.settings = await st.settings({ vrm: { ...(S.settings?.vrm || {}), path: f } });
    renderAvatarPanel();
  };
  $('#avVrmClear')?.addEventListener('click', async () => {
    S.settings = await st.settings({ vrm: { ...(S.settings?.vrm || {}), path: '' } });
    renderAvatarPanel();
  });
  $('#avVrmBg').onchange = async (e) => {
    S.settings = await st.settings({ vrm: { ...(S.settings?.vrm || {}), bg: e.target.value } });
    renderAvatarPanel();
  };
  $('#apCancel').onclick = () => st.avatarCancel(ID);
}
function setFace(avatar) {
  if (avatar && !S.P.tracks.avatar) { showPanel('avatar'); toast('先生成 IP 形象画面'); return; }
  S.P.camera.useAvatar = avatar;
  commit(); renderInspector(); renderTimeline(); syncAux(V.screen.currentTime, true); setTimeout(draw, 80);
}
function showPanel(p) {
  S.panel = p;
  $$('.panel').forEach((x) => x.classList.toggle('show', x.dataset.panel === p));
  $$('#rail button').forEach((x) => x.classList.toggle('on', x.dataset.panel === p));
}
function addAudioSeg(which, val) {
  const [a, b] = newRange(3);
  S.P.audioSegs = S.P.audioSegs || [];
  S.P.audioSegs.push({ a: +a.toFixed(3), b: +b.toFixed(3), [which]: val });
  S.P.audioSegs.sort((x, y) => x.a - y.a);
  commit(); renderAudioSegs(); applyVolumes();
  toast(which === 'mic' ? '这段麦克风已静音（⌘Z 可撤销）' : '这段系统声音已静音（⌘Z 可撤销）');
}
function applyVolumes() {
  const t = V.screen.currentTime;
  let mv = S.P.audio.mic, sv = S.P.audio.system;
  for (const s of S.P.audioSegs || []) {
    if (t >= s.a && t < s.b) { if (s.mic != null) mv = s.mic; if (s.sys != null) sv = s.sys; }
  }
  V.mic.volume = clamp(mv, 0, 1);
  V.sys.volume = clamp(sv, 0, 1);
}

// ================================================================ 裁剪弹窗（8 抓手 + 预览时刻拖动 + 运镜焦点越界提醒）
const CROP = { rect: { x: 0, y: 0, w: 1, h: 1 }, ratio: 'free', drag: null };
function openCropModal() {
  if (S.playing) pause();
  const cr = S.P.canvas.crop;
  CROP.rect = cr ? { ...cr } : { x: 0, y: 0, w: 1, h: 1 };
  CROP.ratio = 'free';
  $$('#cropRatio button').forEach((b) => b.classList.toggle('on', b.dataset.r === 'free'));
  $('#cropSetAspect').checked = false;
  $('#cropRegenZoom').checked = false;
  const ct = $('#cropTime');
  ct.max = Math.max(0.1, S.P.duration); ct.value = clamp(V.screen.currentTime, 0, S.P.duration);
  fill(ct); $('#cropTimeVal').textContent = fmt(Number(ct.value));
  $('#cropModal').classList.remove('hidden');
  drawCropCanvas();
}
function checkCropZoomWarn() {
  const r = CROP.rect, segsZ = S.P.zoom?.segments || [];
  let outN = 0;
  for (const g of segsZ) {
    const f = g.focus;
    if (f && (f[0] < r.x || f[0] > r.x + r.w || f[1] < r.y || f[1] > r.y + r.h)) outN++;
  }
  $('#cropZoomWarn').classList.toggle('hidden', outN === 0);
  if (outN > 0) $('#cropZoomWarnText').textContent = `${outN} 段运镜的焦点在裁剪区外（应用时将自动钳到边缘）`;
}
function drawCropCanvas() {
  const c = $('#cropCv'), g = c.getContext('2d');
  const { w: sw, h: sh } = srcSize();
  const scale = Math.min(700 / sw, 360 / sh);
  c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
  if (V.screen.readyState >= 2) g.drawImage(V.screen, 0, 0, c.width, c.height);
  else { g.fillStyle = '#222'; g.fillRect(0, 0, c.width, c.height); }
  const r = CROP.rect;
  const x = r.x * c.width, y = r.y * c.height, w = r.w * c.width, h = r.h * c.height;
  g.fillStyle = 'rgba(0,0,0,0.55)';
  g.beginPath(); g.rect(0, 0, c.width, c.height); g.rect(x, y, w, h); g.fill('evenodd');
  g.strokeStyle = '#ff6a3d'; g.lineWidth = 2; g.strokeRect(x, y, w, h);
  g.fillStyle = '#fff';
  // 8 方向抓手（四角 + 四边中点）
  const handles = [
    [x, y], [x + w / 2, y], [x + w, y],
    [x + w, y + h / 2], [x + w, y + h],
    [x + w / 2, y + h], [x, y + h], [x, y + h / 2],
  ];
  for (const [px, py] of handles) {
    g.fillRect(px - 5, py - 5, 10, 10); g.strokeRect(px - 5, py - 5, 10, 10);
  }
  $('#cropDim').textContent = `${Math.round(sw * r.w)}×${Math.round(sh * r.h)}`;
  checkCropZoomWarn();
}
function bindCropModal() {
  const c = $('#cropCv');
  const close = () => $('#cropModal').classList.add('hidden');
  $('#cropClose').onclick = close;
  $('#cropCancelBtn').onclick = close;
  $('#cropFullBtn').onclick = () => { CROP.rect = { x: 0, y: 0, w: 1, h: 1 }; drawCropCanvas(); };
  $('#cropTime').oninput = (e) => {
    const t = Number(e.target.value);
    fill(e.target); $('#cropTimeVal').textContent = fmt(t);
    V.screen.currentTime = t;
    V.screen.addEventListener('seeked', drawCropCanvas, { once: true });
  };
  $$('#cropRatio button').forEach((b) => (b.onclick = () => {
    CROP.ratio = b.dataset.r;
    $$('#cropRatio button').forEach((x) => x.classList.toggle('on', x === b));
    if (CROP.ratio !== 'free') {
      const [rw, rh] = CROP.ratio.split(':').map(Number);
      const { w: sw, h: sh } = srcSize();
      const target = (rw / rh) / (sw / sh);
      let nw = CROP.rect.w, nh = nw / target;
      if (nh > 1) { nh = 1; nw = nh * target; }
      if (nw > 1) { nw = 1; nh = nw / target; }
      CROP.rect = { x: clamp(CROP.rect.x, 0, 1 - nw), y: clamp(CROP.rect.y, 0, 1 - nh), w: nw, h: nh };
      drawCropCanvas();
    }
  }));
  const pt = (ev) => { const br = c.getBoundingClientRect(); return { x: clamp((ev.clientX - br.left) / br.width, 0, 1), y: clamp((ev.clientY - br.top) / br.height, 0, 1) }; };
  c.onpointerdown = (ev) => {
    const p = pt(ev), r = CROP.rect, tol = 0.04;
    const near = (a, b) => Math.abs(p.x - a) < tol && Math.abs(p.y - b) < tol;
    const mx = r.x + r.w / 2, my = r.y + r.h / 2;
    let mode = near(r.x, r.y) ? 'tl' : near(r.x + r.w, r.y) ? 'tr' : near(r.x, r.y + r.h) ? 'bl' : near(r.x + r.w, r.y + r.h) ? 'br' :
      near(mx, r.y) ? 't' : near(mx, r.y + r.h) ? 'b' : near(r.x, my) ? 'l' : near(r.x + r.w, my) ? 'r' :
      (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) ? 'move' : 'new';
    CROP.drag = { mode, p0: p, r0: { ...r } };
    c.setPointerCapture(ev.pointerId);
  };
  c.onpointermove = (ev) => {
    if (!CROP.drag) return;
    const p = pt(ev), d = CROP.drag, o = d.r0, MIN = 0.1;
    if (d.mode === 'move') {
      CROP.rect.x = clamp(o.x + p.x - d.p0.x, 0, 1 - o.w);
      CROP.rect.y = clamp(o.y + p.y - d.p0.y, 0, 1 - o.h);
    } else if (d.mode === 'new') {
      const x0 = Math.min(d.p0.x, p.x), y0 = Math.min(d.p0.y, p.y);
      CROP.rect = { x: x0, y: y0, w: Math.max(MIN, Math.abs(p.x - d.p0.x)), h: Math.max(MIN, Math.abs(p.y - d.p0.y)) };
    } else {
      let L = o.x, T = o.y, R = o.x + o.w, B = o.y + o.h;
      if (d.mode.includes('l')) L = clamp(p.x, 0, R - MIN);
      if (d.mode.includes('r')) R = clamp(p.x, L + MIN, 1);
      if (d.mode.includes('t')) T = clamp(p.y, 0, B - MIN);
      if (d.mode.includes('b')) B = clamp(p.y, T + MIN, 1);
      CROP.rect = { x: L, y: T, w: R - L, h: B - T };
    }
    drawCropCanvas();
  };
  c.onpointerup = () => { CROP.drag = null; };
  $('#cropApplyBtn').onclick = () => {
    const r = CROP.rect;
    const isFull = r.x < 0.005 && r.y < 0.005 && r.w > 0.99 && r.h > 0.99;
    S.P.canvas.crop = isFull ? null : { x: +r.x.toFixed(4), y: +r.y.toFixed(4), w: +r.w.toFixed(4), h: +r.h.toFixed(4) };
    if ($('#cropSetAspect').checked && CROP.ratio !== 'free') S.P.canvas.aspect = CROP.ratio;
    if ($('#cropRegenZoom').checked) regenerateAuto('已按裁剪后的画面重新生成运镜（⌘Z 可撤销）');
    else { commit(); toast(isFull ? '已恢复完整画面（⌘Z 可撤销）' : '已裁剪画面（⌘Z 可撤销）'); }
    renderInspector(); sizeCanvas(); close();
  };
}

// 在画面上拖动气泡
function initBubbleDrag() {
  let d = null;
  const toCanvas = (ev) => { const r = cv.getBoundingClientRect(); return { x: (ev.clientX - r.left) * cv.width / r.width, y: (ev.clientY - r.top) * cv.height / r.height }; };
  const hit = (p) => {
    const bv = bubbleVideo();
    if (!S.P.camera.visible || !bv) return false;
    const b = Layout.bubbleRect(cv.width, cv.height, S.P.camera, bv.videoWidth / bv.videoHeight);
    return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
  };
  let fd = null;   // 拖动镜头框
  const inFrame = (p) => frameRect && p.x >= frameRect.x && p.x <= frameRect.x + frameRect.w && p.y >= frameRect.y && p.y <= frameRect.y + frameRect.h;
  cv.addEventListener('pointermove', (ev) => {
    if (maskPointer('move', ev, toCanvas(ev))) return;
    if (fd) {
      const p = toCanvas(ev), g = S.P.zoom.segments[S.zsel];
      const half = 0.5 / (g.scale || S.P.zoom.scale);
      g.focus = {
        x: +clamp(fd.cx + (p.x - fd.px) / fd.cr.w, half, 1 - half).toFixed(4),
        y: +clamp(fd.cy + (p.y - fd.py) / fd.cr.h, half, 1 - half).toFixed(4),
      };
      delete g.auto;
      rebuildMotion(); draw(); return;
    }
    if (d) {
      const p = toCanvas(ev);
      S.P.camera.x = clamp((p.x - d.dx) / cv.width, 0, 1); S.P.camera.y = clamp((p.y - d.dy) / cv.height, 0, 1);
      draw(); return;
    }
    const q = toCanvas(ev);
    cv.style.cursor = hit(q) ? 'grab' : inFrame(q) ? 'move' : 'default';
  });
  cv.addEventListener('pointerdown', (ev) => {
    const p = toCanvas(ev);
    if (maskPointer('down', ev, p)) return;
    if (!hit(p) && inFrame(p)) {
      const r = Motion.shotRect(S.motion, S.P.zoom.segments[S.zsel]);
      fd = { px: p.x, py: p.y, cx: r.cx, cy: r.cy, cr: frameRect.cr };
      cv.setPointerCapture(ev.pointerId);
      return;
    }
    if (!hit(p)) { play(); return; }
    cv.setPointerCapture(ev.pointerId);
    d = { dx: p.x - S.P.camera.x * cv.width, dy: p.y - S.P.camera.y * cv.height };
    cv.style.cursor = 'grabbing';
  });
  cv.addEventListener('pointerup', (ev) => {
    if (maskPointer('up', ev)) return;
    if (fd) { fd = null; commit(); renderZoomPanel(); renderZoomTrack(); return; }
    if (d) { d = null; commit(); renderInspector(); cv.style.cursor = 'grab'; } });
}

// ================================================================ IP 形象
const avSrc = () => S.avSrc
  || (['live2d', 'faceswap', 'vrm'].includes(S.P.avatar?.generatedWith?.kind) ? S.P.avatar.generatedWith.kind : null)
  || (['live2d', 'faceswap', 'vrm'].includes(S.P.avatar?.autoKind) ? S.P.avatar.autoKind : 'live2d');
async function checkServer() {
  const s = await st.settings();
  S.settings = s;
  const fsSt = await st.faceSwapStatus?.().catch(() => null);
  S.faceSwapReady = !!fsSt?.ready;
  renderAvatarPanel();
}
async function generateAvatar() {
  if (S.avatarBusy) return;
  S.avatarBusy = true;
  renderAvatarPanel();
  showPanel('avatar');
  $('#avatarProgress').classList.remove('hidden');
  $('#apMsg').textContent = '准备中'; $('#apPct').textContent = ''; $('#apBar').style.width = '0%';
  const src = avSrc();
  setBadge(src === 'vrm' ? '正在生成 3D 形象…' : '正在生成 IP 形象…');
  await st.save(ID, S.P);
  const r = await st.avatarGenerate(ID, {
    source: src, style: S.live2dStyle || 'studio',
    vrmPreset: S.settings?.vrm?.preset || 'girl',
    faceImage: S.settings?.faceSwap?.path,
  });
  S.avatarBusy = false;
  $('#avatarProgress').classList.add('hidden');
  setBadge(null);
  if (!r.ok) {
    renderAvatarPanel();
    const n = $('#avatarNote'); n.className = 'note bad'; n.textContent = r.error;
    toast('生成失败：' + r.error, true);
    return;
  }
  S.P.tracks.avatar = r.project.tracks.avatar;
  S.P.camera.useAvatar = true;
  if (r.project.camera?.faces?.avatar) S.P.camera.faces = { ...(S.P.camera.faces || {}), avatar: r.project.camera.faces.avatar };   // 3D 形象渲染时已算好脸的位置
  else if (S.P.camera.faces) delete S.P.camera.faces.avatar;   // 形象换了，重新找脸
  detectFaces();
  S.P.avatar = { ...S.P.avatar, ...r.project.avatar, auto: false };
  commit();
  loadAvatarVideo();
  renderInspector(); renderTimeline();
  toast('IP 形象已生成');
}
function setBadge(text) {
  $('#stageBadge').classList.toggle('hidden', !text);
  if (text) $('#stageBadgeText').textContent = text;
}
function loadAvatarVideo() {
  if (!S.P.tracks.avatar) return;
  V.avatar.src = fileUrl(`${S.P.dir}/${S.P.tracks.avatar}`) + (st.__mock ? '' : `?v=${Date.now()}`);
  V.avatar.onloadeddata = () => { syncAux(V.screen.currentTime, true); draw(); captureAvatarThumb(); };
}
/** 「IP 形象」面板的形象封面：引擎抽一帧存成图片（file:// 视频不能在画布上截图，会被当成跨域） */
async function captureAvatarThumb() {
  const f = st.__mock ? `${S.P.dir}/avthumb/t000.jpg` : await st.avatarThumb?.(ID, S.P.avatar?.generatedWith?.at || 0);
  if (!f) return;
  const img = $('#baAvatar');
  img.onload = () => $('#baAvatarEmpty').classList.add('hidden');
  img.src = fileUrl(f) + (st.__mock ? '' : `?v=${S.P.avatar?.generatedWith?.at || 0}`);
}

/** 气泡按人脸取景：摄像头 / 形象画面里的人脸位置只算一次，存在工程里 */
async function detectFaces() {
  const f = S.P.camera.faces || {};
  const need = ['camera', 'avatar'].filter((k) => S.P.tracks[k] && !f[k]);
  if (!need.length || !st.faces) return;
  const r = await st.faces(ID, need);
  if (!r?.ok) return;
  S.P.camera.faces = { ...(S.P.camera.faces || {}), ...r.faces };
  save(); draw();
}

// ================================================================ 导出（单弹窗三阶段：pick → working → done + ETA）
function setExportPhase(phase) {
  $('#epPhasePick').classList.toggle('hidden', phase !== 'pick');
  $('#epPhaseWorking').classList.toggle('hidden', phase !== 'working');
  $('#epPhaseDone').classList.toggle('hidden', phase !== 'done');
  $('#epTitle').textContent = phase === 'working' ? '正在导出' : phase === 'done' ? '导出完成' : '导出';
  $('#epClose').classList.toggle('hidden', phase === 'working');
}
async function exportVideo() {
  if (S.playing) pause();
  setExportPhase('working');
  $('#exStageText').textContent = S.P.export?.format === 'gif' ? '正在生成 GIF…' : '正在逐帧渲染…';
  $('#exText').textContent = '合成画面并编码，保留原音轨。';
  $('#exPct').textContent = '0%'; $('#exEta').textContent = '';
  $('#exBar').style.width = '0%';
  const t0 = Date.now();
  const off = st.onExportProgress((p) => {
    const pct = Math.round(p * 100);
    $('#exBar').style.width = `${pct}%`;
    $('#exPct').textContent = `${pct}%`;
    if (p > 0.03 && p < 0.99) {
      const rem = ((Date.now() - t0) / 1000) * (1 - p) / p;
      $('#exEta').textContent = rem >= 60 ? `预计还剩 ${Math.ceil(rem / 60)} 分` : `预计还剩 ${Math.max(1, Math.ceil(rem))} 秒`;
    } else if (p >= 0.99) {
      $('#exStageText').textContent = '即将完成…'; $('#exEta').textContent = '';
    }
  });
  try {
    const subCues = buildSubtitleCues();
    const subExport = S.P.export?.srt ? {
      format: S.P.export.subFmt || 'srt',
      content: (S.P.export.subFmt === 'vtt' ? buildVtt() : buildSrt()),
    } : null;
    const exportProj = {
      ...S.P,
      pieces: pieces(),
      subtitle: S.P.subtitle?.burnIn ? { ...S.P.subtitle, cues: subCues } : S.P.subtitle,
    };
    const r = await st.exportVideo(ID, exportProj, S.motion ? Motion.toFile(S.motion, S.P.cursor, cursorHidden(), S.P.zoom.blur) : null, subExport);
    if (r.canceled) { setExportPhase('pick'); return; }
    $('#exBar').style.width = '100%';
    $('#exTitle').textContent = '导出完成';
    $('#exDonePath').textContent = r.splitFiles?.length ? `${r.filePath}（另存 ${r.splitFiles.length} 条分轨）` : r.filePath;
    setExportPhase('done');
    $('#exReveal').onclick = () => { st.revealFile(r.filePath); closeExportPanel(); };
  } catch (e) {
    setExportPhase('pick');
    toast('导出失败：' + e.message, true);
  } finally { off(); }
}

// ================================================================ 导出面板
const RES = [['2160', '4K'], ['1440', '2K'], ['1080', '1080p'], ['720', '720p']];
const EP_ASPECTS = [['16:9', '16:9'], ['9:16', '9:16'], ['3:4', '3:4'], ['4:5', '4:5'], ['source', '跟随源']];
const PRESETS = {
  bilibili: { aspect: 'source', res: '1080', format: 'mp4' },
  xhs: { aspect: '9:16', res: '1080', format: 'mp4' },
  wechat: { aspect: '16:9', res: '720', format: 'mp4' },
  gif: { aspect: 'source', format: 'gif' },
};
const GIF_MAX = 15, GIF_LONG = 960;
// aspect 只决定导出文件的比例，不改编辑器里的画布；每次打开面板时取编辑器当前比例
const EX = { preset: null, aspect: 'source', res: '1080', format: 'mp4', fps: 0, quality: 'standard', hevc: false, adv: false, srt: false, subFmt: 'srt', splitScreen: false, splitCam: false };

/** 当前选项下的短边基准与输出尺寸 */
function exportSize() {
  const { w, h } = effSrcSize();
  const aspect = EX.aspect;
  if (EX.format === 'gif') {
    const c = Layout.canvasSize(w, h, aspect, 1080);
    const base = Math.round(1080 * Math.min(1, GIF_LONG / Math.max(c.w, c.h)));
    return { base, ...Layout.canvasSize(w, h, aspect, base) };
  }
  const base = EX.res === 'orig' ? Math.min(w, h) : Number(EX.res);
  return { base, ...Layout.canvasSize(w, h, aspect, base) };
}
/** GIF 范围（剪辑时间）：有选区用选区，否则最后 15 秒；最长 15 秒 */
function gifRange() {
  const T = total();
  let [a, b] = S.sel || [Math.max(0, T - GIF_MAX), T];
  const cut = b - a > GIF_MAX;
  if (cut) b = a + GIF_MAX;
  return { a, b, cut, fromSel: !!S.sel };
}
const fmt2 = (s) => { const m = Math.floor(s / 60); return `${m}:${(s - m * 60).toFixed(2).padStart(5, '0')}`; };

function applyPreset(k) {
  const p = PRESETS[k];
  EX.preset = k;
  if (p.res) EX.res = p.res;
  EX.format = p.format;
  EX.aspect = p.aspect;
  renderExportPanel();
}

function renderExportPanel() {
  const { w, h } = srcSize();
  const aspect = EX.aspect;
  if (EX.res === 'orig' && aspect !== 'source') EX.res = '1080';
  $('#epSrc').textContent = `源 ${w}×${h}`;
  $$('#epPresets button').forEach((b) => b.classList.toggle('on', b.dataset.preset === EX.preset));
  // 比例：编辑器里若用了 1:1 / 4:3，也放进来
  const list = EP_ASPECTS.some(([k]) => k === aspect) ? EP_ASPECTS : [...EP_ASPECTS.slice(0, 4), [aspect, aspect], EP_ASPECTS[4]];
  $('#epAspect').innerHTML = list.map(([k, l]) => `<button data-aspect="${k}" class="${k === aspect ? 'on' : ''}">${l}</button>`).join('');
  $$('#epAspect button').forEach((b) => (b.onclick = () => { EX.aspect = b.dataset.aspect; renderExportPanel(); }));
  // 分辨率
  const gif = EX.format === 'gif', prores = EX.format === 'prores';
  const res = aspect === 'source' ? [...RES, ['orig', '原始']] : RES;
  $('#epRes').innerHTML = res.map(([k, l]) => `<button data-res="${k}" class="${k === EX.res ? 'on' : ''}">${l}</button>`).join('');
  $$('#epRes button').forEach((b) => (b.onclick = () => { EX.res = b.dataset.res; renderExportPanel(); }));
  const out = exportSize();
  $('#epResRow').classList.toggle('hidden', gif);
  $('#epOut').textContent = `输出 ${out.w}×${out.h}`;
  $('#epOutGif').textContent = gif ? `输出 ${out.w}×${out.h}` : '';
  // 格式
  $$('#epFormat button').forEach((b) => b.classList.toggle('on', b.dataset.format === EX.format));
  let hint = '';
  if (gif) {
    const r = gifRange();
    hint = `只导 ${fmt2(r.a)}–${fmt2(r.b)} (${(r.b - r.a).toFixed(1)} 秒) · 15fps · ` +
      (r.cut ? `选区超过 ${GIF_MAX} 秒，只导前 ${GIF_MAX} 秒` : r.fromSel ? '在时间轴上重新框选可改范围' : '在时间轴上框选可改范围');
  } else if (prores) hint = '导出 .mov（ProRes 422），体积很大，适合交给其他软件做后期。';
  $('#epFormatHint').textContent = hint;
  // 高级
  $('#epAdvWrap').classList.toggle('hidden', gif);
  $('#epAdvToggle').classList.toggle('open', EX.adv);
  $('#epAdv').classList.toggle('hidden', !EX.adv);
  $$('#epFps button').forEach((b) => b.classList.toggle('on', Number(b.dataset.fps) === EX.fps));
  $$('#epQuality button').forEach((b) => b.classList.toggle('on', b.dataset.q === EX.quality));
  $('#epQualityRow').classList.toggle('hidden', prores);
  $('#epHevcRow').classList.toggle('hidden', EX.format !== 'mp4');
  $('#epSrtRow').classList.toggle('hidden', gif || !S.words?.length);
  $('#epSrt').checked = !!EX.srt;
  $$('#epSubFmt button').forEach((b) => b.classList.toggle('on', b.dataset.sf === (EX.subFmt || 'srt')));
  $('#epSplitRow').classList.toggle('hidden', EX.format !== 'mp4');
  $('#epSplitScreen').checked = !!EX.splitScreen;
  $('#epSplitCamWrap').classList.toggle('hidden', !S.P.tracks.camera);
  $('#epSplitCam').checked = !!EX.splitCam && !!S.P.tracks.camera;
  $('#epHevc').checked = EX.hevc;
  $('#epGo').textContent = gif ? '导出 GIF' : '导出视频';
}

async function openExportPanel() {
  if (S.playing) pause();
  try {
    const { aspect, preset, ...prefs } = (await st.settings())?.exportPrefs || {};
    Object.assign(EX, prefs);
  } catch { /* 用默认值 */ }
  EX.aspect = S.P.canvas.aspect;
  EX.preset = null;
  setExportPhase('pick');
  renderExportPanel();
  $('#exportPanel').classList.remove('hidden');
}
const closeExportPanel = () => $('#exportPanel').classList.add('hidden');
const exportPanelOpen = () => !$('#exportPanel').classList.contains('hidden');

function bindExportPanel() {
  $('#epClose').onclick = closeExportPanel;
  $('#exportPanel').onclick = (e) => { if (e.target.id === 'exportPanel') closeExportPanel(); };
  $$('#epPresets button').forEach((b) => (b.onclick = () => applyPreset(b.dataset.preset)));
  $$('#epFormat button').forEach((b) => (b.onclick = () => { EX.format = b.dataset.format; renderExportPanel(); }));
  $('#epAdvToggle').onclick = () => { EX.adv = !EX.adv; renderExportPanel(); };
  $$('#epFps button').forEach((b) => (b.onclick = () => { EX.fps = Number(b.dataset.fps); renderExportPanel(); }));
  $$('#epQuality button').forEach((b) => (b.onclick = () => { EX.quality = b.dataset.q; renderExportPanel(); }));
  $('#epHevc').onchange = (e) => { EX.hevc = e.target.checked; };
  $('#epSrt').onchange = (e) => { EX.srt = e.target.checked; };
  $$('#epSubFmt button').forEach((b) => (b.onclick = () => { EX.subFmt = b.dataset.sf; renderExportPanel(); }));
  $('#epSplitScreen').onchange = (e) => { EX.splitScreen = e.target.checked; };
  $('#epSplitCam').onchange = (e) => { EX.splitCam = e.target.checked; };
  $('#epGo').onclick = () => {
    const gif = EX.format === 'gif';
    const out = exportSize();
    const r = gif ? gifRange() : null;
    const splitTracks = [];
    if (EX.format === 'mp4') {
      if (EX.splitScreen) splitTracks.push('screen');
      if (EX.splitCam && S.P.tracks.camera) splitTracks.push('camera');
    }
    S.P.export = {
      aspect: EX.aspect, height: out.base, fps: gif ? 15 : EX.fps, format: EX.format,
      codec: EX.format === 'mp4' && EX.hevc ? 'hevc' : 'h264', quality: EX.quality,
      range: r ? [r.a, r.b] : null,
      srt: !gif && !!EX.srt && !!S.words?.length,
      subFmt: EX.subFmt || 'srt',
      splitTracks,
    };
    st.settings({ exportPrefs: { ...EX } }).catch(() => {});
    exportVideo();
  };
}


// ================================================================ 文字稿与删停顿
// 文字稿里的词时间是音轨自己的时间，加上 offsets[音轨] 得到屏幕轨素材时间；剪辑都按素材时间做。
const FILLERS = new Set(['嗯', '嗯嗯', '啊', '啊啊', '呃', '呃呃', '额', '额额', '唔', '哦', '噢', '呐', 'um', 'uh', 'umm', 'uhm', 'erm', 'hmm', 'mm']);
const PAD = 0.25;   // 删停顿时两边各留的时间，避免把字头字尾剪掉
const normWord = (w) => w.replace(/[\s，。！？、,.!?…~～]/g, '').toLowerCase();
function buildWords() {
  const T = S.data.transcript;
  S.words = [];
  if (!T?.segments) return;
  const off = S.P.offsets[T.track] || 0;
  T.segments.forEach((sg, si) => (sg.words || []).forEach((w) => {
    const text = (T.language === 'zh' ? w.word.trim() : w.word);
    if (!text.trim()) return;
    S.words.push({ i: S.words.length, seg: si, t0: w.start + off, t1: w.end + off, text, filler: FILLERS.has(normWord(w.word)) });
  }));
}
/** 词是否已被剪掉：词中点不在任何保留片段里 */
const wordCut = (w) => segAt((w.t0 + w.t1) / 2) < 0;
/** 一组素材时间区间与当前保留片段相交的总时长 */
function keptLength(ranges) {
  let sum = 0;
  for (const [x0, x1] of ranges) for (const [a, b] of segs()) sum += Math.max(0, Math.min(b, x1) - Math.max(a, x0));
  return sum;
}
/** 从保留片段里减去若干素材时间区间（一步可撤销） */
function cutSource(ranges, what) {
  const before = total();
  let out = segs().map((x) => [...x]);
  for (const [x0, x1] of ranges) {
    if (x1 - x0 < 0.02) continue;
    const next = [];
    for (const [a, b] of out) {
      if (x1 <= a || x0 >= b) { next.push([a, b]); continue; }
      if (x0 > a + 0.03) next.push([a, x0]);
      if (x1 < b - 0.03) next.push([x1, b]);
    }
    out = next;
  }
  // 两次剪切之间留下的零点几秒碎片（比如删停顿和删口头禅挨着）一起去掉，免得成片里闪一下
  const slim = out.filter(([a, b]) => b - a >= 0.25);
  if (slim.length) out = slim;
  if (!out.length || out.reduce((t, [a, b]) => t + b - a, 0) < 0.3) { toast('不能把整段都删掉', true); return 0; }
  S.P.segments = out;
  const removed = before - total();
  if (removed < 0.01) { toast('没有可删的内容'); return 0; }
  S.sel = null; S.tsel = null;
  commit(); renderTimeline(); renderTranscript();
  seekEdit(Math.min(s2e(V.screen.currentTime), total() - 0.05));
  toast(`已删除${what || ''} ${removed.toFixed(1)} 秒，⌘Z 可撤销`);
  return removed;
}

/** 停顿：有文字稿按词间空隙找；没有就按音量找；支持自定义保留气口（breath） */
function findPauses(th, breath = S.P.textCut?.breath ?? 0.15) {
  const out = [];
  if (S.words?.length) {
    const ws = S.words;
    const first = ws[0], last = ws[ws.length - 1];
    if (first.t0 - 0 > th) out.push([0, first.t0 - breath]);
    for (let i = 1; i < ws.length; i++) {
      const g0 = ws[i - 1].t1, g1 = ws[i].t0;
      if (g1 - g0 > th) out.push([g0 + breath, g1 - breath]);
    }
    if (S.P.duration - last.t1 > th) out.push([last.t1 + breath, S.P.duration]);
  } else {
    const k = S.data.waves.mic ? 'mic' : S.data.waves.system ? 'system' : null;
    const w = k && S.data.waves[k];
    if (!w) return out;
    const off = S.P.offsets[k] || 0, n = w.peaks.length, dt = w.duration / n;
    const level = 0.06 * Math.max(...w.peaks, 0.01);
    let run = -1;
    for (let i = 0; i <= n; i++) {
      const quiet = i < n && w.peaks[i] < level;
      if (quiet && run < 0) run = i;
      if (!quiet && run >= 0) {
        const a = run * dt + off, b = i * dt + off;
        if (b - a > th) out.push([a + breath, b - breath]);
        run = -1;
      }
    }
  }
  return out.map(([a, b]) => [a, b]).filter(([a, b]) => b - a > 0.05 && keptLength([[a, b]]) > 0.05);
}
const findFillers = () => (S.words || []).filter((w) => w.filler && !wordCut(w)).map((w) => [w.t0 - 0.04, w.t1 + 0.04]);

function renderTextTools() {
  const has = !!S.words?.length;
  $('#tsEmpty').classList.toggle('hidden', has);
  $('#tsBody').classList.toggle('hidden', !has);
  $('#tsFixCard')?.classList.toggle('hidden', !has);
  const empty = !!S.data.transcript && !has;
  $('#tsGen span').textContent = empty ? '重新识别' : '开始转录';
  $('#tsGenHint').textContent = empty ? '上次识别没有听到说话（只有静音或噪声）。删停顿会按音量判断。'
    : '使用 macOS 系统 SpeechAnalyzer 本机离线转录，录音不离开电脑。';
  const th = S.P.textCut.pause ?? 1.0, br = S.P.textCut.breath ?? 0.15;
  const el = $('#tsPause'); el.value = th; fill(el); $('#tsPauseVal').textContent = `${th.toFixed(1)} 秒`;
  const bel = $('#tsBreath'); if (bel) { bel.value = br; fill(bel); $('#tsBreathVal').textContent = `${br.toFixed(2)} 秒`; }
  const ps = findPauses(th, br), fs = findFillers();
  const incF = !!$('#tsIncludeFillers')?.checked;
  const combined = incF ? [...ps, ...fs] : ps;
  const len = keptLength(combined);
  $('#tsFillerWrap')?.classList.toggle('hidden', !has);
  if ($('#tsFillerLabel')) $('#tsFillerLabel').textContent = `同时删口癖（${fs.length} 处）`;
  if ($('#tsPauseBadge')) $('#tsPauseBadge').textContent = combined.length ? `${combined.length} 处 · 省 ${len.toFixed(1)}s` : '无停顿';
  $('#tsPauseHint').textContent = combined.length
    ? `将删 ${combined.length} 处，共省 ${len.toFixed(1)} 秒（⌘Z 可一步撤销）。${has ? '' : '当前按静音段判断。'}`
    : `没有可删的停顿。${has ? '' : '（还没转录，当前按静音段判断）'}`;
  $('#tsPauseGo').disabled = !combined.length;
  updateFixMatchCount();
}
function updateFixMatchCount() {
  const from = $('#tsFixFrom')?.value || '';
  const el = $('#tsFixCount');
  if (!el) return;
  if (!from || !S.data.transcript?.segments) { el.textContent = ''; return; }
  let n = 0;
  for (const seg of S.data.transcript.segments) {
    if (seg.text?.includes(from)) n += seg.text.split(from).length - 1;
  }
  el.textContent = n ? `找到 ${n} 处` : '未找到';
}
let tsNow = -1;
function renderTranscript() {
  renderTextTools();
  const box = $('#tsText');
  if (!S.words?.length) { box.innerHTML = ''; return; }
  const T = S.data.transcript, html = [];
  let cur = -1, cutN = 0, prev = null;
  for (const w of S.words) {
    if (w.seg !== cur) {
      if (cur >= 0) html.push('</p>');
      cur = w.seg;
      html.push(`<p><span class="ts-time">${fmt(w.t0)}</span>`);
    } else if (prev && w.t0 - prev.t1 > 1) {
      const c = wordCut({ t0: prev.t1, t1: w.t0 }) ? ' cut' : '';
      html.push(`<span class="ts-gap${c}">停 ${(w.t0 - prev.t1).toFixed(1)}s</span>`);
    }
    const cut = wordCut(w); if (cut) cutN++;
    const esc = w.text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    html.push(`<span class="w${cut ? ' cut' : ''}${w.filler ? ' filler' : ''}" data-i="${w.i}">${esc}</span>`);
    prev = w;
  }
  html.push('</p>');
  box.innerHTML = html.join('');
  tsNow = -1;
  $('#tsStat').textContent = `${S.words.length} 个词${cutN ? `，已剪掉 ${cutN} 个` : ''} · ${T.model || '本机识别'}`;
  renderTsSel();
}
/** 播放时高亮当前的词 */
function highlightWord() {
  if (!S.words?.length || S.panel !== 'text') return;
  const t = V.screen.currentTime;
  let i = S.words.findIndex((w) => t >= w.t0 && t < w.t1 + 0.05);
  if (i === tsNow) return;
  $('#tsText .w.now')?.classList.remove('now');
  tsNow = i;
  if (i >= 0) {
    const el = $(`#tsText .w[data-i="${i}"]`);
    el?.classList.add('now');
    if (S.playing && el) { const r = el.getBoundingClientRect(), pr = $('.panels').getBoundingClientRect(); if (r.top < pr.top + 60 || r.bottom > pr.bottom - 40) el.scrollIntoView({ block: 'center' }); }
  }
}
/** 文字选区 → 词的范围 */
function readTsSelection() {
  const sel = window.getSelection();
  S.tsel = null;
  if (sel && !sel.isCollapsed && $('#tsText').contains(sel.anchorNode)) {
    const ids = [...$('#tsText').querySelectorAll('.w')].filter((el) => sel.containsNode(el, true)).map((el) => Number(el.dataset.i));
    if (ids.length) S.tsel = [Math.min(...ids), Math.max(...ids)];
  }
  renderTsSel();
}
function positionTsFloatPop() {
  const pop = $('#tsFloatPop');
  if (!pop || pop.classList.contains('hidden')) return;
  const sel = window.getSelection();
  let rect = null;
  if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
    rect = sel.getRangeAt(0).getBoundingClientRect();
  } else if (S.tsel) {
    const el = $(`#tsText .w[data-i="${S.tsel[0]}"]`);
    if (el) rect = el.getBoundingClientRect();
  }
  if (!rect || (!rect.width && !rect.height)) return;
  const pw = pop.offsetWidth || 200, ph = pop.offsetHeight || 38;
  const left = Math.max(12, Math.min(window.innerWidth - pw - 12, rect.left + rect.width / 2 - pw / 2));
  const top = rect.top - ph - 8 > 48 ? rect.top - ph - 8 : Math.min(window.innerHeight - ph - 12, rect.bottom + 8);
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

function renderTsSel() {
  const pop = $('#tsFloatPop'), bar = $('#tsActionBar'), b = $('#tsDelSel'), rb = $('#tsRestoreSel');
  if (!S.tsel) {
    if (!pendingEditRange) pop?.classList.add('hidden');
    return;
  }
  const [i0, i1] = S.tsel;
  const slice = S.words.slice(i0, i1 + 1);
  const n = slice.reduce((t, w) => t + w.text.trim().length, 0);
  const hasCut = slice.some((w) => wordCut(w));
  pop?.classList.remove('hidden');
  bar?.classList.remove('hidden');
  $('#tsEditBox')?.classList.add('hidden');
  b.querySelector('span').textContent = `删 ${n} 字`;
  rb?.classList.toggle('hidden', !hasCut);
  requestAnimationFrame(positionTsFloatPop);
}
function restoreTsSelection() {
  if (!S.tsel) return;
  const [i0, i1] = S.tsel;
  const x0 = S.words[i0].t0, x1 = S.words[i1].t1;
  // 把 [x0, x1] 并回 S.P.segments（合并重叠/相邻段）
  const all = [...segs(), [x0, x1]].sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [a, b] of all) {
    if (merged.length && a <= merged[merged.length - 1][1] + 0.05) {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], b);
    } else merged.push([a, b]);
  }
  S.P.segments = merged;
  window.getSelection()?.removeAllRanges();
  S.tsel = null;
  commit(); renderAll();
  toast('已恢复所选文字（⌘Z 可撤销）');
}
function deleteTsSelection() {
  if (!S.tsel) return;
  const [i0, i1] = S.tsel;
  const a = S.words[i0], b = S.words[i1];
  // 选区紧贴前后的空隙也一起剪掉一半，免得留下一截停顿
  const prev = S.words[i0 - 1], next = S.words[i1 + 1];
  const x0 = prev ? Math.max(prev.t1, a.t0 - Math.min(0.3, (a.t0 - prev.t1) / 2)) : a.t0;
  const x1 = next ? Math.min(next.t0, b.t1 + Math.min(0.3, (next.t0 - b.t1) / 2)) : b.t1;
  window.getSelection()?.removeAllRanges();
  cutSource([[x0, x1]], '选中的文字');
}

/** 字幕条（成片时间）：烧录字幕预览、Export.swift、SRT、VTT 共用 */
function buildSubtitleCues() {
  if (!S.words?.length) return [];
  const kept = S.words.filter((w) => !wordCut(w));
  const cues = [];
  let c = null;
  const zh = String(S.data.transcript?.language || 'zh').startsWith('zh');
  for (const w of kept) {
    const e0 = s2e(w.t0), e1 = s2e(w.t1);
    const brk = !c || w.seg !== c.seg || e0 - c.end > 0.6 || c.text.length >= 16 || e1 - c.start > 3.5 || /[。！？.!?]$/.test(c.text);
    if (brk) { c = { seg: w.seg, start: e0, end: e1, text: '' }; cues.push(c); }
    c.end = Math.max(e1, c.start + 0.25);
    c.text += zh ? w.text.trim() : (c.text ? ' ' : '') + w.text.trim();
  }
  return cues.map((q) => ({ start: +q.start.toFixed(3), end: +Math.max(q.end, q.start + 0.3).toFixed(3), text: q.text.trim().replace(/[，,]$/, '') })).filter((q) => q.text);
}

function buildSrt() {
  const cues = buildSubtitleCues();
  if (!cues.length) return null;
  const ts = (x) => { const ms = Math.round(x * 1000), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s2 = Math.floor(ms / 1000) % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s2).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
  return cues.map((q, i) => `${i + 1}\n${ts(q.start)} --> ${ts(q.end)}\n${q.text}\n`).join('\n');
}

function buildVtt() {
  const cues = buildSubtitleCues();
  if (!cues.length) return null;
  const ts = (x) => { const ms = Math.round(x * 1000), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s2 = Math.floor(ms / 1000) % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s2).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`; };
  return 'WEBVTT\n\n' + cues.map((q) => `${ts(q.start)} --> ${ts(q.end)}\n${q.text}\n`).join('\n');
}

let lastTranscriptBackup = null;
function replaceTranscriptText() {
  const from = $('#tsFixFrom').value, to = $('#tsFixTo').value;
  if (!from || !S.data.transcript?.segments) return;
  lastTranscriptBackup = JSON.stringify(S.data.transcript);
  let count = 0;
  for (const seg of S.data.transcript.segments) {
    if (seg.text && seg.text.includes(from)) {
      seg.text = seg.text.split(from).join(to);
    }
    if (Array.isArray(seg.words)) {
      for (const w of seg.words) {
        if (w.word && w.word.includes(from)) {
          count += w.word.split(from).length - 1;
          w.word = w.word.split(from).join(to);
        }
      }
      for (let i = 0; i < seg.words.length; i++) {
        let acc = '';
        for (let j = i; j < Math.min(seg.words.length, i + 8); j++) {
          acc += seg.words[j].word || '';
          if (acc === from) {
            count++;
            seg.words[i].word = to;
            seg.words[i].end = seg.words[j].end;
            seg.words.splice(i + 1, j - i);
            break;
          }
          if (!from.startsWith(acc)) break;
        }
      }
    }
  }
  if (!count) { toast(`没有找到「${from}」`); return; }
  S.data.transcript.fixes = [...(S.data.transcript.fixes || []), { from, to }];
  st.saveTranscript?.(ID, S.data.transcript);
  buildWords(); renderTranscript(); draw();
  $('#tsFixFrom').value = ''; $('#tsFixTo').value = '';
  $('#tsFixUndo')?.classList.remove('hidden');
  updateFixMatchCount();
  toast(`已把 ${count} 处「${from}」改成「${to}」`);
}

async function generateTranscript() {
  $('#tsErr').textContent = '';
  $('#tsGen').disabled = true;
  $('#tsProgress').classList.remove('hidden');
  const off = st.onTranscribeProgress((p) => {
    $('#tsMsg').textContent = p.message; $('#tsPct').textContent = `${Math.round(p.progress * 100)}%`;
    $('#tsBar').style.width = `${Math.round(p.progress * 100)}%`;
  });
  const lang = $('#tsLang')?.value || 'zh-CN';
  const r = await st.transcribe(ID, { mode: 'local', language: lang });
  off();
  $('#tsGen').disabled = false;
  $('#tsProgress').classList.add('hidden');
  if (!r.ok) { $('#tsErr').textContent = r.error; return; }
  S.data.transcript = r.transcript;
  S.P.transcript = { file: 'transcript.json', track: r.transcript.track, at: Date.now() };
  buildWords(); renderTranscript(); draw();
  toast(`文字稿已生成：${S.words.length} 个词`);
}
function editWordRange(i0, i1, replacement) {
  const T = S.data.transcript;
  if (!T?.segments || replacement === null) return;
  const ws = S.words.slice(i0, i1 + 1);
  if (!ws.length) return;
  const origText = ws.map((w) => w.text).join('');
  if (replacement === origText) return;
  lastTranscriptBackup = JSON.stringify(T);
  // 定位并更新对应 segment.words（保留起止时间，避免破坏字幕同步）
  let cursor = 0;
  const segMap = [];
  for (let si = 0; si < T.segments.length; si++) {
    const sw = T.segments[si].words || [];
    for (let wi = 0; wi < sw.length; wi++) {
      const txt = (T.language === 'zh' ? sw[wi].word.trim() : sw[wi].word);
      if (!txt.trim()) continue;
      segMap.push({ si, wi });
      cursor++;
    }
  }
  const first = segMap[i0], last = segMap[i1];
  if (!first || !last) return;
  if (first.si === last.si) {
    const sw = T.segments[first.si].words;
    sw[first.wi].word = replacement;
    sw[first.wi].end = sw[last.wi].end;
    if (last.wi > first.wi) sw.splice(first.wi + 1, last.wi - first.wi);
    T.segments[first.si].text = sw.map((x) => x.word).join('');
  } else {
    // 跨段选区：把替换文字放到首词，其余置空
    const sw0 = T.segments[first.si].words;
    sw0[first.wi].word = replacement;
    for (let k = i0 + 1; k <= i1; k++) {
      const m = segMap[k];
      if (m) T.segments[m.si].words[m.wi].word = '';
    }
    for (let si = first.si; si <= last.si; si++) {
      T.segments[si].words = (T.segments[si].words || []).filter((x) => x.word.trim());
      T.segments[si].text = T.segments[si].words.map((x) => x.word).join('');
    }
  }
  S.tsel = null;
  window.getSelection()?.removeAllRanges();
  st.saveTranscript?.(ID, T);
  buildWords(); renderTranscript(); draw();
  $('#tsFixUndo')?.classList.remove('hidden');
  toast(`已修改为「${replacement}」`);
}

let pendingEditRange = null;
function openTsEditBox() {
  if (!S.tsel) return;
  const [i0, i1] = S.tsel;
  pendingEditRange = [i0, i1];
  const orig = S.words.slice(i0, i1 + 1).map((w) => w.text).join('');
  const pop = $('#tsFloatPop'), bar = $('#tsActionBar'), box = $('#tsEditBox'), inp = $('#tsEditInput');
  if (!box || !inp) return;
  inp.value = orig;
  pop?.classList.remove('hidden');
  bar?.classList.add('hidden');
  box.classList.remove('hidden');
  requestAnimationFrame(() => { positionTsFloatPop(); inp.focus(); inp.select(); });
}
function commitTsEditBox() {
  const inp = $('#tsEditInput');
  if (!pendingEditRange || !inp) return;
  const [i0, i1] = pendingEditRange;
  const val = inp.value.trim();
  pendingEditRange = null;
  $('#tsEditBox')?.classList.add('hidden');
  $('#tsFloatPop')?.classList.add('hidden');
  if (val) editWordRange(i0, i1, val);
}
function closeTsEditBox() {
  pendingEditRange = null;
  $('#tsEditBox')?.classList.add('hidden');
  $('#tsFloatPop')?.classList.add('hidden');
}

function inlineEditWord(el) {
  const idx = Number(el.dataset.i);
  const w = S.words[idx];
  if (!w) return;
  const inp = document.createElement('input');
  inp.type = 'text';
  inp.value = w.text;
  inp.style.cssText = 'width:' + Math.max(48, w.text.length * 16 + 18) + 'px;font:inherit;color:#fff;background:#26262c;border:1px solid var(--accent);border-radius:4px;padding:0 4px;outline:none;';
  el.replaceWith(inp);
  inp.focus();
  inp.select();
  let done = false;
  const finish = (saveIt) => {
    if (done) return;
    done = true;
    const val = inp.value.trim();
    if (saveIt && val && val !== w.text) editWordRange(idx, idx, val);
    else renderTranscript();
  };
  inp.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
    else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
  });
  inp.addEventListener('blur', () => finish(true));
}

function bindTextPanel() {
  $('#tsGen').onclick = generateTranscript;
  $('#tsRegen').onclick = () => { if (confirm('重新识别会覆盖现在的文字稿（已经剪掉的内容不受影响，查找替换规则会自动重放），继续吗？')) { S.words = []; renderTranscript(); generateTranscript(); } };
  $('#tsCancel').onclick = () => st.transcribeCancel(ID);
  $('#tsPauseToggle').onclick = () => { $('#tsPauseToggle').classList.toggle('open'); $('#tsPauseDrawer').classList.toggle('hidden'); };
  $('#tsFixToggle').onclick = () => { $('#tsFixToggle').classList.toggle('open'); $('#tsFixDrawer').classList.toggle('hidden'); };
  $('#tsPause').oninput = (e) => { S.P.textCut.pause = Number(e.target.value); renderTextTools(); };
  $('#tsPause').ondblclick = (e) => { e.target.value = 1; e.target.oninput(e); };
  $('#tsBreath').oninput = (e) => { S.P.textCut.breath = Number(e.target.value); renderTextTools(); };
  $('#tsBreath').ondblclick = (e) => { e.target.value = 0.15; e.target.oninput(e); };
  $('#tsIncludeFillers').onchange = () => renderTextTools();
  $('#tsPauseGo').onclick = () => {
    const ps = findPauses(S.P.textCut.pause ?? 1, S.P.textCut.breath ?? 0.15);
    const all = $('#tsIncludeFillers').checked ? [...ps, ...findFillers()] : ps;
    cutSource(all, '停顿');
  };
  $('#tsEditSel')?.addEventListener('click', openTsEditBox);
  $('#tsEditSave')?.addEventListener('click', commitTsEditBox);
  $('#tsEditCancel')?.addEventListener('click', closeTsEditBox);
  $('#tsEditInput')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); commitTsEditBox(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); closeTsEditBox(); }
  });
  $('#tsDelSel').onclick = deleteTsSelection;
  $('#tsRestoreSel').onclick = restoreTsSelection;
  $('#tsFixFrom').oninput = updateFixMatchCount;
  $('#tsFixGo').onclick = replaceTranscriptText;
  $('#tsFixUndo').onclick = () => {
    if (!lastTranscriptBackup) return;
    S.data.transcript = JSON.parse(lastTranscriptBackup);
    lastTranscriptBackup = null;
    $('#tsFixUndo').classList.add('hidden');
    st.saveTranscript?.(ID, S.data.transcript);
    buildWords(); renderTranscript(); draw();
    toast('已撤回上次文字修改');
  };
  $('#subBurn').onchange = (e) => { S.P.subtitle.burnIn = e.target.checked; commit(); renderSubtitleOpts(); draw(); };
  $$('#subPos button').forEach((b) => (b.onclick = () => { S.P.subtitle.position = b.dataset.p; commit(); renderSubtitleOpts(); draw(); }));
  $$('#subSize button').forEach((b) => (b.onclick = () => { S.P.subtitle.size = b.dataset.s; commit(); renderSubtitleOpts(); draw(); }));
  $('#subBg').onchange = (e) => { S.P.subtitle.bg = e.target.checked; commit(); renderSubtitleOpts(); draw(); };
  const box = $('#tsText');
  box.addEventListener('mouseup', () => setTimeout(readTsSelection, 0));
  document.addEventListener('mousedown', (ev) => {
    if (!ev.target.closest('#tsFloatPop') && !ev.target.closest('#tsText')) {
      if (pendingEditRange) closeTsEditBox();
      else { S.tsel = null; $('#tsFloatPop')?.classList.add('hidden'); }
    }
  });
  $('.panels')?.addEventListener('scroll', () => { if (!$('#tsFloatPop')?.classList.contains('hidden')) positionTsFloatPop(); });
  box.addEventListener('dblclick', (ev) => {
    const el = ev.target.closest('.w');
    if (!el) return;
    ev.stopPropagation();
    inlineEditWord(el);
  });
  box.addEventListener('click', (ev) => {
    const el = ev.target.closest('.w');
    if (!el || !window.getSelection().isCollapsed) return;
    const w = S.words[Number(el.dataset.i)];
    if (S.playing) pause();
    seekSrc(w.t0 + 0.01);
    if (wordCut(w)) toast('这个词已经被剪掉了，⌘Z 可以撤销');
  });
}

// ================================================================ 区间轨（变速、打码共用）
// 区间按素材时间存 {a, b, …}，显示在剪辑后的时间轴上（被剪掉的部分不显示）；点选、拖动、拖两端改长短。
// 拖动时用按下那一刻的时间映射换算，变速块改长短时时间轴本身也在变，不冻结会越拖越飘。
function rangeTrack(o) {
  let d = null;
  function render() {
    const box = o.el;
    box.innerHTML = '';
    o.list().forEach((g, idx) => {
      for (const [a, b] of segs()) {
        const x0 = Math.max(a, g.a), x1 = Math.min(b, g.b);
        if (x1 <= x0) continue;
        const el = document.createElement('div');
        el.className = `rb ${o.cls}${idx === o.sel() ? ' on' : ''}`;
        el.style.left = `${s2e(x0) * pps()}px`;
        el.style.width = `${Math.max(6, (s2e(x1) - s2e(x0)) * pps())}px`;
        el.innerHTML = `<i class="grip l"></i>${o.label(g)}<i class="grip r"></i>`;
        el.title = o.title;
        el.addEventListener('pointerdown', (ev) => {
          ev.stopPropagation();
          if (S.playing) pause();
          if (o.sel() !== idx) o.select(idx);
          const mode = ev.target.classList.contains('l') ? 'l' : ev.target.classList.contains('r') ? 'r' : 'move';
          const ps = pieces().map((x) => [...x]);
          d = { idx, mode, x0: ev.clientX, a: g.a, b: g.b, ps, ea: s2eIn(ps, g.a), eb: s2eIn(ps, g.b), T: total(), moved: false };
          try { box.setPointerCapture(ev.pointerId); } catch { /* 合成事件没有真实指针 */ }
        });
        box.appendChild(el);
      }
    });
  }
  o.el.addEventListener('pointermove', (ev) => {
    if (!d) return;
    if (!d.moved && Math.abs(ev.clientX - d.x0) < 3) return;
    d.moved = true;
    const dt = (ev.clientX - d.x0) / pps();
    const list = o.list(), g = list[d.idx];
    let lo = 0, hi = S.P.duration;
    if (o.exclusive) { const pv = list[d.idx - 1], nx = list[d.idx + 1]; if (pv) lo = pv.b; if (nx) hi = nx.a; }
    const MIN = 0.3, at = (e) => e2sIn(d.ps, clamp(e, 0, d.T));
    if (d.mode === 'move') {
      const len = d.b - d.a, a = clamp(at(d.ea + dt), lo, hi - len);
      g.a = +a.toFixed(3); g.b = +(a + len).toFixed(3);
    } else if (d.mode === 'l') g.a = +clamp(at(d.ea + dt), lo, g.b - MIN).toFixed(3);
    else g.b = +clamp(at(d.eb + dt), g.a + MIN, hi).toFixed(3);
    delete g.auto;
    o.changed();
    seekSrc(d.mode === 'r' ? g.b - 0.05 : g.a + 0.05);
  });
  const end = () => { if (d) { if (d.moved) commit(); d = null; } };
  o.el.addEventListener('pointerup', end);
  o.el.addEventListener('pointercancel', end);
  return { render };
}
/** 取消时间轴上运镜 / 变速 / 打码的选中 */
function clearPicks() {
  if (S.zsel < 0 && S.ssel < 0 && S.msel < 0) return;
  S.zsel = S.ssel = S.msel = -1;
  renderZoomTrack(); renderZoomPanel(); speedTrack.render(); maskTrack.render(); renderSpeedPanel(); renderMaskPanel(); draw();
}
/** 新区间的素材时间范围：有选区用选区，否则从播放头起 len 秒 */
function newRange(len) {
  if (S.sel && S.sel[1] - S.sel[0] > 0.2) { const r = [e2s(S.sel[0]), e2s(S.sel[1])]; S.sel = null; renderSel(); return r; }
  const t = V.screen.currentTime, D = S.P.duration;
  const a = Math.max(0, Math.min(t, D - 0.5));
  return [a, Math.min(D, a + len)];
}

// ================================================================ 变速
const RATES = [0.5, 0.75, 1.25, 1.5, 2, 3, 4];
const rateTxt = (r) => `${r}×`;
const speedTrack = rangeTrack({
  el: $('#speedTrack'), cls: 'sp', exclusive: true, title: '变速：点击选中，拖动移动，拖两端改长短，⌫ 删除',
  list: () => S.P.speed, sel: () => S.ssel, select: (i) => selectSpeed(i),
  label: (g) => `${icon('speed')}<span>${rateTxt(g.rate)}</span>`,
  changed: () => { renderTimeline(); renderSpeedPanel(); },
});
function selectSpeed(i) {
  S.ssel = i; S.zsel = S.msel = -1;
  showPanel('speed');
  renderSpeedPanel(); renderZoomTrack(); renderZoomPanel(); speedTrack.render(); maskTrack.render(); draw();
  if (i >= 0) seekSrc(S.P.speed[i].a + 0.02);
}
function addSpeed(rate = 2) {
  let [a, b] = newRange(3);
  const list = S.P.speed;
  // 不和已有的变速重叠：落在已有区间里就选中它，否则裁到空档里
  const inside = list.findIndex((g) => a >= g.a && a < g.b);
  if (inside >= 0) { selectSpeed(inside); toast('这里已经有变速了，可以在右边改倍速'); return; }
  const next = list.find((g) => g.a > a);
  if (next) b = Math.min(b, next.a);
  if (b - a < 0.3) { toast('这里放不下新的变速片段', true); return; }
  const g = { a: +a.toFixed(3), b: +b.toFixed(3), rate };
  list.push(g); list.sort((x, y) => x.a - y.a);
  commit(); renderTimeline();
  selectSpeed(list.indexOf(g));
}
function setRate(r) {
  const g = S.P.speed[S.ssel];
  if (!g) return;
  g.rate = r; delete g.auto;
  commit(); renderTimeline(); renderSpeedPanel();
}
function deleteSpeed(i) {
  if (i < 0) return;
  S.P.speed.splice(i, 1);
  S.ssel = -1;
  commit(); renderTimeline(); renderSpeedPanel();
  toast('已删除这段变速，⌘Z 可撤销');
}
/** 空闲片段：既没说话也没动鼠标的连续时间（素材时间），两头各留 0.4 秒 */
function findIdle(minLen) {
  const D = S.P.duration, dt = 0.1, n = Math.ceil(D / dt);
  if (n < 2) return [];
  const busy = new Uint8Array(n);
  const mark = (a, b) => { for (let i = Math.max(0, Math.floor(a / dt)); i < Math.min(n, Math.ceil(b / dt)); i++) busy[i] = 1; };
  if (S.words?.length) S.words.forEach((w) => mark(w.t0 - 0.3, w.t1 + 0.3));
  else {
    for (const k of ['mic', 'system']) {
      const w = S.data.waves[k];
      if (!w) continue;
      const off = S.P.offsets[k] || 0, level = 0.06 * Math.max(...w.peaks, 0.01), step = w.duration / w.peaks.length;
      w.peaks.forEach((v, i) => { if (v >= level) mark(i * step + off - 0.3, (i + 1) * step + off + 0.3); });
    }
  }
  const m = S.motion;
  if (m?.hasEvents) {
    for (let i = 1; i < m.n; i++) {
      const dx = m.cur[i * 2] - m.cur[i * 2 - 2], dy = m.cur[i * 2 + 1] - m.cur[i * 2 - 1];
      if (Math.hypot(dx, dy) > 0.0015) mark(i / m.hz - 0.3, i / m.hz + 0.3);
    }
    m.clicks.forEach(([t]) => mark(t - 0.5, t + 0.8));
  }
  const out = [];
  let run = -1;
  for (let i = 0; i <= n; i++) {
    const idle = i < n && !busy[i];
    if (idle && run < 0) run = i;
    if (!idle && run >= 0) {
      const a = run * dt + 0.4, b = Math.min(D, i * dt) - 0.4;
      if (b - a >= minLen) out.push([a, b]);
      run = -1;
    }
  }
  return out.filter(([a, b]) => keptLength([[a, b]]) > 0.3);
}
function autoSpeed() {
  const { idleRate: rate, idleMin: min } = S.P.speedCfg;
  const manual = S.P.speed.filter((g) => !g.auto);
  const found = findIdle(min).filter(([a, b]) => !manual.some((g) => a < g.b && b > g.a));
  if (!found.length) { toast(`没有找到超过 ${min} 秒的空闲片段`); return; }
  const before = total();
  S.P.speed = [...manual, ...found.map(([a, b]) => ({ a: +a.toFixed(3), b: +b.toFixed(3), rate, auto: true }))].sort((x, y) => x.a - y.a);
  S.ssel = -1;
  commit(); renderTimeline(); renderSpeedPanel();
  toast(`${found.length} 段空闲片段改成 ${rate}×，成片缩短 ${(before - total()).toFixed(1)} 秒，⌘Z 可撤销`);
}
function renderSpeedPanel() {
  const list = S.P.speed || [], g = list[S.ssel];
  $('#spShot').classList.toggle('hidden', !g);
  if (g) {
    $$('#spRates button').forEach((b) => b.classList.toggle('on', Number(b.dataset.r) === g.rate));
    const kept = keptLength([[g.a, g.b]]);
    $('#spShotHint').textContent = `素材 ${fmt(g.a)} – ${fmt(g.b)}，原长 ${kept.toFixed(1)} 秒，变速后 ${(kept / g.rate).toFixed(1)} 秒。慢放和 2× 以内声音还算自然，再快建议把声音关小。`;
  }
  const c = S.P.speedCfg;
  $$('#spIdleRate button').forEach((b) => b.classList.toggle('on', Number(b.dataset.r) === c.idleRate));
  const el = $('#spIdleMin'); el.value = c.idleMin; fill(el); $('#spIdleMinVal').textContent = `超过 ${c.idleMin.toFixed(1)} 秒`;
  const auto = list.filter((x) => x.auto).length;
  $('#spNote').textContent = list.length ? `共 ${list.length} 段变速${auto ? `（自动 ${auto} 段）` : ''}，成片 ${fmt(total())}。点时间轴上的蓝色块可单独调整。`
    : '还没有变速。在时间轴上框选一段，再点「变速」。';
  $('#spClear').disabled = !list.length;
}
function bindSpeedPanel() {
  S.P.speedCfg = { idleRate: 4, idleMin: 3, ...(S.P.speedCfg || {}) };
  $('#addSpeed').onclick = () => addSpeed();
  $('#spAdd').onclick = () => addSpeed();
  $$('#spRates button').forEach((b) => (b.onclick = () => setRate(Number(b.dataset.r))));
  $('#spDelete').onclick = () => deleteSpeed(S.ssel);
  $$('#spIdleRate button').forEach((b) => (b.onclick = () => { S.P.speedCfg.idleRate = Number(b.dataset.r); renderSpeedPanel(); save(); }));
  $('#spIdleMin').oninput = (e) => { S.P.speedCfg.idleMin = Number(e.target.value); renderSpeedPanel(); save(); };
  $('#spIdleMin').ondblclick = (e) => { e.target.value = 3; e.target.oninput(e); };
  $('#spIdle').onclick = autoSpeed;
  $('#spClear').onclick = () => { S.P.speed = []; S.ssel = -1; commit(); renderTimeline(); renderSpeedPanel(); toast('已清除全部变速，⌘Z 可撤销'); };
}

// ================================================================ 打码
// 区域按原始画面归一化坐标存（左上原点），码打在运镜裁切之前，推近时跟着画面走。
// 马赛克块 = 画面短边 2.5%，模糊 σ = 短边 2%，与引擎 Export.swift 的 applyMasks 一致。
const MOSAIC_BLOCK = 0.025, MASK_BLUR = 0.02;
const MASK_KIND = { mosaic: '马赛克', blur: '模糊' };
const maskTrack = rangeTrack({
  el: $('#maskTrack'), cls: 'mk', exclusive: false, title: '打码：点击选中，拖动移动，拖两端改长短，⌫ 删除',
  list: () => S.P.masks, sel: () => S.msel, select: (i) => selectMask(i),
  label: (g) => `${icon('mosaic')}<span>${MASK_KIND[g.kind] || '马赛克'}</span>`,
  changed: () => { maskTrack.render(); renderMaskPanel(); draw(); },
});
const maskEditing = () => S.msel >= 0 && !S.playing && !!S.P.masks[S.msel];
const maskAt = (m, t) => t >= m.a && t < m.b;
let tinyCv = null;
function drawMasks(cr, view, t, crop = { x: 0, y: 0, w: 1, h: 1 }) {
  const list = (S.P.masks || []).filter((m) => maskAt(m, t));
  if (!list.length) return;
  const vw = V.screen.videoWidth, vh = V.screen.videoHeight, unit = Math.min(vw, vh);
  const map = (x, y) => {
    const cx = (x - crop.x) / crop.w, cy = (y - crop.y) / crop.h;
    return [cr.x + ((cx - view.x) / view.w) * cr.w, cr.y + ((cy - view.y) / view.h) * cr.h];
  };
  for (const m of list) {
    const [x0, y0] = map(m.x, m.y), [x1, y1] = map(m.x + m.w, m.y + m.h);
    const mw = x1 - x0, mh = y1 - y0;
    if (mw < 1 || mh < 1) continue;
    ctx.save();
    ctx.beginPath();
    if (m.shape === 'ellipse') ctx.ellipse(x0 + mw / 2, y0 + mh / 2, mw / 2, mh / 2, 0, 0, Math.PI * 2);
    else ctx.rect(x0, y0, mw, mh);
    ctx.clip();
    const strength = m.strength || (m.kind === 'blur' ? MASK_BLUR : MOSAIC_BLOCK);
    if (m.kind === 'solid') {
      ctx.fillStyle = m.color || '#1c1c1e';
      ctx.fillRect(x0, y0, mw, mh);
    } else if (m.kind === 'blur') {
      const sig = strength * unit, k = cr.w / (view.w * crop.w * vw);
      const sx = clamp(m.x * vw - 3 * sig, 0, vw), sy = clamp(m.y * vh - 3 * sig, 0, vh);
      const ex = clamp((m.x + m.w) * vw + 3 * sig, 0, vw), ey = clamp((m.y + m.h) * vh + 3 * sig, 0, vh);
      const [dx0, dy0] = map(sx / vw, sy / vh), [dx1, dy1] = map(ex / vw, ey / vh);
      ctx.filter = `blur(${sig * k}px)`;
      ctx.drawImage(V.screen, sx, sy, ex - sx, ey - sy, dx0, dy0, dx1 - dx0, dy1 - dy0);
    } else {
      // 网格从区域左上角开始：先缩成每块一个像素，再不插值放大
      const B = Math.max(4, strength * unit);
      const rx = m.x * vw, ry = m.y * vh, nx = Math.max(1, Math.ceil((m.w * vw) / B)), ny = Math.max(1, Math.ceil((m.h * vh) / B));
      tinyCv ||= document.createElement('canvas');
      tinyCv.width = nx; tinyCv.height = ny;
      const tc = tinyCv.getContext('2d');
      const sw = Math.min(nx * B, vw - rx), sh = Math.min(ny * B, vh - ry);
      tc.drawImage(V.screen, rx, ry, sw, sh, 0, 0, nx * sw / (nx * B), ny * sh / (ny * B));
      const [ex, ey] = map((rx + nx * B) / vw, (ry + ny * B) / vh);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tinyCv, 0, 0, nx, ny, x0, y0, ex - x0, ey - y0);
    }
    ctx.restore();
  }
}
let maskRect = null;   // 选中的打码区域在画布上的位置（像素）
function drawMaskFrame(cr) {
  maskRect = null;
  if (!maskEditing()) return;
  const m = S.P.masks[S.msel], k = Math.min(cv.width, cv.height) / 1080;
  const x = cr.x + m.x * cr.w, y = cr.y + m.y * cr.h, w = m.w * cr.w, h = m.h * cr.h;
  ctx.save();
  ctx.lineWidth = 2.5 * k; ctx.strokeStyle = '#3ddc97'; ctx.setLineDash([10 * k, 6 * k]);
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]); ctx.fillStyle = '#fff';
  const hs = 12 * k;
  for (const [px, py] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) {
    ctx.fillRect(px - hs / 2, py - hs / 2, hs, hs); ctx.strokeRect(px - hs / 2, py - hs / 2, hs, hs);
  }
  ctx.restore();
  maskRect = { x, y, w, h, cr, hs: hs * 1.6 };
}
/** 画面上拖动打码区域：拖中间移动，拖四角改大小；点到别的区域就选中它 */
let md = null;
function maskPointer(type, ev, p) {
  if (type === 'up') { if (!md) return false; const moved = md.moved; md = null; if (moved) commit(); renderMaskPanel(); return true; }
  if (type === 'move') {
    if (!md) {
      if (maskEditing() && maskRect && p) {
        const c = maskCorner(p);
        cv.style.cursor = c ? (c === 'tl' || c === 'br' ? 'nwse-resize' : 'nesw-resize') : inMaskRect(p) ? 'move' : cv.style.cursor;
        return !!(c || inMaskRect(p));
      }
      return false;
    }
    const m = S.P.masks[S.msel], cr = md.cr;
    const dx = (p.x - md.px) / cr.w, dy = (p.y - md.py) / cr.h;
    if (Math.abs(p.x - md.px) + Math.abs(p.y - md.py) > 2) md.moved = true;
    const o = md.m0, MIN = 0.02;
    if (md.mode === 'move') { m.x = clamp(o.x + dx, 0, 1 - o.w); m.y = clamp(o.y + dy, 0, 1 - o.h); }
    else {
      let L = o.x, T = o.y, R = o.x + o.w, B = o.y + o.h;
      if (md.mode.includes('l')) L = clamp(L + dx, 0, R - MIN); else R = clamp(R + dx, L + MIN, 1);
      if (md.mode.includes('t')) T = clamp(T + dy, 0, B - MIN); else B = clamp(B + dy, T + MIN, 1);
      m.x = L; m.y = T; m.w = R - L; m.h = B - T;
    }
    for (const kk of ['x', 'y', 'w', 'h']) m[kk] = +m[kk].toFixed(4);
    draw();
    return true;
  }
  // down
  if (S.playing) return false;
  const t = V.screen.currentTime;
  if (maskEditing() && maskRect) {
    const c = maskCorner(p);
    if (c || inMaskRect(p)) {
      const m = S.P.masks[S.msel];
      md = { mode: c || 'move', px: p.x, py: p.y, m0: { ...m }, cr: maskRect.cr, moved: false };
      cv.setPointerCapture(ev.pointerId);
      return true;
    }
  }
  // 点到当前时间里的其他打码区域：选中它（只在打码面板打开时，免得和点画面播放冲突）
  if (S.panel === 'mask') {
    const { w: sw, h: sh } = srcSize();
    const cr = Layout.contentRect(cv.width, cv.height, sw, sh, S.P.canvas.padding);
    const i = S.P.masks.findIndex((m) => maskAt(m, t) && p.x >= cr.x + m.x * cr.w && p.x <= cr.x + (m.x + m.w) * cr.w && p.y >= cr.y + m.y * cr.h && p.y <= cr.y + (m.y + m.h) * cr.h);
    if (i >= 0 && fullView()) { selectMask(i, false); return true; }
  }
  return false;
}
const inMaskRect = (p) => maskRect && p.x >= maskRect.x && p.x <= maskRect.x + maskRect.w && p.y >= maskRect.y && p.y <= maskRect.y + maskRect.h;
function maskCorner(p) {
  const r = maskRect;
  if (!r) return null;
  const near = (x, y) => Math.abs(p.x - x) <= r.hs && Math.abs(p.y - y) <= r.hs;
  return near(r.x, r.y) ? 'tl' : near(r.x + r.w, r.y) ? 'tr' : near(r.x, r.y + r.h) ? 'bl' : near(r.x + r.w, r.y + r.h) ? 'br' : null;
}
function selectMask(i, seek = true) {
  S.msel = i; S.zsel = S.ssel = -1;
  showPanel('mask');
  renderMaskPanel(); renderZoomTrack(); renderZoomPanel(); speedTrack.render(); maskTrack.render();
  const m = S.P.masks[i];
  if (m && seek && !maskAt(m, V.screen.currentTime)) seekSrc(Math.min(m.b - 0.02, m.a + 0.02));
  draw();
}
function addMask(kind = 'solid') {
  const [a, b] = newRange(3);
  const m = { a: +a.toFixed(3), b: +b.toFixed(3), x: 0.35, y: 0.4, w: 0.3, h: 0.16, kind, shape: 'rect', strength: 0.025, color: '#1c1c1e' };
  S.P.masks.push(m);
  commit(); maskTrack.render();
  selectMask(S.P.masks.length - 1);
  toast('在画面上拖动绿框放到要遮住的地方，拖四角改大小');
}
function deleteMask(i) {
  if (i < 0) return;
  S.P.masks.splice(i, 1);
  S.msel = -1;
  commit(); maskTrack.render(); renderMaskPanel(); draw();
  toast('已删除这块打码，⌘Z 可撤销');
}
function renderMaskPanel() {
  const list = S.P.masks || [], m = list[S.msel];
  $('#mkShot').classList.toggle('hidden', !m);
  if (m) {
    $$('#mkKind button').forEach((b) => b.classList.toggle('on', b.dataset.k === m.kind));
    $$('#mkShape button').forEach((b) => b.classList.toggle('on', b.dataset.sh === (m.shape || 'rect')));
    $('#mkStrRow').classList.toggle('hidden', m.kind === 'solid');
    $('#mkColorRow').classList.toggle('hidden', m.kind !== 'solid');
    const sv = m.strength || 0.025;
    $('#mkStrength').value = sv; fill($('#mkStrength')); $('#mkStrVal').textContent = `${Math.round(sv * 1000) / 10}%`;
    $('#mkColor').value = m.color || '#1c1c1e';
    const all = m.a <= 0.01 && m.b >= S.P.duration - 0.01;
    $('#mkHint').textContent = all ? '整段视频都打码。' : `素材 ${fmt(m.a)} – ${fmt(m.b)}；在时间轴上拖绿色块的两端改出现的时间。`;
    $('#mkAll').disabled = all;
  }
  $('#mkNote').textContent = list.length ? `共 ${list.length} 块打码。码打在原始画面上，运镜推近时会跟着画面走。` : '还没有打码。';
}
function bindMaskPanel() {
  $('#addMask').onclick = () => addMask();
  $('#mkAdd').onclick = () => addMask();
  $$('#mkKind button').forEach((b) => (b.onclick = () => { const m = S.P.masks[S.msel]; if (!m) return; m.kind = b.dataset.k; commit(); renderMaskPanel(); maskTrack.render(); draw(); }));
  $$('#mkShape button').forEach((b) => (b.onclick = () => { const m = S.P.masks[S.msel]; if (!m) return; m.shape = b.dataset.sh; commit(); renderMaskPanel(); draw(); }));
  $('#mkStrength').oninput = (e) => { const m = S.P.masks[S.msel]; if (!m) return; m.strength = Number(e.target.value); renderMaskPanel(); draw(); commitSoon(); };
  $('#mkColor').oninput = (e) => { const m = S.P.masks[S.msel]; if (!m) return; m.color = e.target.value; draw(); commitSoon(); };
  $('#mkAll').onclick = () => { const m = S.P.masks[S.msel]; if (!m) return; m.a = 0; m.b = +S.P.duration.toFixed(3); commit(); renderMaskPanel(); maskTrack.render(); draw(); };
  $('#mkDelete').onclick = () => deleteMask(S.msel);
}

// ================================================================ 降噪
// 引擎 denoise 命令在本机把麦克风轨降噪成 mic.clean.m4a；打开开关时预览和导出都用它，关掉就用原声，方便对比。
const DENOISE = [[0.35, '轻'], [0.6, '中'], [0.85, '强']];
let denoiseBusy = false;
function micFile() {
  const t = S.P.tracks;
  if (!t.mic) return null;
  return S.P.audio.denoise > 0 && t.micClean ? t.micClean : t.mic;
}
function loadMic() {
  const f = micFile();
  if (!f) return;
  const url = fileUrl(`${S.P.dir}/${f}`) + (f === S.P.tracks.micClean && !st.__mock ? `?v=${S.P.audio.denoiseAt || 0}` : '');
  if (V.mic.dataset.src === url) return;
  V.mic.dataset.src = url;
  V.mic.src = url;
  V.mic.onloadedmetadata = () => { applyRate(V.screen.currentTime); syncAux(V.screen.currentTime, true); };
}
function renderDenoise() {
  const A = S.P.audio, has = !!S.P.tracks.mic;
  $('#dnOn').checked = A.denoise > 0 && has; $('#dnOn').disabled = !has || denoiseBusy;
  const lvl = A.denoise > 0 ? A.denoise : (A.denoiseLevel || 0.6);
  $$('#dnLevel button').forEach((b) => { b.classList.toggle('on', Number(b.dataset.v) === lvl); b.disabled = !has || denoiseBusy; });
  $('#dnProgress').classList.toggle('hidden', !denoiseBusy);
  $('#dnHint').textContent = !has ? '这条录制没有麦克风声音。'
    : A.denoise > 0 && S.P.tracks.micClean ? '已降噪。关掉开关可以听原声对比；预览和导出都用降噪后的声音。'
      : '去掉风扇、空调、电流这类持续的底噪。在本机处理，几分钟的录音只要几秒。';
}
async function runDenoise(level) {
  if (denoiseBusy) return;
  denoiseBusy = true; renderDenoise();
  $('#dnBar').style.width = '0%'; $('#dnPct').textContent = '';
  const off = st.onDenoiseProgress((p) => { $('#dnBar').style.width = `${Math.round(p * 100)}%`; $('#dnPct').textContent = `${Math.round(p * 100)}%`; });
  const r = await st.denoise(ID, level);
  off();
  denoiseBusy = false;
  if (!r.ok) { renderDenoise(); toast('降噪失败：' + r.error, true); return; }
  Object.assign(S.P.audio, { denoise: level, denoiseLevel: level, denoiseMade: level, denoiseAt: Date.now() });
  S.P.tracks.micClean = r.file;
  commit(); loadMic(); renderDenoise();
  toast('降噪完成');
}
/** 打开降噪或换档：对应强度的文件还没生成就先生成 */
function setDenoise(level) {
  const A = S.P.audio;
  if (!level) { A.denoise = 0; commit(); loadMic(); renderDenoise(); return; }
  if (S.P.tracks.micClean && A.denoiseMade === level) { A.denoise = level; A.denoiseLevel = level; commit(); loadMic(); renderDenoise(); return; }
  runDenoise(level);
}
function bindDenoise() {
  $('#dnOn').onchange = (e) => setDenoise(e.target.checked ? (S.P.audio.denoiseLevel || 0.6) : 0);
  $$('#dnLevel button').forEach((b) => (b.onclick = () => {
    const v = Number(b.dataset.v);
    S.P.audio.denoiseLevel = v;
    if (S.P.audio.denoise > 0) setDenoise(v); else renderDenoise();
  }));
}

// ================================================================ 标题改名
function startRename() {
  const el = $('#title');
  if (el.isContentEditable) return;
  el.contentEditable = 'true'; el.focus(); document.getSelection().selectAllChildren(el);
  const done = (ok) => {
    el.contentEditable = 'false'; el.onblur = el.onkeydown = null;
    const n = el.textContent.trim();
    if (ok && n && n !== S.P.name) { S.P.name = n; commit(); } else el.textContent = S.P.name;
  };
  el.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); done(true); } if (e.key === 'Escape') done(false); };
  el.onblur = () => done(true);
}

// ================================================================ 加载
function loadBgImage() {
  if (S.P.canvas.bg !== 'image' || !S.P.canvas.image) { S.bgImg = null; return; }
  S.bgImg = new Image(); S.bgImg.onload = draw; S.bgImg.src = fileUrl(S.P.canvas.image);
}
function renderAll() { renderInspector(); sizeCanvas(); renderTimeline(); loadBgImage(); applyVolumes(); loadMic(); draw(); renderTranscript(); renderSpeedPanel(); renderMaskPanel(); renderDenoise(); }

async function main() {
  S.data = await st.load(ID);
  S.P = S.data.project;
  S.P.avatar = { lipGain: 2.0, expGain: 1.3, ...(S.P.avatar || {}) };
  S.P.cursor = { show: true, ripple: true, size: 1.3, smooth: 67, ...(S.P.cursor || {}) };
  S.P.textCut = { pause: 1, ...(S.P.textCut || {}) };
  S.P.speed = Array.isArray(S.P.speed) ? S.P.speed : [];
  S.P.masks = Array.isArray(S.P.masks) ? S.P.masks : [];
  S.P.layoutSegs = Array.isArray(S.P.layoutSegs) ? S.P.layoutSegs : [];
  S.P.audioSegs = Array.isArray(S.P.audioSegs) ? S.P.audioSegs : [];
  S.P.subtitle = { burnIn: false, position: 'bottom', size: 'medium', bg: true, ...(S.P.subtitle || {}) };
  S.P.canvas = { beautify: true, crop: null, ...(S.P.canvas || {}) };
  S.P.audio = { mic: 1, system: 1, denoise: 0, ...(S.P.audio || {}) };
  const wps = (await st.wallpapers?.()) || {};
  S.builtinWallpapers = wps.builtin || [];
  S.customWallpapers = wps.custom || [];
  // 如果工程还是旧渐变且没有自定义图，默认用首张高清壁纸「和纸」或保留用户选择
  if (S.P.canvas.bg === 'gradient' && S.builtinWallpapers.length && !S.P.canvas.image && !S.P.canvas.userPickedBg) {
    S.P.canvas.bg = 'image';
    S.P.canvas.image = S.builtinWallpapers[1]?.path || S.builtinWallpapers[0].path;
  }
  buildWords();
  S.P.zoom = { scale: 1.5, speed: 1, strength: 'medium', auto: true, blur: 0.08, segments: null, ...(S.P.zoom || {}) };
  rebuildMotion();
  const dir = S.P.dir;
  const t = S.P.tracks;
  V.screen.src = fileUrl(`${dir}/${t.screen}`);
  if (t.camera) V.cam.src = fileUrl(`${dir}/${t.camera}`);
  loadMic();
  if (t.system) V.sys.src = fileUrl(`${dir}/${t.system}`);
  if (t.avatar) loadAvatarVideo();
  if (t.camera) $('#baReal').src = fileUrl(`${dir}/camthumb/t000.jpg`);
  S.thumbImgs = S.data.thumbs.map((p) => { const im = new Image(); im.onload = () => renderTimelineSoon(); im.src = fileUrl(p); return im; });
  document.title = `${S.P.name} · 影分身`;

  bindInspector();
  bindMotionPanels();
  bindTextPanel();
  bindSpeedPanel();
  bindMaskPanel();
  bindDenoise();
  initTimeline();
  initBubbleDrag();
  showPanel('canvas');
  $('#home').onclick = () => st.showHome();
  $('#undo').onclick = undo; $('#redo').onclick = redo;
  $('#play').innerHTML = icon('play');
  $('#play').onclick = play;
  $('#split').onclick = splitAtHead;
  $('#delSel').onclick = deleteSelection;
  $('#zoomIn').onclick = () => { S.zoom = Math.min(30, S.zoom * 1.6); renderTimeline(); };
  $('#zoomOut').onclick = () => { S.zoom = Math.max(1, S.zoom / 1.6); renderTimeline(); };
  $('#exportBtn').onclick = openExportPanel;
  // 舞台滚轮直接调选中运镜倍率（ZoomFocusOverlay 交互）
  cv.addEventListener('wheel', (ev) => {
    if (!shotEditing()) return;
    ev.preventDefault();
    const g = S.P.zoom.segments[S.zsel];
    const cur = g.scale || S.P.zoom.scale;
    setShotScale(clamp(cur + (ev.deltaY < 0 ? 0.1 : -0.1), 1.2, 3.0));
  }, { passive: false });
  // AI 剪辑 Popover
  $('#agentBtn').onclick = (e) => { e.stopPropagation(); $('#agentPopover').classList.toggle('hidden'); };
  $('#agentCopyBtn').onclick = async () => {
    await st.agentPrompt?.(ID);
    $('#agentPopover').classList.add('hidden');
    toast('AI 剪辑提示词已复制，粘贴给 Claude Code / Codex / Antigravity 即可');
  };
  document.addEventListener('click', (e) => { if (!e.target.closest('.pop-wrap')) $('#agentPopover')?.classList.add('hidden'); });
  $('#exClose').onclick = closeExportPanel;
  $('#resetBtn').onclick = () => {
    if (!confirm('还原为录制后的默认剪辑？手动调过的剪辑会被清掉（之后仍可 ⌘Z 撤销）。')) return;
    S.P.segments = [[0, S.P.duration]];
    S.P.speed = []; S.P.masks = []; S.P.layoutSegs = []; S.P.audioSegs = [];
    S.P.canvas.crop = null; S.P.canvas.beautify = true;
    S.P.zoom.segments = null;
    S.zsel = S.ssel = S.msel = -1;
    rebuildMotion(); commit(); renderAll();
    toast('已还原为默认剪辑（⌘Z 可撤销）');
  };
  st.onTranscriptExternalChange?.((tr) => {
    if (!tr || !S.data) return;
    S.data.transcript = tr;
    buildWords(); renderTranscript(); draw();
    toast('外部 AI 已更新文字稿与字幕');
  });
  st.onProjectExternalChange?.((proj) => {
    if (!proj || !S.P) return;
    Object.assign(S.P, proj);
    S.P.speed = Array.isArray(S.P.speed) ? S.P.speed : [];
    S.P.masks = Array.isArray(S.P.masks) ? S.P.masks : [];
    S.P.layoutSegs = Array.isArray(S.P.layoutSegs) ? S.P.layoutSegs : [];
    S.P.audioSegs = Array.isArray(S.P.audioSegs) ? S.P.audioSegs : [];
    S.P.subtitle = { burnIn: false, position: 'bottom', size: 'medium', bg: true, ...(S.P.subtitle || {}) };
    rebuildMotion();
    const snap = snapshot();
    if (S.history[S.history.length - 1] !== snap) { S.history.push(snap); S.future = []; syncUndo(); }
    renderAll();
    toast('已载入外部修改（⌘Z 可撤销）');
  });
  bindExportPanel();
  $('#title').onclick = startRename;
  st.onAvatarProgress((p) => {
    $('#apMsg').textContent = p.message; $('#apPct').textContent = `${Math.round(p.progress * 100)}%`;
    $('#apBar').style.width = `${Math.round(p.progress * 100)}%`;
    setBadge(`${p.message}`);
  });
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, [contenteditable=true]')) return;
    if (exportPanelOpen()) { if (e.key === 'Escape') closeExportPanel(); return; }
    if (e.code === 'Space') { e.preventDefault(); play(); }
    else if ((e.key === 'Backspace' || e.key === 'Delete') && S.tsel && S.panel === 'text') { e.preventDefault(); deleteTsSelection(); }
    else if ((e.key === 'Backspace' || e.key === 'Delete') && S.sel) { e.preventDefault(); deleteSelection(); }
    else if ((e.key === 'Backspace' || e.key === 'Delete') && S.zsel >= 0) { e.preventDefault(); deleteZoom(S.zsel); }
    else if ((e.key === 'Backspace' || e.key === 'Delete') && S.ssel >= 0) { e.preventDefault(); deleteSpeed(S.ssel); }
    else if ((e.key === 'Backspace' || e.key === 'Delete') && S.msel >= 0) { e.preventDefault(); deleteMask(S.msel); }
    else if (e.key === 's' && !e.metaKey) splitAtHead();
    else if (e.key === 'z' && e.metaKey && e.shiftKey) { e.preventDefault(); redo(); }
    else if (e.key === 'z' && e.metaKey) { e.preventDefault(); undo(); }
    else if (e.key === 'ArrowLeft') seekEdit(s2e(V.screen.currentTime) - (e.shiftKey ? 5 : 1));
    else if (e.key === 'ArrowRight') seekEdit(s2e(V.screen.currentTime) + (e.shiftKey ? 5 : 1));
    else if (e.key === 'Escape') { S.sel = null; renderSel(); clearPicks(); }
  });
  window.addEventListener('resize', () => { sizeCanvas(); renderTimeline(); });
  V.screen.addEventListener('loadedmetadata', () => { sizeCanvas(); seekSrc(segs()[0][0]); });
  for (const el of [V.screen, V.cam, V.avatar]) {
    el.addEventListener('seeked', () => { if (!S.playing) draw(); });
    el.addEventListener('loadeddata', () => { if (!S.playing) draw(); });
  }

  S.history = [snapshot()];
  syncUndo();
  renderAll();
  checkServer();
  detectFaces();
  // 录制时勾了“录完换成 IP 形象”：打开时自动开始生成
  if (S.P.avatar.auto && t.camera && !t.avatar) {
    if (S.P.avatar.autoKind) S.avSrc = S.P.avatar.autoKind;
    S.P.avatar.auto = false; save(); setTimeout(generateAvatar, 600);
  }
}
let rtT = null;
function renderTimelineSoon() { clearTimeout(rtT); rtT = setTimeout(renderTimeline, 120); }
main().catch((e) => toast('打开失败：' + e.message, true));
