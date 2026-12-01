// 调用原生引擎 avatar-engine（Swift）。所有子命令都逐行输出 JSON。
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { app } = require('electron');

function enginePath() {
  const packaged = path.join(process.resourcesPath || '', 'avatar-engine');
  if (app.isPackaged && fs.existsSync(packaged)) return packaged;
  return path.join(__dirname, '..', '..', 'engine', '.build', 'release', 'avatar-engine');
}

/** 运行一次性命令，返回所有 JSON 行；onLine 可接收中间事件（如进度）。
 *  timeout（毫秒）：超时就结束进程并报 timeoutMessage（系统录屏服务卡住时 list 会一直不返回）。 */
const running = new Set();   // 正在跑的一次性命令，退出 app 时一起结束，不留孤儿进程
function killAll() { for (const p of running) { try { p.kill('SIGKILL'); } catch { /* 已退出 */ } } running.clear(); }

function run(args, onLine, { timeout = 0, timeoutMessage = '引擎没有响应' } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(enginePath(), args, { stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(p);
    let timedOut = false;
    const timer = timeout ? setTimeout(() => { timedOut = true; p.kill('SIGKILL'); }, timeout) : null;
    const lines = [];
    let buf = '';
    let err = '';
    p.stdout.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        try {
          const j = JSON.parse(line);
          lines.push(j);
          onLine?.(j);
        } catch { /* 非 JSON 行忽略 */ }
      }
    });
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', reject);
    p.on('close', (code) => {
      running.delete(p);
      clearTimeout(timer);
      if (timedOut) { reject(new Error(timeoutMessage)); return; }
      const e = lines.find((l) => l.event === 'error');
      if (code !== 0 || e) reject(new Error(e?.message || err.trim().split('\n').pop() || `引擎退出码 ${code}`));
      else resolve(lines);
    });
  });
}

/** 启动录制进程；返回 { stop(), kill(), done: Promise } */
function record(args, onEvent) {
  const p = spawn(enginePath(), ['record', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  let errText = '';
  p.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try { onEvent(JSON.parse(line)); } catch { /* 忽略 */ }
    }
  });
  p.stderr.on('data', (d) => { errText += d.toString(); });
  const done = new Promise((resolve) => p.on('close', (code) => resolve({ code, stderr: errText })));
  return {
    stop: () => { try { p.stdin.write('stop\n'); } catch { /* 已退出 */ } },
    go: () => { try { p.stdin.write('go\n'); } catch { /* 已退出 */ } },   // --warmup 模式：预热完开始录
    pause: () => { try { p.stdin.write('pause\n'); } catch { /* 已退出 */ } },
    resume: () => { try { p.stdin.write('resume\n'); } catch { /* 已退出 */ } },
    kill: () => { try { p.kill('SIGKILL'); } catch { /* */ } },
    done,
  };
}

module.exports = { run, record, enginePath, killAll };
