// 文字稿：100% 本机离线语音识别（调用原生引擎 avatar-engine transcribe / macOS SpeechAnalyzer）
// 结果存为录制目录里的 transcript.json；重转时会自动重放 fixes 查找替换规则。
const path = require('path');
const library = require('./library');
const engine = require('./engine');

const running = new Map();   // id -> { cancelled }

/** 用哪条音轨：优先麦克风（讲解），没有再用系统声音 */
function pickTrack(p) {
  if (p.tracks.mic) return 'mic';
  if (p.tracks.system) return 'system';
  return null;
}

/** 重放查找替换规则到文字稿（只改文字，不改时间戳） */
function applyFixes(data, fixes) {
  if (!fixes?.length || !data?.segments) return data;
  for (const { from, to } of fixes) {
    if (!from) continue;
    for (const seg of data.segments) {
      if (seg.text) seg.text = seg.text.split(from).join(to);
      if (Array.isArray(seg.words)) {
        for (const w of seg.words) {
          if (w.word && w.word.includes(from)) w.word = w.word.split(from).join(to);
        }
        for (let i = 0; i < seg.words.length; i++) {
          let acc = '';
          for (let j = i; j < Math.min(seg.words.length, i + 8); j++) {
            acc += seg.words[j].word || '';
            if (acc === from) {
              seg.words[i].word = to;
              seg.words[i].end = seg.words[j].end;
              seg.words.splice(i + 1, j - i);
              break;
            }
            if (!from.startsWith(acc)) break;
          }
        }
      }
    }
  }
  data.fixes = fixes;
  return data;
}

async function generate(id, { language = 'zh-CN' } = {}, onProgress) {
  if (running.has(id)) throw new Error('正在生成中');
  const ctl = { cancelled: false };
  running.set(id, ctl);
  const dir = library.dirOf(id);
  const report = (progress, message) => onProgress({ progress, message });
  const prev = library.readJSON(path.join(dir, 'transcript.json'));
  const prevFixes = Array.isArray(prev?.fixes) ? prev.fixes : [];
  try {
    const p = library.readJSON(path.join(dir, 'project.json'));
    const track = pickTrack(p);
    if (!track) throw new Error('这条录制没有声音，生成不了文字稿');
    const file = path.join(dir, p.tracks[track]);

    report(0.05, '启动本机语音识别');
    const outPath = path.join(dir, 'transcript.json');
    await engine.run(['transcribe', '--in', file, '--out', outPath, '--lang', language], (l) => {
      if (l.event === 'progress') report(l.progress, l.message || '本机识别中');
    }, { timeout: 600000 });
    if (ctl.cancelled) throw new Error('已取消');
    const data = library.readJSON(outPath);
    if (!data) throw new Error('未能读取本机转录结果');
    data.track = track;
    applyFixes(data, prevFixes);
    library.writeJSON(outPath, data);
    const q = library.readJSON(path.join(dir, 'project.json'));
    q.transcript = { file: 'transcript.json', track, engine: 'local', at: Date.now() };
    library.save(id, q);
    report(1, '文字稿已生成');
    return data;
  } finally {
    running.delete(id);
  }
}

function cancel(id) { const c = running.get(id); if (c) c.cancelled = true; }
function load(id) { return library.readJSON(path.join(library.dirOf(id), 'transcript.json')); }

module.exports = { generate, cancel, load, pickTrack, applyFixes };
