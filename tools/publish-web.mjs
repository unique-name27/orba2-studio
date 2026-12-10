// npm run publish:web -> the web version (docs/WEB.md) on GitHub Pages at https://orba.johnklein.lol/.
// It builds dist/web/ from a clean checkout, adds the CNAME file that gives the page its own address, and pushes ONE
// commit holding exactly those files to the gh-pages branch of origin, on top of the branch as it is there (a normal
// push: it never overwrites someone else's newer publish). --dry-run makes the commit and pushes nothing.
//
// Why its own address: Chrome gives MIDI and SysEx permission to a whole origin (scheme + host), not to a path. On
// unique-name27.github.io/orba2-studio/ the permission would belong to every GitHub Pages site of that account too, and
// a page there could reach the Orba without this page's guards.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildWeb, OUT } from './build-web.mjs';

export const PAGES_DOMAIN = 'orba.johnklein.lol';
export const PAGES_BRANCH = 'gh-pages';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const git = (args, opts = {}) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts }).trim();

function countFiles(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) n += e.isDirectory() ? countFiles(path.join(dir, e.name)) : e.isFile() ? 1 : 0;
  return n;
}

/** -> { commit, files, version, pushed } */
export function publishWeb({ dryRun = false } = {}) {
  if (git(['status', '--porcelain'])) throw new Error('publish:web: commit your changes first, so the page matches a commit');
  const built = buildWeb();
  fs.writeFileSync(path.join(OUT, 'CNAME'), `${PAGES_DOMAIN}\n`);
  const index = path.join(os.tmpdir(), `orba2-studio-pages-${process.pid}.index`);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  try {
    fs.rmSync(index, { force: true });
    git(['--work-tree', OUT, 'add', '-A', '-f', '.'], { env });
    const files = git(['ls-files'], { env }).split('\n').filter(Boolean).length;
    if (files !== countFiles(OUT)) throw new Error(`publish:web: ${files} files staged, ${countFiles(OUT)} built`);
    const tree = git(['write-tree'], { env });
    let parent = null;
    try { git(['fetch', '-q', 'origin', PAGES_BRANCH]); parent = git(['rev-parse', 'FETCH_HEAD']); } catch { /* the first publish */ }
    const source = git(['rev-parse', '--short', 'HEAD']);
    const message = `Web version ${built.version}\n\nBuilt by npm run publish:web from ${source}: exactly dist/web plus CNAME (${PAGES_DOMAIN}).\n`;
    const commit = git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-F', '-'], { input: message });
    if (!dryRun) git(['push', 'origin', `${commit}:refs/heads/${PAGES_BRANCH}`]);
    return { commit, files, version: built.version, pushed: !dryRun };
  } finally {
    fs.rmSync(index, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = publishWeb({ dryRun: process.argv.includes('--dry-run') });
  console.log(`${r.pushed ? 'Published' : 'Made (not pushed)'} the web version ${r.version}: ${r.files} files, commit ${r.commit.slice(0, 7)}`
    + (r.pushed ? ` -> https://${PAGES_DOMAIN}/ (GitHub Pages takes a minute or two)` : ''));
}
