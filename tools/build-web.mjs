// npm run build:web -> dist/web/, the web version of Orba 2 Studio (docs/WEB.md).
//   dist/web/index.html, go.js   the front door: it opens app/ (keeping ?demo and ?view=...)
//   dist/web/app/                src/renderer without the self-test and Looper Remote pages, plus web/web-host.js,
//                                web/web-timers.js and web/web.css; index.html loads web-host.js before app.js
//   dist/web/core/               src/core without core/backup.js (the self-test's)
// The app's modules import ../core/..., so app/ and core/ stay side by side. The build refuses (throws) when a copied
// module imports a file that is not in the build, or when index.html is not as this script expects.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OUT = path.join(root, 'dist', 'web');
/** Never in the web version: the hardware self-tests (device writes, backups) and the desktop's Looper Remote window. */
export const LEAVE_OUT = Object.freeze([
  'app/selftest.html', 'app/selftest.js', 'app/filetests.js', 'app/filewrite.js',
  'app/remote.html', 'app/remote.js', 'app/package.json', 'core/backup.js',
]);
const WEB_FILES = ['web-host.js', 'web-timers.js', 'web.css'];

function copyTree(from, to, rel, skip, count) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const r = `${rel}/${e.name}`;
    if (skip.has(r)) continue;
    if (e.isDirectory()) copyTree(path.join(from, e.name), path.join(to, e.name), r, skip, count);
    else if (e.isFile()) { fs.copyFileSync(path.join(from, e.name), path.join(to, e.name)); count.n++; }
  }
}
function versionText() {
  const v = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  let sha = '';
  try { sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { sha = ''; }
  return `${v} web${sha ? ` (${sha})` : ''}`;
}
/** The desktop page made into the web page. Throws when index.html is not as expected (nothing half-patched ships). */
export function webIndexHtml(html) {
  const steps = [
    [/ orbalib:/, ''],   // the desktop's library images; the web version has no library on disk
    [/(<link rel="stylesheet" href="\.\/drumkit\.css">)/, '$1\n  <link rel="stylesheet" href="./web.css">'],
    [/(<meta charset="utf-8">)/, '$1\n  <meta name="viewport" content="width=device-width, initial-scale=1">'],
    [/(<script type="module" src="\.\/app\.js"><\/script>)/, '<script type="module" src="./web-host.js"></script>\n  $1'],
  ];
  let out = html;
  for (const [re, to] of steps) {
    if (!re.test(out)) throw new Error(`build:web: index.html has no ${re} (it changed; update tools/build-web.mjs)`);
    out = out.replace(re, to);
  }
  return out;
}
const IMPORT_RES = [
  /\bimport\s+[^'"]*?from\s*['"]([^'"]+)['"]/g,
  /\bexport\s+[^'"]*?from\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
  /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
  /new URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g,
];
/** Every relative module import (and worker / worklet URL) in the build that names a missing file. */
export function missingImports(dir) {
  const missing = [];
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) {
        const text = fs.readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        for (const re of IMPORT_RES) {
          for (const m of text.matchAll(re)) {
            const spec = m[1];
            if (!spec.startsWith('.')) continue;
            if (!fs.existsSync(path.resolve(path.dirname(p), spec))) missing.push(`${path.relative(dir, p).replace(/\\/g, '/')} -> ${spec}`);
          }
        }
      }
    }
  };
  walk(dir);
  return missing;
}

export function buildWeb({ out = OUT } = {}) {
  fs.rmSync(out, { recursive: true, force: true });
  const skip = new Set(LEAVE_OUT);
  const count = { n: 0 };
  copyTree(path.join(root, 'src', 'renderer'), path.join(out, 'app'), 'app', skip, count);
  copyTree(path.join(root, 'src', 'core'), path.join(out, 'core'), 'core', skip, count);
  const indexFile = path.join(out, 'app', 'index.html');
  fs.writeFileSync(indexFile, webIndexHtml(fs.readFileSync(indexFile, 'utf8')));
  const version = versionText();
  for (const f of WEB_FILES) {
    let text = fs.readFileSync(path.join(root, 'web', f), 'utf8');
    if (f === 'web-host.js') {
      if (!text.includes('__ORBA_WEB_VERSION__')) throw new Error('build:web: web-host.js has no version mark');
      text = text.replace('__ORBA_WEB_VERSION__', version);
    }
    fs.writeFileSync(path.join(out, 'app', f), text);
    count.n++;
  }
  for (const f of ['index.html', 'go.js']) { fs.copyFileSync(path.join(root, 'web', f), path.join(out, f)); count.n++; }
  fs.writeFileSync(path.join(out, '.nojekyll'), '');   // GitHub Pages: serve every file as it is
  const missing = missingImports(out);
  if (missing.length) throw new Error(`build:web: these imports name files that are not in the build:\n  ${missing.join('\n  ')}`);
  for (const f of LEAVE_OUT) if (fs.existsSync(path.join(out, f))) throw new Error(`build:web: ${f} must not be in the build`);
  return { out, files: count.n, version };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = buildWeb();
  console.log(`Built the web version ${r.version}: ${r.files} files in ${path.relative(root, r.out)}`);
}
