// Minimal static server for local preview: node serve.mjs [port]
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import url from 'node:url';
const root = path.dirname(url.fileURLToPath(import.meta.url)), port = +process.env.PORT || +process.argv[2] || 5178;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.md': 'text/plain; charset=utf-8' };
http.createServer((req, res) => {
  // dev only: the page can post a canvas capture for headless visual checks (window.__lab.shot), and ?bench its table
  const kept = req.method === 'POST' && { '/__shot': 'last.png', '/__bench': 'bench.json' }[req.url];
  if (kept) {
    const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
      fs.mkdirSync(path.join(root, '.shots'), { recursive: true });
      fs.writeFileSync(path.join(root, '.shots', kept), Buffer.concat(chunks)); res.writeHead(204).end();
    }); return;
  }
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root)) { res.writeHead(403).end(); return; }
  const f = fs.existsSync(p) && fs.statSync(p).isDirectory() ? path.join(p, 'index.html') : p;
  fs.readFile(f, (err, data) => { if (err) { res.writeHead(404).end(); return; } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(data); });
}).listen(port, () => console.log('http://localhost:' + port));
