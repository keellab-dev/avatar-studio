// 画面布局：与原生引擎 Export.swift 里的 Layout 完全一致（修改时两边同步），保证预览所见即导出所得。
const Layout = {
  ASPECTS: { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:3': 4 / 3, '3:4': 3 / 4, '4:5': 4 / 5 },

  /** 画布尺寸：横版以高度为基准，竖版以宽度为基准 */
  canvasSize(srcW, srcH, aspect, base) {
    const a = Layout.ASPECTS[aspect] || srcW / Math.max(srcH, 1);
    let w, h;
    if (a >= 1) { h = base; w = h * a; } else { w = base; h = w / a; }
    return { w: Math.round(w) & ~1, h: Math.round(h) & ~1 };
  },

  /** 屏幕画面矩形（左上原点） */
  contentRect(W, H, srcW, srcH, padding) {
    const pad = padding * Math.min(W, H);
    const s = Math.min((W - 2 * pad) / srcW, (H - 2 * pad) / srcH);
    const cw = srcW * s, ch = srcH * s;
    return { x: (W - cw) / 2, y: (H - ch) / 2, w: cw, h: ch };
  },

  /** 气泡从源画面里取的区域（左上原点像素）：有人脸 [cx, cy, h] 时以人脸为中心，让脸占气泡高度的 k；否则居中裁切 */
  faceCrop(vw, vh, want, face, k, fy = 0.5) {
    if (!face || !(face[2] > 0.02)) {
      if (vw / vh > want) { const w = vh * want; return { x: (vw - w) / 2, y: 0, w, h: vh }; }
      const h = vw / want; return { x: 0, y: (vh - h) / 2, w: vw, h };
    }
    let h = (face[2] * vh) / k, w = h * want;
    const s = Math.min(1, vw / w, vh / h); w *= s; h *= s;
    const x = Math.min(Math.max(face[0] * vw - w / 2, 0), vw - w);
    const y = Math.min(Math.max(face[1] * vh - h * fy, 0), vh - h);   // 脸在气泡里的高度位置 fy
    return { x, y, w, h };
  },

  /** 按人脸取景的参数（与 Export.swift 一致）：照着形象画面的构图（脸多大、在什么高度）去裁真人画面。
   *  人脸检测框只到额头，真人有头发和肩膀，看起来比同样框高的形象大一点，所以占比再乘 0.88。 */
  faceFrame(camera, useAvatar) {
    if (camera.frameFace === false) return { face: null, k: 0.6, fy: 0.5 };
    const f = camera.faces || {}, pick = (x) => (x && x.h ? [x.cx, x.cy, x.h] : null);
    const av = pick(f.avatar);
    return {
      face: pick(useAvatar ? f.avatar : f.camera),
      k: av ? Math.min(0.75, Math.max(0.4, av[2] * 0.88)) : 0.55,
      // 脸中心至少放在 0.95k 处：脸框上面还有大约半张脸高的头发，这样真人整个头都在气泡里
      fy: av ? Math.min(0.66, Math.max(0.42, av[1], 0.95 * Math.min(0.75, Math.max(0.4, av[2] * 0.88)))) : 0.55,
    };
  },

  /** 气泡矩形与圆角半径 */
  bubbleRect(W, H, b, camAspect) {
    const base = Math.min(W, H);
    const bh = b.size * base;
    const bw = b.shape === 'source' ? bh * camAspect : bh;
    const m = 0.02 * base;
    const cx = Math.min(Math.max(b.x * W, bw / 2 + m), W - bw / 2 - m);
    const cy = Math.min(Math.max(b.y * H, bh / 2 + m), H - bh / 2 - m);
    const r = b.shape === 'circle' ? bw / 2 : b.shape === 'rounded' ? 0.22 * bw : 0.08 * bh;
    return { x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh, r };
  },
};
