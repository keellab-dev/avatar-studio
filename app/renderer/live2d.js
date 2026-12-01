'use strict';
// 本机 60fps Live2D 风格 2D 形象引擎（基于已打包的 MediaPipe FaceLandmarker 52 Blendshapes）
// 接口与 Avatar3D 完全一致：Live2DAvatar.create({ canvas, style, base, width, height }) -> { update(src, ms), faceAvg() }
// 100% 本机离线运行，录制时气泡实时 60fps 驱动，编辑器也可离线逐帧重渲染。
(() => {
  const THEMES = {
    studio: {
      bg0: '#1b2038', bg1: '#2e365c', hair: '#252b48', hairHi: '#4a568a', hairShade: '#181c30',
      skin: '#ffe5d4', skinShade: '#f0c4ae', eye: '#4f7cff', eyeHi: '#a6c8ff',
      shirt: '#2a2f45', collar: '#ff6a3d', blush: 'rgba(255,120,130,',
    },
    cyber: {
      bg0: '#12131f', bg1: '#28183b', hair: '#1d1b2e', hairHi: '#ff4fa3', hairShade: '#110f1c',
      skin: '#ffe8dc', skinShade: '#ecc5b4', eye: '#00d2ff', eyeHi: '#b8f4ff',
      shirt: '#1d1e2b', collar: '#00d2ff', blush: 'rgba(255,95,165,',
    },
    warm: {
      bg0: '#2d221c', bg1: '#523a2c', hair: '#3b261d', hairHi: '#7a523e', hairShade: '#261711',
      skin: '#ffe3ce', skinShade: '#eabfa3', eye: '#d97b38', eyeHi: '#ffd09c',
      shirt: '#332924', collar: '#ff7a45', blush: 'rgba(255,130,100,',
    },
  };

  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  async function loadFaceLandmarker(base) {
    const mp = window.Avatar3D;
    if (!mp?.FilesetResolver || !mp?.FaceLandmarker) return null;
    const b = (base || 'vendor/').replace(/\/?$/, '/');
    const fileset = await mp.FilesetResolver.forVisionTasks(b + 'mediapipe');
    const mk = (delegate) => ({
      baseOptions: { modelAssetPath: b + 'mediapipe/face_landmarker.task', delegate },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    });
    try { return await mp.FaceLandmarker.createFromOptions(fileset, mk('GPU')); }
    catch { return await mp.FaceLandmarker.createFromOptions(fileset, mk('CPU')); }
  }

  function extractParams(res) {
    const cats = res?.faceBlendshapes?.[0]?.categories;
    if (!cats?.length) return null;
    const m = {};
    for (const c of cats) m[c.categoryName] = c.score;
    let yaw = 0, pitch = 0, roll = 0;
    const mat = res.facialTransformationMatrixes?.[0]?.data;
    if (mat && mat.length >= 16) {
      // 列主序 4×4 矩阵提取欧拉角
      yaw = clamp(Math.asin(clamp(-mat[8], -1, 1)), -0.6, 0.6);
      pitch = clamp(Math.atan2(mat[9], mat[10]), -0.5, 0.5);
      roll = clamp(Math.atan2(mat[4], mat[0]), -0.5, 0.5);
    }
    return {
      // 输出画布遵循与原始摄像头一致的坐标约定（气泡和编辑器默认镜像显示），
      // 修正 MediaPipe (+Y 向上、+X 向右) → Canvas (+Y 向下) 的符号：
      yaw: clamp(-yaw * 1.45, -0.85, 0.85),
      pitch: clamp(-pitch * 1.45, -0.7, 0.7),
      roll: clamp(-roll * 1.25, -0.65, 0.65),
      blinkL: clamp((m.eyeBlinkRight || 0) * 1.35, 0, 1),
      blinkR: clamp((m.eyeBlinkLeft || 0) * 1.35, 0, 1),
      gazeX: clamp(((m.eyeLookOutLeft || 0) - (m.eyeLookInLeft || 0) + (m.eyeLookInRight || 0) - (m.eyeLookOutRight || 0)) * 0.95, -1, 1),
      gazeY: clamp(((m.eyeLookUpLeft || 0) - (m.eyeLookDownLeft || 0)) * 1.1, -1, 1),
      jaw: clamp((m.jawOpen || 0) * 2.35, 0, 1),
      smile: clamp(((m.mouthSmileLeft || 0) + (m.mouthSmileRight || 0)) * 0.95, 0, 1),
      pucker: clamp((m.mouthPucker || 0) * 1.5, 0, 1),
      browUp: clamp((m.browInnerUp || 0) * 1.8, 0, 1),
      browDown: clamp(((m.browDownLeft || 0) + (m.browDownRight || 0)) * 0.9, 0, 1),
    };
  }

  function drawCharacter(ctx, W, H, st, theme, tSec) {
    const cx = W * 0.5, cy = H * 0.54;
    const U = Math.min(W, H);
    const breath = Math.sin(tSec * 2.1) * U * 0.006;

    // 1. 柔和工作室背景
    const bg = ctx.createRadialGradient(cx, cy * 0.8, U * 0.05, cx, cy, U * 0.85);
    bg.addColorStop(0, theme.bg1);
    bg.addColorStop(1, theme.bg0);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.translate(cx + st.yaw * U * 0.14, cy + breath + st.pitch * U * 0.10);

    // 2. 肩膀与服装（跟随轻微摆动）
    ctx.save();
    ctx.rotate(-st.roll * 0.22);
    ctx.fillStyle = theme.shirt;
    ctx.beginPath();
    ctx.ellipse(0, U * 0.44, U * 0.34, U * 0.24, 0, Math.PI, Math.PI * 2);
    ctx.lineTo(U * 0.34, U * 0.6);
    ctx.lineTo(-U * 0.34, U * 0.6);
    ctx.closePath();
    ctx.fill();
    // 领口装饰
    ctx.strokeStyle = theme.collar;
    ctx.lineWidth = U * 0.016;
    ctx.beginPath();
    ctx.moveTo(-U * 0.11, U * 0.24);
    ctx.quadraticCurveTo(0, U * 0.34, U * 0.11, U * 0.24);
    ctx.stroke();
    // 脖子
    ctx.fillStyle = theme.skinShade;
    ctx.beginPath();
    ctx.roundRect(-U * 0.058, U * 0.11, U * 0.116, U * 0.16, U * 0.03);
    ctx.fill();
    ctx.restore();

    // 3. 头部组（旋转 + 头发物理摆动）
    ctx.save();
    ctx.rotate(-st.roll * 0.92);
    const hx = st.yaw * U * 0.16;
    const hy = st.pitch * U * 0.12;

    // 后发（带物理滞后摆动）
    ctx.save();
    ctx.translate(-st.hairSway * U * 0.05, 0);
    ctx.fillStyle = theme.hairShade;
    ctx.beginPath();
    ctx.ellipse(0, -U * 0.02, U * 0.275, U * 0.30, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 耳朵
    ctx.fillStyle = theme.skin;
    ctx.beginPath();
    ctx.ellipse(-U * 0.215 + hx * 0.2, U * 0.01, U * 0.038, U * 0.052, -0.1, 0, Math.PI * 2);
    ctx.ellipse(U * 0.215 + hx * 0.2, U * 0.01, U * 0.038, U * 0.052, 0.1, 0, Math.PI * 2);
    ctx.fill();

    // 脸型轮廓
    ctx.fillStyle = theme.skin;
    ctx.beginPath();
    ctx.moveTo(-U * 0.21, -U * 0.05);
    ctx.bezierCurveTo(-U * 0.22, U * 0.12, -U * 0.12, U * 0.21, hx * 0.3, U * 0.22);
    ctx.bezierCurveTo(U * 0.12, U * 0.21, U * 0.22, U * 0.12, U * 0.21, -U * 0.05);
    ctx.bezierCurveTo(U * 0.21, -U * 0.24, -U * 0.21, -U * 0.24, -U * 0.21, -U * 0.05);
    ctx.closePath();
    ctx.fill();

    // 腮红（微笑时加深）
    const blushA = 0.14 + st.smile * 0.26;
    ctx.fillStyle = `${theme.blush}${blushA.toFixed(2)})`;
    ctx.beginPath();
    ctx.ellipse(-U * 0.12 + hx * 0.65, U * 0.065 + hy * 0.65, U * 0.042, U * 0.022, 0, 0, Math.PI * 2);
    ctx.ellipse(U * 0.12 + hx * 0.65, U * 0.065 + hy * 0.65, U * 0.042, U * 0.022, 0, 0, Math.PI * 2);
    ctx.fill();

    // 4. 眼睛（眨眼 + 视线追踪 + 高光）
    const drawEye = (side, blink) => {
      const ex = side * U * 0.095 + hx * 0.72;
      const ey = -U * 0.015 + hy * 0.72;
      const ew = U * 0.052, eh = U * 0.048 * Math.max(0.06, 1 - blink * 0.94);
      ctx.save();
      ctx.translate(ex, ey);
      if (blink > 0.75) {
        // 笑眼/闭眼弧线
        ctx.strokeStyle = '#1b1a22';
        ctx.lineWidth = U * 0.011;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-ew * 0.85, 0);
        ctx.quadraticCurveTo(0, st.smile > 0.35 ? -ew * 0.45 : ew * 0.25, ew * 0.85, 0);
        ctx.stroke();
      } else {
        // 眼白
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.ellipse(0, 0, ew, eh, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.save();
        ctx.clip();
        // 虹膜 + 瞳孔（随 gaze 偏移）
        const gx = st.gazeX * ew * 0.35, gy = -st.gazeY * eh * 0.3;
        const ig = ctx.createRadialGradient(gx, gy - eh * 0.1, eh * 0.1, gx, gy, eh * 0.95);
        ig.addColorStop(0, theme.eyeHi);
        ig.addColorStop(0.55, theme.eye);
        ig.addColorStop(1, '#15192b');
        ctx.fillStyle = ig;
        ctx.beginPath();
        ctx.ellipse(gx, gy, ew * 0.64, eh * 0.86, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#10121e';
        ctx.beginPath();
        ctx.ellipse(gx, gy, ew * 0.3, eh * 0.42, 0, 0, Math.PI * 2);
        ctx.fill();
        // 动漫双高光
        ctx.fillStyle = 'rgba(255,255,255,0.95)';
        ctx.beginPath();
        ctx.arc(gx - ew * 0.22, gy - eh * 0.26, ew * 0.17, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(gx + ew * 0.2, gy + eh * 0.22, ew * 0.08, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        // 上睫毛线
        ctx.strokeStyle = '#181822';
        ctx.lineWidth = U * 0.012;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.ellipse(0, -eh * 0.08, ew * 1.04, eh * 0.96, 0, Math.PI * 1.12, Math.PI * 1.88);
        ctx.stroke();
      }
      ctx.restore();
    };
    drawEye(-1, st.blinkL);
    drawEye(1, st.blinkR);

    // 5. 眉毛
    const drawBrow = (side) => {
      const bx = side * U * 0.095 + hx * 0.72;
      const by = -U * 0.088 + hy * 0.72 - st.browUp * U * 0.025 + st.browDown * U * 0.018;
      ctx.strokeStyle = theme.hair;
      ctx.lineWidth = U * 0.011;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(bx - side * U * 0.045, by + st.browDown * U * 0.012);
      ctx.quadraticCurveTo(bx, by - U * 0.014, bx + side * U * 0.045, by + U * 0.004);
      ctx.stroke();
    };
    drawBrow(-1);
    drawBrow(1);

    // 6. 鼻尖高光点
    ctx.fillStyle = theme.skinShade;
    ctx.beginPath();
    ctx.ellipse(hx * 0.85, U * 0.045 + hy * 0.75, U * 0.01, U * 0.007, 0, 0, Math.PI * 2);
    ctx.fill();

    // 7. 嘴型（高灵敏度口型开合 + 牙齿 + 微笑 + 嘟嘴）
    const mx = hx * 0.78, my = U * 0.12 + hy * 0.78;
    const mw = U * (0.058 + st.smile * 0.042 - st.pucker * 0.028);
    const mh = U * (0.010 + st.jaw * 0.105);
    ctx.save();
    ctx.translate(mx, my);
    if (st.jaw > 0.05) {
      ctx.fillStyle = '#82232f';
      ctx.beginPath();
      ctx.moveTo(-mw, -mh * 0.28);
      ctx.quadraticCurveTo(0, -mh * (0.42 - st.smile * 0.35), mw, -mh * 0.28);
      ctx.quadraticCurveTo(mw * 0.78, mh * 1.15, 0, mh * 1.15);
      ctx.quadraticCurveTo(-mw * 0.78, mh * 1.15, -mw, -mh * 0.28);
      ctx.closePath();
      ctx.fill();
      // 上排牙齿
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.beginPath();
      ctx.roundRect(-mw * 0.62, -mh * 0.22, mw * 1.24, Math.min(mh * 0.32, U * 0.022), U * 0.006);
      ctx.fill();
      // 舌头
      ctx.fillStyle = '#e86a76';
      ctx.beginPath();
      ctx.ellipse(0, mh * 0.74, mw * 0.52, mh * 0.38, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.strokeStyle = '#6e3438';
      ctx.lineWidth = U * 0.009;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-mw * 0.85, -st.smile * U * 0.012);
      ctx.quadraticCurveTo(0, st.smile * U * 0.025, mw * 0.85, -st.smile * U * 0.012);
      ctx.stroke();
    }
    ctx.restore();

    // 8. 前发刘海（带高光带与轻微物理摆动）
    ctx.save();
    ctx.translate(st.hairSway * U * 0.025, 0);
    ctx.fillStyle = theme.hair;
    ctx.beginPath();
    ctx.moveTo(-U * 0.24, -U * 0.04);
    ctx.bezierCurveTo(-U * 0.26, -U * 0.28, U * 0.26, -U * 0.28, U * 0.24, -U * 0.04);
    ctx.lineTo(U * 0.19, -U * 0.09);
    ctx.quadraticCurveTo(U * 0.11, -U * 0.14, U * 0.06, -U * 0.04);
    ctx.quadraticCurveTo(0, -U * 0.13, -U * 0.05, -U * 0.03);
    ctx.quadraticCurveTo(-U * 0.13, -U * 0.13, -U * 0.19, -U * 0.07);
    ctx.closePath();
    ctx.fill();
    // 动漫头发高光弧
    ctx.strokeStyle = theme.hairHi;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = U * 0.016;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0, -U * 0.11, U * 0.14, Math.PI * 1.18, Math.PI * 1.82);
    ctx.stroke();
    ctx.restore();

    ctx.restore(); // head
    ctx.restore(); // center
  }

  window.Live2DAvatar = {
    async create({ canvas, style = 'studio', model = '', background = '', base = 'vendor/', width = 640, height = 360 }) {
      canvas.width = width;
      canvas.height = height;
      const theme = THEMES[style] || THEMES.studio;
      const landmarker = await loadFaceLandmarker(base);
      const st = {
        yaw: 0, pitch: 0, roll: 0, blinkL: 0, blinkR: 0,
        gazeX: 0, gazeY: 0, jaw: 0, smile: 0.15, pucker: 0,
        browUp: 0, browDown: 0, hairSway: 0, lastYaw: 0,
      };
      let lastMs = 0;
      let cubism = null;
      let ctx = null;

      if (model && window.Live2DCubism && window.Live2DCubismCore) {
        try {
          cubism = await window.Live2DCubism.create({
            canvas, modelUrl: model, width, height, background: background || theme.bg0,
          });
        } catch (e) {
          console.error('[Live2D Cubism] 模型加载失败，回退内置 2D 形象:', e);
          cubism = null;
        }
      }
      if (!cubism) {
        ctx = canvas.getContext('2d');
        drawCharacter(ctx, width, height, st, theme, 0);
      }

      return {
        update(src, ms) {
          const tMs = Math.max(lastMs + 1, Math.round(ms || performance.now()));
          lastMs = tMs;
          let seen = false;
          if (landmarker) {
            try {
              const res = landmarker.detectForVideo(src, tMs);
              const p = extractParams(res);
              if (p) {
                seen = true;
                for (const k of Object.keys(p)) {
                  const alpha = (k === 'jaw' || k === 'blinkL' || k === 'blinkR' || k === 'smile' || k === 'pucker') ? 0.82 : 0.65;
                  st[k] = lerp(st[k], p[k], alpha);
                }
              }
            } catch { /* 坏帧跳过 */ }
          }
          const vel = st.yaw - st.lastYaw;
          st.lastYaw = st.yaw;
          st.hairSway = lerp(st.hairSway, clamp(vel * 8 + st.roll * 0.5, -1, 1), 0.18);
          if (cubism) cubism.apply(st, tMs);
          else if (ctx) drawCharacter(ctx, width, height, st, theme, tMs / 1000);
          return seen;
        },
        faceAvg() {
          return { cx: 0.5, cy: 0.48, h: 0.52 };
        },
        destroy() {
          cubism?.destroy?.();
        },
      };
    },
  };
})();
