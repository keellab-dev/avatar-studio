// 生成 renderer/vendor/：打包本机 3D 形象模块、复制 MediaPipe 的 wasm、下载识别模型（已有就跳过）。
// node build/vendor.js [--watch]
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const app = path.join(__dirname, '..');
const out = path.join(app, 'renderer', 'vendor');
const mp = path.join(out, 'mediapipe');
fs.mkdirSync(mp, { recursive: true });

const MODELS = {
  'face_landmarker.task': 'face_landmarker/face_landmarker/float16/latest/face_landmarker.task',
  'pose_landmarker_full.task': 'pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
  'hand_landmarker.task': 'hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task',
};

async function main() {
  const wasm = path.join(app, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
  for (const f of fs.readdirSync(wasm)) fs.copyFileSync(path.join(wasm, f), path.join(mp, f));

  for (const [f, u] of Object.entries(MODELS)) {
    const dst = path.join(mp, f);
    if (fs.existsSync(dst) && fs.statSync(dst).size > 0) continue;
    console.log('下载', f);
    const r = await fetch('https://storage.googleapis.com/mediapipe-models/' + u);
    if (!r.ok) throw new Error(`下载 ${f} 失败：HTTP ${r.status}`);
    fs.writeFileSync(dst + '.part', Buffer.from(await r.arrayBuffer()));
    fs.renameSync(dst + '.part', dst);
  }

  // 下载 Live2D Cubism Core 运行时（支持导入自定义 .model3.json）
  const cubismCore = path.join(out, 'live2dcubismcore.min.js');
  if (!fs.existsSync(cubismCore) || fs.statSync(cubismCore).size === 0) {
    console.log('下载 live2dcubismcore.min.js');
    for (const u of [
      'https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js',
      'https://cdn.jsdelivr.net/gh/dylanNew/live2d/webgl/Live2D/lib/live2dcubismcore.min.js',
    ]) {
      const r = await fetch(u);
      if (r.ok) { fs.writeFileSync(cubismCore, Buffer.from(await r.arrayBuffer())); break; }
    }
  }

  const opts = {
    entryPoints: [path.join(app, 'renderer', 'avatar3d', 'index.js')],
    outfile: path.join(out, 'avatar3d.js'),
    bundle: true, format: 'iife', globalName: 'Avatar3D', target: 'chrome130',
    minify: !process.argv.includes('--watch'), sourcemap: true, legalComments: 'linked', logLevel: 'info',
  };
  const cubismOpts = {
    entryPoints: [path.join(app, 'renderer', 'live2d-cubism', 'index.js')],
    outfile: path.join(out, 'live2d-cubism.js'),
    bundle: true, format: 'iife', globalName: 'Live2DCubism', target: 'chrome130',
    minify: !process.argv.includes('--watch'), sourcemap: false, legalComments: 'linked', logLevel: 'info',
  };
  if (process.argv.includes('--watch')) {
    await (await esbuild.context(opts)).watch();
    await (await esbuild.context(cubismOpts)).watch();
  } else {
    await esbuild.build(opts);
    await esbuild.build(cubismOpts);
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
