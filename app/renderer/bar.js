const $ = (s) => document.querySelector(s);
$('#stop').innerHTML = icon('stop') + '结束';
$('#cancel').innerHTML = icon('x');
$('#pause').innerHTML = icon('pause');
let started = null, pausedAt = null, pausedMs = 0, isPaused = false, timer = null, countT = null;
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function renderPause() {
  $('#pause').innerHTML = icon(isPaused ? 'play' : 'pause');
  $('#pause').title = isPaused ? '继续录制' : '暂停录制';
  $('#dot').classList.toggle('wait', isPaused);
}

window.studio.onRecEvent((e) => {
  if (e.event === 'loading') {
    clearInterval(countT);
    $('#count').innerHTML = `<span class="spinner" style="margin-right:6px"></span>${e.message || '加载形象中…'}`;
    return;
  }
  if (e.event === 'countdown') {
    let n = e.seconds;
    $('#count').innerHTML = `<b id="countNum">${n}</b>准备开始…`;
    clearInterval(countT);
    countT = setInterval(() => { n -= 1; const el = $('#countNum'); if (n > 0 && el) el.textContent = n; else clearInterval(countT); }, 1000);
  }
  if (e.event === 'started') {
    started = Date.now(); pausedMs = 0; isPaused = false;
    $('#count').classList.add('hidden');
    $('#time').classList.remove('hidden');
    $('#meter').classList.remove('hidden');
    $('#pause').classList.remove('hidden');
    $('#dot').classList.remove('wait');
    timer = setInterval(() => {
      if (!isPaused && started) $('#time').textContent = fmt((Date.now() - started - pausedMs) / 1000);
    }, 250);
  }
  if (e.event === 'paused') {
    if (!isPaused) { isPaused = true; pausedAt = Date.now(); renderPause(); }
  }
  if (e.event === 'resumed') {
    if (isPaused) { pausedMs += Date.now() - (pausedAt || Date.now()); pausedAt = null; isPaused = false; renderPause(); }
  }
  if (e.event === 'level') $('#level').style.width = `${Math.round(e.mic * 100)}%`;
  if (e.event === 'stopping') {
    $('#stop').innerHTML = '<span class="spinner"></span>保存中';
    $('#stop').disabled = true; $('#pause').disabled = true;
  }
});

$('#pause').onclick = () => (isPaused ? window.studio.resumeRecording() : window.studio.pauseRecording());
$('#stop').onclick = () => window.studio.stopRecording();
$('#cancel').onclick = () => window.studio.cancelRecording();
