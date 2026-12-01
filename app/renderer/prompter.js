'use strict';
// 提词器窗口：开始录制后按设定速度自动上滚；滚轮可手动调位置，点文字或按空格暂停。
// 速度（像素/秒）和字号改了会存回设置，下次录制沿用。
const $ = (s) => document.querySelector(s);
const st = window.studio;
const P = { text: '', speed: 40, size: 30 };
let y = 0, running = false, recording = false, last = 0, saveT = null;

const READ_AT = 0.32;   // 阅读线在可视区的高度比例：正在读的那行停在这里，离摄像头近
function layout() {
  const v = $('#view'), t = $('#text');
  t.style.fontSize = `${P.size}px`;
  $('#line').style.top = `${Math.round(v.clientHeight * READ_AT)}px`;
  // 开头对齐阅读线，结尾能滚到阅读线以上
  const top = v.clientHeight * READ_AT - P.size * 0.8;
  y = Math.min(Math.max(y, 0), Math.max(0, t.scrollHeight - P.size * 1.5));
  t.style.transform = `translateY(${top - y}px)`;
  $('#speed').textContent = `${P.speed}`;
  $('#toggle').innerHTML = running ? icon('pause') : icon('play');
  $('#state').textContent = !recording ? '开始录制后自动滚动' : running ? '' : '已暂停 · 点文字或按空格继续';
}
function tick(now) {
  if (running) {
    const dt = Math.min(0.1, (now - last) / 1000);
    y += P.speed * dt;
    layout();
  }
  last = now;
  requestAnimationFrame(tick);
}
const save = () => {
  clearTimeout(saveT);
  saveT = setTimeout(async () => {
    const s = await st.settings();
    st.settings({ prompter: { ...(s.prompter || {}), speed: P.speed, size: P.size, text: P.text } });
  }, 400);
};
const setSpeed = (v) => { P.speed = Math.max(10, Math.min(200, Math.round(v))); layout(); save(); };
const setSize = (v) => { P.size = Math.max(18, Math.min(64, v)); layout(); save(); };
const toggle = () => { running = !running; layout(); };
const pageStep = (dir) => {
  const step = Math.max(80, $('#view').clientHeight * 0.65);
  y += dir * step;
  layout();
};

async function main() {
  const s = await st.settings();
  Object.assign(P, s.prompter || {});
  const renderText = () => {
    $('#text').textContent = (P.text || '').trim().replace(/\n\s*\n/g, '\n\n\n') || '拖入 .md / .txt 稿子，或双击此处直接编辑…';
  };
  renderText();
  $('#restart').innerHTML = icon('undo'); $('#close').innerHTML = icon('x');
  $('#toggle').onclick = toggle;
  $('#view').onclick = () => { if ($('#text').contentEditable !== 'true') toggle(); };
  $('#view').ondblclick = () => {
    running = false;
    $('#text').contentEditable = 'true';
    $('#text').focus();
    layout();
  };
  $('#text').onblur = () => {
    if ($('#text').contentEditable === 'true') {
      $('#text').contentEditable = 'false';
      P.text = $('#text').innerText.trim();
      save(); layout();
    }
  };
  // 支持拖入 .md / .txt 稿件
  document.addEventListener('dragover', (e) => { e.preventDefault(); });
  document.addEventListener('drop', async (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (!f) return;
    if (f.size > 512 * 1024) { $('#state').textContent = '文件太大（提词稿通常几十 KB）'; return; }
    P.text = await f.text();
    y = 0; renderText(); save(); layout();
  });
  $('#slower').onclick = () => setSpeed(P.speed - 5);
  $('#faster').onclick = () => setSpeed(P.speed + 5);
  $('#smaller').onclick = () => setSize(P.size - 2);
  $('#bigger').onclick = () => setSize(P.size + 2);
  $('#restart').onclick = () => { y = 0; layout(); };
  $('#close').onclick = () => window.close();
  $('#view').addEventListener('wheel', (e) => { e.preventDefault(); y += e.deltaY; layout(); }, { passive: false });
  document.addEventListener('keydown', (e) => {
    if ($('#text').contentEditable === 'true') { if (e.key === 'Escape') $('#text').blur(); return; }
    if (e.code === 'Space') { e.preventDefault(); toggle(); }
    else if (e.key === 'ArrowUp') setSpeed(P.speed + 5);
    else if (e.key === 'ArrowDown') setSpeed(P.speed - 5);
  });
  window.addEventListener('resize', layout);
  st.onPrompterCmd?.((cmd) => {
    if (cmd === 'next') pageStep(1);
    else if (cmd === 'prev') pageStep(-1);
  });
  st.onRecEvent((e) => {
    if (e.event === 'started') { recording = true; running = true; layout(); }
    if (e.event === 'paused') { running = false; layout(); }
    if (e.event === 'resumed') { running = true; layout(); }
    if (e.event === 'stopping') { running = false; layout(); }
  });
  layout();
  requestAnimationFrame((t) => { last = t; tick(t); });
}
main();
