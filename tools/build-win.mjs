// Makes the Windows download: a folder (and a zip of it) that runs without Node or npm.
// It is Electron's own files from node_modules/electron/dist with the app in resources/app,
// electron.exe renamed to "Orba 2 Studio.exe" (so app.isPackaged is true), plus README.md,
// LICENSE (the app's own; Electron's is LICENSE.electron.txt) and "Back up my Orba.cmd".
// Nothing is downloaded. Output goes to dist/ (git-ignored).
// Run: npm run build:win
import { cpSync, rmSync, mkdirSync, renameSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const electronDist = join(root, 'node_modules', 'electron', 'dist');
if (!existsSync(join(electronDist, 'electron.exe'))) {
  console.error('node_modules/electron/dist/electron.exe is missing: run npm install first (on Windows).');
  process.exit(1);
}

const name = `Orba2Studio-${pkg.version}-windows-x64`;
const distDir = join(root, 'dist');
const out = join(distDir, name);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// Electron itself. Its MIT LICENSE is renamed so it is not taken for this app's licence;
// LICENSES.chromium.html comes along as it is.
cpSync(electronDist, out, { recursive: true });
renameSync(join(out, 'LICENSE'), join(out, 'LICENSE.electron.txt'));
rmSync(join(out, 'resources', 'default_app.asar'), { force: true });
renameSync(join(out, 'electron.exe'), join(out, 'Orba 2 Studio.exe'));

// The app: src/ (with the vendored licenses in src/core/vendor), scripts/ (the Settings screen
// shows scripts/orba-do.ps1 from beside src/), and a package.json without the build-only fields.
// The name stays "orba2-studio", so settings and sounds live in the same %APPDATA% folder as before.
const app = join(out, 'resources', 'app');
cpSync(join(root, 'src'), join(app, 'src'), { recursive: true });
cpSync(join(root, 'scripts'), join(app, 'scripts'), { recursive: true });
const { devDependencies, scripts, directories, ...runPkg } = pkg;
writeFileSync(join(app, 'package.json'), JSON.stringify(runPkg, null, 2) + '\n');

for (const f of ['README.md', 'LICENSE', 'Back up my Orba.cmd']) cpSync(join(root, f), join(out, f));

// Zip it with Windows' own tar (bsdtar can write zip files).
const zip = join(distDir, `${name}.zip`);
rmSync(zip, { force: true });
const tar = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
execFileSync(tar, ['-a', '-c', '-f', zip, '-C', distDir, name], { stdio: 'inherit' });
console.log(`made ${out}`);
console.log(`made ${zip} (${(statSync(zip).size / 1048576).toFixed(1)} MB)`);
