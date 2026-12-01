'use strict';
// 录制时的摄像头气泡。只给录制的人自己看（窗口开了内容保护，不会被录进去）。
//
// 画面来源：
//   feed=engine：录制引擎是摄像头唯一的使用者，把缩小的 JPEG 预览帧转过来（主进程 camframe 消息）。
//                同一台 USB 摄像头同时给引擎和气泡用，会有一方拿不到新画面，所以气泡不自己开摄像头。
//   其他：自己用 getUserMedia 打开摄像头（旧方式，只在没有引擎预览时用）。
// live=ws://…：把画面发给 GPU 服务器的实时形象服务（avatar_swap.live），气泡里显示形象。
// vrm=模型路径：本机用 MediaPipe 识别表情、身体和手，驱动 VRM 3D 模型（renderer/avatar3d），整个人换成形象。
const q = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
$('frame').className = 'frame ' + (q.get('shape') || 'circle');

const real = $('real'), rctx = real.getContext('2d');
let lastCam = 0;                 // 最近一次拿到摄像头新画面的时间
const listeners = [];            // 每来一帧摄像头画面就通知（实时形象发帧用）
const onCamFrame = (cb) => listeners.push(cb);
const badge = (t) => { $('badge').textContent = t || ''; $('badge').classList.toggle('hidden', !t); };
const showLive = (on) => $('frame').classList.toggle('live', on);

async function drawJpeg(ctx, canvas, bytes) {
  const img = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
  if (canvas.width !== img.width || canvas.height !== img.height) { canvas.width = img.width; canvas.height = img.height; }
  ctx.drawImage(img, 0, 0);
  img.close();
}

if (q.get('feed') === 'engine' && window.studio?.onCamFrame) {
  $('hint').textContent = '摄像头启动中…';
  // 每帧带着采集时间 t（宿主时钟），实时形象回来后按它对齐到摄像头轨
  window.studio.onCamFrame(async ({ t, jpg }) => {
    lastCam = performance.now();
    $('hint')?.remove();
    try { await drawJpeg(rctx, real, jpg); } catch { /* 坏帧跳过 */ }
    for (const cb of listeners) cb(jpg, t);
  });
} else {
  // 旧方式：自己开摄像头，按名字匹配引擎选中的那台
  (async () => {
    try {
      let stream = await navigator.mediaDevices.getUserMedia({ video: true });
      const want = q.get('camera');
      if (want) {
        const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
        const m = devs.find((d) => d.label === want);
        if (m && stream.getVideoTracks()[0].getSettings().deviceId !== m.deviceId) {
          stream.getTracks().forEach((t) => t.stop());
          stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: m.deviceId } } });
        }
      }
      startVideo(stream);
    } catch {
      $('hint').textContent = '摄像头预览不可用';
    }
  })();
}

/** 视频源（getUserMedia 或测试用的视频文件）：每出一帧画到画布上，并编成 JPEG 交给实时形象 */
function startVideo(src) {
  const v = $('v');
  if (src instanceof MediaStream) v.srcObject = src; else { v.src = src; v.loop = true; }
  v.play().catch(() => {});
  $('hint')?.remove();
  const cap = document.createElement('canvas'), cctx = cap.getContext('2d');
  let encoding = false;
  const tick = () => {
    if (v.readyState >= 2) {
      lastCam = performance.now();
      const w = 640, h = Math.round((v.videoHeight / v.videoWidth) * 640) || 360;
      if (real.width !== w) { real.width = w; real.height = h; }
      rctx.drawImage(v, 0, 0, w, h);
      if (listeners.length && !encoding) {
        encoding = true;
        if (cap.width !== w) { cap.width = w; cap.height = h; }
        cctx.drawImage(v, 0, 0, w, h);
        cap.toBlob(async (b) => { encoding = false; if (b) { const u = new Uint8Array(await b.arrayBuffer()); listeners.forEach((cb) => cb(u)); } }, 'image/jpeg', 0.8);
      }
    }
    v.requestVideoFrameCallback(tick);
  };
  v.requestVideoFrameCallback(tick);
}
window.__testVideo = startVideo;   // 开发预览用：没有摄像头时拿视频文件代替

// ---------------------------------------------------------------- 本机实时形象（Live2D / 3D VRM）
// 每来一帧摄像头画面：识别 → 驱动模型 → 渲染到 #out，再编成 JPEG 连同采集时间交给主进程，录完和 GPU 实时形象一样做成形象轨。
// 上一帧还没处理完就跳过这一帧（livetrack 会用上一帧补），不会越积越慢。
if (q.get('live2d')) startLocalAvatar('live2d', q.get('live2d'), q.get('bg'));
else if (q.get('vrm')) startLocalAvatar('vrm', q.get('vrm'), q.get('bg'));

function startLocalAvatar(kind, src, bg) {
  const out = $('out');
  const url = (p) => (p && p.startsWith('/') && location.protocol === 'file:' ? 'file://' + p.split('/').map(encodeURIComponent).join('/') : p);
  let av = null, creating = null, busy = false, encoding = false, miss = 0, failed = false, lastFaceReport = 0, readySent = false;
  const markReady = () => { if (!readySent) { readySent = true; window.studio?.bubbleReady?.(); } };
  badge(kind === 'live2d' ? '加载 Live2D 形象…' : '加载 3D 形象…');

  const loadScript = (srcPath) => new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = srcPath; s.onload = res; s.onerror = () => rej(new Error(`缺少 ${srcPath}`));
    document.head.append(s);
  });
  const live2dModel = q.get('live2dModel') || '';
  const lib = kind === 'live2d'
    ? (live2dModel
        ? loadScript('vendor/avatar3d.js')
            .then(() => loadScript('vendor/live2dcubismcore.min.js'))
            .then(() => loadScript('vendor/live2d-cubism.js'))
            .then(() => loadScript('live2d.js'))
        : loadScript('vendor/avatar3d.js').then(() => loadScript('live2d.js')))
    : loadScript('vendor/avatar3d.js');
  const create = async (w, h) => {
    await lib;
    const W = kind === 'live2d' ? 512 : 1280, H = Math.round((W * h) / w / 2) * 2;
    if (kind === 'live2d') return window.Live2DAvatar.create({ canvas: out, style: src || 'studio', model: live2dModel ? url(live2dModel) : '', background: bg || '', base: 'vendor/', width: W, height: H });
    return window.Avatar3D.create({ canvas: out, vrm: url(src), base: 'vendor/', width: W, height: H, background: bg || '#dfe6f0' });
  };

  onCamFrame(async (bytes, t) => {
    if (failed || busy) return;
    busy = true;
    let img = null;
    try {
      img = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
      if (!av) { creating ||= create(img.width, img.height); av = await creating; badge(''); }
      const seen = av.update(img, performance.now());
      showLive(true);
      markReady();
      miss = seen ? 0 : miss + 1;
      badge(miss > 30 ? '没看到人' : '');
      if (typeof t === 'number' && !encoding && window.studio?.liveFrame) {
        encoding = true;
        out.toBlob(async (b) => {
          encoding = false;
          if (b) window.studio.liveFrame(t, new Uint8Array(await b.arrayBuffer()));
        }, 'image/jpeg', 0.88);
      }
      const now = performance.now();
      if (now - lastFaceReport > 2000) { lastFaceReport = now; const f = av.faceAvg(); if (f) window.studio?.liveFace?.(f); }
    } catch (e) {
      console.error('[3d]', e);
      if (!av) { failed = true; showLive(false); badge('3D 形象加载失败，显示真人'); markReady(); }
    } finally {
      img?.close();
      busy = false;
    }
  });
}
