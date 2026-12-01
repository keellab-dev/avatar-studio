#!/usr/bin/env node
'use strict';
// 影分身 Avatar Studio — Headless CLI（支持脚本化剪辑、AI 助手调用、IP 形象 & 编辑器热重载）
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = process.env.AVATAR_STUDIO_RECORDINGS || path.join(os.homedir(), 'Movies', '影分身', '录制');
const ENGINE = [
  process.env.AVATAR_ENGINE,
  path.join(__dirname, '..', 'avatar-engine'),
  path.join(__dirname, '..', 'engine', '.build', 'release', 'avatar-engine'),
  '/Applications/影分身.app/Contents/Resources/avatar-engine',
].find((p) => p && fs.existsSync(p)) || path.join(__dirname, '..', 'avatar-engine');

const readJSON = (p, d = null) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const writeJSON = (p, o) => {
  if (fs.existsSync(p)) try { fs.copyFileSync(p, p + '.bak'); } catch {}
  fs.writeFileSync(p + '.tmp', JSON.stringify(o, null, 1));
  fs.renameSync(p + '.tmp', p);
};

function parseArgs(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { flags[k] = next; i++; }
      else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

function listRecordings() {
  if (!fs.existsSync(ROOT)) return [];
  return fs.readdirSync(ROOT)
    .map((id) => {
      const dir = path.join(ROOT, id);
      const p = readJSON(path.join(dir, 'project.json'));
      if (!p) return null;
      return { id, dir, p, mtime: fs.statSync(dir).birthtimeMs };
    })
    .filter(Boolean)
    .sort((a, b) => b.mtime - a.mtime);
}

function resolveRec(idPrefix) {
  const all = listRecordings();
  if (!all.length) die(`录制库为空：${ROOT}`);
  if (!idPrefix || idPrefix === 'latest') return all[0];
  const hit = all.find((x) => x.id === idPrefix || x.id.startsWith(idPrefix));
  if (!hit) die(`没有 id 前缀为 ${idPrefix} 的录制；用 list 查看全部`);
  return hit;
}

function die(msg) { console.error(msg); process.exit(1); }

function piecesOf(p) {
  const segs = p.segments || [[0, p.duration || 0]];
  const sp = (p.speed || []).slice().sort((a, b) => a.a - b.a);
  const out = [];
  for (const [a, b] of segs) {
    let x = a;
    for (const r of sp) {
      if (r.b <= x || r.a >= b) continue;
      const ra = Math.max(r.a, x), rb = Math.min(r.b, b);
      if (ra > x) out.push([x, ra, 1]);
      if (rb > ra) out.push([ra, rb, r.rate]);
      x = rb;
    }
    if (x < b) out.push([x, b, 1]);
  }
  return out;
}

function e2s(ps, e) {
  let acc = 0;
  for (const [a, b, r] of ps) {
    const len = (b - a) / r;
    if (e <= acc + len + 1e-6) return a + Math.max(0, e - acc) * r;
    acc += len;
  }
  return ps.length ? ps[ps.length - 1][1] : 0;
}

function s2e(ps, s) {
  let acc = 0;
  for (const [a, b, r] of ps) {
    if (s < a) return acc;
    if (s <= b) return acc + (s - a) / r;
    acc += (b - a) / r;
  }
  return acc;
}

function parseRange(flags, p) {
  if (!flags.range) die('需要 --range 起,止（毫秒），如 --range 3000,8000');
  const parts = String(flags.range).split(',').map(Number);
  if (parts.length !== 2 || !parts.every(isFinite) || parts[1] <= parts[0]) die('--range 格式：起,止（毫秒），且止 > 起');
  let [a, b] = [parts[0] / 1000, parts[1] / 1000];
  if (!flags.source) {
    const ps = piecesOf(p);
    a = e2s(ps, a);
    b = e2s(ps, b);
  }
  return [+a.toFixed(3), +b.toFixed(3)];
}

function runEngine(args) {
  if (!fs.existsSync(ENGINE)) die(`找不到原生引擎：${ENGINE}（请先在 engine/ 运行 swift build -c release）`);
  const r = spawnSync(ENGINE, args, { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
  const lines = (r.stdout || '').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const err = lines.find((x) => x.event === 'error');
  if (r.status !== 0 || err) die(err?.message || r.stderr || `引擎退出码 ${r.status}`);
  return lines;
}

function buildCues(p, tr) {
  if (!tr?.segments) return [];
  const off = p.offsets?.[tr.track || 'mic'] || 0;
  const ps = piecesOf(p);
  const segs = p.segments || [[0, p.duration]];
  const isKept = (t0, t1) => segs.some(([a, b]) => Math.min(b, t1) - Math.max(a, t0) > 0.01);
  const words = [];
  tr.segments.forEach((seg, si) => {
    (seg.words || [{ start: seg.start, end: seg.end, word: seg.text }]).forEach((w) => {
      const t0 = w.start + off, t1 = w.end + off;
      if (isKept(t0, t1)) words.push({ seg: si, t0, t1, text: w.word });
    });
  });
  const zh = String(tr.language || 'zh').startsWith('zh');
  const cues = [];
  let c = null;
  for (const w of words) {
    const e0 = s2e(ps, w.t0), e1 = s2e(ps, w.t1);
    const brk = !c || w.seg !== c.seg || e0 - c.end > 0.6 || c.text.length >= 16 || e1 - c.start > 3.5 || /[。！？.!?]$/.test(c.text);
    if (brk) { c = { seg: w.seg, start: e0, end: e1, text: '' }; cues.push(c); }
    c.end = Math.max(e1, c.start + 0.25);
    c.text += zh ? w.text.trim() : (c.text ? ' ' : '') + w.text.trim();
  }
  return cues.map((q) => ({ start: +q.start.toFixed(3), end: +Math.max(q.end, q.start + 0.3).toFixed(3), text: q.text.trim().replace(/[，,]$/, '') })).filter((q) => q.text);
}

function usage() {
  console.log(`影分身 Avatar Studio Headless CLI（agent 友好，改写自动备份 project.json.bak，编辑器实时热重载）

读：
  list                                     全部录制（新→旧）
  describe [id]                            工程摘要：段表/运镜/布局/音频/打码/IP 形象/配置
  frame    [id] --ms 4500 [--out f.jpg] [--width 1280]
  idle     [id] [--min-ms 1500]            静默与空闲片段建议（JSON）

改（--range 默认成片毫秒；加 --source 按源毫秒）：
  cut      [id] --range a,b                剪掉一段
  speed    [id] --range a,b --rate 3       区间变速（0.25~8）
  zoom-add [id] --range a,b [--at x,y] [--level 1.8]
  zoom-rm  [id] --index N | --all          删运镜
  layout   [id] --range a,b --mode both|screen|cam   分段画面布局（250ms 淡化）
  audio    [id] --range a,b [--mic 0] [--sys 1.2]    分段音量（0~1.5 或 default）
  crop     [id] --at x,y,w,h | --reset     画面裁剪（0~1 左上原点）
  mask-add [id] --at x,y,w,h [--range a,b] [--style solid|mosaic|blur] [--shape rect|ellipse] [--color #1c1c1e]
  mask-rm  [id] --index N | --all          删打码
  set      [id] 键=值 …                    aspect padding radius shadow beautify cam.show cam.size cam.shape
                                           cam.mirror cam.ring cam.beauty cam.useAvatar micVol sysVol
                                           subtitle.burn subtitle.position subtitle.size subtitle.bg title

转录与字幕：
  transcribe [id] [--lang zh-CN]           本机语音识别（不上传）
  transcript [id] [--json]                 打印带时间戳文字稿
  transcript-replace [id] --from X --to Y [--dry-run]
  srt | vtt  [id] [--out f.srt]            导出对齐成片的字幕文件

导出：
  export   [id] [--preset bilibili|xiaohongshu|wechat] [--aspect 16:9|9:16|1:1|4:5|source]
                [--res 4k|2k|1080p|720p|original] [--format mp4|gif|prores]
                [--fps 24|25|30|50|60|source] [--quality high|standard|small] [--hevc]
                [--tracks screen,camera] [--out o.mp4]`);
}

function buildMotion(rec, p) {
  const dur = Math.max(0.1, Number(p.duration) || 1);
  const hz = 60;
  const n = Math.max(2, Math.ceil(dur * hz) + 1);
  const sess = readJSON(path.join(rec.dir, 'session.json'), {});
  const t0 = sess.tracks?.screen?.start ?? 0;
  const frame = sess.source?.frame || [0, 0, 1920, 1080];
  const reg = sess.source?.region;
  const mainH = sess.mainScreenHeight || frame[3] || 1080;
  const ox = frame[0] + (reg ? reg[0] : 0);
  const oy = frame[1] + (reg ? reg[1] : 0);
  const rw = Math.max(1, reg ? reg[2] : frame[2]);
  const rh = Math.max(1, reg ? reg[3] : frame[3]);

  const rawPts = [];
  const clicks = [];
  const evFile = path.join(rec.dir, sess.events || 'events.jsonl');
  if (fs.existsSync(evFile)) {
    for (const line of fs.readFileSync(evFile, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        const t = e.t - t0;
        if (t < -0.5 || t > dur + 0.5) continue;
        const x = Math.max(0, Math.min(1, (e.x - ox) / rw));
        const y = Math.max(0, Math.min(1, (mainH - e.y - oy) / rh));
        rawPts.push([t, x, y]);
        if (e.down) clicks.push([+Math.max(0, t).toFixed(3), +x.toFixed(4), +y.toFixed(4)]);
      } catch {}
    }
  }

  const cur = new Array(n * 2);
  let pi = 0, cx = 0.5, cy = 0.5;
  for (let i = 0; i < n; i++) {
    const t = i / hz;
    while (pi + 1 < rawPts.length && rawPts[pi + 1][0] <= t) pi++;
    const tx = rawPts[pi] ? rawPts[pi][1] : 0.5;
    const ty = rawPts[pi] ? rawPts[pi][2] : 0.5;
    cx += (tx - cx) * 0.28;
    cy += (ty - cy) * 0.28;
    cur[i * 2] = +cx.toFixed(4);
    cur[i * 2 + 1] = +cy.toFixed(4);
  }

  const zooms = (p.zoom?.segments || p.zoom?.segs || p.zoomSegs || []).filter((z) => z.b > z.a && (z.scale || 1) > 1.01);
  const speedMul = Math.max(0.5, Math.min(2, p.zoom?.speed || 1));
  const alpha = 1 - Math.exp(-(8 * speedMul) / hz);
  const cam = new Array(n * 3);
  let vx = 0.5, vy = 0.5, vs = 1.0;
  for (let i = 0; i < n; i++) {
    const t = i / hz;
    const z = zooms.find((g) => t >= g.a && t <= g.b);
    let ts = 1.0, tx = 0.5, ty = 0.5;
    if (z) {
      ts = Math.max(1.05, Math.min(3.5, Number(z.scale) || 1.5));
      tx = z.focus?.x ?? (rawPts.length ? cur[i * 2] : 0.5);
      ty = z.focus?.y ?? (rawPts.length ? cur[i * 2 + 1] : 0.5);
      const half = 0.5 / ts;
      tx = Math.max(half, Math.min(1 - half, tx));
      ty = Math.max(half, Math.min(1 - half, ty));
    }
    vs += (ts - vs) * alpha;
    vx += (tx - vx) * alpha;
    vy += (ty - vy) * alpha;
    const half = 0.5 / Math.max(1, vs);
    cam[i * 3] = +Math.max(half, Math.min(1 - half, vx)).toFixed(4);
    cam[i * 3 + 1] = +Math.max(half, Math.min(1 - half, vy)).toFixed(4);
    cam[i * 3 + 2] = +Math.max(1, vs).toFixed(4);
  }

  return {
    hz, n, cur, cam, clicks, ripple: 0.5,
    blur: p.zoom?.blur ?? 0.08,
    cursor: {
      show: p.cursor?.show !== false && rawPts.length > 0,
      ripple: p.cursor?.ripple !== false,
      size: p.cursor?.size ?? 1.3,
    },
  };
}

function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  const cmd = pos[0];
  if (!cmd || cmd === 'help' || flags.help) { usage(); return; }

  if (cmd === 'list') {
    for (const { id, p } of listRecordings()) {
      const dur = piecesOf(p).reduce((t, [a, b, r]) => t + (b - a) / r, 0);
      console.log(`${id}  ${dur.toFixed(1)}s  ${p.camera?.useAvatar ? '[IP形象]' : '        '}  ${p.name}`);
    }
    return;
  }

  const rec = resolveRec(pos[1] && !pos[1].includes('=') ? pos[1] : null);
  const pfile = path.join(rec.dir, 'project.json');
  const p = rec.p;

  if (cmd === 'describe') {
    const ps = piecesOf(p);
    const masterDur = ps.reduce((t, [a, b, r]) => t + (b - a) / r, 0);
    console.log(`# ${p.name} (${rec.id})`);
    console.log(`时长: 源 ${(p.duration || 0).toFixed(2)}s → 成片 ${masterDur.toFixed(2)}s · 美化:${p.canvas?.beautify === false ? '关' : '开'} · IP形象:${p.camera?.useAvatar ? '开' : '关'}`);
    console.log(`画布: aspect=${p.canvas?.aspect} padding=${p.canvas?.padding} radius=${p.canvas?.radius} shadow=${p.canvas?.shadow} crop=${p.canvas?.crop ? JSON.stringify(p.canvas.crop) : '完整'}`);
    console.log(`摄像头: show=${p.camera?.visible} shape=${p.camera?.shape} size=${p.camera?.size} beauty=${!!p.camera?.beauty} avatar=${!!p.tracks?.avatar}`);
    console.log(`音频: mic=${p.audio?.mic ?? 1} sys=${p.audio?.system ?? 1} denoise=${p.audio?.denoise || 0}`);
    console.log(`字幕: burn=${!!p.subtitle?.burnIn} pos=${p.subtitle?.position || 'bottom'} size=${p.subtitle?.size || 'medium'}`);
    console.log(`segments (${(p.segments || []).length}):`, JSON.stringify(p.segments));
    if (p.speed?.length) console.log(`speed (${p.speed.length}):`, JSON.stringify(p.speed));
    if (p.zoom?.segments?.length) console.log(`zoomSegs (${p.zoom.segments.length}):`, JSON.stringify(p.zoom.segments));
    if (p.layoutSegs?.length) console.log(`layoutSegs (${p.layoutSegs.length}):`, JSON.stringify(p.layoutSegs));
    if (p.audioSegs?.length) console.log(`audioSegs (${p.audioSegs.length}):`, JSON.stringify(p.audioSegs));
    if (p.masks?.length) console.log(`masks (${p.masks.length}):`, JSON.stringify(p.masks));
    return;
  }

  if (cmd === 'frame') {
    const ms = Number(flags.ms || 0);
    const out = flags.out || path.join(os.tmpdir(), `avatar-frame-${rec.id}-${ms}.jpg`);
    const tmpMotion = path.join(rec.dir, '.cli-motion.json');
    fs.writeFileSync(tmpMotion, JSON.stringify(buildMotion(rec, p)));
    const args = ['frame', '--project', pfile, '--motion', tmpMotion, '--ms', String(ms), '--out', out, '--width', String(flags.width || 1280)];
    try {
      const lines = runEngine(args);
      console.log(JSON.stringify(lines[lines.length - 1] || { file: out }));
    } finally {
      try { fs.unlinkSync(tmpMotion); } catch {}
    }
    return;
  }

  if (cmd === 'idle') {
    const minSec = Number(flags['min-ms'] || 1500) / 1000;
    const wave = readJSON(path.join(rec.dir, 'wave-mic.json'));
    const silenceSpans = [];
    if (wave?.peaks?.length) {
      const step = (p.duration || 1) / wave.peaks.length;
      let s = null;
      wave.peaks.forEach((v, i) => {
        const t = i * step;
        if (v < 0.04) { if (s == null) s = t; }
        else if (s != null) { if (t - s >= minSec) silenceSpans.push({ s: Math.round(s * 1000), e: Math.round(t * 1000) }); s = null; }
      });
      if (s != null && (p.duration - s) >= minSec) silenceSpans.push({ s: Math.round(s * 1000), e: Math.round(p.duration * 1000) });
    }
    console.log(JSON.stringify({ recording: rec.id, minMs: minSec * 1000, silenceSpans, quietSpans: silenceSpans }, null, 2));
    return;
  }

  if (cmd === 'cut') {
    const [a, b] = parseRange(flags, p);
    const next = [];
    for (const [x, y] of p.segments || [[0, p.duration]]) {
      if (y <= a || x >= b) { next.push([x, y]); continue; }
      if (x < a) next.push([x, a]);
      if (y > b) next.push([b, y]);
    }
    if (!next.length) die('不能把整段视频全部剪掉');
    p.segments = next;
    writeJSON(pfile, p);
    console.log(`已删除源区间 ${a}s–${b}s`);
    return;
  }

  if (cmd === 'speed') {
    const [a, b] = parseRange(flags, p);
    const rate = Number(flags.rate);
    if (!isFinite(rate) || rate < 0.25 || rate > 8) die('需要 --rate 倍速（0.25~8），如 --rate 3');
    p.speed = (p.speed || []).filter((r) => r.b <= a || r.a >= b);
    p.speed.push({ a, b, rate });
    p.speed.sort((x, y) => x.a - y.a);
    writeJSON(pfile, p);
    console.log(`已设置变速 ${a}s–${b}s = ${rate}×`);
    return;
  }

  if (cmd === 'zoom-add') {
    const [a, b] = parseRange(flags, p);
    if (b - a < 0.4) die('运镜段至少 400ms');
    p.zoom = p.zoom || { scale: 1.5, speed: 1, strength: 'medium', auto: true, blur: 0.08, segments: [] };
    p.zoom.segments = p.zoom.segments || [];
    const seg = { a, b, scale: flags.level ? Number(flags.level) : null, manual: true };
    if (flags.at) {
      const xy = String(flags.at).split(',').map(Number);
      if (xy.length !== 2 || !xy.every(isFinite)) die('--at 格式：x,y（0~1）');
      seg.focus = xy;
    }
    p.zoom.segments.push(seg);
    p.zoom.segments.sort((x, y) => x.a - y.a);
    writeJSON(pfile, p);
    console.log(`已新增运镜 ${a}s–${b}s`);
    return;
  }

  if (cmd === 'zoom-rm') {
    p.zoom = p.zoom || { segments: [] };
    if (flags.all) { p.zoom.segments = []; writeJSON(pfile, p); console.log('已删除全部运镜'); return; }
    const idx = Number(flags.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= (p.zoom.segments || []).length) die('无效的 --index');
    p.zoom.segments.splice(idx, 1);
    writeJSON(pfile, p);
    console.log(`已删除运镜 [${idx}]`);
    return;
  }

  if (cmd === 'layout') {
    const [a, b] = parseRange(flags, p);
    if (b - a < 0.2) die('布局段至少 200ms');
    const mode = flags.mode;
    if (!['both', 'screen', 'cam'].includes(mode)) die('--mode 取 both | screen | cam');
    p.layoutSegs = (p.layoutSegs || []).filter((s) => s.b <= a || s.a >= b);
    if (mode !== 'both') p.layoutSegs.push({ a, b, mode });
    p.layoutSegs.sort((x, y) => x.a - y.a);
    writeJSON(pfile, p);
    console.log(`已设置布局 ${a}s–${b}s = ${mode}`);
    return;
  }

  if (cmd === 'audio') {
    const [a, b] = parseRange(flags, p);
    if (b - a < 0.05) die('音频段至少 50ms');
    if (flags.mic === undefined && flags.sys === undefined) die('至少给一个：--mic 0 或 --sys 1.2（default = 恢复全局）');
    p.audioSegs = (p.audioSegs || []).filter((s) => s.b <= a || s.a >= b);
    const seg = { a, b };
    if (flags.mic !== undefined && flags.mic !== 'default') seg.mic = Math.max(0, Math.min(1.5, Number(flags.mic)));
    if (flags.sys !== undefined && flags.sys !== 'default') seg.sys = Math.max(0, Math.min(1.5, Number(flags.sys)));
    if (seg.mic !== undefined || seg.sys !== undefined) p.audioSegs.push(seg);
    p.audioSegs.sort((x, y) => x.a - y.a);
    writeJSON(pfile, p);
    console.log(`已设置分段音频 ${a}s–${b}s`);
    return;
  }

  if (cmd === 'crop') {
    p.canvas = p.canvas || {};
    if (flags.reset) { p.canvas.crop = null; writeJSON(pfile, p); console.log('已恢复完整画面'); return; }
    if (!flags.at) die('--at 必填，格式：x,y,w,h（0~1）');
    const [x, y, w, h] = String(flags.at).split(',').map(Number);
    if (![x, y, w, h].every(isFinite) || w <= 0.05 || h <= 0.05) die('--at 格式：x,y,w,h（0~1，宽高 > 0.05）');
    p.canvas.crop = { x, y, w, h };
    writeJSON(pfile, p);
    console.log(`已设置裁剪 ${x},${y},${w},${h}`);
    return;
  }

  if (cmd === 'mask-add') {
    if (!flags.at) die('--at 必填，格式：x,y,w,h（0~1）');
    const [x, y, w, h] = String(flags.at).split(',').map(Number);
    if (![x, y, w, h].every(isFinite) || w <= 0 || h <= 0) die('--at 格式：x,y,w,h');
    const [a, b] = flags.range ? parseRange(flags, p) : [0, p.duration || 0];
    p.masks = p.masks || [];
    p.masks.push({
      a, b, x, y, w, h,
      kind: flags.style === 'pixelate' ? 'mosaic' : (flags.style || 'solid'),
      shape: flags.shape || 'rect',
      strength: Number(flags.strength || 0.025),
      color: flags.color ? (flags.color.startsWith('#') ? flags.color : '#' + flags.color) : '#1c1c1e',
    });
    writeJSON(pfile, p);
    console.log(`已添加打码 (${p.masks.length - 1})`);
    return;
  }

  if (cmd === 'mask-rm') {
    p.masks = p.masks || [];
    if (flags.all || flags.index === 'all') { p.masks = []; writeJSON(pfile, p); console.log('已清空打码'); return; }
    const idx = Number(flags.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= p.masks.length) die('无效的 --index');
    p.masks.splice(idx, 1);
    writeJSON(pfile, p);
    console.log(`已删除打码 [${idx}]`);
    return;
  }

  if (cmd === 'set') {
    const pairs = pos.slice(pos[1] && !pos[1].includes('=') ? 2 : 1);
    if (!pairs.length) die('用法：set [id] 键=值 …');
    const bool = (v) => (['on', 'true', '1'].includes(v) ? true : ['off', 'false', '0'].includes(v) ? false : die(`需要 on/off，收到 ${v}`));
    p.canvas = p.canvas || {}; p.camera = p.camera || {}; p.audio = p.audio || {}; p.cursor = p.cursor || {}; p.zoom = p.zoom || {}; p.subtitle = p.subtitle || {};
    for (const kv of pairs) {
      const eq = kv.indexOf('=');
      if (eq < 0) die(`格式应为 键=值：${kv}`);
      const k = kv.slice(0, eq), v = kv.slice(eq + 1);
      switch (k) {
        case 'aspect': p.canvas.aspect = v; break;
        case 'padding': p.canvas.padding = Number(v); break;
        case 'radius': p.canvas.radius = Number(v); break;
        case 'shadow': p.canvas.shadow = Number(v); break;
        case 'beautify': p.canvas.beautify = bool(v); break;
        case 'cursor': p.cursor.show = bool(v); break;
        case 'clickFx': p.cursor.ripple = bool(v); break;
        case 'cursorSize': p.cursor.size = Number(v); break;
        case 'cursorSmooth': p.cursor.smooth = Number(v); break;
        case 'autoZoom': p.zoom.auto = bool(v); break;
        case 'zoomLevel': p.zoom.scale = Number(v); break;
        case 'zoomSpeed': p.zoom.speed = Number(v); break;
        case 'motionBlur': p.zoom.blur = Number(v); break;
        case 'cam.show': p.camera.visible = bool(v); break;
        case 'cam.x': p.camera.x = Number(v); break;
        case 'cam.y': p.camera.y = Number(v); break;
        case 'cam.size': p.camera.size = Number(v); break;
        case 'cam.shape': p.camera.shape = v === 'square' ? 'rounded' : v === 'rect' ? 'source' : v; break;
        case 'cam.mirror': p.camera.mirror = bool(v); break;
        case 'cam.ring': p.camera.border = bool(v); break;
        case 'cam.beauty': p.camera.beauty = bool(v); break;
        case 'cam.useAvatar': p.camera.useAvatar = bool(v); break;
        case 'micVol': p.audio.mic = Number(v); break;
        case 'sysVol': p.audio.system = Number(v); break;
        case 'title': p.name = v; break;
        case 'subtitle.burn': p.subtitle.burnIn = bool(v); break;
        case 'subtitle.position': p.subtitle.position = v; break;
        case 'subtitle.size': p.subtitle.size = v; break;
        case 'subtitle.bg': p.subtitle.bg = bool(v); break;
        default: die(`不认识的键：${k}`);
      }
    }
    writeJSON(pfile, p);
    console.log('已更新工程配置');
    return;
  }

  if (cmd === 'transcribe') {
    const track = p.tracks?.mic ? 'mic' : p.tracks?.system ? 'system' : null;
    if (!track) die('这条录制没有声音，无法转录');
    const out = path.join(rec.dir, 'transcript.json');
    const lines = runEngine(['transcribe', '--in', path.join(rec.dir, p.tracks[track]), '--out', out, '--lang', flags.lang || 'zh-CN']);
    const tr = readJSON(out);
    if (tr) { tr.track = track; writeJSON(out, tr); }
    console.log(JSON.stringify(lines[lines.length - 1] || { file: out }));
    return;
  }

  if (cmd === 'transcript') {
    const tr = readJSON(path.join(rec.dir, 'transcript.json'));
    if (!tr) die('还没有转录，请先运行 transcribe');
    if (flags.json) { console.log(JSON.stringify(tr, null, 2)); return; }
    for (const [i, seg] of (tr.segments || []).entries()) {
      console.log(`[${i}] ${seg.start.toFixed(2)}s–${seg.end.toFixed(2)}s  ${seg.text}`);
    }
    return;
  }

  if (cmd === 'transcript-replace') {
    const trFile = path.join(rec.dir, 'transcript.json');
    const tr = readJSON(trFile);
    if (!tr) die('还没有转录');
    const from = flags.from, to = flags.to ?? '';
    if (!from) die('需要 --from X --to Y');
    let count = 0;
    for (const seg of tr.segments || []) {
      if (seg.text?.includes(from)) { count += seg.text.split(from).length - 1; seg.text = seg.text.split(from).join(to); }
      for (const w of seg.words || []) {
        if (w.word?.includes(from)) w.word = w.word.split(from).join(to);
      }
    }
    if (!flags['dry-run'] && count > 0) {
      tr.fixes = [...(tr.fixes || []), { from, to }];
      writeJSON(trFile, tr);
    }
    console.log(`${flags['dry-run'] ? '[dry-run] ' : ''}已替换 ${count} 处「${from}」→「${to}」`);
    return;
  }

  if (cmd === 'srt' || cmd === 'vtt') {
    const tr = readJSON(path.join(rec.dir, 'transcript.json'));
    if (!tr) die('还没有转录');
    const cues = buildCues(p, tr);
    const sep = cmd === 'vtt' ? '.' : ',';
    const ts = (x) => { const ms = Math.round(x * 1000), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${sep}${String(ms % 1000).padStart(3, '0')}`; };
    const text = (cmd === 'vtt' ? 'WEBVTT\n\n' : '') + cues.map((q, i) => (cmd === 'vtt' ? '' : `${i + 1}\n`) + `${ts(q.start)} --> ${ts(q.end)}\n${q.text}\n`).join('\n');
    if (flags.out) { fs.writeFileSync(flags.out, text); console.log(`已写出 ${flags.out}`); }
    else process.stdout.write(text);
    return;
  }

  if (cmd === 'export') {
    const presets = { bilibili: { aspect: 'source', res: '1080p', format: 'mp4' }, xiaohongshu: { aspect: '9:16', res: '1080p', format: 'mp4' }, wechat: { aspect: '16:9', res: '720p', format: 'mp4' } };
    const pr = flags.preset ? (presets[flags.preset] || die('preset 只认 bilibili / xiaohongshu / wechat')) : {};
    const resMap = { '4k': 2160, '2k': 1440, '1080p': 1080, '720p': 720, original: 1080 };
    const format = flags.format || pr.format || 'mp4';
    const aspect = flags.aspect || pr.aspect || p.canvas?.aspect || 'source';
    const height = resMap[flags.res || pr.res || '1080p'] || 1080;
    const fps = flags.fps && flags.fps !== 'source' ? Number(flags.fps) : 0;
    const splitTracks = flags.tracks ? String(flags.tracks).split(',').filter((x) => x === 'screen' || x === 'camera') : [];
    const tr = readJSON(path.join(rec.dir, 'transcript.json'));
    const exportProj = {
      ...p,
      pieces: piecesOf(p),
      subtitle: p.subtitle?.burnIn && tr ? { ...p.subtitle, cues: buildCues(p, tr) } : p.subtitle,
      export: { aspect, height, fps, format, codec: flags.hevc ? 'hevc' : 'h264', quality: flags.quality || 'standard', splitTracks },
    };
    const tmpProj = path.join(rec.dir, '.cli-export-project.json');
    const tmpMotion = path.join(rec.dir, '.cli-motion.json');
    fs.writeFileSync(tmpProj, JSON.stringify(exportProj));
    fs.writeFileSync(tmpMotion, JSON.stringify(buildMotion(rec, p)));
    const ext = format === 'prores' ? 'mov' : format;
    const out = flags.out || path.join(os.homedir(), 'Movies', `${p.name.replace(/[\\/:*?"<>|]/g, '_')}.${ext}`);
    try {
      const lines = runEngine(['export', '--project', tmpProj, '--motion', tmpMotion, '--out', out]);
      console.log(JSON.stringify(lines[lines.length - 1] || { file: out }));
    } finally {
      try { fs.unlinkSync(tmpProj); } catch {}
      try { fs.unlinkSync(tmpMotion); } catch {}
    }
    return;
  }

  die(`未知命令：${cmd}（运行 help 查看全部命令）`);
}

main();
