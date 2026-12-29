// Builds src/core/vendor/orba1-sounds.json: the stock sounds of the first Orba ("Orba 1"), as the register values
// that make each sound. The first Orba has no sound files to select: a sound is applied by writing its values to the
// audio engine (docs/ORBA1.md). The values come from holofermes/orba-console (MIT, src/core/vendor/LICENSE-orba-console.txt):
// orba1-library.json (names), gen1-synth-offsets.json (parameter -> address offset), gen1-patches.json (Bass, Chord,
// Lead) and gen1-drums.json (Drum kits: absolute [address, value] pairs).
//
//   node tools/make_orba1_sounds.mjs <path to an orba-console checkout>
//
// Nothing is invented here: a parameter a patch does not name is written as 0, as orba-console does, and the run
// stops if a listed sound has no values or the drum kits do not all write the same addresses.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const src = process.argv[2];
if (!src) { console.error('usage: node tools/make_orba1_sounds.mjs <orba-console checkout>'); process.exit(2); }
const read = f => JSON.parse(readFileSync(path.join(src, f), 'utf8'));
const lib = read('orba1-library.json'), offsets = read('gen1-synth-offsets.json'), patches = read('gen1-patches.json'), drums = read('gen1-drums.json');
let commit = 'unknown';
try { commit = execFileSync('git', ['-C', src, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* not a checkout */ }

const fail = m => { console.error(m); process.exit(1); };
const byte = (v, what) => { if (!Number.isInteger(v) || v < 0 || v > 255) fail(`${what}: ${v} is not a byte`); return v; };
const NAME_RE = /^[\w .()'&!,+-]{1,62}$/;   // also the name written to the Orba's name register (63 bytes, NUL-padded)

const params = Object.keys(offsets);
const melodicOffsets = params.map(p => { const o = offsets[p]; if (!Number.isInteger(o) || o < 0 || o > 0x7f) fail(`offset of ${p}: ${o}`); return o; });
if (new Set(melodicOffsets).size !== melodicOffsets.length) fail('two parameters share an offset');

const kitAddrs = Object.values(drums).map(k => k.map(([a]) => a));
const drumAddrs = kitAddrs[0];
for (const a of kitAddrs) if (a.length !== drumAddrs.length || a.some((x, i) => x !== drumAddrs[i])) fail('the drum kits do not all write the same addresses');
for (const a of drumAddrs) if (!Number.isInteger(a) || a < 0x1000 || a > 0x1fff) fail(`drum address ${a} is outside 1000-1FFF`);
if (new Set(drumAddrs).size !== drumAddrs.length) fail('a drum address is written twice');

const presets = {};
for (const part of ['drum', 'bass', 'chord', 'lead']) {
  presets[part] = (lib.presets[part] || []).map(p => {
    const key = String(p.filename).replace(/\.orbapreset$/i, '');
    if (!NAME_RE.test(key)) fail(`${part}/${key}: a name the app would refuse`);
    const name = String(p.name || key).replace(/^_+/, '');   // orba-console marks some factory names with a leading "_"
    if (part === 'drum') {
      const kit = drums[key];
      if (!kit) fail(`no drum kit values for ${key}`);
      return { key, name, values: kit.map(([, v]) => byte(v, `drum/${key}`)) };
    }
    const patch = patches[part]?.[key];
    if (!patch) fail(`no patch values for ${part}/${key}`);
    return { key, name, values: params.map(n => byte((patch[n] | 0) & 0xff, `${part}/${key}/${n}`)) };
  });
  if (new Set(presets[part].map(p => p.key)).size !== presets[part].length) fail(`${part}: a name is listed twice`);
}

const out = { source: `holofermes/orba-console@${commit} (MIT)`, melodicOffsets, drumAddrs, presets };
const lines = ['{', `  "source": ${JSON.stringify(out.source)},`, `  "melodicOffsets": ${JSON.stringify(melodicOffsets)},`, `  "drumAddrs": ${JSON.stringify(drumAddrs)},`, '  "presets": {'];
const parts = Object.keys(presets);
parts.forEach((part, i) => {
  lines.push(`    ${JSON.stringify(part)}: [`);
  presets[part].forEach((p, j) => lines.push(`      ${JSON.stringify(p)}${j < presets[part].length - 1 ? ',' : ''}`));
  lines.push(`    ]${i < parts.length - 1 ? ',' : ''}`);
});
lines.push('  }', '}', '');
const dest = new URL('../src/core/vendor/orba1-sounds.json', import.meta.url);
writeFileSync(dest, lines.join('\n'));
console.log(`wrote ${dest.pathname}: ${parts.map(p => `${presets[p].length} ${p}`).join(', ')}`);
