// Deep-Live-Cam 本机换脸调度器（调用 engine/faceswap/swap.py + Apple Silicon CoreML）
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { app } = require('electron');
const library = require('./library');
const engine = require('./engine');

const running = new Map();
let installAbort = null;

const BASE_DIR = () => path.join(os.homedir(), '.avatar-studio');
const VENV_PY = () => path.join(BASE_DIR(), 'faceswap-venv', 'bin', 'python3');
const MODELS_DIR = () => path.join(BASE_DIR(), 'models');

function status() {
  const py = VENV_PY();
  const inswapper = path.join(MODELS_DIR(), 'inswapper_128.onnx');
  const gfpgan = path.join(MODELS_DIR(), 'GFPGANv1.4.onnx');
  const xseg = path.join(MODELS_DIR(), 'xseg_1.onnx');
  const okFile = (p, minBytes) => { try { return fs.statSync(p).size >= minBytes; } catch { return false; } };
  const hasPython = fs.existsSync(py);
  const hasInswapper = okFile(inswapper, 100_000_000);
  const hasGfpgan = okFile(gfpgan, 100_000_000);
  const hasXseg = okFile(xseg, 1_000_000);
  return {
    ready: hasPython && hasInswapper,
    fullReady: hasPython && hasInswapper && hasGfpgan && hasXseg,
    hasPython, hasModel: hasInswapper, hasGfpgan, hasXseg,
    installing: !!installAbort,
  };
}

function runProc(cmd, args, { signal, onLine } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const onAbort = () => { try { proc.kill('SIGKILL'); } catch {} reject(new Error('已取消安装')); };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let errTail = '';
    const handle = (d) => {
      const s = d.toString();
      errTail = (errTail + s).slice(-2000);
      if (onLine) s.split(/\r?\n/).forEach((l) => l.trim() && onLine(l.trim()));
    };
    proc.stdout.on('data', handle);
    proc.stderr.on('data', handle);
    proc.on('error', (e) => { signal?.removeEventListener('abort', onAbort); reject(e); });
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return;
      if (code === 0) resolve();
      else reject(new Error(errTail.trim().split('\n').pop() || `${cmd} 退出码 ${code}`));
    });
  });
}

async function downloadFile(urls, dst, { minBytes = 1000, signal, onProgress } = {}) {
  try { if (fs.statSync(dst).size >= minBytes) return; } catch {}
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const part = dst + '.part';
  let lastErr = null;
  for (const url of (Array.isArray(urls) ? urls : [urls])) {
    try {
      const res = await fetch(url, { signal, redirect: 'follow' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const total = Number(res.headers.get('content-length')) || 0;
      const ws = fs.createWriteStream(part);
      let got = 0, lastEmit = 0;
      const reader = res.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          ws.write(Buffer.from(value));
          got += value.byteLength;
          const now = Date.now();
          if (now - lastEmit > 200) {
            lastEmit = now;
            onProgress?.(total ? got / total : 0, got, total);
          }
        }
      } finally {
        await new Promise((r) => ws.end(r));
      }
      if (fs.statSync(part).size < minBytes) throw new Error('下载文件不完整');
      fs.renameSync(part, dst);
      onProgress?.(1, got, total || got);
      return;
    } catch (e) {
      try { fs.rmSync(part, { force: true }); } catch {}
      if (signal?.aborted) throw new Error('已取消安装');
      lastErr = e;
    }
  }
  throw lastErr || new Error('下载失败');
}

function findLocalPython311() {
  const cands = [
    path.join(BASE_DIR(), 'python311', 'bin', 'python3.11'),
    '/opt/homebrew/opt/python@3.11/bin/python3.11',
    '/opt/homebrew/bin/python3.11',
    '/opt/homebrew/opt/python@3.12/bin/python3.12',
    '/opt/homebrew/bin/python3.12',
  ];
  return cands.find((p) => fs.existsSync(p)) || null;
}

/** App 内一键安装 Deep-Live-Cam 独立运行时与全部模型（无需 Homebrew 或终端） */
async function install(onProgress) {
  if (installAbort) throw new Error('正在安装中');
  const ac = new AbortController();
  installAbort = ac;
  const report = (progress, message) => onProgress?.({ progress: Math.max(0, Math.min(1, progress)), message });
  const fmtMB = (b) => `${(b / 1048576).toFixed(0)} MB`;
  try {
    fs.mkdirSync(MODELS_DIR(), { recursive: true });

    // 1. 准备独立 Python 3.11（0% -> 12%）
    let py = findLocalPython311();
    if (!py) {
      report(0.02, '下载独立 Python 3.11 运行时…');
      const tgz = path.join(BASE_DIR(), 'python311.tar.gz');
      const pyUrl = 'https://github.com/astral-sh/python-build-standalone/releases/download/20250212/cpython-3.11.11+20250212-aarch64-apple-darwin-install_only_stripped.tar.gz';
      await downloadFile([pyUrl], tgz, {
        minBytes: 5_000_000, signal: ac.signal,
        onProgress: (p, got, tot) => report(0.02 + p * 0.08, `下载 Python 3.11（${fmtMB(got)}${tot ? '/' + fmtMB(tot) : ''}）`),
      });
      report(0.11, '解压 Python 3.11…');
      const pyDir = path.join(BASE_DIR(), 'python311');
      fs.rmSync(pyDir, { recursive: true, force: true });
      fs.mkdirSync(pyDir, { recursive: true });
      await runProc('tar', ['-xzf', tgz, '-C', pyDir, '--strip-components=1'], { signal: ac.signal });
      fs.rmSync(tgz, { force: true });
      py = path.join(pyDir, 'bin', 'python3.11');
    }

    // 2. 创建虚拟环境并安装核心依赖（12% -> 35%）
    const venv = path.join(BASE_DIR(), 'faceswap-venv');
    if (!fs.existsSync(VENV_PY())) {
      report(0.14, '创建本机换脸环境…');
      await runProc(py, ['-m', 'venv', venv], { signal: ac.signal });
    }
    report(0.18, '安装换脸引擎依赖（OpenCV / InsightFace / ONNX CoreML）…');
    await runProc(path.join(venv, 'bin', 'pip'), ['install', '--upgrade', 'pip'], { signal: ac.signal });
    await runProc(path.join(venv, 'bin', 'pip'), ['install', 'numpy<2', 'opencv-python', 'insightface', 'onnxruntime'], {
      signal: ac.signal,
      onLine: (l) => { if (/Collecting|Downloading|Installing/.test(l)) report(0.26, '安装依赖：' + l.slice(0, 42)); },
    });

    // 3. 下载三大 ONNX 模型（35% -> 90%，支持 HuggingFace + hf-mirror 国内镜像自动回退）
    await downloadFile(
      [
        'https://huggingface.co/ezioruan/inswapper_128.onnx/resolve/main/inswapper_128.onnx',
        'https://hf-mirror.com/ezioruan/inswapper_128.onnx/resolve/main/inswapper_128.onnx',
      ],
      path.join(MODELS_DIR(), 'inswapper_128.onnx'),
      {
        minBytes: 100_000_000, signal: ac.signal,
        onProgress: (p, got, tot) => report(0.35 + p * 0.30, `下载换脸模型 ${Math.round(p * 100)}%（${fmtMB(got)}/${fmtMB(tot || 554e6)}）`),
      },
    );
    await downloadFile(
      [
        'https://huggingface.co/hacksider/deep-live-cam/resolve/main/GFPGANv1.4.onnx',
        'https://hf-mirror.com/hacksider/deep-live-cam/resolve/main/GFPGANv1.4.onnx',
        'https://huggingface.co/facefusion/models-3.0.0/resolve/main/gfpgan_1.4.onnx',
        'https://hf-mirror.com/facefusion/models-3.0.0/resolve/main/gfpgan_1.4.onnx',
      ],
      path.join(MODELS_DIR(), 'GFPGANv1.4.onnx'),
      {
        minBytes: 100_000_000, signal: ac.signal,
        onProgress: (p, got, tot) => report(0.65 + p * 0.18, `下载超清增强模型 ${Math.round(p * 100)}%（${fmtMB(got)}/${fmtMB(tot || 340e6)}）`),
      },
    );
    await downloadFile(
      [
        'https://huggingface.co/OwlMaster/AllFilesRope/resolve/main/occluder.onnx',
        'https://hf-mirror.com/OwlMaster/AllFilesRope/resolve/main/occluder.onnx',
      ],
      path.join(MODELS_DIR(), 'occluder.onnx'),
      {
        minBytes: 1_000_000, signal: ac.signal,
        onProgress: (p, got, tot) => report(0.83 + p * 0.07, `下载高速防遮挡模型 ${Math.round(p * 100)}%（${fmtMB(got)}/${fmtMB(tot || 55e6)}）`),
      },
    );

    // 4. 预下载 buffalo_l 人脸检测模型（90% -> 100%）
    report(0.92, '初始化人脸检测与 CoreML 加速…');
    await runProc(VENV_PY(), ['-c',
      'from insightface.app import FaceAnalysis; app = FaceAnalysis(name="buffalo_l", allowed_modules=["detection","recognition"], providers=["CPUExecutionProvider"]); app.prepare(ctx_id=0, det_size=(224,224)); print("OK")',
    ], { signal: ac.signal });

    report(1, '本机换脸组件安装完成！');
    return status();
  } finally {
    installAbort = null;
  }
}

function cancelInstall() {
  if (installAbort) { installAbort.abort(); installAbort = null; }
}

function scriptPath(name = 'swap.py') {
  const packaged = path.join(process.resourcesPath || '', 'faceswap', name);
  if (app.isPackaged && fs.existsSync(packaged)) return packaged;
  return path.join(__dirname, '..', '..', 'engine', 'faceswap', name);
}

function pythonBin() {
  const venv = path.join(os.homedir(), '.avatar-studio', 'faceswap-venv', 'bin', 'python3');
  if (fs.existsSync(venv)) return venv;
  return 'python3';
}

async function generate(id, { faceImage, occluder = true }, onProgress) {
  if (running.has(id)) throw new Error('正在换脸生成中');
  if (!faceImage || !fs.existsSync(faceImage)) throw new Error('请先选择一张目标人脸图片');
  const dir = library.dirOf(id);
  const p = library.readJSON(path.join(dir, 'project.json'));
  if (!p?.tracks?.camera) throw new Error('这条录制没有摄像头画面');
  const camPath = path.join(dir, p.tracks.camera);
  const rawOut = path.join(dir, 'avatar.swap.mp4');
  const finalOut = path.join(dir, 'avatar.mp4');

  onProgress({ stage: 'swap', progress: 0.02, message: '启动 Deep-Live-Cam 本机换脸' });

  await new Promise((resolve, reject) => {
    const args = [scriptPath(), '--source', faceImage, '--in', camPath, '--out', rawOut];
    if (occluder === false) args.push('--no-occluder');
    const proc = spawn(pythonBin(), args, { stdio: ['ignore', 'pipe', 'pipe'] });
    running.set(id, proc);
    let buf = '', errText = '', lastErr = null;
    proc.stdout.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        try {
          const j = JSON.parse(line);
          if (j.event === 'progress') onProgress({ stage: 'swap', progress: j.progress * 0.92, message: j.message });
          if (j.event === 'error') lastErr = j.message;
        } catch {}
      }
    });
    proc.stderr.on('data', (d) => { errText += d.toString(); });
    proc.on('error', (e) => { running.delete(id); reject(e); });
    proc.on('close', (code) => {
      running.delete(id);
      if (code !== 0 || lastErr) reject(new Error(lastErr || errText.trim().split('\n').pop() || `换脸进程退出码 ${code}`));
      else resolve();
    });
  });

  // 按原摄像头轨真实时间戳重对齐，避免 VFR 掉帧导致的口型漂移
  onProgress({ stage: 'align', progress: 0.94, message: '按摄像头时间戳对齐' });
  try {
    await engine.run(['retime', '--in', rawOut, '--ref', camPath, '--out', finalOut], null, { timeout: 120000 });
    fs.rmSync(rawOut, { force: true });
  } catch {
    fs.renameSync(rawOut, finalOut);
  }

  const q = library.readJSON(path.join(dir, 'project.json'));
  q.tracks.avatar = 'avatar.mp4';
  q.camera.useAvatar = true;
  q.avatar = {
    ...q.avatar, auto: false, status: 'done', timing: 'pts',
    generatedWith: { kind: 'faceswap', face: path.basename(faceImage), at: Date.now() },
  };
  library.save(id, q);
  onProgress({ stage: 'done', progress: 1, message: 'Deep-Live-Cam 换脸完成' });
  return q;
}

function cancel(id) {
  const proc = running.get(id);
  if (proc) { try { proc.kill('SIGKILL'); } catch {} running.delete(id); }
}

/** 录制时实时换脸常驻进程（stdin/stdout 二进制帧流，单帧并发不积压） */
function startLive(faceImage, { occluder = true, onReady, onFrame, onError } = {}) {
  if (!faceImage || !fs.existsSync(faceImage)) {
    onError?.('找不到目标人脸图片');
    return null;
  }
  const args = [scriptPath('live.py'), '--source', faceImage];
  if (occluder === false) args.push('--no-occluder');
  const proc = spawn(pythonBin(), args, {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let ready = false, busy = false, closed = false;
  let outBuf = Buffer.alloc(0);
  let errBuf = '';

  proc.stderr.on('data', (d) => {
    errBuf += d.toString();
    let i;
    while ((i = errBuf.indexOf('\n')) >= 0) {
      const line = errBuf.slice(0, i).trim(); errBuf = errBuf.slice(i + 1);
      if (!line) continue;
      try {
        const j = JSON.parse(line);
        if (j.event === 'ready' && !ready) { ready = true; onReady?.(); }
        if (j.event === 'error') onError?.(j.message);
      } catch { /* 忽略 onnxruntime 非 JSON 日志 */ }
    }
  });

  proc.stdout.on('data', (chunk) => {
    outBuf = Buffer.concat([outBuf, chunk]);
    while (outBuf.length >= 12) {
      const t = outBuf.readDoubleLE(0);
      const len = outBuf.readUInt32LE(8);
      if (outBuf.length < 12 + len) break;
      const jpg = outBuf.subarray(12, 12 + len);
      outBuf = outBuf.subarray(12 + len);
      busy = false;
      onFrame?.(t, jpg);
    }
  });

  proc.on('error', (e) => { closed = true; onError?.(e.message); });
  proc.on('close', () => { closed = true; });

  return {
    isReady: () => ready,
    push(t, jpgBuf) {
      if (closed || !ready || busy || !jpgBuf?.length) return false;
      busy = true;
      const hdr = Buffer.allocUnsafe(12);
      hdr.writeDoubleLE(Number(t) || 0, 0);
      hdr.writeUInt32LE(jpgBuf.length, 8);
      try {
        proc.stdin.write(hdr);
        proc.stdin.write(jpgBuf);
        return true;
      } catch {
        busy = false;
        return false;
      }
    },
    stop() {
      closed = true;
      try { proc.stdin.end(); } catch {}
      setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 400);
    },
  };
}

module.exports = { generate, cancel, startLive, status, install, cancelInstall };
