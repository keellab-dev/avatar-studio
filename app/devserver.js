// 开发用：在浏览器里预览界面（不含 Electron 能力）。node devserver.js [port]
// /fixture/ 映射到 .fixture（本地测试录制，不入库），/dev/ 映射到 dev（调试页）
const http = require('http');
const fs = require('fs');
const path = require('path');

const roots = { '/fixture/': path.join(__dirname, '..', '.fixture'), '/dev/': path.join(__dirname, 'dev'), '/': path.join(__dirname, 'renderer') };
const port = Number(process.argv[2] || 5174);
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.mp4': 'video/mp4', '.m4a': 'audio/mp4',
  '.wasm': 'application/wasm', '.vrm': 'model/gltf-binary',
};

http.createServer((req, res) => {
  const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const prefix = Object.keys(roots).find((p) => rel.startsWith(p));
  const root = roots[prefix];
  const file = path.normalize(path.join(root, rel.slice(prefix.length) || 'index.html'));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, stat) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    const type = types[path.extname(file)] || 'application/octet-stream';
    const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
    if (range) {   // 视频拖动需要 Range
      const start = range[1] ? Number(range[1]) : 0;
      const end = range[2] ? Number(range[2]) : stat.size - 1;
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
    fs.createReadStream(file).pipe(res);
  });
}).listen(port, '127.0.0.1', () => console.log(`studio renderer preview: http://localhost:${port}`));
