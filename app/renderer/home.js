'use strict';
// 录制首页
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const st = window.studio;

const S = {
  info: null,
  mode: 'display',
  displayId: null,
  windowId: null,
  windowName: '',
  region: null,           // [x, y, w, h]（显示器内坐标，点）
  shape: 'circle',
  liveSrc: 'live2d',      // 形象来源：live2d = 本机60fps Live2D，faceswap = 本机 Deep-Live-Cam 换脸，vrm = 本机 3D，gpu = GPU 服务器
  live2dStyle: 'studio',
  screens: [],
  windows: [],
  health: null,
};

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : '');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), 3500);
}
function confirmDialog(title, text, ok = '确定') {
  return new Promise((res) => {
    $('#cfTitle').textContent = title; $('#cfText').textContent = text; $('#cfYes').textContent = ok;
    $('#confirm').classList.remove('hidden');
    const done = (v) => { $('#confirm').classList.add('hidden'); res(v); };
    $('#cfYes').onclick = () => done(true); $('#cfNo').onclick = () => done(false);
  });
}
const fmtDur = (s) => { s = Math.round(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const fileUrl = (p) => 'file://' + p.split('/').map(encodeURIComponent).join('/');

// ---------------------------------------------------------------- 状态
async function refresh() {
  S.info = await st.state();
  if (S.info.error) toast(S.info.error, true);   // 例如系统录屏服务卡住
  renderPerms();
  fillDevices();
  if (!S.displayId) S.displayId = (S.info.displays?.find((d) => d.main) || S.info.displays?.[0])?.id ?? null;
  S.screens = await st.sources('screen');
  renderDisplays();
  if (S.mode === 'window') await loadWindows();
  renderPreview();
  checkServer();
}

function renderPerms() {
  const p = S.info.permissions;
  const miss = [];
  if (!p.screen) miss.push(['screen', '屏幕录制']);
  if ($('#camera').checked && p.camera !== 'granted') miss.push(['camera', '摄像头']);
  if ($('#mic').checked && p.microphone !== 'granted') miss.push(['microphone', '麦克风']);
  const b = $('#permBanner');
  if (!miss.length) { b.classList.add('hidden'); return; }
  b.classList.remove('hidden');
  b.innerHTML = `<div>需要授权：<b>${miss.map((m) => m[1]).join('、')}</b>。${!p.screen ? '屏幕录制授权后需要重新打开影分身。' : ''}</div><div class="perm-actions"></div>`;
  const acts = b.querySelector('.perm-actions');
  for (const [k, name] of miss) {
    const btn = document.createElement('button');
    btn.className = 'btn'; btn.textContent = `授权${name}`;
    btn.onclick = async () => { await st.permit(k); setTimeout(refresh, 800); };
    acts.appendChild(btn);
  }
  if (!p.screen) {
    const r = document.createElement('button');
    r.className = 'btn'; r.textContent = '已授权，重新打开';
    r.onclick = () => st.relaunch();
    acts.appendChild(r);
  }
}

function fillSelect(sel, items, current) {
  sel.innerHTML = '';
  if (!items?.length) { const o = document.createElement('option'); o.textContent = '没有可用设备'; o.value = ''; sel.appendChild(o); return; }
  for (const it of items) { const o = document.createElement('option'); o.value = it.id; o.textContent = it.name; sel.appendChild(o); }
  if (current && items.some((i) => i.id === current)) sel.value = current;
}
function fillDevices() {
  const last = S.info.settings?.lastSetup || {};
  fillSelect($('#micSel'), S.info.microphones, last.micId);
  fillSelect($('#camSel'), S.info.cameras, last.cameraId);
}

function renderDisplays() {
  const box = $('#displayPick');
  box.innerHTML = '';
  const ds = S.info.displays || [];
  if (S.mode === 'window' || ds.length < 2) return;
  for (const d of ds) {
    const b = document.createElement('button');
    b.textContent = d.name || `显示器 ${d.id}`;
    b.className = d.id === S.displayId ? 'on' : '';
    b.onclick = () => { S.displayId = d.id; S.region = null; renderDisplays(); renderPreview(); };
    box.appendChild(b);
  }
}

async function loadWindows() {
  const list = await st.sources('window');
  S.windows = list.filter((w) => w.name && !/^影分身/.test(w.name));
  const box = $('#windowList');
  box.innerHTML = '';
  if (!S.windows.length) { box.innerHTML = '<div class="muted" style="grid-column:1/-1;padding:18px;text-align:center">没有找到可录制的窗口（需要屏幕录制授权）</div>'; return; }
  for (const w of S.windows) {
    const c = document.createElement('button');
    c.className = 'win-card' + (w.nativeId === S.windowId ? ' on' : '');
    const parts = w.name.split(/\s+[—–-]\s+/);
    const appTitle = parts.length > 1 ? parts[parts.length - 1] : w.name;
    const subTitle = parts.length > 1 ? parts.slice(0, -1).join(' — ') : w.name;
    c.innerHTML = `<img class="shot" alt="" /><div class="wc-name"><b></b><span></span></div>`;
    if (w.thumb) c.querySelector('.shot').src = w.thumb;
    c.querySelector('b').textContent = appTitle;
    c.querySelector('span').textContent = subTitle;
    c.onclick = () => {
      S.mode = 'window';
      S.windowId = w.nativeId; S.windowName = w.name;
      $('#windowPopover').classList.add('hidden');
      loadWindowsSelection(); renderPreview();
    };
    box.appendChild(c);
  }
  if (!S.windowId && S.windows[0]) { S.windowId = S.windows[0].nativeId; S.windowName = S.windows[0].name; loadWindowsSelection(); }
}
function loadWindowsSelection() {
  $$('.win-card').forEach((c, i) => c.classList.toggle('on', S.windows[i]?.nativeId === S.windowId));
}

function renderPreview() {
  const img = $('#previewImg'), empty = $('#previewEmpty'), tag = $('#previewTag'), srcTitle = $('#sourceTitle');
  $$('#modes button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.mode));
  $('.win-pop-wrap')?.classList.toggle('hidden', S.mode !== 'window');
  if (S.mode !== 'window') $('#windowPopover')?.classList.add('hidden');
  $('#menubarWrap').classList.toggle('hidden', S.mode !== 'display');
  $('#preview').classList.toggle('crop-menubar', S.mode === 'display' && !$('#menubar').checked);
  $('#pickRegion').classList.toggle('hidden', S.mode !== 'region');
  $('#regionBox').classList.add('hidden');
  let src = null, label = '', hasTarget = false;
  if (S.mode === 'window') {
    const w = S.windows.find((x) => x.nativeId === S.windowId);
    src = w?.thumb; hasTarget = !!w; label = w ? w.name : '点击左侧选取窗口';
  } else {
    const s = S.screens.find((x) => String(x.displayId) === String(S.displayId)) || S.screens[0];
    src = s?.thumb; hasTarget = !!s;
    label = S.mode === 'region' ? (S.region ? `区域 ${Math.round(S.region[2])} × ${Math.round(S.region[3])}` : '请框选录制区域') : (s?.name || '整个屏幕');
    if (S.mode === 'region' && S.region && hasTarget) {
      const d = (S.info.displays || []).find((x) => x.id === S.displayId) || S.info.displays?.[0];
      if (d) requestAnimationFrame(() => {
        const box = $('#regionBox'), pv = $('#preview');
        const scale = Math.min(pv.clientWidth / d.width, pv.clientHeight / d.height);
        const ox = (pv.clientWidth - d.width * scale) / 2, oy = (pv.clientHeight - d.height * scale) / 2;
        Object.assign(box.style, { left: `${ox + S.region[0] * scale}px`, top: `${oy + S.region[1] * scale}px`, width: `${S.region[2] * scale}px`, height: `${S.region[3] * scale}px` });
        box.classList.remove('hidden');
      });
    }
  }
  tag.textContent = label;
  if (srcTitle) srcTitle.textContent = label;
  const ready = hasTarget && S.info.permissions.screen && (S.mode !== 'region' || S.region);
  img.classList.toggle('hidden', !src);
  if (src) img.src = src;
  empty.classList.toggle('hidden', !!src);
  empty.textContent = !S.info.permissions.screen ? '授权屏幕录制后，这里会显示要录制的画面' : hasTarget ? '已选中录制目标，点击下方即可开始录制' : '没有画面';
  S.ready = ready;
  setStatus();
  $('#startBtn').disabled = !ready;
  startLive();
  startCam();
}
function setStatus() {
  const status = $('#previewStatus');
  if (!S.ready) { status.className = 'chip tr warn'; status.innerHTML = S.mode === 'region' && !S.region ? '先框选区域' : '未就绪'; return; }
  status.className = 'chip tr ' + (S.liveOn ? 'ok live' : 'ok');
  status.innerHTML = S.liveOn ? '<i></i>实时' : '<i></i>就绪';
}

// ---------------------------------------------------------------- 实时预览：屏幕 / 窗口 + 摄像头气泡
let live = { id: null, stream: null };
let cam = { key: null, stream: null };
function stopLive() { live.stream?.getTracks().forEach((t) => t.stop()); live = { id: null, stream: null }; S.liveOn = false; $('#previewVideo').classList.add('hidden'); setStatus(); }
function stopCam() { cam.stream?.getTracks().forEach((t) => t.stop()); cam = { key: null, stream: null }; $('#camPreview').classList.add('hidden'); }
function currentSourceId() {
  if (!S.info?.permissions.screen || st.__mock) return null;
  if (S.mode === 'window') return S.windowId ? (S.windows.find((w) => w.nativeId === S.windowId)?.id || null) : null;
  return (S.screens.find((x) => String(x.displayId) === String(S.displayId)) || S.screens[0])?.id || null;
}
async function startLive() {
  const id = currentSourceId();
  if (document.hidden || !id) { if (!id) stopLive(); return; }
  if (live.id === id && live.stream) return;
  stopLive();
  live.id = id;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: id, maxWidth: 1280, maxHeight: 800, maxFrameRate: 15 } },
    });
    if (live.id !== id) { stream.getTracks().forEach((t) => t.stop()); return; }
    live.stream = stream;
    const v = $('#previewVideo');
    v.srcObject = stream;
    v.classList.remove('hidden');
    S.liveOn = true;
    setStatus();
  } catch { live.id = null; S.liveOn = false; setStatus(); }
}
async function startCam() {
  const on = $('#camera').checked && S.info?.permissions.camera === 'granted' && !document.hidden && !st.__mock;
  const label = $('#camSel').selectedOptions[0]?.textContent || '';
  const box = $('#camPreview');
  box.className = 'cam-preview ' + S.shape + (on ? '' : ' hidden');
  if (!on) { stopCam(); return; }
  if (cam.key === label && cam.stream) return;
  stopCam();
  cam.key = label;
  try {
    let stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 360 } });
    const dev = (await navigator.mediaDevices.enumerateDevices()).find((d) => d.kind === 'videoinput' && d.label === label);
    if (dev && stream.getVideoTracks()[0].getSettings().deviceId !== dev.deviceId) {
      stream.getTracks().forEach((t) => t.stop());
      stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: dev.deviceId }, width: 640, height: 360 } });
    }
    if (cam.key !== label) { stream.getTracks().forEach((t) => t.stop()); return; }
    cam.stream = stream;
    $('#camVideo').srcObject = stream;
    box.className = 'cam-preview ' + S.shape;
  } catch { cam.key = null; box.classList.add('hidden'); }
}

const vrmPath = () => S.info?.settings?.vrm?.path || '';
const faceSwapPath = () => S.info?.settings?.faceSwap?.path || '';

const VRM_PRESET_NAMES = { girl: '少女', boy: '少年', cool: '酷飒', cyber: '科技' };

async function checkServer() {
  const live = $('#liveSub');
  if (!$('#liveAvatar').checked) {
    live.textContent = 'Live2D / 本机换脸 / 3D 全身';
    return;
  }
  if (S.liveSrc === 'live2d') {
    const m = S.info?.settings?.live2d?.model;
    live.textContent = m ? `Live2D 模型：${m.split('/').pop()} · 本机 60fps` : '本机 60fps Live2D 实时形象 · 支持导入 .model3.json';
    return;
  }
  if (S.liveSrc === 'faceswap') {
    const fsSt = await st.faceSwapStatus?.().catch(() => null);
    S.fsStatus = fsSt;
    renderFsInstall();
    live.textContent = !fsSt?.ready ? '首次使用点击下方「一键安装」即可自动配置换脸模型'
      : !faceSwapPath() ? 'Deep-Live-Cam 已就绪 · 请选一张目标人脸图'
      : 'Deep-Live-Cam 实时换脸已就绪 · 录制气泡实时生效';
    return;
  }
  if (S.liveSrc === 'vrm') {
    const preset = S.info?.settings?.vrm?.preset || 'girl';
    live.textContent = vrmPath() ? `3D 模型：${vrmPath().split('/').pop()} · 加载完再倒计时`
      : `本机 3D 全身（${VRM_PRESET_NAMES[preset] || '少女'} · CC0）· 加载完再倒计时`;
    return;
  }
}

// ---------------------------------------------------------------- 最近录制（录制库弹窗）
async function renderRecent() {
  const list = await st.library();
  $('#libraryBtn').classList.toggle('hidden', !list.length);
  $('#libCount').textContent = String(list.length);
  const box = $('#recent');
  box.innerHTML = '';
  for (const r of list) {
    const el = document.createElement('div');
    el.className = 'rc';
    el.innerHTML = `<div class="rc-img"><img alt="" /><span class="dur mono">${fmtDur(r.duration)}</span>${r.avatar ? '<span class="badge">IP 形象</span>' : ''}
      <button class="rc-ren" title="重命名">✎</button>
      <button class="rc-del" title="移到废纸篓">${icon('trash')}</button></div><div class="rc-name"></div>`;
    if (r.thumb) el.querySelector('img').src = fileUrl(r.thumb);
    else el.querySelector('img').style.visibility = 'hidden';
    el.querySelector('.rc-name').textContent = r.name;
    el.onclick = () => { $('#libraryModal').classList.add('hidden'); st.openEditor(r.id); };
    el.querySelector('.rc-ren').onclick = async (e) => {
      e.stopPropagation();
      const next = prompt('重命名录制（用于录制库和导出文件名）', r.name);
      if (next && next.trim() && next.trim() !== r.name) {
        await st.rename?.(r.id, next.trim());
        renderRecent();
      }
    };
    el.querySelector('.rc-del').onclick = async (e) => {
      e.stopPropagation();
      if (await confirmDialog('把这段录制移到废纸篓？', `「${r.name}」的源视频和剪辑工程会一起移入废纸篓，可随时找回。`, '移到废纸篓')) {
        await st.remove(r.id); renderRecent();
      }
    };
    box.appendChild(el);
  }
}

// ---------------------------------------------------------------- 开始录制
async function start() {
  if ($('#startBtn').disabled) return;
  const ipOn = $('#liveAvatar').checked && $('#camera').checked;
  const opts = {
    mode: S.mode, displayId: S.displayId, windowId: S.mode === 'window' ? S.windowId : null,
    region: S.mode === 'region' ? S.region : null, menubar: $('#menubar').checked,
    systemAudio: $('#systemAudio').checked,
    mic: $('#mic').checked, micId: $('#micSel').value || S.info?.microphones?.[0]?.id || null,
    camera: $('#camera').checked, cameraId: $('#camSel').value || S.info?.cameras?.[0]?.id || null,
    cameraName: $('#camSel').selectedOptions[0]?.textContent || S.info?.cameras?.[0]?.name || '',
    bubbleShape: S.shape, camBeauty: $('#camBeauty').checked,
    autoAvatar: false,
    autoAvatarKind: S.liveSrc,
    prompter: $('#prompterOn').checked,
    liveAvatar: ipOn,
    liveSource: S.liveSrc,
    live2dStyle: S.live2dStyle,
    vrmPreset: S.info?.settings?.vrm?.preset || 'girl',
  };
  if (ipOn && S.liveSrc === 'faceswap' && S.fsStatus && !S.fsStatus.ready) { toast('请先点击「一键安装」下载本机换脸组件', true); return; }
  if (ipOn && S.liveSrc === 'faceswap' && !faceSwapPath()) { toast('请先选一张目标人脸图', true); return; }
  if (opts.camera && S.info?.permissions?.camera !== 'granted') {
    const ok = await st.permit('camera');
    await refresh();
    if (!ok && S.info?.permissions?.camera !== 'granted') { toast('请先在系统设置中开启摄像头权限', true); return; }
    opts.cameraId = $('#camSel').value || S.info?.cameras?.[0]?.id || null;
  }
  if (opts.camera && !opts.cameraId) { toast('没有检测到可用摄像头，请检查连接或权限', true); return; }
  if (opts.mic && !opts.micId) { toast('没有可用的麦克风', true); return; }
  stopLive(); stopCam();
  try { await st.startRecording(opts); } catch (e) { toast('无法开始录制：' + e.message, true); }
}

function applyLastSetup() {
  const l = S.info.settings?.lastSetup;
  if (!l) { $('#systemAudio').checked = true; $('#mic').checked = true; $('#camera').checked = true; return; }
  S.mode = l.mode || 'display';
  S.windowId = l.windowId || null;
  S.region = l.region || null;
  S.shape = l.bubbleShape || 'circle';
  S.liveSrc = ['live2d', 'faceswap', 'vrm'].includes(l.liveSource) ? l.liveSource : 'live2d';
  S.live2dStyle = l.live2dStyle || 'studio';
  $('#systemAudio').checked = !!l.systemAudio; $('#mic').checked = l.mic !== false; $('#camera').checked = !!l.camera;
  $('#menubar').checked = !!l.menubar; $('#liveAvatar').checked = !!l.liveAvatar || !!l.autoAvatar;
  $('#camBeauty').checked = !!l.camBeauty;
}
function syncRows() {
  const camOn = $('#camera').checked;
  $('#micSel').classList.toggle('hidden', !$('#mic').checked);
  $('#camSel').classList.toggle('hidden', !camOn);
  $('#camOptsRow').classList.toggle('hidden', !camOn);
  $('#ipRow').classList.toggle('hidden', !camOn);
  const ipOn = camOn && $('#liveAvatar').checked;
  $('#liveSrcRow').classList.toggle('hidden', !ipOn);
  $('#live2dRow').classList.toggle('hidden', !ipOn || S.liveSrc !== 'live2d');
  $('#faceSwapRow').classList.toggle('hidden', !ipOn || S.liveSrc !== 'faceswap');
  renderFsInstall();
  $('#vrmRow').classList.toggle('hidden', !ipOn || S.liveSrc !== 'vrm');
  $$('#liveSrcSeg button').forEach((b) => b.classList.toggle('on', b.dataset.src === S.liveSrc));
  $$('#live2dStyleSeg button').forEach((b) => b.classList.toggle('on', b.dataset.st === S.live2dStyle));
  const v = S.info?.settings?.vrm || {};
  const vPreset = v.preset || 'girl';
  $('#vrmName').textContent = v.path ? v.path.split('/').pop() : '';
  $('#vrmName').classList.toggle('hidden', !v.path);
  $('#vrmPresetSeg')?.classList.toggle('hidden', !!v.path);
  $('#vrmClear')?.classList.toggle('hidden', !v.path);
  $$('#vrmPresetSeg button').forEach((b) => b.classList.toggle('on', b.dataset.vp === vPreset));
  $('#vrmBg').value = v.bg || '#dfe6f0';
  const l2 = S.info?.settings?.live2d || {};
  if ($('#live2dName')) $('#live2dName').textContent = l2.model ? l2.model.split('/').pop() : '内置 60fps 形象';
  $('#live2dStyleSeg')?.classList.toggle('hidden', !!l2.model);
  $('#live2dClear')?.classList.toggle('hidden', !l2.model);
  const fs = S.info?.settings?.faceSwap || {};
  $('#faceSwapName').textContent = fs.path ? fs.path.split('/').pop() : '选一张目标人脸图（Deep-Live-Cam）';
  if ($('#faceSwapOcc')) $('#faceSwapOcc').checked = fs.occluder !== false;
  $$('#shapeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.shape === S.shape));
}

function renderFsInstall() {
  const card = $('#fsInstallCard');
  if (!card) return;
  const ipOn = $('#camera').checked && $('#liveAvatar').checked && S.liveSrc === 'faceswap';
  const need = ipOn && (!S.fsStatus || !S.fsStatus.ready || S.fsInstalling);
  card.classList.toggle('hidden', !need);
  if (!need) return;
  $('#fsInstallBtn').classList.toggle('hidden', !!S.fsInstalling);
  $('#fsInstallCancel').classList.toggle('hidden', !S.fsInstalling);
  $('#fsInstallBarWrap').classList.toggle('hidden', !S.fsInstalling);
  if (!S.fsInstalling) $('#fsInstallText').textContent = '首次使用需下载本机换脸组件（约 1.1 GB，一次安装永久离线）';
}

// 提词器
const PROMPTER_DEF = { on: false, text: '', speed: 40, size: 30 };
function renderPrompter() {
  const p = S.prompter, t = p.text.trim();
  $('#prompterOn').checked = !!p.on;
  $('#prompterEdit').classList.toggle('hidden', !p.on);
  $('#prompterPreview').textContent = p.on ? (t ? t.replace(/\s+/g, ' ') : '浮窗已在屏幕顶端，双击可编辑') : '屏幕上看得见，录像里没有';
}
// 只存开关和稿子：速度、字号由提词器窗口自己存，这里不覆盖
const savePrompter = async () => { const s = await st.settings(); st.settings({ prompter: { ...PROMPTER_DEF, ...(s.prompter || {}), on: S.prompter.on, text: S.prompter.text } }); };
function bindPrompter() {
  $('#prompterOn').onchange = (e) => {
    S.prompter.on = e.target.checked; savePrompter(); renderPrompter();
    st.togglePrompter?.(S.prompter.on);
    if (S.prompter.on) toast('提词器浮窗已在屏幕顶端——双击编辑或直接拖入 .md / .txt 稿子');
  };
  const count = () => { $('#prompterCount').textContent = `${$('#prompterText').value.replace(/\s/g, '').length} 字`; };
  $('#prompterText').oninput = count;
  window.openPrompterEditor = () => { $('#prompterText').value = S.prompter.text; count(); $('#prompterModal').classList.remove('hidden'); $('#prompterText').focus(); };
  $('#prompterEdit').onclick = openPrompterEditor;
  $('#prompterCancel').onclick = () => $('#prompterModal').classList.add('hidden');
  $('#prompterSave').onclick = () => {
    S.prompter.text = $('#prompterText').value;
    if (!S.prompter.text.trim()) S.prompter.on = false;
    savePrompter(); renderPrompter(); $('#prompterModal').classList.add('hidden');
  };
}
const openPrompterEditor = () => window.openPrompterEditor();

async function main() {
  S.info = await st.state();
  applyLastSetup();
  syncRows();
  S.prompter = { ...PROMPTER_DEF, ...(S.info.settings?.prompter || {}) };
  bindPrompter(); renderPrompter();
  // 选取窗口 Popover 交互
  $('#pickWinBtn').onclick = async (e) => {
    e.stopPropagation();
    const pop = $('#windowPopover');
    if (pop.classList.contains('hidden')) {
      await loadWindows();
      pop.classList.remove('hidden');
    } else pop.classList.add('hidden');
  };
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.win-pop-wrap')) $('#windowPopover')?.classList.add('hidden');
  });
  $('#libraryBtn').onclick = () => { renderRecent(); $('#libraryModal').classList.remove('hidden'); };
  $('#libClose').onclick = () => $('#libraryModal').classList.add('hidden');
  $('#libraryModal').onclick = (e) => { if (e.target.id === 'libraryModal') $('#libraryModal').classList.add('hidden'); };
  $$('#modes button').forEach((b) => (b.onclick = async () => {
    S.mode = b.dataset.mode;
    $('#windowPopover').classList.add('hidden');
    if (S.mode === 'window') { await loadWindows(); $('#windowPopover').classList.remove('hidden'); }
    renderDisplays();
    renderPreview();
    if (S.mode === 'region' && !S.region) pickRegion();
  }));
  const pickRegion = async () => {
    const r = await st.pickRegion(S.displayId);
    if (r) { S.region = r; renderPreview(); }
  };
  $('#pickRegion').onclick = pickRegion;
  ['#mic', '#camera'].forEach((s) => ($(s).onchange = () => { syncRows(); renderPerms(); startCam(); }));
  $('#menubar').onchange = () => $('#preview').classList.toggle('crop-menubar', S.mode === 'display' && !$('#menubar').checked);
  $('#camSel').onchange = startCam;
  $('#liveAvatar').onchange = () => { syncRows(); checkServer(); };
  $$('#liveSrcSeg button').forEach((b) => (b.onclick = () => { S.liveSrc = b.dataset.src; syncRows(); checkServer(); }));
  $$('#live2dStyleSeg button').forEach((b) => (b.onclick = () => { S.live2dStyle = b.dataset.st; syncRows(); }));
  $('#live2dPick').onclick = async () => {
    const f = await st.chooseLive2d?.();
    if (!f) return;
    S.info.settings = await st.settings({ live2d: { ...(S.info.settings?.live2d || {}), model: f } });
    syncRows(); checkServer();
  };
  $('#live2dClear').onclick = async () => {
    S.info.settings = await st.settings({ live2d: { ...(S.info.settings?.live2d || {}), model: '' } });
    syncRows(); checkServer();
  };
  $('#faceSwapPick').onclick = async () => {
    const f = await st.chooseImage?.();
    if (!f) return;
    S.info.settings = await st.settings({ faceSwap: { ...(S.info.settings?.faceSwap || {}), path: f } });
    syncRows(); checkServer();
  };
  $('#faceSwapOcc')?.addEventListener('change', async (e) => {
    S.info.settings = await st.settings({ faceSwap: { ...(S.info.settings?.faceSwap || {}), occluder: e.target.checked } });
  });
  $('#fsInstallBtn')?.addEventListener('click', async () => {
    if (S.fsInstalling) return;
    S.fsInstalling = true;
    $('#fsInstallText').textContent = '准备安装换脸组件…';
    $('#fsInstallBar').style.width = '2%';
    renderFsInstall();
    const r = await st.faceSwapInstall?.();
    S.fsInstalling = false;
    if (r?.ok) {
      S.fsStatus = r.status;
      toast('本机换脸组件安装完成！现在选张人脸图即可使用');
    } else if (r?.error && !/取消/.test(r.error)) {
      toast('安装失败：' + r.error, true);
    }
    checkServer();
  });
  $('#fsInstallCancel')?.addEventListener('click', () => st.faceSwapInstallCancel?.());
  st.onFaceSwapInstallProgress?.((pr) => {
    if (!S.fsInstalling) return;
    $('#fsInstallText').textContent = pr.message || '正在安装…';
    $('#fsInstallBar').style.width = `${Math.round((pr.progress || 0) * 100)}%`;
  });
  $$('#vrmPresetSeg button').forEach((b) => (b.onclick = async () => {
    S.info.settings = await st.settings({ vrm: { ...(S.info.settings?.vrm || {}), preset: b.dataset.vp, path: '' } });
    syncRows(); checkServer();
  }));
  $('#vrmPick').onclick = async () => {
    const f = await st.chooseVrm?.();
    if (!f) return;
    S.info.settings = await st.settings({ vrm: { ...(S.info.settings?.vrm || {}), path: f } });
    syncRows(); checkServer();
  };
  $('#vrmClear').onclick = async () => {
    S.info.settings = await st.settings({ vrm: { ...(S.info.settings?.vrm || {}), path: '' } });
    syncRows(); checkServer();
  };
  $('#vrmBg').onchange = async (e) => {
    S.info.settings = await st.settings({ vrm: { ...(S.info.settings?.vrm || {}), bg: e.target.value } });
  };
  $$('#shapeSeg button').forEach((b) => (b.onclick = () => { S.shape = b.dataset.shape; syncRows(); startCam(); }));
  $('#startBtn').onclick = start;
  $('#openFolder').onclick = () => st.reveal?.(null);
  st.onShortcutStart(start);
  st.onLibraryChanged(() => { renderRecent(); refresh(); });
  st.onRecError((m) => toast(m, true));
  await refresh();
  renderRecent();
  // 从系统设置授权回来时重新检查权限
  window.addEventListener('focus', () => { refreshPerms(); if (S.mode === 'window') loadWindows(); });
  setInterval(() => { if (!$('#permBanner').classList.contains('hidden')) refreshPerms(); }, 2000);
  // 窗口隐藏（开始录制、进入编辑器）时释放屏幕和摄像头
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { stopLive(); stopCam(); } else { refresh(); }
  });
}

let permBusy = false;
async function refreshPerms() {
  if (permBusy) return;
  permBusy = true;
  try {
    const before = JSON.stringify(S.info.permissions);
    const info = await st.state();
    const changed = JSON.stringify(info.permissions) !== before;
    S.info = info;
    renderPerms();
    if (changed) { fillDevices(); renderPreview(); }
  } finally { permBusy = false; }
}
main();
