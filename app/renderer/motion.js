// 光标与运镜：由鼠标轨迹（events.jsonl）算出平滑后的光标路径、点击和运镜镜头路径。
// 预览直接用这里的结果绘制；导出时把同一份结果写成 motion.json 交给引擎，引擎只做线性插值，
// 所以预览和成片的光标、波纹、运镜完全一致。时间均为「屏幕轨素材时间」（秒），坐标为屏幕画面归一化坐标（左上原点）。
const Motion = (() => {
  const HZ = 60;               // 采样率
  const RAMP = 0.6;            // 运镜推进 / 拉出的时长（秒）
  const RIPPLE = 0.5;          // 点击波纹时长（秒）
  const FOLLOW = 0.45;         // 镜头跟随光标的平滑时间常数（秒）

  /** events.jsonl 的行 → [{t, x, y, down}]，t 为屏幕轨素材时间，x/y 归一化 */
  function normalize(events, session) {
    const src = session?.source || {};
    const s0 = session?.tracks?.screen?.start ?? (events[0]?.t || 0);
    const mainH = session?.mainScreenHeight || 0;
    const f = src.frame || [0, 0, 1, 1];
    const r = src.region || [0, 0, f[2], f[3]];
    const ox = f[0] + r[0], oy = f[1] + r[1], w = r[2] || 1, h = r[3] || 1;
    return events.map((e) => ({
      t: e.t - s0,
      x: (e.x - ox) / w,
      y: ((mainH ? mainH - e.y : e.y) - oy) / h,   // NSEvent 是左下原点，转成左上
      down: !!e.down,
    }));
  }

  /** 前后各一遍指数平滑：去抖但不滞后。tau 秒，0 表示不平滑 */
  function smooth(arr, tau) {
    if (!(tau > 0)) return arr.slice();
    const a = 1 - Math.exp(-1 / HZ / tau);
    const out = arr.slice();
    for (let i = 1; i < out.length; i++) out[i] = out[i - 1] + a * (out[i] - out[i - 1]);
    for (let i = out.length - 2; i >= 0; i--) out[i] = out[i + 1] + a * (out[i] - out[i + 1]);
    return out;
  }

  /**
   * 自动运镜的强度：pre / post 为点击前后留的时间，merge 为两段相隔多近就合并，
   * cooldown 为一段结束后多久内的点击不再单独起镜头（克制：镜头少而短；积极：镜头多而长）
   */
  const STRENGTH = {
    restrained: { pre: 0.5, post: 1.0, merge: 0.6, cooldown: 3 },
    medium: { pre: 0.8, post: 1.6, merge: 1.4, cooldown: 0 },
    aggressive: { pre: 1.0, post: 2.4, merge: 2.6, cooldown: 0 },
  };
  /** 按点击自动生成运镜片段；焦点固定在这一段里几次点击的中心 */
  function autoZoom(clicks, duration, scale, strength = 'medium') {
    const k = STRENGTH[strength] || STRENGTH.medium;
    const segs = [];
    for (const [t, x, y] of clicks) {
      const a = Math.max(0, t - k.pre), b = Math.min(duration, t + k.post);
      const last = segs[segs.length - 1];
      if (last && a <= last.b + k.merge) { last.b = Math.max(last.b, b); last.pts.push([x, y]); }
      else if (last && t < last.b + k.cooldown) continue;
      else segs.push({ a, b, scale, auto: true, pts: [[x, y]] });
    }
    const r4 = (v) => Math.round(v * 1e4) / 1e4;
    return segs.filter((s) => s.b - s.a > 0.5).map(({ pts, ...s }) => ({
      ...s, a: +s.a.toFixed(3), b: +s.b.toFixed(3),
      focus: { x: r4(pts.reduce((v, p) => v + p[0], 0) / pts.length), y: r4(pts.reduce((v, p) => v + p[1], 0) / pts.length) },
    }));
  }

  const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

  /**
   * 计算整条录制的运动数据。
   * opts: { duration, cursor: { smooth(ms) }, zoom: { segments:[{a,b,scale}] } }
   * 返回 { hz, n, cur: Float32Array[x,y…], cam: Float32Array[cx,cy,s…], clicks: [[t,x,y]…], hasEvents }
   */
  function build(rawEvents, session, opts) {
    const ev = normalize(rawEvents || [], session);
    const n = Math.max(2, Math.ceil((opts.duration || 0) * HZ) + 2);
    const xs = new Array(n), ys = new Array(n);
    // 重采样到 60Hz（线性插值）
    let j = 0;
    for (let i = 0; i < n; i++) {
      const t = i / HZ;
      while (j < ev.length - 1 && ev[j + 1].t <= t) j++;
      const p = ev[j], q = ev[Math.min(j + 1, ev.length - 1)];
      if (!p) { xs[i] = 0.5; ys[i] = 0.5; continue; }
      const k = q.t > p.t ? Math.min(1, Math.max(0, (t - p.t) / (q.t - p.t))) : 0;
      xs[i] = t <= p.t ? p.x : p.x + (q.x - p.x) * k;
      ys[i] = t <= p.t ? p.y : p.y + (q.y - p.y) * k;
    }
    const tau = (opts.cursor?.smooth ?? 67) / 1000;
    const sx = smooth(xs, tau), sy = smooth(ys, tau);
    const cur = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { cur[2 * i] = sx[i]; cur[2 * i + 1] = sy[i]; }
    const clicks = ev.filter((e) => e.down && e.t >= 0).map((e) => [+e.t.toFixed(4), +e.x.toFixed(4), +e.y.toFixed(4)]);

    // 镜头：缩放随片段推进 / 拉出，中心跟随（更重地平滑过的）光标，并限制在画面内
    // 运镜速度：推拉时长和跟随的平滑时间都按它缩放
    const speed = Math.min(3, Math.max(0.25, opts.zoom?.speed || 1));
    const rampT = RAMP / speed;
    const fx = smooth(xs, FOLLOW / speed), fy = smooth(ys, FOLLOW / speed);
    const segs = opts.zoom?.segments || [];
    const cam = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const t = i / HZ;
      let s = 1, cx = fx[i], cy = fy[i];
      for (const g of segs) {
        if (t < g.a || t > g.b) continue;
        const ramp = Math.min(rampT, (g.b - g.a) / 2);
        const w = Math.min(ease((t - g.a) / ramp), ease((g.b - t) / ramp));
        const sg = 1 + ((g.scale || 1.8) - 1) * w;
        if (sg >= s) { s = sg; if (g.focus) { cx = g.focus.x; cy = g.focus.y; } }
      }
      // 推近时中心被限制在画面内：缩放从 1 开始，中心自然从画面中央滑到焦点，不需要额外过渡
      const half = 0.5 / s;
      cam[3 * i] = Math.min(1 - half, Math.max(half, cx));
      cam[3 * i + 1] = Math.min(1 - half, Math.max(half, cy));
      cam[3 * i + 2] = s;
    }
    return { hz: HZ, n, cur, cam, clicks, hasEvents: ev.length > 0, fx: Float32Array.from(fx), fy: Float32Array.from(fy) };
  }

  function at(m, arr, stride, t) {
    const f = Math.min(m.n - 1, Math.max(0, t * m.hz));
    const i = Math.floor(f), k = f - i, i2 = Math.min(m.n - 1, i + 1);
    const out = [];
    for (let c = 0; c < stride; c++) out.push(arr[i * stride + c] + (arr[i2 * stride + c] - arr[i * stride + c]) * k);
    return out;
  }
  /** 光标位置 [x, y] */
  const cursorAt = (m, t) => at(m, m.cur, 2, t);
  /** 视口（归一化）：{ x, y, w, h, s } */
  function viewAt(m, t) {
    const [cx, cy, s] = at(m, m.cam, 3, t);
    const w = 1 / s;
    return { x: cx - w / 2, y: cy - w / 2, w, h: w, s };
  }
  /** 某段镜头推到最近时的画面范围（归一化）：固定焦点用焦点，跟随光标的取这段中间时刻的光标位置 */
  function shotRect(m, g) {
    const s = g.scale || 1.8, w = 1 / s, half = w / 2;
    let cx = 0.5, cy = 0.5;
    if (g.focus) { cx = g.focus.x; cy = g.focus.y; }
    else if (m?.fx) { const i = Math.min(m.n - 1, Math.max(0, Math.round(((g.a + g.b) / 2) * m.hz))); cx = m.fx[i]; cy = m.fy[i]; }
    cx = Math.min(1 - half, Math.max(half, cx)); cy = Math.min(1 - half, Math.max(half, cy));
    return { x: cx - half, y: cy - half, w, h: w, cx, cy };
  }

  /** 正在显示的波纹：[{x, y, p}]，p 为 0~1 的进度 */
  function ripplesAt(m, t) {
    const out = [];
    for (const [ct, x, y] of m.clicks) if (t >= ct && t < ct + RIPPLE) out.push({ x, y, p: (t - ct) / RIPPLE });
    return out;
  }

  /** 光标箭头外形（单位高度 1，尖端在原点）；引擎 Encode/Export 里有同一份 */
  const ARROW = [[0, 0], [0, 0.83], [0.21, 0.65], [0.35, 0.97], [0.48, 0.91], [0.35, 0.6], [0.62, 0.6]];
  /** 光标高度（画布像素）：size 倍的「真实光标约占屏幕高 2.2%」，随运镜一起放大 */
  const cursorHeight = (size, contentH, view) => size * 0.022 * contentH / view.h;
  /** 波纹半径与透明度 */
  const ripple = (p, cursorH) => ({ r: (0.35 + 0.65 * p) * 1.6 * cursorH, a: 1 - p });

  /** 导出给引擎的 motion.json */
  function toFile(m, cursor, cursorHidden, blur = 0) {
    const r4 = (v) => Math.round(v * 1e4) / 1e4;
    return {
      version: 1, hz: m.hz, n: m.n,
      cursor: { show: !!(cursorHidden && cursor.show && m.hasEvents), ripple: !!(cursor.ripple && m.hasEvents), size: cursor.size },
      cur: Array.from(m.cur, r4), cam: Array.from(m.cam, r4), clicks: m.clicks, ripple: RIPPLE,
      blur: Math.min(0.3, Math.max(0, blur || 0)),   // 运动模糊（只在导出时生效）
    };
  }

  return { HZ, RIPPLE, STRENGTH, build, autoZoom, shotRect, cursorAt, viewAt, ripplesAt, ARROW, cursorHeight, ripple, toFile, normalize };
})();
if (typeof module !== 'undefined') module.exports = Motion;
