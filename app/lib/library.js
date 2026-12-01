// 录制库：每次录制一个目录（影片/影分身/录制/<时间戳>），里面有分轨文件、session.json、project.json。
const fs = require('fs');
const path = require('path');
const { app, shell } = require('electron');
const engine = require('./engine');

const root = () => path.join(app.getPath('videos'), '影分身', '录制');

function ensureRoot() { fs.mkdirSync(root(), { recursive: true }); return root(); }

function newRecordingDir() {
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const id = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  const dir = path.join(ensureRoot(), id);
  fs.mkdirSync(dir, { recursive: true });
  return { id, dir };
}

const dirOf = (id) => {
  if (!/^[\w-]+$/.test(id)) throw new Error('无效的录制 ID');
  return path.join(root(), id);
};
const readJSON = (p, d = null) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const writeJSON = (p, o) => { fs.writeFileSync(p + '.tmp', JSON.stringify(o, null, 1)); fs.renameSync(p + '.tmp', p); };

function defaultName(date) {
  const h = date.getHours();
  const part = h < 6 ? '凌晨' : h < 12 ? '上午' : h < 13 ? '中午' : h < 18 ? '下午' : '晚上';
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `录制 ${date.getMonth() + 1}月${date.getDate()}日 ${part}${hh}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** 录完后：根据 session.json 生成 project.json（各轨相对屏幕轨的时间差、默认样式）。 */
function createProject(id, opts = {}) {
  const dir = dirOf(id);
  const s = readJSON(path.join(dir, 'session.json'));
  if (!s || !s.tracks.screen) throw new Error('录制文件不完整：没有屏幕画面');
  const t0 = s.tracks.screen.start;
  const dur = s.tracks.screen.end - s.tracks.screen.start;
  const tracks = {};
  const offsets = {};
  for (const k of ['screen', 'camera', 'mic', 'system']) {
    if (s.tracks[k]) { tracks[k] = s.tracks[k].file; offsets[k] = +(s.tracks[k].start - t0).toFixed(4); }
  }
  const project = {
    version: 1,
    name: defaultName(new Date(s.created * 1000)),
    dir,
    duration: dur,
    tracks,
    offsets,
    segments: [[0, dur]],
    canvas: { beautify: true, aspect: 'source', padding: 0.05, radius: 18, shadow: 0.5, bg: 'gradient', colors: ['#2b3a67', '#b5647f'], image: null, crop: null },
    camera: {
      visible: !!tracks.camera, shape: opts.bubbleShape || 'circle', size: 0.24, x: 0.12, y: 0.8,
      mirror: true, border: true, beauty: !!opts.camBeauty, useAvatar: false,
    },
    avatar: { auto: !!opts.autoAvatar, autoKind: opts.autoAvatarKind || null, status: null },
    audio: { mic: 1.0, system: 1.0 },
    cursor: { show: true, ripple: true, size: 1.3, smooth: 67 },
    layoutSegs: [],
    audioSegs: [],
    subtitle: { burnIn: false, position: 'bottom', size: 'medium', bg: true },
    export: { height: 1080, fps: 30 },
  };
  writeJSON(path.join(dir, 'project.json'), project);
  return project;
}

/** 生成缩略图与声波（编辑器时间轴用） */
async function prepareMedia(id) {
  const dir = dirOf(id);
  const p = readJSON(path.join(dir, 'project.json'));
  const jobs = [engine.run(['thumbs', '--in', path.join(dir, p.tracks.screen), '--out', path.join(dir, 'thumbs'), '--count', '24', '--height', '96'])];
  for (const k of ['mic', 'system']) {
    if (p.tracks[k]) jobs.push(engine.run(['wave', '--in', path.join(dir, p.tracks[k]), '--out', path.join(dir, `wave-${k}.json`), '--buckets', '3000']).catch(() => null));
  }
  if (p.tracks.camera) jobs.push(engine.run(['thumbs', '--in', path.join(dir, p.tracks.camera), '--out', path.join(dir, 'camthumb'), '--count', '1', '--height', '360']).catch(() => null));
  await Promise.all(jobs);
}

function list() {
  ensureRoot();
  const out = [];
  for (const id of fs.readdirSync(root())) {
    const dir = path.join(root(), id);
    const p = readJSON(path.join(dir, 'project.json'));
    if (!p) continue;
    const thumbs = fs.existsSync(path.join(dir, 'thumbs')) ? fs.readdirSync(path.join(dir, 'thumbs')).filter((f) => f.endsWith('.jpg')).sort() : [];
    // 成片时长：导出时存下的 pieces 带倍速；没有就按保留片段算
    const kept = (p.pieces || p.segments).reduce((a, [x, y, r]) => a + (y - x) / (r || 1), 0);
    out.push({
      id, name: p.name, duration: kept, created: fs.statSync(dir).birthtimeMs,
      thumb: thumbs.length ? path.join(dir, 'thumbs', thumbs[Math.floor(thumbs.length / 3)]) : null,
      avatar: p.camera?.useAvatar, exported: fs.existsSync(path.join(dir, 'exports')) && fs.readdirSync(path.join(dir, 'exports')).length > 0,
    });
  }
  return out.sort((a, b) => b.created - a.created);
}

function load(id) {
  const dir = dirOf(id);
  const project = readJSON(path.join(dir, 'project.json'));
  if (!project) throw new Error('找不到这条录制');
  project.dir = dir;
  const session = readJSON(path.join(dir, 'session.json'), {});
  const thumbs = fs.existsSync(path.join(dir, 'thumbs')) ? fs.readdirSync(path.join(dir, 'thumbs')).filter((f) => f.endsWith('.jpg')).sort().map((f) => path.join(dir, 'thumbs', f)) : [];
  const waves = {};
  for (const k of ['mic', 'system']) waves[k] = readJSON(path.join(dir, `wave-${k}.json`));
  const events = [];
  const ef = path.join(dir, session.events || 'events.jsonl');
  if (fs.existsSync(ef)) {
    for (const line of fs.readFileSync(ef, 'utf8').split('\n')) {
      if (!line) continue;
      try { events.push(JSON.parse(line)); } catch { /* 录制被打断时最后一行可能不完整 */ }
    }
  }
  const transcript = readJSON(path.join(dir, 'transcript.json'));
  return { project, session, thumbs, waves, events, transcript };
}

function save(id, project) {
  const dir = dirOf(id);
  project.dir = dir;
  writeJSON(path.join(dir, 'project.json'), project);
}

function saveTranscript(id, transcript) {
  const dir = dirOf(id);
  writeJSON(path.join(dir, 'transcript.json'), transcript);
}

function rename(id, name) {
  const dir = dirOf(id);
  const p = readJSON(path.join(dir, 'project.json'));
  if (!p) throw new Error('找不到这条录制');
  p.name = String(name || '').trim() || p.name;
  save(id, p);
  return p.name;
}

async function remove(id) {
  const dir = dirOf(id);
  try { await shell.trashItem(dir); } catch { fs.rmSync(dir, { recursive: true, force: true }); }
}
function reveal(id) { ensureRoot(); shell.openPath(id ? dirOf(id) : root()); }

module.exports = { root, newRecordingDir, createProject, prepareMedia, list, load, save, saveTranscript, rename, remove, reveal, dirOf, readJSON, writeJSON };
