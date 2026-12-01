// 离线生成本机 3D 形象轨（隐藏窗口，主进程 render3d 打开）：
// 播放摄像头轨 → 每帧用 Avatar3D 驱动 VRM 渲染 → JPEG 连同这帧在摄像头轨里的时间交回主进程，
// 主进程再用引擎 livetrack 按摄像头轨逐帧对齐写成 avatar.mp4（和录制时实时形象同一条链路）。
// 处理不过来时自动放慢播放，跳过的帧由 livetrack 用上一帧补。
const q = new URLSearchParams(location.search);
const st = window.studio;
const fileUrl = (p) => 'file://' + p.split('/').map(encodeURIComponent).join('/');

(async () => {
  const v = document.getElementById('v'), out = document.getElementById('out');
  v.src = fileUrl(q.get('src'));
  await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('读不到摄像头画面')); });
  const mode = q.get('mode') || 'vrm';
  const W = mode === 'live2d' ? 720 : 1280, H = Math.round((W * v.videoHeight) / v.videoWidth / 2) * 2;
  let av;
  if (mode === 'live2d') {
    const m = q.get('live2dModel');
    av = await window.Live2DAvatar.create({
      canvas: out, style: q.get('style') || 'studio',
      model: m ? fileUrl(m) : '', background: q.get('bg') || '',
      base: 'vendor/', width: W, height: H,
    });
  } else {
    if (!window.Avatar3D) throw new Error('缺少 vendor/avatar3d.js，先运行 npm run vendor');
    av = await window.Avatar3D.create({ canvas: out, vrm: fileUrl(q.get('vrm')), base: 'vendor/', width: W, height: H, background: q.get('bg') || '#dfe6f0' });
  }

  const dur = v.duration;
  let t0 = null, lastMs = -1, cost = 33, pending = 0, n = 0, seen = 0, cancelled = false;
  st.onRender3dCancel?.(() => { cancelled = true; v.pause(); });
  v.playbackRate = 0.5;

  await new Promise((resolve, reject) => {
    const tick = (_now, meta) => {
      if (cancelled) return resolve();
      try {
        const ms = meta.mediaTime * 1000;
        if (t0 === null) t0 = meta.mediaTime;
        if (ms > lastMs) {
          lastMs = ms;
          const a = performance.now();
          if (av.update(v, ms)) seen++;
          cost = cost * 0.9 + (performance.now() - a) * 0.1;
          n++;
          // toBlob 当下就拷贝画面，之后异步编码；排队太多就放慢播放
          const t = meta.mediaTime - t0;
          pending++;
          out.toBlob(async (b) => {
            if (b) st.render3dFrame(t, new Uint8Array(await b.arrayBuffer()));
            pending--;
          }, 'image/jpeg', 0.9);
          const rate = Math.max(0.1, Math.min(1, (0.6 * 33) / (cost + pending * 8)));
          if (Math.abs(rate - v.playbackRate) > 0.05) v.playbackRate = rate;
          if (n % 15 === 0) st.render3dProgress(Math.min(1, meta.mediaTime / dur));
        }
      } catch (e) { return reject(e); }
      if (!v.ended) v.requestVideoFrameCallback(tick);
    };
    v.requestVideoFrameCallback(tick);
    v.onended = () => setTimeout(resolve, 50);
    v.play().catch(reject);
  });
  while (pending > 0) await new Promise((r) => setTimeout(r, 30));
  st.render3dDone({ ok: !cancelled, cancelled, frames: n, seen, face: av.faceAvg() });
})().catch((e) => st.render3dDone({ ok: false, error: e.message || String(e) }));
