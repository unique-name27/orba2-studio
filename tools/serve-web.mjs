// npm run serve:web -> builds dist/web/ and serves it at http://localhost:8845/ (the port can be given: --port=8846).
// localhost counts as a secure page, so Web MIDI works here as on https. Only files inside dist/web/ are served.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildWeb, OUT } from './build-web.mjs';

export const TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.webp': 'image/webp', '.wav': 'audio/wav', '.mid': 'audio/midi', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
});
/** A request path -> the file in root it names, or null (outside root, or not a file). Folders serve their index.html. */
export function fileFor(root, urlPath) {
  let rel;
  try { rel = decodeURIComponent(String(urlPath).split('?')[0].split('#')[0]); } catch { return null; }
  if (rel.includes('\0')) return null;
  const full = path.resolve(root, `.${rel.startsWith('/') ? rel : `/${rel}`}`);
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  let st;
  try { st = fs.statSync(full); } catch { return null; }
  if (st.isDirectory()) { const idx = path.join(full, 'index.html'); return fs.existsSync(idx) ? idx : null; }
  return st.isFile() ? full : null;
}

/** Build, then serve dist/web/ on 127.0.0.1:port. -> the http server. */
export function serve(port) {
  const r = buildWeb();
  console.log(`Built the web version ${r.version}: ${r.files} files`);
  return http.createServer((req, res) => {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400, { 'Content-Type': 'text/plain' }); res.end('Bad request'); return; }
    const pathname = url.pathname;
    // A folder without its slash: send it there, so the page's ./ paths work.
    if (!pathname.endsWith('/') && !path.extname(pathname)) {
      const dir = fileFor(OUT, pathname);
      if (dir && dir.endsWith(`${path.sep}index.html`)) { res.writeHead(301, { Location: `${pathname}/${url.search}` }); res.end(); return; }
    }
    const file = fileFor(OUT, pathname);
    if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) { res.writeHead(file ? 405 : 404, { 'Content-Type': 'text/plain' }); res.end(file ? 'Not allowed' : 'Not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);   // a file a new build removed: end this answer only
  }).listen(port, '127.0.0.1', () => console.log(`Orba 2 Studio web version: http://localhost:${port}/  (demo: http://localhost:${port}/?demo)`));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  serve(Number(/--port=(\d+)/.exec(process.argv.join(' '))?.[1] || process.env.PORT || 8845));
}
