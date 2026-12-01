// 影分身 Avatar Studio — 主进程
const { app, BrowserWindow, ipcMain, dialog, shell, screen, desktopCapturer, globalShortcut, systemPreferences, Tray, Menu, nativeImage, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const engine = require('./lib/engine');
const library = require('./lib/library');
const faceswap = require('./lib/faceswap');
const transcript = require('./lib/transcript');

const R = (f) => path.join(__dirname, 'renderer', f);
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const DEFAULT_SETTINGS = { lastSetup: null };
const settings = () => ({ ...DEFAULT_SETTINGS, ...library.readJSON(settingsFile(), {}) });
const saveSettings = (s) => library.writeJSON(settingsFile(), { ...settings(), ...s });

let home = null;
let bar = null;
let bubble = null;
let prompter = null;
let tray = null;
const editors = new Map();
const watchers = new Map();     // id -> FSWatcher（监听外部 CLI 对 project.json 的改动，实现热重载）
const selfSaveAt = new Map();   // id -> timestamp
let rec = null;   // 当前录制 { id, dir, proc, opts, startedAt, stopping, paused }

function wallpapersDir() {
  const d = path.join(app.getPath('userData'), 'wallpapers');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

const BUILTIN_WALLPAPERS = [
  ['washi', '和纸'], ['aurora', '极光'], ['dusk', '暮色'], ['forest', '森林'], ['galaxy', '星河'],
  ['blush', '绯霞'], ['clouds', '流云'], ['dune', '沙丘'], ['ember', '余烬'], ['ink', '墨韵'],
  ['lagoon', '泻湖'], ['lake', '湖光'], ['midnight', '午夜'], ['mist', '薄雾'], ['mountain', '远山'],
  ['porcelain', '素瓷'], ['sage', '鼠尾草'], ['sea', '海潮'], ['slate', '岩灰'], ['wave', '海浪'],
];

function listBuiltinWallpapers() {
  const dir = R('wallpapers');
  return BUILTIN_WALLPAPERS
    .map(([id, name]) => ({ id, name, path: path.join(dir, `${id}.jpg`), builtin: true }))
    .filter((w) => fs.existsSync(w.path));
}

function listCustomWallpapers() {
  const d = wallpapersDir();
  return fs.readdirSync(d)
    .filter((f) => /\.(png|jpe?g|webp|heic)$/i.test(f))
    .map((f) => ({ id: f, name: f.replace(/\.[^.]+$/, ''), path: path.join(d, f), builtin: false }));
}

function watchProject(id, win) {
  unwatchProject(id);
  const dir = library.dirOf(id);
  const pfile = path.join(dir, 'project.json');
  const tfile = path.join(dir, 'transcript.json');
  let pTimer = null, tTimer = null;
  try {
    const w = fs.watch(dir, (_evt, fname) => {
      if (Date.now() - (selfSaveAt.get(id) || 0) < 700) return;
      if (!fname || fname === 'project.json') {
        clearTimeout(pTimer);
        pTimer = setTimeout(() => {
          if (!win.isDestroyed()) {
            const proj = library.readJSON(pfile);
            if (proj) win.webContents.send('project-external-change', proj);
          }
        }, 180);
      }
      if (!fname || fname === 'transcript.json') {
        clearTimeout(tTimer);
        tTimer = setTimeout(() => {
          if (!win.isDestroyed()) {
            const tr = library.readJSON(tfile);
            if (tr) win.webContents.send('transcript-external-change', tr);
          }
        }, 180);
      }
    });
    watchers.set(id, w);
  } catch { /* 目录监控失败不影响主流程 */ }
}

function unwatchProject(id) {
  const w = watchers.get(id);
  if (w) { try { w.close(); } catch {} watchers.delete(id); }
}

function refreshTray() {
  if (!tray) return;
  const recent = library.list().slice(0, 8);
  const menu = Menu.buildFromTemplate([
    rec
      ? { label: rec.paused ? '继续录制' : '暂停录制', click: () => (rec.paused ? resumeRecording() : pauseRecording()) }
      : { label: '开始录制（⌥⌘R）', click: () => { showHome(); home?.webContents.send('shortcut-start'); } },
    ...(rec ? [{ label: '停止并生成成片（⌥⌘R）', click: () => stopRecording() }] : []),
    { type: 'separator' },
    {
      label: '最近录制',
      submenu: recent.length
        ? recent.map((r) => ({ label: r.name, click: () => openEditor(r.id) }))
        : [{ label: '还没有录制', enabled: false }],
    },
    { type: 'separator' },
    { label: '打开影分身', click: () => showHome() },
    { label: '退出影分身', role: 'quit' },
  ]);
  tray.setContextMenu(menu);
  tray.setTitle(rec ? (rec.paused ? '⏸' : '●') : '');
}

function createTray() {
  if (tray) return;
  // 18×18 简洁圆环模板图标（macOS 状态栏自动适配深浅色）
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18"><circle cx="9" cy="9" r="6.5" fill="none" stroke="#000" stroke-width="1.8"/><circle cx="9" cy="9" r="2.6" fill="#000"/></svg>`;
  const img = nativeImage.createFromDataURL('data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'));
  img.setTemplateImage(true);
  tray = new Tray(img);
  tray.setToolTip('影分身 Avatar Studio');
  refreshTray();
}

function registerPrompterHotkeys() {
  try {
    globalShortcut.register('Control+1', () => { if (prompter && !prompter.isDestroyed()) prompter.webContents.send('prompter-cmd', 'next'); });
    globalShortcut.register('Control+2', () => { if (prompter && !prompter.isDestroyed()) prompter.webContents.send('prompter-cmd', 'prev'); });
    globalShortcut.register('Control+3', () => {
      if (!prompter || prompter.isDestroyed()) return;
      if (prompter.isVisible()) prompter.hide(); else prompter.showInactive();
    });
  } catch { /* 快捷键冲突时忽略 */ }
}

function unregisterPrompterHotkeys() {
  for (const k of ['Control+1', 'Control+2', 'Control+3']) {
    try { globalShortcut.unregister(k); } catch {}
  }
}

// ---------------------------------------------------------------- 窗口
function createHome() {
  home = new BrowserWindow({
    width: 460, height: 760, minWidth: 440, minHeight: 680, resizable: true,
    title: '影分身', titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 18 },
    backgroundColor: '#141416',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  home.loadFile(R('home.html'));
  home.on('closed', () => { home = null; });
}

function showHome() {
  if (!home) createHome();
  home.show(); home.focus();
  home.webContents.send('library-changed');
}

// 编辑器只保留一个窗口：打开别的录制时复用它；回首页时关闭它
async function flushEditor(w) {
  try { await w.webContents.executeJavaScript('window.flushSave ? window.flushSave() : null', true); } catch { /* 页面可能还没加载完 */ }
}
async function openEditor(id) {
  const existing = [...editors.entries()][0];
  if (existing) {
    const [oldId, w] = existing;
    if (oldId !== id) {
      await flushEditor(w);
      editors.delete(oldId);
      unwatchProject(oldId);
      editors.set(id, w);
      watchProject(id, w);
      w.loadFile(R('editor.html'), { query: { id } });
    }
    w.show(); w.focus();
    home?.hide();
    return;
  }
  const w = new BrowserWindow({
    width: 1480, height: 940, minWidth: 1180, minHeight: 720,
    title: '影分身 · 编辑', titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 20 },
    backgroundColor: '#141417',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  w.loadFile(R('editor.html'), { query: { id } });
  w.on('close', (e) => {
    // 关闭前先保存；关掉编辑器后回到首页
    if (w._flushed) return;
    e.preventDefault();
    flushEditor(w).finally(() => { w._flushed = true; w.close(); });
  });
  w.on('closed', () => {
    for (const [k, v] of editors) if (v === w) { editors.delete(k); unwatchProject(k); }
    if (!rec) showHome();
  });
  editors.set(id, w);
  watchProject(id, w);
  home?.hide();
}

function createBar() {
  const d = screen.getPrimaryDisplay().workArea;
  bar = new BrowserWindow({
    width: 340, height: 52, x: Math.round(d.x + d.width / 2 - 170), y: d.y + d.height - 76,
    frame: false, transparent: true, resizable: false, alwaysOnTop: true, skipTaskbar: true,
    hasShadow: true, focusable: true, fullscreenable: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  bar.setAlwaysOnTop(true, 'screen-saver');
  bar.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  bar.setContentProtection(true);       // 不被录进去
  bar.loadFile(R('bar.html'));
  bar.on('closed', () => { bar = null; });
}

function createBubble(shape) {
  const d = screen.getPrimaryDisplay().workArea;
  const size = 210;
  bubble = new BrowserWindow({
    width: size, height: shape === 'source' ? Math.round(size * 9 / 16) : size,
    x: d.x + 36, y: d.y + d.height - size - 36,
    frame: false, transparent: true, resizable: false, alwaysOnTop: true, skipTaskbar: true, hasShadow: false,
    focusable: false, fullscreenable: false,
    // 气泡永远不获得焦点，系统可能把它当后台窗口限速（定时器、视频都变慢），实时形象就会一卡一卡
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  bubble.setAlwaysOnTop(true, 'screen-saver');
  bubble.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  bubble.setContentProtection(true);
  // 实时形象：Live2D（内置 / 导入 .model3.json） / 本机 3D (VRM，含 4 套内置 CC0 默认模型)
  const o = rec?.opts || {};
  const isLive2d = o.liveAvatar && o.liveSource === 'live2d';
  const live2dCfg = isLive2d ? settings().live2d || {} : null;
  const vrm = o.liveAvatar && o.liveSource === 'vrm' ? settings().vrm || {} : null;
  const vrmFile = vrm ? resolveVrmPath({ ...vrm, preset: o.vrmPreset || vrm.preset }) : '';
  bubble.loadFile(R('bubble.html'), { query: {
    shape, feed: 'engine',
    live2d: isLive2d ? (o.live2dStyle || 'studio') : '',
    live2dModel: live2dCfg?.model && fs.existsSync(live2dCfg.model) ? live2dCfg.model : '',
    vrm: vrmFile, bg: (isLive2d ? live2dCfg?.bg : vrm?.bg) || '',
  } });
  bubble.on('closed', () => { bubble = null; });
}

// 提词器：屏幕上方居中，靠近摄像头，眼睛看稿子时视线不会偏太多；开了内容保护，不会被录进去
function createPrompter() {
  const d = screen.getPrimaryDisplay().workArea;
  const w = Math.min(680, d.width - 80), h = 240;
  prompter = new BrowserWindow({
    width: w, height: h, x: Math.round(d.x + d.width / 2 - w / 2), y: d.y + 72, minWidth: 360, minHeight: 140,
    frame: false, transparent: true, resizable: true, alwaysOnTop: true, skipTaskbar: true, hasShadow: true,
    fullscreenable: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  prompter.setAlwaysOnTop(true, 'screen-saver');
  prompter.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  prompter.setContentProtection(true);
  prompter.loadFile(R('prompter.html'));
  prompter.on('closed', () => { prompter = null; });
}
const closeRecWindows = () => { unregisterPrompterHotkeys(); bar?.close(); bubble?.close(); prompter?.close(); refreshTray(); };

function pickRegion(displayId) {
  return new Promise((resolve) => {
    const d = screen.getAllDisplays().find((x) => String(x.id) === String(displayId)) || screen.getPrimaryDisplay();
    const w = new BrowserWindow({
      x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
      frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, hasShadow: false, enableLargerThanScreen: true,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
    });
    w.setAlwaysOnTop(true, 'screen-saver');
    w.loadFile(R('region.html'));
    const h = (_e, rect) => { ipcMain.removeListener('region-picked', h); w.close(); resolve(rect); };
    ipcMain.on('region-picked', h);
    w.on('closed', () => { ipcMain.removeListener('region-picked', h); resolve(null); });
  });
}

// ---------------------------------------------------------------- 录制
const broadcast = (ch, data) => {
  for (const w of [home, bar, bubble, prompter]) if (w && !w.isDestroyed()) w.webContents.send(ch, data);
};

async function startRecording(opts) {
  if (rec) throw new Error('已经在录制中');
  const { id, dir } = library.newRecordingDir();
  saveSettings({ lastSetup: opts });
  // 不录系统光标：成片里的光标由编辑器按鼠标轨迹重画（可调大小、平滑）
  const args = ['--out', dir, '--fps', String(opts.fps || 60), '--exclude-pids', String(process.pid), '--hide-cursor'];
  if (opts.mode === 'window' && opts.windowId) args.push('--window', String(opts.windowId));
  else {
    args.push('--display', String(opts.displayId || screen.getPrimaryDisplay().id));
    if (opts.mode === 'region' && opts.region) args.push('--region', opts.region.join(','));
    if (opts.mode === 'display' && !opts.menubar) args.push('--no-menubar');
  }
  if (opts.systemAudio) args.push('--system-audio');
  if (opts.mic && opts.micId) args.push('--mic', opts.micId);
  // 摄像头只由录制引擎打开，预览帧再转给气泡窗口（同一台摄像头供两个程序会有一方卡住）
  if (opts.camera && opts.cameraId) args.push('--camera-preview', '--camera', opts.cameraId);

  rec = { id, dir, opts, startedAt: null, stopping: false, going: false, paused: false, live: null, faceSwapLive: null };
  const r0 = rec;
  home?.hide();
  createBar();
  if (opts.camera) createBubble(opts.bubbleShape || 'circle');
  if (opts.prompter) { createPrompter(); registerPrompterHotkeys(); }
  refreshTray();
  // 录制时开启本机换脸：拉起常驻 Python 换脸进程，引擎摄像头预览帧实时送去换脸后再画进气泡并存成实时形象轨
  if (opts.camera && opts.liveAvatar && opts.liveSource === 'faceswap') {
    const fsCfg = settings().faceSwap || {};
    rec.faceSwapLive = faceswap.startLive(fsCfg.path, {
      occluder: fsCfg.occluder !== false,
      onReady: () => {
        if (rec !== r0) return;
        r0.bubbleReady = true;
        r0.onBubbleReady?.();
      },
      onFrame: (t, swappedJpg) => {
        if (rec !== r0) return;
        if (bubble && !bubble.isDestroyed()) bubble.webContents.send('camframe', { t, jpg: swappedJpg });
        if (r0.going && !r0.stopping) saveLiveFrame(r0, t, swappedJpg);
      },
      onError: (msg) => {
        console.error('[faceswap-live]', msg);
        if (rec === r0) {
          r0.faceSwapLive = null;
          r0.bubbleReady = true;
          r0.onBubbleReady?.();
        }
      },
    });
  }
  // 引擎在倒计时开始时就启动（--warmup）：先打开摄像头和麦克风，USB 摄像头要两三秒才出画面，
  // 等倒计时结束再开就会错过开头；倒计时结束发 go 才开始录屏、写文件。
  args.push('--warmup');
  rec.proc = engine.record(args, (e) => {
    if (e.event === 'camframe') {
      const jpgBuf = Buffer.from(e.jpg, 'base64');
      if (r0.faceSwapLive?.isReady?.()) {
        r0.faceSwapLive.push(e.t, jpgBuf);
        return;
      }
      if (bubble && !bubble.isDestroyed()) bubble.webContents.send('camframe', { t: e.t, jpg: jpgBuf });
      return;
    }
    if (e.event === 'started' && rec) rec.startedAt = Date.now();
    broadcast('rec-event', e);
    if (e.event === 'error' && rec === r0 && !rec.stopping) finishRecording(true, e.message);
  });
  rec.proc.done.then(({ code, stderr }) => {
    if (rec === r0 && !rec.stopping) finishRecording(true, `录制进程意外退出（${code}）${stderr ? '：' + stderr.trim().split('\n').pop() : ''}`);
  });
  // 倒计时前：若开了 3D VRM / Live2D / 本机换脸实时形象，先等模型加载完再开始 3-2-1 倒计时，避免漏录开头
  await new Promise((r) => { bar.webContents.once('did-finish-load', r); setTimeout(r, 1500); });
  if (rec !== r0) return;
  const needAvatarWait = opts.camera && opts.liveAvatar && ['vrm', 'live2d', 'faceswap'].includes(opts.liveSource);
  if (needAvatarWait && !r0.bubbleReady) {
    const loadMsg = opts.liveSource === 'vrm' ? '正在加载 3D 形象…'
      : opts.liveSource === 'faceswap' ? '正在加载本机换脸…' : '正在加载 Live2D…';
    broadcast('rec-event', { event: 'loading', message: loadMsg });
    await new Promise((resolve) => {
      r0.onBubbleReady = resolve;
      setTimeout(resolve, 25000);
    });
    r0.onBubbleReady = null;
  }
  if (rec !== r0) return;
  broadcast('rec-event', { event: 'countdown', seconds: 3 });
  await new Promise((r) => setTimeout(r, 3000));
  if (listing) await listing.catch(() => null);   // 等正在进行的屏幕查询结束，别和录制同时占着系统录屏服务
  if (rec !== r0) return;
  rec.going = true;
  rec.proc.go();
}

ipcMain.on('bubble-ready', () => {
  if (!rec) return;
  rec.bubbleReady = true;
  rec.onBubbleReady?.();
});

function saveLiveFrame(r, t, bytes) {
  if (!r?.going || r.stopping || typeof t !== 'number' || !bytes?.length) return;
  if (!r.live) { r.live = { dir: path.join(r.dir, 'live'), index: [] }; fs.mkdirSync(r.live.dir, { recursive: true }); }
  const f = `f${String(r.live.index.length).padStart(6, '0')}.jpg`;
  try { fs.writeFileSync(path.join(r.live.dir, f), Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)); r.live.index.push([t, f]); } catch { /* 磁盘满之类：少一帧 */ }
}

// 录制时开了实时形象：气泡把收到的形象画面连同驱动它的摄像头帧时间交回来，存到 live/ 目录；
// 录完用引擎 livetrack 按摄像头轨逐帧对齐写成形象画面，编辑器里马上就是形象，不用再等生成
ipcMain.on('live-frame', (_e, t, bytes) => saveLiveFrame(rec, t, bytes));

// 本机 3D 形象：气泡定时报告形象的脸在画面里的平均位置，录完存进工程，气泡按人脸取景直接用
ipcMain.on('live-face', (_e, f) => {
  if (rec && f && [f.cx, f.cy, f.h].every((x) => typeof x === 'number' && isFinite(x))) rec.liveFace = { cx: f.cx, cy: f.cy, h: f.h };
});

/** 用录制时收到的实时形象画面生成形象轨；成功返回 true（失败就照旧录完再生成） */
async function buildLiveTrack(r) {
  const live = r.live;
  if (!live || live.index.length < 5) return false;
  const dir = library.dirOf(r.id);
  const session = library.readJSON(path.join(dir, 'session.json'), {});
  const p = library.readJSON(path.join(dir, 'project.json'));
  if (!p) return false;
  const cam = session.tracks?.camera;
  const scr = session.tracks?.screen;
  const startT = cam?.start ?? scr?.start ?? live.index[0][0];
  try {
    fs.writeFileSync(path.join(live.dir, 'index.json'), JSON.stringify(live.index));
    const ltArgs = ['livetrack', '--frames', live.dir, '--start', String(startT), '--out', path.join(dir, 'avatar.mp4')];
    if (cam && p.tracks?.camera) ltArgs.push('--ref', path.join(dir, p.tracks.camera));
    const l = (await engine.run(ltArgs, null, { timeout: 120000 })).find((x) => x.event === 'livetrack');
    if (!l || l.coverage < 0.1) return false;
    p.tracks.avatar = 'avatar.mp4';
    if (!p.tracks.camera) p.tracks.camera = 'avatar.mp4';
    p.camera.visible = true;
    p.camera.useAvatar = true;
    const kind = r.opts.liveSource || 'gpu';
    p.avatar = { ...p.avatar, auto: false, status: 'live', segments: [], timing: 'pts',
      generatedWith: { lipGain: p.avatar.lipGain, expGain: p.avatar.expGain, at: Date.now(), live: true, coverage: l.coverage, kind,
        ...(kind === 'vrm' ? { vrm: path.basename(settings().vrm?.path || '') } : {}),
        ...(kind === 'faceswap' ? { face: path.basename(settings().faceSwap?.path || '') } : {}),
        ...(kind === 'live2d' ? { style: r.opts.live2dStyle || 'studio' } : {}) } };
    if ((kind === 'vrm' || kind === 'live2d') && r.liveFace) p.camera.faces = { ...(p.camera.faces || {}), avatar: r.liveFace };
    library.save(r.id, p);
    return true;
  } catch (e) {
    console.error('[buildLiveTrack] failed:', e?.message || e);
    return false;
  } finally {
    fs.rmSync(live.dir, { recursive: true, force: true });
  }
}

async function pauseRecording() {
  if (!rec || !rec.going || rec.stopping || rec.paused) return;
  rec.paused = true;
  rec.proc?.pause();
  broadcast('rec-event', { event: 'paused' });
  refreshTray();
}

async function resumeRecording() {
  if (!rec || !rec.going || rec.stopping || !rec.paused) return;
  rec.paused = false;
  rec.proc?.resume();
  broadcast('rec-event', { event: 'resumed' });
  refreshTray();
}

async function stopRecording() {
  if (!rec || rec.stopping) return;
  if (!rec.going) { return cancelRecording(); }   // 还在倒计时：当作放弃
  rec.stopping = true;
  rec.faceSwapLive?.stop?.();   // 立刻释放实时换脸进程，把 GPU/CPU 留给收尾与缩略图
  broadcast('rec-event', { event: 'stopping' });
  rec.proc.stop();
  const t = setTimeout(() => rec?.proc.kill(), 15000);
  await rec.proc.done;
  clearTimeout(t);
  await finishRecording(false);
}

async function finishRecording(failed, message) {
  const r = rec;
  rec = null;
  r?.faceSwapLive?.stop?.();
  r?.proc?.kill();
  if (failed) {
    closeRecWindows();
    // 失败的录制只有一个不完整的 session.json，留着没用，删掉免得堆空文件夹
    if (r) try { library.remove(r.id); } catch { /* 忽略 */ }
    showHome();
    home?.webContents.send('rec-error', message || '录制失败');
    return;
  }
  // 先关气泡和提词器，保留底部状态条显示「保存中」直到编辑器弹出，避免空桌面干等
  unregisterPrompterHotkeys();
  bubble?.close();
  prompter?.close();
  try {
    library.createProject(r.id, r.opts);
    // 缩略图/波形生成 与 实时形象轨合成 并行执行，大幅缩短进编辑器等待时间
    await Promise.all([library.prepareMedia(r.id), buildLiveTrack(r)]);
    bar?.close();
    refreshTray();
    openEditor(r.id);
    home?.webContents.send('library-changed');
  } catch (e) {
    bar?.close();
    refreshTray();
    showHome();
    home?.webContents.send('rec-error', '整理录制文件失败：' + e.message);
  }
}

async function cancelRecording() {
  if (!rec) return;
  const r = rec;
  r.stopping = true;
  r.faceSwapLive?.stop?.();
  r.proc?.stop();
  await r.proc?.done;
  rec = null;
  closeRecWindows();
  library.remove(r.id);
  showHome();
}

// ---------------------------------------------------------------- IPC
// 读屏幕 / 设备信息：同一时间只跑一个查询；录制中不查（查询会占着系统录屏服务，可能把录制掐断），用上次的结果
let lastInfo = {}, listing = null;
function listDevices() {
  if (rec) return Promise.resolve(lastInfo);
  if (listing) return listing;
  // 刚结束录制时系统录屏服务在收尾，偶尔会掐断查询连接让 list 一直不返回：超时后重试一次再报错
  const once = (timeout) => engine.run(['list', '--exclude-pids', String(process.pid)], null, {
    timeout, timeoutMessage: '系统录屏服务没有响应。重启电脑，或在终端运行 killall replayd 后重新打开影分身。',
  });
  listing = once(5000).catch(() => once(8000))
    .then((l) => { lastInfo = l[0] || {}; return lastInfo; })
    .catch((e) => ({ error: e.message }))
    .finally(() => { listing = null; });
  return listing;
}

ipcMain.handle('state', async () => {
  const info = await listDevices();
  const perms = {
    screen: !!info.permissions?.screen,
    camera: systemPreferences.getMediaAccessStatus('camera'),
    microphone: systemPreferences.getMediaAccessStatus('microphone'),
  };
  return { ...info, permissions: perms, settings: settings(), recording: !!rec };
});

ipcMain.handle('sources', async (_e, kind) => {
  if (rec) return [];   // 录制中不抓屏幕缩略图，同样是为了不和录制抢系统录屏服务
  try {
    const srcs = await desktopCapturer.getSources({ types: [kind], thumbnailSize: { width: 640, height: 400 }, fetchWindowIcons: kind === 'window' });
    if (srcs.length) {
      return srcs.map((s) => ({
        id: s.id, name: s.name, displayId: s.display_id,
        nativeId: Number(s.id.split(':')[1]),
        thumb: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL(),
        icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
      }));
    }
  } catch { /* 回退到原生引擎列表 */ }
  // 兜底：若 Electron desktopCapturer 拿不到缩略图（如移动 .app 路径后 TCC 缓存），直接用原生 ScreenCaptureKit 列表
  const info = await listDevices();
  if (kind === 'window' && Array.isArray(info.windows)) {
    return info.windows.map((w) => ({
      id: `window:${w.id}:0`,
      name: w.title ? `${w.title} — ${w.app}` : (w.app || `窗口 ${w.id}`),
      displayId: '',
      nativeId: Number(w.id),
      thumb: null,
      icon: null,
    }));
  }
  if (kind === 'screen' && Array.isArray(info.displays)) {
    return info.displays.map((d) => ({
      id: `screen:${d.id}:0`,
      name: d.name || `显示器 ${d.id}`,
      displayId: String(d.id),
      nativeId: Number(d.id),
      thumb: null,
      icon: null,
    }));
  }
  return [];
});

ipcMain.handle('permit', async (_e, kind) => {
  if (kind === 'camera' || kind === 'microphone') {
    // 之前拒绝过的话系统不会再弹窗，只能去系统设置里打开
    const status = systemPreferences.getMediaAccessStatus(kind);
    if (status === 'denied' || status === 'restricted') {
      shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?Privacy_${kind === 'camera' ? 'Camera' : 'Microphone'}`);
      return false;
    }
    return systemPreferences.askForMediaAccess(kind);
  }
  if (kind === 'screen') {
    await engine.run(['permit', '--what', 'screen']).catch(() => null);
    shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
    return false;
  }
  return false;
});
ipcMain.handle('relaunch', () => { app.relaunch(); app.exit(0); });
ipcMain.handle('pick-region', (_e, displayId) => pickRegion(displayId));
ipcMain.on('region-picked', () => {});  // 由 pickRegion 内部监听

ipcMain.handle('rec-start', (_e, opts) => startRecording(opts));
ipcMain.handle('rec-pause', () => pauseRecording());
ipcMain.handle('rec-resume', () => resumeRecording());
ipcMain.handle('rec-stop', () => stopRecording());
ipcMain.handle('rec-cancel', () => cancelRecording());
ipcMain.handle('prompter-toggle', (_e, show) => {
  if (show) { if (!prompter || prompter.isDestroyed()) createPrompter(); else prompter.showInactive(); }
  else { prompter?.close(); }
  return true;
});
ipcMain.handle('settings', (_e, patch) => { if (patch) saveSettings(patch); return settings(); });

ipcMain.handle('library', () => library.list());
ipcMain.handle('open-editor', (_e, id) => openEditor(id));
ipcMain.handle('show-home', (e) => {
  // 从编辑器回首页：关闭编辑器（close 里会先保存，关闭后自动显示首页）
  const w = BrowserWindow.fromWebContents(e.sender);
  if (w && [...editors.values()].includes(w)) w.close();
  else showHome();
});
ipcMain.handle('load', (_e, id) => library.load(id));
ipcMain.handle('save', (_e, id, project) => {
  selfSaveAt.set(id, Date.now());
  library.save(id, project);
  home?.webContents.send('library-changed');
  refreshTray();
});
ipcMain.handle('save-transcript', (_e, id, t) => { selfSaveAt.set(id, Date.now()); library.saveTranscript(id, t); return true; });
ipcMain.handle('rename', (_e, id, name) => {
  const n = library.rename(id, name);
  home?.webContents.send('library-changed');
  refreshTray();
  return n;
});
ipcMain.handle('remove', async (_e, id) => {
  await library.remove(id);
  editors.get(id)?.close();
  home?.webContents.send('library-changed');
  refreshTray();
});
ipcMain.handle('reveal', (_e, id) => library.reveal(id));
ipcMain.handle('reveal-file', (_e, f) => shell.showItemInFolder(f));

ipcMain.handle('wallpapers', () => ({ builtin: listBuiltinWallpapers(), custom: listCustomWallpapers() }));
ipcMain.handle('add-wallpaper', async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(win, {
    title: '选一张图片作壁纸（会拷贝到影分身，之后删掉原图也不影响）',
    properties: ['openFile'],
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'heic'] }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const src = r.filePaths[0];
  const ext = path.extname(src) || '.jpg';
  const name = `wp-${Date.now()}${ext}`;
  const dst = path.join(wallpapersDir(), name);
  fs.copyFileSync(src, dst);
  return { id: name, name: path.basename(src, ext), path: dst };
});
ipcMain.handle('remove-wallpaper', (_e, id) => {
  const p = path.join(wallpapersDir(), path.basename(id));
  if (fs.existsSync(p)) fs.unlinkSync(p);
  return { builtin: listBuiltinWallpapers(), custom: listCustomWallpapers() };
});

ipcMain.handle('agent-prompt', (_e, id) => {
  const dir = library.dirOf(id);
  const p = library.readJSON(path.join(dir, 'project.json')) || {};
  const cliPath = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'cli.js')
    : path.join(__dirname, 'cli.js');
  const prompt = `请用 影分身 Avatar Studio 内建的命令行帮我剪辑这段录屏。

## 这段录制
- ID：${id}
- 文件夹：${dir}
- 摄像头轨：${p.tracks?.camera ? '有' : '无'}｜IP 形象轨：${p.tracks?.avatar ? '有' : '无'}｜麦克风轨：${p.tracks?.mic ? '有' : '无'}

## 命令入口（兼容 macOS zsh / bash）
cli() { node "${cliPath}" "$@"; }
cli help                                             # 查看全部命令与 set 键名说明
cli describe ${id}                                   # 读懂现状：段表、运镜表、布局/音频段、打码、配置
cli idle ${id}                                       # 剪辑建议（JSON）：quietSpans=没说话且没操作

## 常用命令（--range 单位毫秒，默认成片时间轴；加 --source 切源时间轴）
cli cut ${id} --range 3200,5000                      # 剪掉成片 3.2s–5.0s
cli speed ${id} --range 8000,12000 --rate 3          # 区间 3 倍速
cli zoom-add ${id} --range 4000,6500 --level 1.8     # 加运镜
cli layout ${id} --range 0,4000 --mode cam           # 这段全屏出镜（both|screen|cam）
cli audio ${id} --range 5000,8000 --sys 0            # 这段静音系统声音
cli crop ${id} --at 0,0.06,1,0.94                    # 裁掉顶部地址栏
cli mask-add ${id} --at 0.1,0.8,0.3,0.06 --style solid  # 实色打码遮挡密钥/隐私
cli set ${id} aspect=16:9 padding=0.05 cam.useAvatar=on subtitle.burn=on
cli transcribe ${id} --lang zh-CN                    # 本机生成文字稿（如尚未转录）
cli transcript ${id}                                 # 读取文字稿排查同音错别字
cli transcript-replace ${id} --from 错词 --to 正词    # 批量修复字幕错别字（实时同步到编辑器）
cli frame ${id} --ms 5000 --out /tmp/preview.jpg     # 渲一帧自检构图
cli export ${id} --preset bilibili                   # 导出成片（支持 --tracks screen,camera）

## 须知
- 剪辑决策全存录制文件夹的 project.json（非破坏，源视频从不改写）；改写命令会自动备份 project.json.bak。
- 编辑器开着也能剪：外部改动会实时热重载进画面，且可在编辑器里 ⌘Z 撤回。

## 我的剪辑需求
（写在这里，例如：剪掉开头静默、无操作片段加速到 3 倍、重点点击处加运镜、导出 B 站版）`;
  clipboard.writeText(prompt);
  return prompt;
});

ipcMain.handle('choose-image', async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'heic'] }] });
  return r.canceled ? null : r.filePaths[0];
});

const VRM_PRESETS = {
  girl: 'models/vrm-girl.vrm',
  boy: 'models/vrm-boy.vrm',
  cool: 'models/vrm-cool.vrm',
  cyber: 'models/default.vrm',
};
function resolveVrmPath(vrm = {}) {
  if (vrm.path && fs.existsSync(vrm.path)) return vrm.path;
  const p = R(VRM_PRESETS[vrm.preset] || VRM_PRESETS.girl);
  if (fs.existsSync(p)) return p;
  const fallback = R('models/default.vrm');
  return fs.existsSync(fallback) ? fallback : '';
}

ipcMain.handle('choose-vrm', async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(win, { title: '选择 VRM 模型', properties: ['openFile'], filters: [{ name: 'VRM 模型', extensions: ['vrm'] }] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('choose-live2d', async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(win, { title: '选择 Live2D 模型（.model3.json）', properties: ['openFile'], filters: [{ name: 'Live2D Cubism 模型', extensions: ['json'] }] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('faceswap-status', () => faceswap.status());
ipcMain.handle('faceswap-install', async () => {
  try {
    const st = await faceswap.install((pr) => {
      for (const w of [home, ...editors.values()]) {
        if (w && !w.isDestroyed()) w.webContents.send('faceswap-install-progress', pr);
      }
    });
    return { ok: true, status: st };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('faceswap-install-cancel', () => { faceswap.cancelInstall(); return true; });

ipcMain.handle('export', async (e, id, project, motion, subtitleExport) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  selfSaveAt.set(id, Date.now());
  library.save(id, project);
  const exportsDir = path.join(library.dirOf(id), 'exports');
  fs.mkdirSync(exportsDir, { recursive: true });
  const safe = project.name.replace(/[\\/:*?"<>|]/g, '_');
  const fmt = { mp4: ['mp4', 'MP4 视频'], prores: ['mov', 'ProRes 视频'], gif: ['gif', 'GIF 动图'] }[project.export?.format] || ['mp4', 'MP4 视频'];
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: '导出', defaultPath: path.join(app.getPath('videos'), `${safe}.${fmt[0]}`),
    filters: [{ name: fmt[1], extensions: [fmt[0]] }],
  });
  if (canceled || !filePath) return { canceled: true };
  const pfile = path.join(library.dirOf(id), 'project.json');
  const args = ['export', '--project', pfile, '--out', filePath];
  if (motion) {
    const mfile = path.join(library.dirOf(id), 'motion.json');
    fs.writeFileSync(mfile, JSON.stringify(motion));
    args.push('--motion', mfile);
  }
  const lines = await engine.run(args, (l) => {
    if (l.event === 'progress') e.sender.send('export-progress', l.progress);
  });
  // 字幕：支持 .srt 或 .vtt（兼容旧字符串参数）
  if (subtitleExport) {
    if (typeof subtitleExport === 'string') {
      fs.writeFileSync(filePath.replace(/\.[^./]+$/, '') + '.srt', subtitleExport);
    } else if (subtitleExport.content) {
      const ext = subtitleExport.format === 'vtt' ? '.vtt' : '.srt';
      fs.writeFileSync(filePath.replace(/\.[^./]+$/, '') + ext, subtitleExport.content);
    }
  }
  fs.writeFileSync(path.join(exportsDir, `${Date.now()}.txt`), filePath);
  home?.webContents.send('library-changed');
  const doneLine = lines.find((l) => l.event === 'exported');
  return { filePath, splitFiles: doneLine?.splitFiles || [] };
});

// ---------------------------------------------------------------- 本机 3D 形象（离线重新生成）
// 隐藏窗口 render3d.html 播放摄像头轨、驱动 VRM 逐帧渲染，帧交回这里存成 JPEG，
// 再用引擎 livetrack 按摄像头轨逐帧对齐写成 avatar.mp4（和录制时的实时形象同一条链路）。
const render3dJobs = new Map();   // webContents.id → job
const render3dById = new Map();   // 录制 id → job
ipcMain.on('render3d-frame', (e, t, bytes) => {
  const j = render3dJobs.get(e.sender.id);
  if (!j || typeof t !== 'number' || !bytes?.length) return;
  const f = `f${String(j.index.length).padStart(6, '0')}.jpg`;
  try { fs.writeFileSync(path.join(j.dir, f), Buffer.from(bytes)); j.index.push([t, f]); } catch { /* 少一帧，livetrack 用上一帧补 */ }
});
ipcMain.on('render3d-progress', (e, p) => render3dJobs.get(e.sender.id)?.progress(p));
ipcMain.on('render3d-done', (e, r) => render3dJobs.get(e.sender.id)?.done(r));

async function renderLocalAvatarTrack(id, { mode = 'vrm', style = 'studio', vrmPreset = '' } = {}, onProgress) {
  if (render3dById.has(id)) throw new Error('正在生成中');
  const vrm = settings().vrm || {};
  const live2dCfg = settings().live2d || {};
  const vrmFile = resolveVrmPath({ ...vrm, preset: vrmPreset || vrm.preset });
  if (mode === 'vrm' && !vrmFile) throw new Error('先选一个 VRM 模型');
  if (mode === 'vrm' && !fs.existsSync(R('vendor/avatar3d.js'))) throw new Error('缺少 3D 形象模块，先运行 npm run vendor');
  const dir = library.dirOf(id);
  const p0 = library.readJSON(path.join(dir, 'project.json'));
  if (!p0?.tracks?.camera) throw new Error('这条录制没有摄像头画面');
  const report = (stage, progress, message) => onProgress({ stage, progress, message });
  const fdir = path.join(dir, 'render3d');
  fs.rmSync(fdir, { recursive: true, force: true });
  fs.mkdirSync(fdir, { recursive: true });
  const win = new BrowserWindow({ show: false, width: 640, height: 360,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const job = { dir: fdir, index: [], win, cancelled: false };
  render3dJobs.set(win.webContents.id, job);
  render3dById.set(id, job);
  try {
    report('render', 0.02, mode === 'live2d' ? '加载 Live2D 形象' : '加载 3D 模型');
    const r = await new Promise((resolve) => {
      job.done = resolve;
      job.progress = (x) => report('render', 0.02 + 0.88 * Math.max(0, Math.min(1, x)), `${mode === 'live2d' ? '渲染 Live2D 形象' : '渲染 3D 形象'} ${Math.round(x * 100)}%`);
      win.webContents.on('render-process-gone', () => resolve({ ok: false, error: '渲染进程崩溃' }));
      win.loadFile(R('render3d.html'), { query: {
        mode, style, src: path.join(dir, p0.tracks.camera),
        vrm: vrmFile || '', bg: (mode === 'live2d' ? live2dCfg.bg : vrm.bg) || '',
        live2dModel: live2dCfg.model && fs.existsSync(live2dCfg.model) ? live2dCfg.model : '',
      } })
        .catch((err) => resolve({ ok: false, error: err.message }));
    });
    if (job.cancelled || r?.cancelled) throw new Error('已取消');
    if (!r?.ok) throw new Error(r?.error || '生成失败');
    if (job.index.length < 10) throw new Error('没生成出形象画面');

    report('align', 0.92, '对齐画面');
    fs.writeFileSync(path.join(fdir, 'index.json'), JSON.stringify(job.index));
    const out = path.join(dir, 'avatar.3d.mp4');
    const l = (await engine.run(['livetrack', '--frames', fdir, '--ref', path.join(dir, p0.tracks.camera), '--start', '0', '--out', out],
      null, { timeout: 600000 })).find((x) => x.event === 'livetrack');
    if (!l) throw new Error('合成形象画面失败');
    fs.renameSync(out, path.join(dir, 'avatar.mp4'));

    const p = library.readJSON(path.join(dir, 'project.json'));
    p.tracks.avatar = 'avatar.mp4';
    p.camera.useAvatar = true;
    p.avatar = { ...p.avatar, auto: false, status: 'done', segments: [], timing: 'pts',
      generatedWith: { lipGain: p.avatar?.lipGain, expGain: p.avatar?.expGain, at: Date.now(), kind: mode, style,
        vrm: mode === 'vrm' ? path.basename(vrmFile || '') : undefined,
        live2dModel: mode === 'live2d' && live2dCfg.model ? path.basename(live2dCfg.model) : undefined,
        coverage: l.coverage } };
    if (r.face) p.camera.faces = { ...(p.camera.faces || {}), avatar: r.face };
    library.save(id, p);
    report('done', 1, '形象已生成');
    return p;
  } finally {
    render3dJobs.delete(win.webContents.id);
    render3dById.delete(id);
    if (!win.isDestroyed()) win.destroy();
    fs.rmSync(fdir, { recursive: true, force: true });
  }
}

ipcMain.handle('avatar-generate', async (e, id, opts) => {
  if (opts?.source === 'faceswap') {
    try {
      const fsCfg = settings().faceSwap || {};
      const faceImage = opts.faceImage || fsCfg.path;
      const p = await faceswap.generate(id, { faceImage, occluder: fsCfg.occluder !== false }, (pr) => { if (!e.sender.isDestroyed()) e.sender.send('avatar-progress', pr); });
      home?.webContents.send('library-changed');
      return { ok: true, project: p };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
  const mode = opts?.source === 'vrm' ? 'vrm' : 'live2d';
  try {
    const p = await renderLocalAvatarTrack(id, { mode, style: opts?.style || 'studio', vrmPreset: opts?.vrmPreset || '' }, (pr) => { if (!e.sender.isDestroyed()) e.sender.send('avatar-progress', pr); });
    home?.webContents.send('library-changed');
    return { ok: true, project: p };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('avatar-cancel', (_e, id) => {
  const j = render3dById.get(id);
  if (j) { j.cancelled = true; if (!j.win.isDestroyed()) j.win.webContents.send('render3d-cancel'); return; }
  faceswap.cancel(id);
});
ipcMain.handle('transcribe', async (e, id, opts = {}) => {
  try {
    const data = await transcript.generate(id, {
      language: opts.language || 'zh-CN',
    }, (pr) => { if (!e.sender.isDestroyed()) e.sender.send('transcribe-progress', pr); });
    return { ok: true, transcript: data };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('transcribe-cancel', (_e, id) => transcript.cancel(id));
// 人脸位置（气泡按人脸取景用）：对摄像头 / 形象画面抽帧检测，返回 { camera: {cx, cy, h}, avatar: {...} }
ipcMain.handle('faces', async (_e, id, keys) => {
  const dir = library.dirOf(id);
  const p = library.readJSON(path.join(dir, 'project.json'));
  const faces = {};
  for (const k of keys || []) {
    if (!p?.tracks?.[k]) continue;
    try {
      const l = (await engine.run(['faces', '--in', path.join(dir, p.tracks[k])], null, { timeout: 60000 })).find((x) => x.event === 'faces');
      if (l?.found) faces[k] = { cx: l.cx, cy: l.cy, h: l.h };
    } catch { /* 找不到脸就按居中裁切 */ }
  }
  return { ok: true, faces };
});

// 形象画面的封面图（编辑器「IP 形象」面板用）。界面里没法从 file:// 视频截图（画布会被标记为跨域），所以由引擎抽一帧。
// at = 形象画面生成时间，变了就重新抽
ipcMain.handle('avatar-thumb', async (_e, id, at) => {
  const dir = library.dirOf(id);
  const p = library.readJSON(path.join(dir, 'project.json'));
  if (!p?.tracks?.avatar) return null;
  const out = path.join(dir, 'avthumb'), file = path.join(out, 't000.jpg'), stamp = path.join(out, 'at.txt');
  if (fs.existsSync(file) && library.readJSON(stamp) === (at || 0)) return file;
  try {
    await engine.run(['thumbs', '--in', path.join(dir, p.tracks.avatar), '--out', out, '--count', '1', '--height', '360'], null, { timeout: 30000 });
    fs.writeFileSync(stamp, JSON.stringify(at || 0));
    return fs.existsSync(file) ? file : null;
  } catch { return null; }
});

// 麦克风降噪：本机引擎处理，写成 mic.clean.m4a（原文件不动）
ipcMain.handle('denoise', async (e, id, strength) => {
  const dir = library.dirOf(id);
  const p = library.readJSON(path.join(dir, 'project.json'));
  if (!p?.tracks?.mic) return { ok: false, error: '这条录制没有麦克风声音' };
  const file = 'mic.clean.m4a';
  try {
    await engine.run(['denoise', '--in', path.join(dir, p.tracks.mic), '--out', path.join(dir, file), '--strength', String(strength)], (l) => {
      if (l.event === 'progress' && !e.sender.isDestroyed()) e.sender.send('denoise-progress', l.progress);
    });
    return { ok: true, file };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// ---------------------------------------------------------------- 生命周期
app.whenReady().then(() => {
  createHome();
  createTray();
  globalShortcut.register('Alt+Command+R', () => {
    if (rec) stopRecording();
    else home?.webContents.send('shortcut-start');
  });
  app.on('activate', () => { if (!rec) showHome(); });
});
app.on('will-quit', () => { globalShortcut.unregisterAll(); engine.killAll(); rec?.proc?.kill(); });
app.on('window-all-closed', () => { if (!rec && !home) app.quit(); });
