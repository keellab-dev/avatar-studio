// Live2D Cubism 4 渲染封装（打包为 renderer/vendor/live2d-cubism.js）
// 供 renderer/live2d.js 在用户导入 .model3.json 时调用；依赖同目录的 live2dcubismcore.min.js。
import * as PIXI from 'pixi.js';
import { Live2DModel } from 'pixi-live2d-display/cubism4';

// pixi-live2d-display 需要挂载到全局 PIXI
window.PIXI = PIXI;

function parseColor(hex) {
  if (typeof hex === 'number') return hex;
  const s = String(hex || '#1b2038').replace('#', '');
  const n = parseInt(s, 16);
  return Number.isFinite(n) ? n : 0x1b2038;
}

export async function create({ canvas, modelUrl, width = 512, height = 512, background = '#1b2038' }) {
  if (!window.Live2DCubismCore) {
    throw new Error('缺少 Live2D Cubism Core（vendor/live2dcubismcore.min.js）');
  }
  canvas.width = width;
  canvas.height = height;

  const app = new PIXI.Application({
    view: canvas,
    width,
    height,
    backgroundColor: parseColor(background),
    antialias: true,
    preserveDrawingBuffer: true,
    autoStart: false,
    resolution: 1,
  });

  const model = await Live2DModel.from(modelUrl, {
    autoInteract: false,
    autoUpdate: false,
  });

  // 自动把模型上半身/头部居中取景（适配圆形/圆角气泡）
  const mw = model.width || 1000;
  const mh = model.height || 1000;
  const scale = Math.max(width / mw, height / mh) * 1.35;
  model.scale.set(scale);
  model.anchor.set(0.5, 0.28);
  model.x = width * 0.5;
  model.y = height * 0.42;

  app.stage.addChild(model);

  const core = () => model.internalModel?.coreModel;
  const setParam = (id, val) => {
    const c = core();
    if (!c) return;
    try { c.setParameterValueById(id, val); } catch { /* 某些模型没有该参数 */ }
  };

  let lastTs = performance.now();
  // 首帧渲染
  model.update(16);
  app.renderer.render(app.stage);

  return {
    apply(st, nowMs) {
      const dt = Math.max(8, Math.min(60, (nowMs || performance.now()) - lastTs));
      lastTs = nowMs || performance.now();
      // 先让物理/呼吸更新，再写入实时面部追踪参数覆盖
      model.update(dt);
      // MediaPipe/live2d.js 的 yaw/pitch/roll 已经是弧度范围（约 ±0.6..0.85）
      // Live2D 标准参数范围：AngleX/Y/Z ±30°，EyeOpen 0..1，MouthOpenY 0..1
      const ax = Math.max(-30, Math.min(30, st.yaw * 42));
      const ay = Math.max(-30, Math.min(30, -st.pitch * 45));
      const az = Math.max(-30, Math.min(30, -st.roll * 42));
      setParam('ParamAngleX', ax);
      setParam('ParamAngleY', ay);
      setParam('ParamAngleZ', az);
      setParam('ParamBodyAngleX', ax * 0.35);
      setParam('ParamBodyAngleZ', az * 0.25);
      setParam('ParamEyeLOpen', Math.max(0, Math.min(1, 1 - st.blinkL)));
      setParam('ParamEyeROpen', Math.max(0, Math.min(1, 1 - st.blinkR)));
      setParam('ParamEyeBallX', Math.max(-1, Math.min(1, st.gazeX)));
      setParam('ParamEyeBallY', Math.max(-1, Math.min(1, st.gazeY)));
      setParam('ParamMouthOpenY', Math.max(0, Math.min(1, st.jaw)));
      setParam('ParamMouthForm', Math.max(-1, Math.min(1, st.smile * 1.5 - st.pucker * 1.2)));
      const brow = Math.max(-1, Math.min(1, st.browUp - st.browDown));
      setParam('ParamBrowLY', brow);
      setParam('ParamBrowRY', brow);
      app.renderer.render(app.stage);
    },
    destroy() {
      try { app.destroy(false, { children: true, texture: true, baseTexture: true }); } catch {}
    },
  };
}
