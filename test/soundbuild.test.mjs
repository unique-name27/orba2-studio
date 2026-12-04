// The Bass sound builder (src/core/soundbuild.js) and the preset XML reader/writer (src/core/artipreset.js):
// byte-exact golden cases against Artiphon Connect's own files, Connect's pitch detector and octave chain,
// one refusal per rule of the template gate (K1), and synthetic sounds end to end. No hardware: the one
// install runs on the simulated Orba. Tests that need the Connect files on this PC (the OneDrive Artiphon
// folder, read only) are skipped when they are not there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { crc16arc, FileSession } from '../src/core/files.js';
import { MockTransport } from '../src/core/mock.js';
import { planUserPresetInstall, installUserPreset, checkWavCanonical, parseSampleRefs } from '../src/core/install.js';
import { parseXml, writeXml, presetTextToBytes, presetBytesToText } from '../src/core/artipreset.js';
import { BASS_TEMPLATE, BASS_TEMPLATE_CRC, BASS_TEMPLATE_SIZE } from '../src/core/vendor/bass-template.js';
import {
  SAMPLE_RATE, MAX_SECONDS, PAD_FRAMES, MIN_SIGNAL_FRAMES, MIN_COUNT, MAX_COUNT, STEM_MAX, STEM_RE,
  cleanStem, checkStem, newUuid, connectT0, sampleCount, countForF0, f0Range, g6, noteName, connectDescription,
  detectPitch, analyzeSource, buildBassSound, checkPresetAgainstTemplate, wavBytesToFloat, buildPresetText, halve,
} from '../src/core/soundbuild.js';

const f = Math.fround;
const LIB = join(homedir(), 'OneDrive', 'Documents', 'Artiphon', 'Common');
const INC_PRESET = `${LIB}/Presets/Bass/INCEPTION_f8d425ce77c8407d9c805dbd446ec6ef.artipreset`;
const D26_PRESET = `${LIB}/Presets/Bass/2026-04-10-14-56_d289cce471d440d59fffa29c745aafeb.artipreset`;
const INC_F0 = 89.76889038085938, D26_F0 = 49.875858306884766;
const sampleIdsOf = text => [...text.matchAll(/fileName="[^"]*?\d_([0-9a-f]{32})\.wav"/g)].map(m => m[1]);
const refsOf = text => parseSampleRefs(text);
const noInc = !existsSync(INC_PRESET) && 'no Connect INCEPTION files on this PC';
const noD26 = !existsSync(D26_PRESET) && 'no Connect 2026-04-10-14-56 files on this PC';
const NOW = new Date(2026, 10, 29, 12, 34);

// Deterministic ids for the tests: a small seeded generator fed to newUuid.
function seededUuid(seed = 1) {
  let s = seed >>> 0;
  const next = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) & 0xff; };
  return () => newUuid(Uint8Array.from({ length: 16 }, next));
}
const listUuid = ids => { let i = 0; return () => ids[i++]; };
// A decaying sawtooth (naive phase accumulator), 48 kHz.
function saw(hz, seconds, { tau = 0.6, amp = 0.8 } = {}) {
  const n = Math.round(seconds * SAMPLE_RATE), out = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) { out[i] = amp * (2 * ph - 1) * Math.exp(-i / SAMPLE_RATE / tau); ph += hz / SAMPLE_RATE; if (ph >= 1) ph -= 1; }
  return out;
}
function noise(seconds, seed = 12345) {
  let s = seed >>> 0;
  return Float32Array.from({ length: Math.round(seconds * SAMPLE_RATE) }, () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 * 2 - 1; });
}
const wavFrames = b => (b.length - 44) / 2;
const int16s = b => { const v = new DataView(b.buffer, b.byteOffset, b.byteLength), n = wavFrames(b), out = new Int16Array(n); for (let i = 0; i < n; i++) out[i] = v.getInt16(44 + 2 * i, true); return out; };
// Connect's DC blocker coefficient and its exact inverse (undo the second filter on a Connect sample 0).
const hpCoeff = xn => { const x = f(Math.min(0.5, xn)), x2 = f(x * x); return f(f(f(f(f(x2 * x2) - x2) * f(1.74)) + x) * f(5.6)); };
const dequantise = q => (q > 0 ? q : q < 0 ? q - 1 : -0.5);
function undoSecondFilter(int16, f0) {
  const c = hpCoeff(f(f(f(f0) * f(0.35)) / f(SAMPLE_RATE))), out = new Float64Array(int16.length);
  let s = 0;
  for (let i = 0; i < int16.length; i++) { const u = dequantise(int16[i]) / 32768; out[i] = u + s; s += c * u; }
  return out;
}
const readConnectSet = presetPath => {
  const text = readFileSync(presetPath, 'latin1');
  return { text, wavs: refsOf(text).map(r => new Uint8Array(readFileSync(`${LIB}/SamplePools/User/${r.subdirectory}/${r.fileName}`))) };
};

// Parse BASS_TEMPLATE, change the tree, and write it back canonically: the gate's rule 1 then passes and
// the rule under test is the one that fires.
const tree = () => parseXml(BASS_TEMPLATE);
const soundOf = root => root.children.find(c => c.tag === 'SoundPreset');
const setOf = root => soundOf(root).children.find(c => c.tag === 'SampleSet');
const attr = (el, n, v) => { const a = el.attrs.find(x => x[0] === n); if (v === undefined) return a[1]; a[1] = v; };
const variant = fn => { const root = tree(); fn(root); return presetTextToBytes(writeXml(root)); };
const refusedBy = (bytes, rule, re = /refused: /, opts) => {
  assert.throws(() => checkPresetAgainstTemplate(bytes, opts), e => {
    assert.match(e.message, /^refused: /);
    // The log prefix names no app (a gate refusal is never read as "Artiphon Connect is open").
    assert.match(e.message, /^refused: this preset does not match the Bass template: /);
    assert.doesNotMatch(e.message, /Artiphon Connect's Bass template/);
    assert.match(e.message, re);
    assert.equal(e.rule, rule, `rule ${e.rule}: ${e.message}`);
    return true;
  });
};

// ---- the XML reader and writer ---------------------------------------------------------------------------

test('the embedded template is INCEPTION: 9,940 bytes, CRC-16/ARC 47881, and the JUCE writer gives it back byte for byte', () => {
  assert.equal(BASS_TEMPLATE.length, BASS_TEMPLATE_SIZE);
  assert.equal(BASS_TEMPLATE_SIZE, 9940);
  assert.equal(crc16arc(presetTextToBytes(BASS_TEMPLATE)), BASS_TEMPLATE_CRC);
  assert.equal(BASS_TEMPLATE_CRC, 47881);
  assert.equal(writeXml(parseXml(BASS_TEMPLATE)), BASS_TEMPLATE);
});

test('writeXml(parseXml(t)) === t for the Connect-made INCEPTION file on this PC, and the template matches it', { skip: noInc }, () => {
  const t = readFileSync(INC_PRESET, 'latin1');
  assert.equal(writeXml(parseXml(t)), t);
  assert.equal(t, BASS_TEMPLATE);
});

test('writeXml(parseXml(t)) === t for the Connect-made 2026-04-10-14-56 file on this PC', { skip: noD26 }, () => {
  const t = readFileSync(D26_PRESET, 'latin1');
  assert.equal(t.length, 10151);
  assert.equal(writeXml(parseXml(t)), t);
});

test('writeXml: wraps when lineLen > 60 counting only the attribute pieces, indents continuations under the tag, escapes like JUCE', () => {
  const root = { tag: 'A', attrs: [['x', '1'.repeat(55)], ['y', '2'], ['z', '3']], children: [{ tag: 'Bee', attrs: [['v', `&<>"'\n\u00e9`]], children: [] }] };
  // ' x="…55…"' is 60 characters: not > 60, so y stays; then lineLen 66 > 60, so z wraps under 'A' + 1.
  assert.equal(writeXml(root), `<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n<A x="${'1'.repeat(55)}" y="2"\r\n   z="3">\r\n  <Bee v="&amp;&lt;&gt;&quot;'&#10;&#233;"/>\r\n</A>\r\n`);
  const back = parseXml(writeXml(root));
  assert.deepEqual(back, root);
});

test('parseXml refuses what a preset never has: bytes after the root, text, comments, bad nesting, duplicate attributes', () => {
  const ok = '<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n<A b="1">\r\n  <C/>\r\n</A>';
  assert.deepEqual(parseXml(ok), { tag: 'A', attrs: [['b', '1']], children: [{ tag: 'C', attrs: [], children: [] }] });
  assert.deepEqual(parseXml(ok + '\r\n').tag, 'A');                      // one final CRLF is allowed
  for (const [label, text] of [
    ['bytes after the root', ok + '\r\nx'], ['two final CRLFs', ok + '\r\n\r\n'], ['a second root', ok + '<D/>'], ['a final LF', ok + '\n'],
    ['text content', '<A>hello</A>'], ['a comment', '<A><!-- c --></A>'], ['CDATA', '<A><![CDATA[x]]></A>'],
    ['a mismatched close', '<A><C></D></A>'], ['an unclosed element', '<A><C/>'], ['an unclosed tag', '<A b="1"'],
    ['a duplicate attribute', '<A b="1" b="2"/>'], ['no space between attributes', '<A b="1"c="2"/>'], ['an unquoted value', '<A b=1/>'],
    ['a bare &', '<A b="x & y"/>'], ['an unknown entity', '<A b="&nbsp;"/>'], ['< in a value', '<A b="<"/>'], ['a BOM', '\ufeff<A/>'], ['empty', ''],
  ]) assert.throws(() => parseXml(text), /not a preset XML file/, label);
  assert.equal(attr(parseXml('<A b="&#233;&#x41;&amp;&apos;"/>'), 'b'), '\u00e9A&\'');
});

test('presetTextToBytes allows only printable ASCII plus CR and LF; presetBytesToText is latin1 and lossless', () => {
  assert.deepEqual(Array.from(presetTextToBytes('a\r\n~')), [97, 13, 10, 126]);
  for (const bad of ['\u00e9', '\t', '\u007f', '\u0000', 'x\u2013']) assert.throws(() => presetTextToBytes(bad), /refused: .*not plain ASCII/);
  const all = Uint8Array.from({ length: 256 }, (_, i) => i);
  const text = presetBytesToText(all);
  assert.equal(text.length, 256);
  assert.deepEqual(Uint8Array.from(text, c => c.charCodeAt(0)), all);
});

// ---- numbers and names -----------------------------------------------------------------------------------

test('pitch strings for 89.76889038085938: Connect doubles the float32 f0 per octave and prints 6 digits', () => {
  assert.deepEqual(Array.from({ length: 9 }, (_, k) => g6(f(INC_F0) * 2 ** k)), ['89.7689', '179.538', '359.076', '718.151', '1436.3', '2872.6', '5745.21', '11490.4', '22980.8']);
  // Rebuilding from the 6-digit string is wrong: 49.8759 * 2 prints 99.7518 where Connect wrote 99.7517.
  assert.equal(g6(f(D26_F0) * 2), '99.7517');
  assert.equal(g6(f(49.8759) * 2), '99.7518');
  // (Exact decimal ties such as 2872.625 are left out: JS rounds them up, a C runtime may round them to even.)
  assert.deepEqual([1e6, 123456.7, 0.000123456, 2872.6251, 0, 100000, 0.5, 1e-5].map(g6), ['1e+06', '123457', '0.000123456', '2872.63', '0', '100000', '0.5', '1e-05']);
});

test('T0 is Connect\'s rounded note and the sample count follows it: 89.7689->41/9, 49.8759->31/9, 89.87->42/8, 110->45/8, 41.2->28/10, 400->67/6', () => {
  for (const [hz, T0, count] of [[89.7689, 41, 9], [49.8759, 31, 9], [89.87, 42, 8], [110, 45, 8], [41.2, 28, 10], [400, 67, 6], [INC_F0, 41, 9], [D26_F0, 31, 9]]) {
    assert.equal(connectT0(f(hz)), T0, `T0 of ${hz}`);
    assert.equal(sampleCount(T0), count, `count of ${hz}`);
    assert.equal(countForF0(hz), count);
  }
});

test('f0Range: the float32 ends where the count leaves 8..10 (F#0 to F3, about 22.47 to 179.73 Hz)', () => {
  const r = f0Range();
  assert.equal(MIN_COUNT, 8); assert.equal(MAX_COUNT, 10);
  assert.ok(r.min > 22.46 && r.min < 22.48, String(r.min));
  assert.ok(r.max > 179.72 && r.max < 179.74, String(r.max));
  assert.equal(countForF0(r.min), 10);
  assert.equal(countForF0(r.max), 8);
  const step = (v, d) => { const a = new Float32Array([v]), u = new Uint32Array(a.buffer); u[0] += d; return a[0]; };
  assert.equal(countForF0(step(r.min, -1)), 11);
  assert.equal(countForF0(step(r.max, 1)), 7);
  assert.deepEqual([r.minNote, r.maxNote, r.minName, r.maxName], [18, 53, 'F#0', 'F3']);
});

test('noteName, connectDescription (local time, English, zero-padded), newUuid (v4 bits)', () => {
  assert.deepEqual([0, 29, 30, 41, 53, 60, 69, 18].map(noteName), ['C-1', 'F1', 'F#1', 'F2', 'F3', 'C4', 'A4', 'F#0']);
  assert.equal(connectDescription(new Date(2026, 3, 10, 14, 56)), 'User sound created on Fri 10 Apr 2026 14-56');
  assert.equal(connectDescription(new Date(2026, 0, 4, 9, 5)), 'User sound created on Sun 04 Jan 2026 09-05');
  assert.equal(newUuid(new Uint8Array(16)), '00000000000040008000000000000000');
  assert.equal(newUuid(new Uint8Array(16).fill(255)), 'ffffffffffff4fffbfffffffffffffff');
  assert.equal(newUuid(n => new Uint8Array(n).fill(0x11)), '11111111111141119111111111111111');
  const a = newUuid(), b = newUuid();
  for (const u of [a, b]) assert.match(u, /^[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/);
  assert.notEqual(a, b);
  assert.throws(() => newUuid(new Uint8Array(15)), /16 random bytes/);
});

test('cleanStem keeps letters and digits, the first 9; checkStem refuses empty, tmp, too long and other characters', () => {
  assert.equal(STEM_MAX, 9);
  assert.deepEqual(['My Bass 2!', 'Tmp', 'tmp1', 'abcdefghijk', '---', '\u00dcn\u00efcode', '', null, 'INCEPTION'].map(cleanStem),
    ['MyBass2', '', 'tmp1', 'abcdefghi', '', 'ncode', '', '', 'INCEPTION']);
  for (const ok of ['A', 'Bass1', 'INCEPTION', 'tmp1', '123456789']) { assert.equal(checkStem(ok), ok); assert.match(ok, STEM_RE); }
  for (const bad of ['', 'tmp', 'TMP', 'Tmp', 'abcdefghij', 'a-b', 'a b', 'a_b', '\u00e9', null, undefined, 12]) assert.throws(() => checkStem(bad), /refused: /, String(bad));
});

// ---- the preset: golden cases ----------------------------------------------------------------------------

test('buildPresetText with INCEPTION\'s own values reproduces INCEPTION exactly (9,940 B, CRC 47881)', () => {
  const text = buildPresetText({
    name: 'INCEPTION', presetUuid: 'f8d425ce77c8407d9c805dbd446ec6ef', poolUuid: 'ec8e4eff10374af990d30cdc01cbcb46',
    sampleUuids: sampleIdsOf(BASS_TEMPLATE), date: new Date(2026, 3, 10, 14, 56), f0: INC_F0,
  });
  assert.equal(sampleIdsOf(BASS_TEMPLATE).length, 9);
  assert.equal(text, BASS_TEMPLATE);
  const bytes = presetTextToBytes(text);
  assert.equal(bytes.length, 9940);
  assert.equal(crc16arc(bytes), 47881);
});

test('buildPresetText reproduces 2026-04-10-14-56 exactly from the INCEPTION template (pool="User" moves to the next line)', { skip: noD26 }, () => {
  const want = readFileSync(D26_PRESET, 'latin1');
  const text = buildPresetText({
    name: '2026-04-10-14-56', presetUuid: 'd289cce471d440d59fffa29c745aafeb', poolUuid: '6704852b250b44fa93d9816c0765264c',
    sampleUuids: sampleIdsOf(want), date: new Date(2026, 3, 10, 15, 6), f0: D26_F0,
  });
  assert.equal(text.length, 10151);
  assert.equal(text, want);
});

// ---- the template gate (K1) ------------------------------------------------------------------------------

test('checkPresetAgainstTemplate passes INCEPTION (the template) and returns its stem, count, note and f0', () => {
  const r = checkPresetAgainstTemplate(presetTextToBytes(BASS_TEMPLATE));
  assert.deepEqual({ stem: r.stem, count: r.count, T0: r.T0 }, { stem: 'INCEPTION', count: 9, T0: 41 });
  assert.equal(g6(r.f0), '89.7689');
  assert.equal(f(r.f0), r.f0);
  assert.deepEqual(checkPresetAgainstTemplate(Array.from(presetTextToBytes(BASS_TEMPLATE))).stem, 'INCEPTION');
  checkPresetAgainstTemplate(presetTextToBytes(BASS_TEMPLATE), { presetName: 'INCEPTION_f8d425ce77c8407d9c805dbd446ec6ef.artipreset' });
});

test('gate rule 1: canonical JUCE form only (bytes after the root, no final CRLF, other wrapping, LF, quotes, non-ASCII)', () => {
  const T = BASS_TEMPLATE, b = s => Uint8Array.from(s, c => c.charCodeAt(0));
  refusedBy(b(T + 'x'), 1);
  refusedBy(b(T + '<PresetEntry/>\r\n'), 1);
  refusedBy(b(T + '\r\n'), 1);
  refusedBy(b(T.replace('</PresetEntry>\r\n', '</PresetEntry>\r\n\0')), 1);
  refusedBy(b(T.slice(0, -2)), 1, /exact form/);                       // the final CRLF is missing
  refusedBy(b(T.replace('\r\n             tagList', ' tagList')), 1, /exact form/);
  refusedBy(b(T.replace(/\r\n/g, '\n')), 1);
  refusedBy(b(T.replace('mode="Bass"', "mode='Bass'")), 1);
  refusedBy(b(T.replace('<?xml version="1.0" encoding="UTF-8"?>', '<?xml version="1.0"?>')), 1);
  refusedBy(b(T.replace('artist="Artiphon"', 'artist="Artiph\u00e9n"')), 1, /ASCII/);
  refusedBy(b(T.replace('<ModifierChain chainIndex="0">', '<ModifierChain chainIndex="0"><!-- x -->')), 1);
  refusedBy(b(''), 1);
  refusedBy('not bytes', 1);
});

test('gate rule 2: the tree equals the template outside the allowed fields (a changed SynthPatch attribute, an extra element, ...)', () => {
  refusedBy(variant(r => attr(soundOf(r).children.find(c => c.tag === 'SynthPatch'), 'filterCutoff', '99')), 2, /filterCutoff/);
  refusedBy(variant(r => soundOf(r).children.push({ tag: 'Extra', attrs: [], children: [] })), 2, /elements/);
  refusedBy(variant(r => r.children.push({ tag: 'ModifierChain', attrs: [['chainIndex', '1']], children: [] })), 2);
  refusedBy(variant(r => r.children.find(c => c.tag === 'ModifierChain').children.push({ tag: 'Compatibility', attrs: [], children: [] })), 2);
  refusedBy(variant(r => { r.children.find(c => c.tag === 'Visuals').children = []; }), 2, /Visuals/);   // CoverArt removed
  refusedBy(variant(r => attr(r.children.find(c => c.tag === 'Visuals').children[0], 'coverImageRef', 'Other.png')), 2, /coverImageRef/);
  refusedBy(variant(r => attr(r.children.find(c => c.tag === 'TuningEntry'), 'midiOctave', '3')), 2, /midiOctave/);
  for (const [n, v] of [['tagList', '#factory'], ['readOnly', '1'], ['mode', 'Lead'], ['artist', 'Me'], ['factory', '1']]) refusedBy(variant(r => attr(r, n, v)), 2, new RegExp(n));
  refusedBy(variant(r => setOf(r).attrs.push(['loop', '1'])), 2, /attributes/);
  refusedBy(variant(r => { const sp = soundOf(r).children.find(c => c.tag === 'SynthPatch'); sp.children[0].attrs.find(a => a[0] === 'samplePlayback')[1] = '0'; }), 2, /samplePlayback/);
  refusedBy(variant(r => { const s = soundOf(r); s.children.reverse(); }), 2);
  refusedBy(variant(r => { r.tag = 'PresetEntryX'; }), 2);
});

test('gate rule 3: one stem in the three names, letters and digits only, matching the file name when given', () => {
  refusedBy(variant(r => attr(soundOf(r), 'name', 'OTHER')), 3, /differ/);
  refusedBy(variant(r => attr(setOf(r), 'name', 'OTHER')), 3, /differ/);
  const named = stem => presetTextToBytes(buildPresetText({ name: stem, presetUuid: 'a'.repeat(32), poolUuid: 'b'.repeat(32), sampleUuids: Array.from({ length: 9 }, (_, k) => String(k).repeat(32)), date: NOW, f0: INC_F0 }));
  refusedBy(named('a-b'), 3);
  refusedBy(named('My Bass'), 3);
  refusedBy(named('A'.repeat(41)), 3);
  assert.equal(checkPresetAgainstTemplate(named('A'.repeat(40))).stem, 'A'.repeat(40));   // Connect-made names may be longer; the plan checks paths
  refusedBy(presetTextToBytes(BASS_TEMPLATE), 3, /file name/, { presetName: 'INCEPTION_00000000000000000000000000000000.artipreset' });
  refusedBy(presetTextToBytes(BASS_TEMPLATE), 3, /file name/, { presetName: 'OTHER_f8d425ce77c8407d9c805dbd446ec6ef.artipreset' });
});

test('gate rule 3 refuses the Connect-made 2026-04-10-14-56 (its name has dashes)', { skip: noD26 }, () => {
  refusedBy(new Uint8Array(readFileSync(D26_PRESET)), 3);
});

test('gate rule 4: Connect\'s description form only', () => {
  for (const d of ['hello', '', 'User sound created on Fri 10 Apr 2026 14-56 ', 'User sound created on Fri 10 Apr 2026 14:56', 'User sound created on Fri 10 Apr 2026 14-56\nx', 'User sound created on Fry 10 Apr 2026 14-56', 'User sound created on Fri 1 Apr 2026 14-56'])
    refusedBy(variant(r => attr(r, 'description', d)), 4, /description/);
  checkPresetAgainstTemplate(variant(r => attr(r, 'description', 'User sound created on Sun 29 Nov 2026 23-59')));
});

test('gate rule 5: the preset, pool and sample ids are 32 lowercase hex digits, all different', () => {
  refusedBy(variant(r => attr(r, 'uuid', 'F8D425CE77C8407D9C805DBD446EC6EF')), 5, /lowercase hex/);
  refusedBy(variant(r => attr(r, 'uuid', 'f8d425ce77c8407d9c805dbd446ec6e')), 5);
  refusedBy(variant(r => attr(r, 'uuid', 'ec8e4eff10374af990d30cdc01cbcb46')), 5, /same/);               // = the pool id
  refusedBy(variant(r => { const s = setOf(r).children[1]; attr(s, 'fileName', attr(s, 'fileName').replace(/_[0-9a-f]{32}/, '_d348d15b927e45f69ad1c4843818f0b8')); }), 5, /same/);
  refusedBy(variant(r => { for (const s of setOf(r).children) attr(s, 'subdirectory', 'INCEPTION_EC8E4EFF10374AF990D30CDC01CBCB46'); }), 5);
  refusedBy(variant(r => { const s = setOf(r).children[4]; attr(s, 'fileName', 'INCEPTION4_xyz.wav'); }), 5);
});

test('gate rule 6: each SampledSound exactly as Connect writes it (pool Factory, loops, order, names, one folder)', () => {
  const s0 = (fn, k = 0) => variant(r => fn(setOf(r).children[k], r));
  refusedBy(s0(s => attr(s, 'pool', 'Factory')), 6, /Factory/);
  refusedBy(s0(s => attr(s, 'loopEnd', '1000'), 3), 6, /loops/);
  refusedBy(s0(s => attr(s, 'loopStart', '1')), 6, /loops/);
  refusedBy(s0(s => attr(s, 'sampleIndex', '1')), 6, /sampleIndex/);
  refusedBy(s0(s => attr(s, 'name', 'INCEPTIONx')), 6, /named/);
  refusedBy(s0(s => attr(s, 'fileName', attr(s, 'fileName').replace('INCEPTION0_', 'INCEPTION1_'))), 6, /file name/);
  refusedBy(s0(s => attr(s, 'fileName', attr(s, 'fileName').replace('.wav', '.aif'))), 6, /file name/);
  refusedBy(s0(s => attr(s, 'subdirectory', 'INCEPTION_00000000000000000000000000000000'), 5), 6, /more than one folder/);
  refusedBy(s0(s => attr(s, 'subdirectory', 'OTHER_ec8e4eff10374af990d30cdc01cbcb46')), 6, /folder/);
  refusedBy(s0(s => { const [a, b] = [s.attrs[4], s.attrs[5]]; s.attrs[4] = b; s.attrs[5] = a; }), 6, /attributes/);
  refusedBy(s0(s => s.attrs.push(['loopMode', '1'])), 6, /attributes/);
  refusedBy(s0(s => s.children.push({ tag: 'X', attrs: [], children: [] })), 6, /elements inside/);
  refusedBy(variant(r => setOf(r).children.push({ tag: 'Extra', attrs: [], children: [] })), 6, /Extra/);
  refusedBy(variant(r => { setOf(r).children = []; }), 6);
});

test('gate rule 7: one float32 note, its count within 8..10, and the thresholds, velocities and map that go with it', () => {
  const ss = fn => variant(r => fn(setOf(r)));
  refusedBy(ss(s => attr(s, 'velocityThresholds', '[64][][][][][][][][]')), 7, /velocityThresholds/);
  refusedBy(ss(s => attr(s, 'velocityThresholds', '[][][][][][][][]')), 7, /velocityThresholds/);
  refusedBy(ss(s => attr(s, 'sampleMap', '[0][0][2][3][4][5][6][7][8]')), 7, /sampleMap/);
  refusedBy(ss(s => attr(s, 'sampleMap', '[0][1][2][3][4][5][6][7]')), 7, /sampleMap/);
  refusedBy(ss(s => attr(s, 'noteThresholds', '41,53,65,77,89,101,113,126')), 7, /noteThresholds/);
  refusedBy(ss(s => attr(s, 'noteThresholds', '40,52,64,76,88,100,112,124')), 7, /noteThresholds/);
  refusedBy(ss(s => attr(s.children[3], 'pitch', '718.152')), 7, /doubled/);                       // the chain off by one digit
  refusedBy(ss(s => attr(s.children[0], 'pitch', '89.7688')), 7, /doubled/);
  refusedBy(ss(s => attr(s.children[0], 'pitch', '89.76890')), 7, /doubled/);                      // not in g6 form
  refusedBy(ss(s => { for (const c of s.children) attr(c, 'pitch', g6(Number(attr(c, 'pitch')) * 2)); }), 7);
  refusedBy(ss(s => { s.children.pop(); }), 7, /needs 9/);
  const built = f0 => { const n = countForF0(f0); return presetTextToBytes(buildPresetText({ name: 'Snd', presetUuid: 'e'.repeat(32), poolUuid: 'f'.repeat(32), sampleUuids: Array.from({ length: n }, (_, k) => k.toString(16).repeat(32)), date: NOW, f0 })); };
  assert.equal(countForF0(20), 11);
  refusedBy(built(20), 7, /11 samples/);
  assert.equal(countForF0(220), 7);
  refusedBy(built(220), 7, /7 samples/);
  for (const [hz, n] of [[41.2, 10], [55, 9], [110, 8], [179.7, 8], [22.5, 10]]) assert.equal(checkPresetAgainstTemplate(built(hz)).count, n, `${hz} Hz`);
});

test('gate rule 7 just above a semitone boundary: of the f0 values that print the same pitches, the one whose note matches noteThresholds is taken', () => {
  const a = analyzeSource(saw(55, 0.5));
  const step = (v, d) => { const x = new Float32Array([v]), u = new Uint32Array(x.buffer); u[0] += d; return x[0]; };
  const pitchesOf = (v, n) => Array.from({ length: n }, (_, k) => g6(v * 2 ** k)).join(' ');
  const withThresholds = (bytes, t) => { const r = parseXml(presetBytesToText(bytes)); attr(setOf(r), 'noteThresholds', t); return presetTextToBytes(writeXml(r)); };
  const thr = (T0, n) => Array.from({ length: n - 1 }, (_, k) => T0 + 12 * k).join(',');
  for (const [hz, T0, count, seed] of [[25.217615127563477, 20, 10, 31], [84.82159423828125, 41, 9, 32]]) {
    // The builder makes it and its own gate passes it, with the note it was built for.
    const s = buildBassSound(a, { name: 'Edge', f0: hz, now: NOW, uuid: seededUuid(seed) });
    assert.deepEqual([s.T0, s.count], [T0, count], `${hz} Hz`);
    const g = checkPresetAgainstTemplate(s.presetBytes, { presetName: s.presetName });
    assert.deepEqual([g.T0, g.count, connectT0(g.f0)], [T0, count, T0], `${hz} Hz`);
    // The float32 just below prints the same pitches but is the note below, with the same count: a preset
    // made for it (as Connect would) passes too, as that note.
    const below = step(f(hz), -1);
    assert.equal(connectT0(below), T0 - 1);
    assert.equal(sampleCount(T0 - 1), count);
    assert.equal(pitchesOf(below, count), pitchesOf(f(hz), count));
    const ids = Array.from({ length: count }, (_, k) => k.toString(16).repeat(32));
    const low = presetTextToBytes(buildPresetText({ name: 'Edge', presetUuid: 'e'.repeat(32), poolUuid: 'f'.repeat(32), sampleUuids: ids, date: NOW, f0: below }));
    assert.equal(checkPresetAgainstTemplate(low).T0, T0 - 1);
    // Thresholds for neither note are still refused.
    refusedBy(withThresholds(low, thr(T0 + 1, count)), 7, /noteThresholds/);
    refusedBy(withThresholds(s.presetBytes, thr(T0 - 2, count)), 7, /noteThresholds/);
  }
});

// ---- Connect's detector and octave chain on Connect's own files ------------------------------------------

test('detectPitch on INCEPTION0 with the second filter undone gives Connect\'s 89.76889038085938 ("89.7689"); 2026-04-10 gives 49.875858306884766', { skip: noInc || noD26 }, () => {
  for (const [path, f0] of [[INC_PRESET, INC_F0], [D26_PRESET, D26_F0]]) {
    const { wavs } = readConnectSet(path);
    const pre = undoSecondFilter(int16s(wavs[0]), Number(g6(f0)));
    assert.equal(detectPitch(pre), f0);
    assert.equal(detectPitch(Float32Array.from(pre)), f0);
    assert.equal(g6(detectPitch(pre)), g6(f0));
  }
  // Without undoing the filter INCEPTION reads wrong: the detector must run before the second filter.
  const { wavs } = readConnectSet(INC_PRESET);
  assert.equal(g6(detectPitch(Float32Array.from(int16s(wavs[0]), v => v / 32768))), '105.961');
});

test('halve(): the chain from de-quantised INCEPTION0 matches INCEPTION1..8 in length exactly and >= 99.9 % of samples within 1 LSB', { skip: noInc }, () => {
  const { wavs } = readConnectSet(INC_PRESET);
  const xs = wavs.map(int16s);
  assert.deepEqual(xs.map(x => x.length), [329515, 164757, 82378, 41189, 20594, 10297, 5148, 2574, 1287]);
  let cur = Float32Array.from(xs[0], q => dequantise(q) / 32768);
  for (let k = 1; k < 9; k++) {
    cur = halve(cur);
    assert.equal(cur.length, xs[k].length, `octave ${k} length`);
    let near = 0;
    for (let i = 0; i < cur.length; i++) {
      const q = Math.max(-32768, Math.min(32767, Math.trunc(f(f(cur[i] * 32768) + 0.5))));
      if (Math.abs(q - xs[k][i]) <= 1) near++;
    }
    assert.ok(near / cur.length >= 0.999, `octave ${k}: ${(100 * near / cur.length).toFixed(3)} % within 1 LSB`);
  }
  assert.equal(halve(new Float32Array(33)).length, 16);
});

test('buildBassSound from INCEPTION0 (second filter undone) with INCEPTION\'s ids and date rebuilds Connect\'s preset byte for byte and its 9 WAVs within 1 LSB', { skip: noInc }, () => {
  const { wavs, text } = readConnectSet(INC_PRESET);
  const x0 = int16s(wavs[0]);
  const analysis = { samples: Float32Array.from(undoSecondFilter(x0, Number(g6(INC_F0)))), f0: INC_F0, seconds: x0.length / SAMPLE_RATE };
  const ids = ['f8d425ce77c8407d9c805dbd446ec6ef', 'ec8e4eff10374af990d30cdc01cbcb46', ...sampleIdsOf(text)];
  const s = buildBassSound(analysis, { name: 'INCEPTION', now: new Date(2026, 3, 10, 14, 56), uuid: listUuid(ids) });
  assert.equal(s.presetName, 'INCEPTION_f8d425ce77c8407d9c805dbd446ec6ef.artipreset');
  assert.equal(s.poolFolder, 'INCEPTION_ec8e4eff10374af990d30cdc01cbcb46');
  assert.deepEqual(s.presetBytes, new Uint8Array(readFileSync(INC_PRESET)));
  assert.deepEqual(s.sampleNames, refsOf(text).map(r => r.fileName));
  s.sampleNames.forEach((name, k) => {
    const got = s.samples.get(name), want = wavs[k];
    assert.equal(got.length, want.length, `${name} size`);
    assert.deepEqual(got.subarray(0, 44), want.subarray(0, 44));
    const a = int16s(got), b = int16s(want);
    let near = 0;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) <= 1) near++;
    assert.ok(near / a.length >= 0.999, `${name}: ${(100 * near / a.length).toFixed(3)} % within 1 LSB`);
  });
  assert.equal(s.totalBytes, wavs.reduce((n, w) => n + w.length, 0) + 9940);
});

// ---- synthetic sounds end to end -------------------------------------------------------------------------

test('decaying sawtooths at 41.2, 55, 82.4, 110 and 164.8 Hz: pitch within 0.5 %, and a sound that passes the plan, the gate and the WAV checks', () => {
  const expectCount = { 41.2: 10, 55: 9, 82.4: 9, 110: 8, 164.8: 8 };
  for (const hz of [41.2, 55, 82.4, 110, 164.8]) {
    const a = analyzeSource(saw(hz, 2));
    assert.deepEqual(a.problems, [], `${hz} Hz`);
    assert.ok(Math.abs(a.f0 / hz - 1) < 0.005, `${hz} Hz read as ${a.f0}`);
    assert.equal(f(a.f0), a.f0);
    assert.equal(detectPitch(a.samples), a.f0);
    assert.equal(a.rootNote, connectT0(a.f0));
    assert.equal(a.noteName, noteName(a.rootNote));
    assert.equal(a.count, expectCount[hz]);
    assert.equal(a.cappedFrom, null);
    assert.ok(Math.abs(a.seconds - 2) < 0.01, String(a.seconds));
    assert.equal(a.samples.length, Math.max(a.frames, PAD_FRAMES));
    const s = buildBassSound(a, { name: 'Saw', now: NOW, uuid: seededUuid(hz * 10) });
    const plan = planUserPresetInstall({ part: 'bass', presetName: s.presetName, presetBytes: s.presetBytes, samples: s.samples });
    assert.equal(plan.totalBytes, s.totalBytes);
    assert.equal(plan.wavs.length, s.count);
    assert.deepEqual(checkPresetAgainstTemplate(s.presetBytes, { presetName: s.presetName }).count, s.count);
    assert.equal(s.count, expectCount[hz]);
    assert.equal(s.T0, a.rootNote);
    let prev = null;
    s.sampleNames.forEach((name, k) => {
      const w = s.samples.get(name);
      assert.equal(checkWavCanonical(w, name), true);
      const n = wavFrames(w);
      if (k === 0) { assert.ok(n >= PAD_FRAMES); assert.equal(n, a.samples.length); } else assert.equal(n, Math.floor(prev / 2), `${name} frames`);
      prev = n;
      assert.match(name, new RegExp(`^Saw${k}_[0-9a-f]{32}\\.wav$`));
      assert.equal(s.pitches[k], s.f0 * 2 ** k);
    });
  }
});

test('sawtooths at G0, A0, D#1 and G1, which Connect\'s detector reads an octave or a twelfth high, get their own note (the sound repeats at 2 or 3 times that period)', () => {
  for (const [hz, root, m, seconds] of [[24.4997, 19, 3, 2], [27.5, 21, 2, 2], [38.8909, 27, 2, 2], [48.9994, 31, 2, 2], [48.9994, 31, 2, 0.5]]) {
    const label = `${noteName(root)} ${hz} Hz, ${seconds} s`;
    const a = analyzeSource(saw(hz, seconds));
    assert.deepEqual(a.problems, [], label);
    assert.equal(a.rootNote, root, label);
    assert.equal(a.noteName, noteName(root));
    assert.ok(Math.abs(a.f0 / hz - 1) < 0.005, `${label} read as ${a.f0}`);
    assert.equal(f(a.f0), a.f0);
    // The detector's own answer is kept for the log; the note is that divided by 2 or 3.
    assert.equal(a.detected.correctedFrom, detectPitch(a.samples), label);
    assert.equal(a.f0, f(a.detected.correctedFrom / m), label);
    assert.equal(a.detected.hz, a.f0);
    assert.ok(a.detected.periodicity > 0.9, `${label}: periodicity ${a.detected.periodicity}`);
    assert.equal(a.count, sampleCount(root));
    const s = buildBassSound(a, { name: 'Low', now: NOW, uuid: seededUuid(root) });
    assert.equal(s.T0, root);
    assert.equal(checkPresetAgainstTemplate(s.presetBytes, { presetName: s.presetName }).T0, root);
  }
  // A sound that repeats at the detected period keeps the detector's answer, with no correction.
  const ok = analyzeSource(saw(55, 1));
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.f0, detectPitch(ok.samples));
  assert.equal(ok.detected.correctedFrom, undefined);
});

test('buildBassSound: the result shape, totalBytes = WAVs + preset, fresh distinct ids, and the analysis is left unchanged', () => {
  const src = saw(55, 0.5);
  const copy = Float32Array.from(src);
  const a = analyzeSource(src);
  assert.deepEqual(src, copy, 'analyzeSource does not change its input');
  const before = Float32Array.from(a.samples);
  const s = buildBassSound(a, { name: 'Bass1', now: NOW, uuid: seededUuid(7) });
  assert.deepEqual(a.samples, before, 'buildBassSound does not change the analysis');
  assert.equal(s.title, 'Bass1'); assert.equal(s.stem, 'Bass1');
  assert.match(s.presetName, /^Bass1_[0-9a-f]{32}\.artipreset$/);
  assert.match(s.poolFolder, /^Bass1_[0-9a-f]{32}$/);
  assert.ok(s.samples instanceof Map);
  assert.deepEqual([...s.samples.keys()], s.sampleNames);
  assert.equal(s.totalBytes, [...s.samples.values()].reduce((n, b) => n + b.length, 0) + s.presetBytes.length);
  assert.equal(s.createdAt, NOW.toISOString());
  assert.equal(s.seconds, a.seconds);
  assert.equal(s.rootNote, s.T0); assert.equal(s.noteName, noteName(s.T0));
  const ids = [s.presetName.slice(6, 38), s.poolFolder.slice(6), ...s.sampleNames.map(n => n.slice(n.indexOf('_') + 1, -4))];
  assert.equal(new Set(ids).size, s.count + 2);
  const text = presetBytesToText(s.presetBytes);
  assert.ok(text.includes('description="User sound created on Sun 29 Nov 2026 12-34"'));
  assert.ok(text.includes('name="Bass1"'));
  // Shifted by whole semitones: the note follows the given f0.
  const up = buildBassSound(a, { name: 'Bass1', f0: a.f0 * 2 ** (3 / 12), now: NOW, uuid: seededUuid(8) });
  assert.equal(up.T0, a.rootNote + 3);
  // Two builds with the same ids and time are identical; default ids are random and fresh.
  const again = buildBassSound(a, { name: 'Bass1', now: NOW, uuid: seededUuid(7) });
  assert.deepEqual(again.presetBytes, s.presetBytes);
  assert.deepEqual([...again.samples], [...s.samples]);
  const r1 = buildBassSound(a, { name: 'Bass1', now: NOW }), r2 = buildBassSound(a, { name: 'Bass1', now: NOW });
  assert.notEqual(r1.presetName, r2.presetName);
  // Repeated or malformed ids are refused.
  assert.throws(() => buildBassSound(a, { name: 'Bass1', now: NOW, uuid: () => 'a'.repeat(32) }), /refused: .*ids/);
  assert.throws(() => buildBassSound(a, { name: 'Bass1', now: NOW, uuid: () => 'XYZ' }), /refused: .*ids/);
});

test('a 0.2 s sawtooth at 55 Hz gets a pitch and a 16384-frame sample 0 (Connect zero-fills to 16384)', () => {
  const a = analyzeSource(saw(55, 0.2));
  assert.deepEqual(a.problems, []);
  assert.ok(Math.abs(a.f0 / 55 - 1) < 0.005, String(a.f0));
  assert.ok(a.frames < PAD_FRAMES && a.frames >= MIN_SIGNAL_FRAMES);
  assert.equal(a.samples.length, PAD_FRAMES);
  const s = buildBassSound(a, { name: 'Short', now: NOW, uuid: seededUuid(3) });
  assert.equal(wavFrames(s.samples.get(s.sampleNames[0])), 16384);
  assert.equal(wavFrames(s.samples.get(s.sampleNames.at(-1))), 16384 >> (s.count - 1));
});

test('220 Hz and 20 Hz are refused with the range problem; 400 Hz is refused by the builder', () => {
  const r = f0Range();
  for (const [hz, name, count] of [[220, 'A3', 7], [20, 'E0', 11]]) {
    const a = analyzeSource(saw(hz, 2));
    assert.equal(a.problems.length, 1);
    assert.match(a.problems[0], new RegExp(`^This note \\(${name}, \\d+\\.\\d Hz\\) is outside the range this app can make Bass sounds for \\(${r.minName} to ${r.maxName}\\)\\.$`));
    assert.equal(a.problems[0], `This note (${name}, ${a.f0.toFixed(1)} Hz) is outside the range this app can make Bass sounds for (F#0 to F3).`);
    assert.equal(a.count, count);
    assert.throws(() => buildBassSound(a, { name: 'Range', now: NOW, uuid: seededUuid(1) }), /refused: .*samples/);
  }
  const ok = analyzeSource(saw(110, 1));
  assert.throws(() => buildBassSound(ok, { name: 'Hi', f0: 400, now: NOW }), /refused: .*6 samples/);
  assert.throws(() => buildBassSound(ok, { name: 'Hi', f0: 0, now: NOW }), /refused: .*no note/);
  assert.throws(() => buildBassSound(ok, { name: 'Hi', f0: NaN, now: NOW }), /refused: .*no note/);
});

test('silence, 0.05 s, and noise without a pitch give their problems (and nothing to build)', () => {
  for (const [label, x, problem] of [
    ['silence', new Float32Array(48000), 'This file is silent.'],
    ['no samples', new Float32Array(0), 'This file is silent.'],
    ['almost silence', new Float32Array(48000).fill(1 / 65536), 'This file is silent.'],
    ['0.05 s', saw(55, 0.05), 'The sound is too short (at least 0.1 s).'],
    ['a click in silence', Float32Array.from({ length: 48000 }, (_, i) => (i === 20000 ? 0.9 : 0)), 'The sound is too short (at least 0.1 s).'],
    ['2 s of white noise', noise(2), 'No clear note was found in this sound.'],
    ['0.5 s of white noise', noise(0.5, 99), 'No clear note was found in this sound.'],
    ['0.15 s of white noise', noise(0.15, 5), 'No clear note was found in this sound.'],
  ]) {
    const a = analyzeSource(x);
    assert.deepEqual(a.problems, [problem], label);
    assert.equal(a.f0, null, label);
    assert.throws(() => buildBassSound(a, { name: 'Nope', now: NOW }), /refused: /, label);
  }
});

test('bad stems are refused by the builder before anything is made', () => {
  const a = analyzeSource(saw(55, 0.3));
  for (const name of ['', 'tmp', 'TMP', 'abcdefghij', 'a-b', undefined]) assert.throws(() => buildBassSound(a, { name, now: NOW }), /refused: /, String(name));
  assert.throws(() => buildBassSound(null, { name: 'Ok' }), /refused: /);
  assert.throws(() => buildBassSound({ samples: new Float32Array(100), f0: 55 }, { name: 'Ok' }), /refused: /);
  assert.throws(() => buildBassSound(a, { name: 'Ok', now: new Date(NaN) }), /refused: /);
});

test('trim and cap: leading and trailing quiet is cut (5 ms kept before the first loud sample), the cap applies after trimming', () => {
  const body = saw(55, 1.5, { tau: 10 });
  const padded = new Float32Array(48000 + body.length + 24000);
  padded.set(body, 48000);
  const a = analyzeSource(padded);
  assert.deepEqual(a.problems, []);
  // The start is exact; the end keeps the DC blocker's short tail after the sound stops (under 50 ms).
  assert.ok(a.frames >= body.length + 240 - 2 && a.frames <= body.length + 240 + 2400, `frames ${a.frames}`);
  assert.equal(a.samples.length, a.frames);
  let peak = 0;
  for (const v of a.samples) peak = Math.max(peak, Math.abs(v));
  assert.ok(Math.abs(peak - 1) < 1e-6, `peak-normalised to 1 (${peak})`);
  for (let i = 0; i < 240; i++) assert.equal(a.samples[i], 0, 'the 5 ms of silence before the sound are kept');
  assert.notEqual(a.samples[240], 0);
  const c = analyzeSource(padded, { maxSeconds: 1 });
  assert.equal(c.frames, 48000);
  assert.equal(c.seconds, 1);
  assert.ok(Math.abs(c.cappedFrom - a.seconds) < 1e-9, String(c.cappedFrom));
  assert.equal(MAX_SECONDS, 20);
});

test('wavBytesToFloat reads a built WAV back (for listening on the PC) and refuses anything not canonical', () => {
  const a = analyzeSource(saw(82.4, 0.5));
  const s = buildBassSound(a, { name: 'Hear', now: NOW, uuid: seededUuid(11) });
  const w = s.samples.get(s.sampleNames[0]);
  const x = wavBytesToFloat(w);
  assert.equal(x.length, wavFrames(w));
  assert.equal(x[100], int16s(w)[100] / 32768);
  assert.ok(x.every(v => v >= -1 && v < 1));
  const bad = Uint8Array.from(w); bad[22] = 2;
  assert.throws(() => wavBytesToFloat(bad), /refused: .*mono/);
  assert.throws(() => wavBytesToFloat(w.subarray(0, 40)), /refused: /);
});

test('a built sound installs on the simulated Orba: every WAV and the preset are written and read back byte for byte', async () => {
  const a = analyzeSource(saw(55, 0.4));
  const s = buildBassSound(a, { name: 'Mock', now: NOW, uuid: seededUuid(21) });
  const plan = planUserPresetInstall({ part: 'bass', presetName: s.presetName, presetBytes: s.presetBytes, samples: s.samples });
  const t = new MockTransport({ files: { latencyMs: 0 } });
  const r = await installUserPreset(new FileSession(t, { timeoutMs: 200 }), plan);
  assert.equal(r.pass, true);
  for (const w of plan.wavs) assert.deepEqual(t.fs.get(plan.poolDir, w.name).data, w.bytes);
  assert.deepEqual(t.fs.get('/Presets/Bass', s.presetName).data, s.presetBytes);
});

test('performance: a 20 s sound is analysed and built in well under 2 s each', () => {
  const x = saw(55, 20, { tau: 8 });
  let t = performance.now();
  const a = analyzeSource(x);
  const ta = performance.now() - t;
  t = performance.now();
  const s = buildBassSound(a, { name: 'Long', now: NOW, uuid: seededUuid(5) });
  const tb = performance.now() - t;
  assert.deepEqual(a.problems, []);
  assert.equal(a.frames, 20 * SAMPLE_RATE);
  assert.equal(wavFrames(s.samples.get(s.sampleNames[0])), 20 * SAMPLE_RATE);
  assert.ok(ta < 2000, `analyse took ${ta.toFixed(0)} ms`);
  assert.ok(tb < 2000, `build took ${tb.toFixed(0)} ms`);
});
