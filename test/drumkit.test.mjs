// The user's own drum kit (src/core/drumkit.js, install.js and files.js drum parts, the transfer's kit runs, the
// My drum kit screens' model and engine, the Sounds page bypass). Connect's own kits are copies in test/fixtures/drumkit/ (read only
// from the user's Artiphon folder once, never at test time). No hardware: the simulated Orba only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DRUM_PRESETS, PAD_NOTES, CONNECT_KIT, USER_PITCH, buildKitText, checkKitAgainstTemplate, buildDrumKit, kitFactoryRefs, padNameFrom, nextKitName,
  padWavFromMono, missingRefs, padOfNote, isUserKitFile, kitRemoveBlock, mockConnectKit, mockWav, sizesOf,
  wavToMono, padSoundFromMono, ORBA_PAD_SOUNDS, drumPadNotes, isAppKitName,
} from '../src/core/drumkit.js';
import { DRUM_TEMPLATE, DRUM_TEMPLATE_SIZE, DRUM_TEMPLATE_CRC } from '../src/core/vendor/drum-template.js';
import { presetBytesToText, presetTextToBytes, parseXml, writeXml } from '../src/core/artipreset.js';
import { planDrumKitInstall, installDrumKit, checkDrumFactoryOnOrba, verifyDrumKitOnOrba, USER_POOLS } from '../src/core/install.js';
import { FileSession, encodeCommand, field, crc16arc, joinPath, removeAllowedByPolicy, drumRemoveAllowedByPolicy, WHITELIST, SET, GET, checkFile } from '../src/core/files.js';
import { MockTransport, MOCK_CONTENT_VERSION } from '../src/core/mock.js';
import { createSoundTransfer } from '../src/renderer/soundtransfer.js';
import { seedMockDrums, installDrumKit as installKitEngine } from '../src/renderer/engines/drumkit.js';
import { screenOf, screenModel, sourcesFor, padSound } from '../src/renderer/drumkitscreen.js';
import { fromBase64 } from '../src/renderer/padsmodel.js';

const FX = new URL('./fixtures/drumkit/', import.meta.url);
const fx = name => new Uint8Array(readFileSync(new URL(name, FX)));
const SUBS13 = 'SUBS13_eb216439a43843e3a5e03bdef055a1ff.artipreset';
const SUBS13_WAV = 'SUBS13_11f2502008a24ea3970fa6f3c1dbf6b2.wav';
const SUBS13_FOLDER = 'UserDrums_03ce7515bdfc43c5a77aed256c9d32f3';
const connectKit = () => ({ title: 'SUBS13', presetName: SUBS13, presetBytes: fx(SUBS13), samples: new Map([[SUBS13_WAV, fx(SUBS13_WAV)]]), expected: CONNECT_KIT.expected });
const v0 = w => new DataView(w.buffer, w.byteOffset, w.byteLength);
const attr = (el, n) => el.attrs.find(a => a[0] === n)?.[1];
const isCmd = (p, cmd, group, param) => p[0] === cmd && p[1] === group && ((p[2] << 8) | p[3]) === param;
const appSets = t => t.requests.filter(p => p[0] === SET && p[1] === 0x03).map(p => (p[2] << 8) | p[3]);
const slotText = bytes => { const k = bytes.indexOf(0); return String.fromCharCode(...bytes.slice(0, k < 0 ? bytes.length : k)); };
const fileOps = t => t.requests.filter(p => p[0] === SET && p[1] === 0x09 && [0x0001, 0x0003, 0x0008].includes((p[2] << 8) | p[3])).map(p => {
  const param = (p[2] << 8) | p[3];
  return param === 0x0008 ? `mkdir ${slotText(p.slice(4, 132))}` : `${param === 1 ? 'write' : 'delete'} ${joinPath(slotText(p.slice(4, 132)), slotText(p.slice(132, 260)))}`;
});
const orba = ({ drums = true } = {}) => { const t = new MockTransport({ files: { latencyMs: 0, removeSeeds: true } }); if (drums) seedMockDrums(t.fs); return t; };

// ---- the template and the golden tests ------------------------------------------------------------------------
test('the template is SUBS13 with its pad put back to the factory snare, as Connect\'s SUBS1 holds it', () => {
  const b = presetTextToBytes(DRUM_TEMPLATE);
  assert.equal(b.length, DRUM_TEMPLATE_SIZE);
  assert.equal(crc16arc(b), DRUM_TEMPLATE_CRC);
  assert.equal(writeXml(parseXml(DRUM_TEMPLATE)), DRUM_TEMPLATE, 'the JUCE writer gives it back');
  const refs = kitFactoryRefs(DRUM_TEMPLATE);
  assert.equal(refs.length, 13, 'every one of the 13 sample drums plays a factory sound');
  assert.ok(refs.every(r => r.dir === '/SamplePools/ArtiphonBasic/FactoryDrums'));
  assert.deepEqual([...new Set(refs.map(r => r.sampleIndex))].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.match(DRUM_TEMPLATE, /audioEngineMajor="1" audioEngineMinor="10" samplePlayback="1"/);
  assert.match(DRUM_TEMPLATE, /numSampleDrums="13"/);
  assert.match(DRUM_TEMPLATE, /tuning="48,50,52,53,55,57,59,60"/);
  assert.deepEqual(PAD_NOTES, [48, 50, 52, 53, 55, 57, 59, 60]);
});

test('golden: a 1-pad kit built from SUBS13\'s own sound on SUBS13\'s pad is SUBS13, byte for byte', () => {
  const ids = ['eb216439a43843e3a5e03bdef055a1ff', '03ce7515bdfc43c5a77aed256c9d32f3', '11f2502008a24ea3970fa6f3c1dbf6b2'];
  let k = 0;
  const kit = buildDrumKit({ name: 'SUBS13', pads: [{ index: 1, name: 'SUBS13', wav: fx(SUBS13_WAV) }], now: new Date(2026, 3, 10, 15, 3), uuid: () => ids[k++] });
  assert.equal(kit.presetName, SUBS13);
  assert.deepEqual(kit.presetBytes, fx(SUBS13), 'every byte of the kit');
  assert.deepEqual([...kit.samples.keys()], [SUBS13_WAV]);
  assert.deepEqual(kit.samples.get(SUBS13_WAV), fx(SUBS13_WAV), 'its sound unchanged');
  assert.equal(kit.pads[0].dir, `${USER_POOLS}/${SUBS13_FOLDER}`);
  assert.equal(kit.pads[0].pad, 2);
  assert.deepEqual(sizesOf([[SUBS13, kit.presetBytes], ...kit.samples]), CONNECT_KIT.expected, 'the sizes and CRCs D2 checks');
});

test('golden: Connect\'s other three user kits (pads 1 and 2, names with a space or dashes) come out of the same template byte for byte', () => {
  for (const f of ['SUBS1_bbbe0609724e4e23a2caba87a8592c0d.artipreset', 'SUBS2_89520d43584c453fb79d644baa69e7b3.artipreset', '2026-04-10-15-02_eeb15ccaf1c14d88a853ee8eddaf7373.artipreset']) {
    const text = presetBytesToText(fx(f));
    const root = parseXml(text);
    const own = root.children.find(c => c.tag === 'SoundPreset').children.find(c => c.tag === 'SampleSet').children.at(-1);
    assert.equal(attr(own, 'pitch'), USER_PITCH);
    const out = buildKitText({ name: attr(root, 'name'), description: attr(root, 'description'), uuid: attr(root, 'uuid'),
      pads: [{ index: Number(attr(own, 'sampleIndex')), name: attr(own, 'name'), fileName: attr(own, 'fileName'), folder: attr(own, 'subdirectory') }] });
    assert.equal(out, text, f);
  }
});

// ---- the kit gate ------------------------------------------------------------------------------------------------
test('the kit gate: SUBS13 passes; a changed byte outside its name, id and pads, or a name the app cannot send, refuses', () => {
  const g = checkKitAgainstTemplate(fx(SUBS13), { presetName: SUBS13 });
  assert.equal(g.title, 'SUBS13');
  assert.deepEqual(g.pads.map(p => [p.pad, p.name, p.folder]), [[2, 'SUBS13', SUBS13_FOLDER]]);
  assert.equal(g.factoryRefs.length, 12, 'SUBS13 plays 12 factory sounds');
  const text = presetBytesToText(fx(SUBS13));
  const refuse = (edit, rule, why) => assert.throws(() => checkKitAgainstTemplate(presetTextToBytes(edit(text))), e => e.rule === rule, why);
  refuse(t => t.replace('level="196"', 'level="197"'), 2, 'another pad\'s level');
  refuse(t => t.replace('orba2_factory_drums_1_kick_6b2ed644a57e4c7cbabdf0fdfb66476a.wav', 'orba2_factory_drums_1_kick_6b2ed644a57e4c7cbabdf0fdfb66476b.wav'), 2, 'a factory sound');
  refuse(t => t.replace('audioEngineMinor="10"', 'audioEngineMinor="12"'), 2, 'the engine');
  // a name or description the JUCE writer itself wrote (so only the gate's own rule can tell)
  const juce = (tag, name, value) => t => { const root = parseXml(t); const walk = el => { if (el.tag === tag) { const a = el.attrs.find(x => x[0] === name); if (a) { a[1] = value; return true; } } return el.children.some(walk); }; assert.ok(walk(root)); return writeXml(root); };
  refuse(juce('PresetEntry', 'name', 'SUBS 13'), 3, 'a name with a space');
  refuse(juce('PresetEntry', 'description', 'My kit'), 4, 'the description');
  refuse(t => t.replace('subdirectory="UserDrums_03ce7515bdfc43c5a77aed256c9d32f3"', 'subdirectory="SUBS13_03ce7515bdfc43c5a77aed256c9d32f3"'), 6, 'the folder form');
  refuse(t => t.replace('\r\n</PresetEntry>', '\n</PresetEntry>'), 1, 'not the JUCE form');
  assert.throws(() => checkKitAgainstTemplate(fx(SUBS13), { presetName: `SUBS13_${'0'.repeat(32)}.artipreset` }), e => e.rule === 3, 'the file name');
  assert.throws(() => checkKitAgainstTemplate(fx('SUBS1_bbbe0609724e4e23a2caba87a8592c0d.artipreset')), e => e.rule === 3, 'SUBS 1 has a space: never sent');
  assert.throws(() => checkKitAgainstTemplate(presetTextToBytes(DRUM_TEMPLATE)), e => e.rule === 6, 'the template alone has no pad of yours');
  const tpl = presetBytesToText(mockConnectKit().presetBytes);
  assert.ok(checkKitAgainstTemplate(presetTextToBytes(tpl)), 'the simulated stand-in has the same shape');
});

test('names and paths: pad names 1-10 letters or digits (the 108-character path), kit names 1-12, every pad once, 1 to 8 pads', () => {
  const wav = mockWav(2400);
  const kit = buildDrumKit({ name: 'MyKit1', pads: [{ index: 0, name: 'ABCDEFGHIJ', wav }, { index: 7, name: 'Clap', wav }] });
  const long = kit.pads.find(p => p.index === 0);
  assert.equal(joinPath(long.dir, long.fileName).length, 108, 'a 10-character name is exactly the limit');
  assert.doesNotThrow(() => checkFile(long.dir, long.fileName));
  assert.equal(kit.pads.length, 2);
  assert.deepEqual(kit.pads.map(p => p.pad), [1, 8]);
  assert.equal(new Set(kit.pads.map(p => p.folder)).size, 2, 'one UserDrums folder per pad');
  const g = checkKitAgainstTemplate(kit.presetBytes, { presetName: kit.presetName });
  assert.equal(g.factoryRefs.length, 11, 'the other 11 slots stay factory');
  const text = presetBytesToText(kit.presetBytes);
  assert.ok(text.indexOf('name="ABCDEFGHIJ"') < text.indexOf('name="Clap"'), 'OWN: your sounds follow each other in pad order');
  const bad = [
    [{ name: 'MyKit1', pads: [{ index: 0, name: 'ABCDEFGHIJK', wav }] }, /1 to 10 letters/],
    [{ name: 'MyKit1', pads: [{ index: 0, name: 'Ki-ck', wav }] }, /1 to 10 letters/],
    [{ name: 'MyKitWithALongName', pads: [{ index: 0, name: 'Kick', wav }] }, /1 to 12 letters/],
    [{ name: 'My Kit', pads: [{ index: 0, name: 'Kick', wav }] }, /1 to 12 letters/],
    [{ name: 'MyKit1', pads: [] }, /at least one pad/],
    [{ name: 'MyKit1', pads: [{ index: 8, name: 'Kick', wav }] }, /not one of the 8 pads/],
    [{ name: 'MyKit1', pads: [{ index: 2, name: 'A', wav }, { index: 2, name: 'B', wav }] }, /two sounds/],
    [{ name: 'MyKit1', pads: [{ index: 0, name: 'Kick', wav: wav.slice(0, 40) }] }, /WAV/],
  ];
  for (const [o, re] of bad) assert.throws(() => buildDrumKit(o), re, JSON.stringify(o.pads?.map(p => p.name)));
  assert.equal(padNameFrom('My kick (2).wav', 1), 'Mykick2');
  assert.equal(padNameFrom('a very long file name here.mp3', 3), 'averylongf');
  assert.equal(padNameFrom('---.wav', 5), 'Pad5');
  assert.equal(nextKitName(['MyKit1', 'mykit2']), 'MyKit3');
  assert.equal(padOfNote(50), 2);
  assert.equal(padOfNote(38), 2, 'the stock kits\' pad 2');
  assert.equal(padOfNote(61), null);
});

test('a pad sound: silence cut, at most 4 s, full scale, a canonical WAV; silent and too short refused', () => {
  const mono = new Float32Array(48000 * 6);
  for (let i = 4800; i < mono.length; i++) mono[i] = 0.25 * Math.sin(i / 7);
  const w = padWavFromMono(mono);
  assert.equal((w.length - 44) / 2, 4 * 48000, 'cut to 4 s (the 2 ms kept before the sound included)');
  const first = (() => { for (let i = 44; i < w.length; i += 2) if (v0(w).getInt16(i, true) !== 0) return (i - 44) / 2; return -1; })();
  assert.ok(first > 0 && first <= 96, `the silence before the sound is cut to at most 2 ms (${first} frames)`);
  const v = new DataView(w.buffer);
  let peak = 0;
  for (let i = 44; i < w.length; i += 2) peak = Math.max(peak, Math.abs(v.getInt16(i, true)));
  assert.ok(peak >= 32700, `full scale (${peak})`);
  assert.throws(() => padWavFromMono(new Float32Array(48000)), /silent/);
  assert.throws(() => padWavFromMono(Float32Array.from({ length: 200 }, () => 0.5)), /too short/);
});

// ---- the install plan --------------------------------------------------------------------------------------------
test('the drum plan: SUBS13 with its sizes and CRCs; a wrong CRC, a missing sound or another pool refuses', () => {
  const p = planDrumKitInstall(connectKit());
  assert.equal(p.part, 'drum');
  assert.equal(p.presetDir, DRUM_PRESETS);
  assert.deepEqual(p.wavs.map(w => [w.dir, w.name]), [[`${USER_POOLS}/${SUBS13_FOLDER}`, SUBS13_WAV]]);
  assert.equal(p.factoryRefs.length, 12);
  assert.equal(p.totalBytes, 18617 + 75656);
  const k = connectKit();
  assert.throws(() => planDrumKitInstall({ ...k, expected: { ...k.expected, [SUBS13_WAV]: { size: 75656, crc: 1 } } }), /CRC/);
  assert.throws(() => planDrumKitInstall({ ...k, samples: new Map() }), /missing on this PC/);
  const other = presetTextToBytes(presetBytesToText(k.presetBytes).replace('pool="ArtiphonBasic"/>', 'pool="Mine"/>'));
  assert.throws(() => planDrumKitInstall({ ...k, presetBytes: other, expected: null }), /only Orba factory drum sounds/);
  const bass = presetTextToBytes(presetBytesToText(k.presetBytes).replace('mode="Drums"', 'mode="Bass"'));
  assert.throws(() => planDrumKitInstall({ ...k, presetBytes: bass, expected: null }), /not "Drums"/);
});

test('D1: every factory sound is listed and in the factory list, or the check refuses naming each missing one; nothing is written', async () => {
  const plan = planDrumKitInstall(connectKit());
  const good = orba();
  const r = await checkDrumFactoryOnOrba(new FileSession(good, { readOnly: true, timeoutMs: 60 }), plan);
  assert.equal(r.factoryChecked, 12);
  assert.deepEqual(r.missing, []);
  // no FactoryDrums folder at all: all 12 named
  const none = orba({ drums: false });
  await assert.rejects(checkDrumFactoryOnOrba(new FileSession(none, { readOnly: true, timeoutMs: 60 }), plan), e => e.missing?.length === 12 && /12 factory drum sounds/.test(e.message));
  // one gone
  const one = orba();
  one.fs.getDir('/SamplePools/ArtiphonBasic/FactoryDrums').children.delete(plan.factoryRefs[3].name.toLowerCase());
  await assert.rejects(checkDrumFactoryOnOrba(new FileSession(one, { readOnly: true, timeoutMs: 60 }), plan), e => e.missing?.length === 1 && e.message.includes(plan.factoryRefs[3].name));
  // listed, but not in the Orba's factory list: not a factory file, refused as well
  const unlisted = orba({ drums: false });
  for (const f of plan.factoryRefs) unlisted.fs.addFile(f.dir, f.name, mockWav(2400));
  await assert.rejects(checkDrumFactoryOnOrba(new FileSession(unlisted, { readOnly: true, timeoutMs: 60 }), plan), e => e.missing?.length === 12);
  for (const t of [good, none, one, unlisted]) assert.deepEqual(fileOps(t), [], 'read only');
});

test('install order: each pad folder and its sound first, the kit last, every file read back; a new kit refuses names already there', async () => {
  const wav = mockWav(2400);
  const kit = buildDrumKit({ name: 'MyKit1', pads: [{ index: 0, name: 'Kick', wav }, { index: 3, name: 'Clap', wav: mockWav(1200) }] });
  const plan = planDrumKitInstall(kit);
  const t = orba();
  const r = await installDrumKit(new FileSession(t, { readOnly: false, timeoutMs: 60 }), plan, { requireNew: true });
  assert.equal(r.pass, true);
  const ops = fileOps(t);
  assert.deepEqual(ops, [`mkdir ${USER_POOLS}`, `mkdir ${plan.wavs[0].dir}`, `write ${plan.wavs[0].dir}/${plan.wavs[0].name}`,
    `mkdir ${plan.wavs[1].dir}`, `write ${plan.wavs[1].dir}/${plan.wavs[1].name}`, `write ${DRUM_PRESETS}/${kit.presetName}`]);
  assert.deepEqual(appSets(t), [], 'nothing loaded or selected');
  const v = await verifyDrumKitOnOrba(new FileSession(t, { readOnly: true, timeoutMs: 60 }), plan);
  assert.equal(v.verified.length, 3);
  const again = new MockTransport({ files: { latencyMs: 0 } });
  again.fs.addFile(plan.wavs[1].dir, 'Other_0123456789abcdef0123456789abcdef.wav', wav);
  await assert.rejects(installDrumKit(new FileSession(again, { readOnly: false, timeoutMs: 60 }), plan, { requireNew: true }), /already on the Orba/);
  assert.deepEqual(fileOps(again).filter(o => o.startsWith('write')), [], 'nothing written');
});

// ---- the load gate (files.js) ------------------------------------------------------------------------------------
test('loadDrumPreset: every kit file listed and read back first, then only 03@0026 and 03@0022 (never 03@0021)', async () => {
  const kit = connectKit(), plan = planDrumKitInstall(kit);
  const put = t => { t.fs.addFile(plan.wavs[0].dir, plan.wavs[0].name, plan.wavs[0].bytes); t.fs.addFile(DRUM_PRESETS, SUBS13, plan.preset.bytes); return t; };
  const files = plan.wavs.map(w => ({ dir: w.dir, name: w.name, bytes: w.bytes })), present = plan.factoryRefs.map(f => ({ dir: f.dir, name: f.name }));
  const t = put(orba());
  const s = new FileSession(t, { readOnly: true, enableLoadSound: true, timeoutMs: 60 });
  const res = await s.loadDrumPreset(SUBS13, plan.preset.bytes, { files, present, allowLoad: true });
  assert.deepEqual([res.assign, res.select, res.files, res.present], [0, 0, 1, 12]);
  assert.deepEqual(appSets(t), [0x0026, 0x0022]);
  assert.equal(t.regs.drumName, 'SUBS13');
  const assign = t.requests.find(p => isCmd(p, SET, 0x03, 0x0026));
  assert.equal(slotText(assign.slice(4, 132)), SUBS13);
  // a pad sound that differs on the Orba: refused, nothing assigned
  const d = put(orba());
  const b = Uint8Array.from(plan.wavs[0].bytes); b[100] ^= 1;
  d.fs.addFile(plan.wavs[0].dir, plan.wavs[0].name, b);
  await assert.rejects(new FileSession(d, { readOnly: true, enableLoadSound: true, timeoutMs: 60 }).loadDrumPreset(SUBS13, plan.preset.bytes, { files, present, allowLoad: true }), /not byte-identical/);
  assert.deepEqual(appSets(d), []);
  // a factory sound missing: refused
  const m = put(orba());
  m.fs.getDir(present[0].dir).children.delete(present[0].name.toLowerCase());
  await assert.rejects(new FileSession(m, { readOnly: true, enableLoadSound: true, timeoutMs: 60 }).loadDrumPreset(SUBS13, plan.preset.bytes, { files, present, allowLoad: true }), /is not on the Orba; nothing loaded/);
  assert.deepEqual(appSets(m), []);
  // the switches and the arguments
  const n = put(orba());
  for (const [o, call] of [
    [{ readOnly: true }, x => x.loadDrumPreset(SUBS13, plan.preset.bytes, { files, present, allowLoad: true })],
    [{ readOnly: true, enableLoadSound: true }, x => x.loadDrumPreset(SUBS13, plan.preset.bytes, { files, present })],
    [{ readOnly: true, enableLoadSound: true }, x => x.loadDrumPreset(SUBS13, plan.preset.bytes, { files: [], present, allowLoad: true })],
    [{ readOnly: true, enableLoadSound: true }, x => x.loadDrumPreset(SUBS13, plan.preset.bytes, { files: [{ ...files[0], dir: '/SamplePools/User/SUBS13_03ce7515bdfc43c5a77aed256c9d32f3' }], present, allowLoad: true })],
    [{ readOnly: true, enableLoadSound: true }, x => x.loadDrumPreset('Orba2Drums.artipreset', plan.preset.bytes, { files, present, allowLoad: true })],
  ]) await assert.rejects(call(new FileSession(n, { ...o, timeoutMs: 60 })), /refused/);
  assert.equal(n.requests.length, 0, 'nothing was sent');
});

test('the encoder: AssignDrumPreset is gated and takes [name:128][00]; a remove-only session refuses it; 03@0021 is never on the list', () => {
  const okAssign = [...field(SUBS13), 0];
  assert.throws(() => encodeCommand(SET, 0x03, 0x0026, okAssign), /AssignDrumPreset is gated/);
  const ctx = { readOnly: true, gates: { loadSound: true } };
  assert.deepEqual(encodeCommand(SET, 0x03, 0x0026, okAssign, ctx).slice(0, 4), [SET, 0x03, 0x00, 0x26]);
  assert.throws(() => encodeCommand(SET, 0x03, 0x0026, [...field(SUBS13), 1], ctx), /slot must be 0/);
  assert.throws(() => encodeCommand(SET, 0x03, 0x0026, okAssign, { ...ctx, removeOnly: true }), /remove-only/);
  assert.throws(() => encodeCommand(SET, 0x03, 0x0021, [0], ctx), /not on the file-transfer whitelist/);
  // the Bass, Lead, Chord and Drum assigns and the commit 03@0022 (own sounds for Lead and Chord: ownparts.js)
  assert.equal(WHITELIST.filter(e => e.gate === 'loadSound').length, 5);
  assert.ok(!WHITELIST.some(e => e.param === 0x0021));
  assert.ok(!WHITELIST.some(e => e.group === 0x03 && (e.param === 0x0023 || e.param === 0x0024)), 'never Connect\'s Chord or Lead select');
});

// ---- the remove rule ---------------------------------------------------------------------------------------------
test('the kit remove rule (K7b): only a user kit in /Presets/Drum or a sound in one UserDrums folder; never the current kit, a factory file or a used kit', () => {
  const H = c => c.repeat(32);
  assert.equal(drumRemoveAllowedByPolicy(DRUM_PRESETS, `MyKit1_${H('a')}.artipreset`), true);
  assert.equal(drumRemoveAllowedByPolicy(`/SamplePools/User/UserDrums_${H('b')}`, `Kick_${H('c')}.wav`), true);
  for (const [dir, name] of [['/SamplePools/ArtiphonBasic/FactoryDrums', `Kick_${H('c')}.wav`], [`/SamplePools/User/UserDrums_${H('b')}`, `Kick_${H('c')}.artipreset`],
    ['/Presets/Bass', `MyKit1_${H('a')}.artipreset`], ['/SamplePools/User', `UserDrums_${H('b')}`], [DRUM_PRESETS, `tmp_${H('a')}.artipreset`], [DRUM_PRESETS, 'Orba2Drums.artipreset'],
    [`/SamplePools/User/UserDrums_${H('B')}`, `Kick_${H('c')}.wav`], [null, 'x']]) assert.equal(drumRemoveAllowedByPolicy(dir, name), false, `${dir} ${name}`);
  assert.equal(removeAllowedByPolicy(DRUM_PRESETS, `MyKit1_${H('a')}.artipreset`), false, 'the Bass remove path is unchanged: no drum file is deleted yet');
  const kit = { title: 'MyKit1', presetName: `MyKit1_${H('a')}.artipreset`, pads: [{ dir: `/SamplePools/User/UserDrums_${H('b')}`, folder: `UserDrums_${H('b')}`, fileName: `Kick_${H('c')}.wav` }] };
  const o = { drumName: 'Orba 2 Drum', isFactory: () => false, allowed: drumRemoveAllowedByPolicy, texts: ['<Song/>'] };
  assert.equal(kitRemoveBlock(kit, o), null);
  assert.equal(kitRemoveBlock(kit, { ...o, drumName: 'MyKit1' }).key, 'drumIsThis');
  assert.equal(kitRemoveBlock(kit, { ...o, drumName: '' }).key, 'drumUnread');
  assert.equal(kitRemoveBlock(kit, { ...o, isFactory: (d, n) => n.endsWith('.wav') }).key, 'factory');
  assert.equal(kitRemoveBlock({ ...kit, presetName: 'Orba2Drums.artipreset' }, o).key, 'notMine');
  assert.equal(kitRemoveBlock(kit, { ...o, texts: [`<PresetRef fileName="${kit.presetName}"/>`] }).key, 'used');
  assert.equal(kitRemoveBlock(kit, { ...o, texts: [`<x subdirectory="UserDrums_${H('b')}"/>`] }).key, 'used');
});

// ---- the transfer's kit runs on the simulated Orba ---------------------------------------------------------------
function harness(t, { realClock = false } = {}) {
  let state = null, clock = 1_000_000;
  const host = { connectCheck: async () => null, saveTranscript: async () => {}, transferState: { get: async () => state, set: async o => { state = o; }, clear: async () => { state = null; } } };
  let active = false;
  const hold = async () => {
    if (active) throw new Error('busy');
    active = true;
    let done = false;
    return { transport: { request: (p, o) => (done ? Promise.reject(new Error('ended')) : t.request(p, o)) }, release: async () => { done = true; active = false; return { mode: 'control', modeReason: '' }; } };
  };
  const tr = createSoundTransfer({ hold, host, sessionOptions: { timeoutMs: 60 }, sleep: async () => {}, now: () => (realClock ? Date.now() : clock) });
  return { tr, get marker() { return state; }, at: () => clock - Math.floor(Math.random() * 1000) };
}

test('the transfer: D1, send and load of SUBS13 on the simulated Orba, each with its own confirmation; a stop latches every later run', async () => {
  const t = orba();
  const x = harness(t);
  await x.tr.init();
  const kit = connectKit();
  const plan = x.tr.planKit(kit);
  await assert.rejects(x.tr.installKit(kit, { consent: { kind: 'load', presetName: SUBS13, at: x.at() }, expectedVersion: MOCK_CONTENT_VERSION }), /confirmation/);
  const d1 = await x.tr.checkKitFactory(kit, { consent: { kind: 'verify', presetName: SUBS13, at: x.at() }, expectedVersion: MOCK_CONTENT_VERSION });
  assert.equal(d1.checked, 12);
  assert.deepEqual(fileOps(t), [], 'D1 writes nothing');
  await x.tr.installKit(kit, { consent: { kind: 'install', presetName: SUBS13, totalBytes: plan.totalBytes, at: x.at() }, resume: true, expectedVersion: MOCK_CONTENT_VERSION });
  assert.deepEqual(fileOps(t).filter(o => o.startsWith('write')), [`write ${USER_POOLS}/${SUBS13_FOLDER}/${SUBS13_WAV}`, `write ${DRUM_PRESETS}/${SUBS13}`]);
  assert.deepEqual(appSets(t), [], 'sending never loads');
  let noted = null;
  const res = await x.tr.loadKit(kit, { consent: { kind: 'load', presetName: SUBS13, at: x.at() }, expectedVersion: MOCK_CONTENT_VERSION, onAssignSent: n => { noted = n; } });
  assert.equal(res.ok, true);
  assert.equal(noted, SUBS13);
  assert.deepEqual(appSets(t), [0x0026, 0x0022]);
  assert.equal(t.regs.drumName, 'SUBS13');
  assert.equal(x.marker, null, 'the marker is cleared');
  // the version must be the one the app knows
  await assert.rejects(x.tr.loadKit(kit, { consent: { kind: 'load', presetName: SUBS13, at: x.at() }, expectedVersion: null }), e => e.kind === 'version');
  // a kit that is not Connect's shape never gets as far as a confirmation
  const bad = { ...kit, presetBytes: presetTextToBytes(presetBytesToText(kit.presetBytes).replace('level="196"', 'level="190"')), expected: null };
  assert.throws(() => x.tr.planKit(bad), /template/);
});

test('the transfer: a kit whose factory sounds are missing is never sent (D1 inside the send, before any write)', async () => {
  const t = orba({ drums: false });
  const x = harness(t);
  await x.tr.init();
  const kit = connectKit(), plan = x.tr.planKit(kit);
  await assert.rejects(x.tr.installKit(kit, { consent: { kind: 'install', presetName: SUBS13, totalBytes: plan.totalBytes, at: x.at() }, resume: true, expectedVersion: MOCK_CONTENT_VERSION }), /not on this Orba/);
  assert.deepEqual(fileOps(t), [], 'nothing created or written');
});

// ---- the screen model (My drum kit: start, pick, kit, busy, done) ----------------------------------------------
const blank = () => ({ phase: 'idle', screen: 'start', picks: Array(8).fill(null), picking: null, rows: [], sel: -1, last: null, error: '' });
const allText = m => [m.title, ...m.lines, m.why || '', m.main?.label || '', ...m.side.map(a => a.label)].join(' | ');
test('My drum kit screens: start, pick, kit, busy and done, one main button each; no SUBS13, no template, no step ladder', () => {
  const d = blank();
  assert.equal(screenOf(d), 'start');
  const st = screenModel(d, { pcPadsKnown: true });
  assert.equal(st.title, 'My drum kit');
  assert.equal(st.lines[0], 'Pick a sound for each of the 8 drum pads, then put the kit on your Orba. Pads you do not change keep the Orba 2 Drum sound.');
  assert.deepEqual([st.main.id, st.main.label, st.main.args], ['drumkit.pad', 'Pick pad 1’s sound', { pad: 1 }]);
  assert.equal(st.body, 'pads');
  assert.ok(st.clickPads, 'a drawn pad opens its pick screen');
  assert.deepEqual(st.side, [], 'Use my PC pads’ sounds only when the Pads screen has 8 sounds');
  assert.match(allText(st), /when all 8 pads on the Pads screen/, 'and the screen says why it is not there');
  assert.match(st.honest, /has loaded on one real Orba 2 \(firmware 1\.1\.17\), not on yours yet/);
  assert.match(screenModel({ ...d, marks: { firstKitLoadAt: '2026-12-11T00:00:00Z' } }, {}).honest, /has loaded on your Orba before/, 'after a first real load the line stays true');
  assert.deepEqual(screenModel(d, { pcPads: true, pcPadsKnown: true }).side.map(a => a.id), ['drumkit.fromPcPads']);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(k => padSound(d, k).name), ['Kick', 'Snare', 'Closed hi-hat', 'Open hi-hat', 'Low tom', 'Yea (voice)', 'Crash', 'Shaker']);
  const picked = { ...d, picks: [null, { id: 'abcdef', source: 'builtin', name: 'Clap', file: 'Built-in: Clap', seconds: 0.3 }, null, null, null, null, null, null] };
  assert.deepEqual([screenModel(picked).main.id, screenModel(picked).main.label], ['drumkit.toKit', 'Change my kit']);
  // pick
  const pick = { ...picked, screen: 'pick', picking: 2, src: 'builtin', rows: [{ kind: 'builtin', id: 'clap', name: 'Clap' }], sel: -1 };
  assert.equal(screenOf(pick), 'pick');
  let m = screenModel(pick, { hasOrbaDrums: true });
  assert.equal(m.title, 'Pad 3 of 8: pick a sound');
  assert.equal(m.lines[0], 'Now: Closed hi-hat.');
  assert.equal(m.main, null);
  assert.equal(m.why, 'Pick a sound in the list first.');
  assert.deepEqual(m.side.map(a => [a.id, a.label]), [['drumkit.back', 'Back'], ['drumkit.keepPad', 'Keep Closed hi-hat']], 'Back is first, in the same place as on the kit screen');
  m = screenModel({ ...pick, sel: 0 }, { hasOrbaDrums: true });
  assert.deepEqual([m.main.id, m.main.label], ['drumkit.use', 'Use this sound']);
  assert.deepEqual(m.side.map(a => a.id), ['drumkit.back', 'drumkit.hear', 'drumkit.keepPad']);
  assert.match(allText(screenModel(pick, { hasOrbaDrums: false })), /Orba drums is not here: the Artiphon sound library is not on this PC/);
  assert.deepEqual(sourcesFor({ hasOrbaDrums: false }).map(x => x.key), ['builtin', 'mine', 'toadd', 'downloads', 'documents', 'music', 'desktop'], 'Orba drums hidden without the library');
  assert.equal(sourcesFor({ hasOrbaDrums: true })[0].label, 'Orba drums');
  assert.equal(screenModel({ ...pick, picks: [null, null, { id: 'abcdeg', source: 'file', name: 'Tin can', file: 'Tin can.wav' }, null, null, null, null, null] }).lines[0], 'Now: Tin can.');
  // kit
  const kit = { ...picked, screen: 'kit' };
  m = screenModel(kit, { blocker: () => null });
  assert.equal(m.title, 'Your kit');
  assert.deepEqual([m.main.id, m.main.label], ['drumkit.putOn', 'Put my kit on my Orba']);
  assert.deepEqual(m.side.map(a => a.id), ['drumkit.back', 'drumkit.clear']);
  assert.equal(screenModel(kit, { blocker: () => 'Charge the Orba to at least 50 % (now 31 %).' }).why, 'Charge the Orba to at least 50 % (now 31 %).', 'a missing requirement in the main button’s place');
  assert.equal(screenModel(kit, { blocker: () => 'x' }).main, null);
  assert.match(screenModel({ ...d, screen: 'kit' }).why, /Change at least one pad first/);
  const asked = [];
  screenModel(kit, { blocker: (k, o) => { asked.push([k, o]); return null; } });
  assert.deepEqual(asked, [['send', { except: ['orba'] }]], 'the listing is done by the app itself, never asked of the user');
  screenModel(kit, { blocker: (k, o) => { asked.push([k, o]); return null; }, kit: { title: 'MyKit1', sentAt: 'x', sameRecipe: true } });
  assert.equal(asked.at(-1)[0], 'load', 'a kit that is on the Orba already only loads');
  assert.match(screenModel(kit, { blocker: () => null, drumName: 'MyKit1', kit: { title: 'MyKit1', sentAt: 'x', sameRecipe: true } }).why, /MyKit1 is your Drum sound now/);
  assert.ok(screenModel(kit, { blocker: () => null, drumName: 'MyKit1', kit: { title: 'MyKit1', sentAt: 'x', sameRecipe: false } }).main, 'another recipe: a new kit');
  // busy and done
  m = screenModel({ ...kit, phase: 'sending', note: 'Sending MyKit1 to your Orba.', progress: 'Sending sound file 1 of 1 (40 %)' });
  assert.equal(m.screen, 'busy');
  assert.deepEqual(m.lines.slice(0, 2), ['Sending MyKit1 to your Orba.', 'Sending sound file 1 of 1 (40 %)']);
  assert.equal(m.main, null);
  const done = { ...kit, last: { title: 'MyKit1', before: 'Orba 2 Drum', beforeFile: 'Orba2Drums_2baa8a91a56d4b97aba80e3167b21e2f.artipreset', decision: null } };
  m = screenModel(done);
  assert.equal(m.screen, 'done');
  assert.equal(m.title, 'Your kit is on your Orba');
  assert.equal(m.lines[0], 'Tap the pads to hear it.', 'the first line does not repeat the title');
  assert.deepEqual([m.main.id, m.main.label], ['drumkit.keep', 'Keep my kit']);
  assert.deepEqual(m.side.map(a => [a.id, a.label]), [['drumkit.putBack', 'Put Orba 2 Drum back']]);
  m = screenModel({ ...done, last: { ...done.last, before: 'Lofi Mine', beforeFile: null } });
  assert.deepEqual(m.side, [], 'Put back only for a stock kit');
  assert.match(allText(m), /Lofi Mine cannot be put back from here, because it is not a stock kit/);
  for (const x of [d, picked, pick, { ...pick, sel: 0 }, kit, done, { ...kit, phase: 'loading' }]) {
    assert.doesNotMatch(allText(screenModel(x, { blocker: () => null, pcPadsKnown: true })), /SUBS13|template|Step \d of/i);
  }
});

// ---- the Sounds page bypass and the panic hook (source checks: what this package changed) ----------------------
test('the Sounds page never loads a user kit: isUserKitFile, and app.js takes user kits out of the allowed sets', () => {
  const stockDrum = new Set(['Orba2Drums_2baa8a91a56d4b97aba80e3167b21e2f.artipreset']);
  const library = [{ part: 'drum', source: 'factory', fileName: 'Hands_0123456789abcdef0123456789abcdef.artipreset' }, { part: 'drum', source: 'user', fileName: SUBS13 }];
  assert.equal(isUserKitFile('Orba2Drums_2baa8a91a56d4b97aba80e3167b21e2f.artipreset', { stockDrum, library }), false);
  assert.equal(isUserKitFile('Hands_0123456789abcdef0123456789abcdef.artipreset', { stockDrum, library }), false, 'a factory kit of this PC');
  assert.equal(isUserKitFile(SUBS13, { stockDrum, library }), true, 'Connect\'s user kit');
  assert.equal(isUserKitFile(`MyKit1_${'a'.repeat(32)}.artipreset`, { stockDrum, library }), true, 'a kit of this app');
  const app = readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const sync = app.slice(app.indexOf('function syncAllowed('), app.indexOf('syncAllowed();'));
  assert.match(sync, /for \(const f of \[\.\.\.allowedByPart\.drum\]\) \{\s*if \(!isUserKitFile\(f, /, 'every drum file of the allowed set is checked');
  assert.match(sync, /allowedByPart\.drum\.delete\(f\)/);
  assert.match(sync, /orbaListed\.delete\(f\)/);
  assert.ok(sync.indexOf('isUserKitFile') > sync.indexOf('confirmedFiles'), 'after the confirmed files are added');
  const panic = app.slice(app.indexOf('const panicNow'), app.indexOf("def({ id: 'panic'"));
  assert.match(panic, /ctx\.engines\.drumkit\?\.stopNotes\?\.\(\)/, 'Stop all sound ends the pad notes');
  const eng = readFileSync(new URL('../src/renderer/engines/drumkit.js', import.meta.url), 'utf8');
  assert.doesNotMatch(eng, /0x0021|selectPreset\('bass'/);
  assert.doesNotMatch(eng, /new FileSession|loadDrumPreset|\.writeFile\s*\(/, 'the engine reaches the Orba only through the transfer and the device');
  assert.match(eng, /device\.sendToPart\('drum', \[0x80, /, 'note-offs for the notes it started');
});

// ---- the engine: My drum kit, run with the transfer on the simulated Orba ----------------------------------------
const FINGER_SNAP = 'orba2_factory_drums_9_snap_0123456789abcdef0123456789abcdef.wav';
const SIX = (() => { const x = new Float32Array(48000 * 6); for (let i = 4800; i < x.length; i++) x[i] = 0.3 * Math.sin(i / 9) * Math.exp(-(i - 4800) / 90000); return x; })();
async function kitRig({ mock = true, host = {}, settings = null, addsound = {}, device = {}, state = {}, pads = null, deps = {}, confirm = null, drumNameAfter = null } = {}) {
  const { createStore } = await import('../src/renderer/store.js');
  const store = createStore({ ui: { view: 'drumkit' }, device: { status: 'ready', mode: 'control', state: { drumName: 'Orba 2 Drum', ...state } } });
  const defs = new Map(), said = [], asked = [], ran = [], played = [];
  // As the real Orba: once a kit's assign went out (noteDrumLoaded), reading the Drum name gives that kit's name.
  // drumNameAfter() (when it gives a string) is what the Orba says instead.
  let named = null;
  const readName = async id => {
    const v = id === 'drumName' ? drumNameAfter?.() : undefined;
    if (typeof v === 'string') return v;
    return id === 'drumName' && named != null ? named : store.get().device?.state?.[id];
  };
  const ctx = {
    store, flags: { mock }, host, settings,
    engines: { addsound: { sideBusy: () => null, orba: () => ({ item: { ok: true }, expectedVersion: MOCK_CONTENT_VERSION }), kitRunStarted() {}, kitRunEnded() {}, ...addsound }, ...(pads ? { pads } : {}) },
    device: { on: () => {}, sendToPart: () => true, noteDrumLoaded: ({ presetName } = {}) => { named = String(presetName).replace(/_[0-9a-f]{32}\.artipreset$/i, ''); }, selectPreset: async () => {}, read: readName, ...device },
    actions: { define: d => defs.set(d.id, d), run: async (id, args) => { ran.push([id, args]); if (defs.has(id)) return defs.get(id).run(args); return true; } },
    ui: { status: (t, k) => said.push([t, k]), confirm: async o => { asked.push(o); return confirm ? confirm(o) : true; } },
  };
  const api = await installKitEngine(ctx, { decode: async b => ({ mono: wavToMono(b) }), makePreview: () => ({ playSequence: items => played.push(items), stop() {} }), ...deps });
  const D = () => store.get().drumKit;
  const run = (id, args = {}) => defs.get(id).run(args);
  // Before each load: the Orba has not named a kit yet, so a name read before the load cannot pass.
  const resetName = () => { named = null; };
  return { ctx, store, defs, said, asked, ran, played, api, D, run, resetName };
}
const factoryHost = () => ({
  pads: {
    listFactory: async () => ({ missing: false, files: [...ORBA_PAD_SOUNDS.map(o => ({ pool: o.pool, sub: o.sub, file: o.file })), { pool: 'ArtiphonBasic', sub: 'FactoryDrums', file: FINGER_SNAP }] }),
    readFactory: async (pool, sub, file) => mockWav(file === FINGER_SNAP ? 7200 : 2400, file === FINGER_SNAP ? 900 : 200),
  },
});

test('My drum kit (no SUBS13): pick an Orba drum for pad 3, one question, then the kit is sent as a user copy and loaded on the simulated Orba', async () => {
  const t = orba();
  const x = harness(t, { realClock: true });
  await x.tr.init();
  // The Drum name is read from the simulated Orba itself after each load (its register, as the real device reads it).
  const r = await kitRig({ host: factoryHost(), addsound: { transfer: x.tr }, device: { read: async id => t.regs[id] } });
  assert.equal(r.D().hasOrbaDrums, true);
  assert.deepEqual(r.D().marks, {}, 'nothing was passed before: no SUBS13 step, no mark');
  // pad 1: its own Orba 2 Drum sound is first in Orba drums; Use keeps it (no copy)
  await r.run('drumkit.pad', { pad: 1 });
  assert.equal(r.api.screen(), 'pick');
  assert.equal(r.D().src, 'orba');
  assert.equal(r.D().rows[r.D().sel].file, ORBA_PAD_SOUNDS[0].file, 'the pad’s own sound is picked first');
  await r.run('drumkit.use');
  assert.equal(r.D().picks[0], null, 'the pad keeps its Orba 2 Drum sound');
  assert.equal(r.D().picking, 1, 'and moves on to pad 2');
  await r.run('drumkit.keepPad');
  assert.equal(r.D().picking, 2, 'Keep moves on too');
  // pad 3: the Finger snap of Artiphon's library on this PC
  const i = r.D().rows.findIndex(x => x.file === FINGER_SNAP);
  assert.equal(r.D().rows[i].name, 'Finger snap');
  r.run('drumkit.select', { index: i });
  await r.run('drumkit.use');
  assert.deepEqual([r.D().picks[2].source, r.D().picks[2].name, r.D().picks[2].file], ['orba', 'Finger snap', FINGER_SNAP]);
  assert.equal(r.D().picking, 3);
  r.run('drumkit.back');
  assert.equal(r.api.screen(), 'start');
  r.run('drumkit.toKit');
  assert.equal(r.api.screen(), 'kit');
  await r.run('drumkit.putOn');
  assert.equal(r.asked.length, 1, 'ONE question');
  assert.equal(r.asked[0].title, 'Put your kit on your Orba?');
  assert.equal(r.asked[0].confirmLabel, 'Put my kit on my Orba');
  assert.match(r.asked[0].body, /may restart, or keep restarting, and no fix for that is known/, 'the restart warning, the first time in this app run');
  assert.match(r.asked[0].body, /no hub/, 'and the four things (SAFETY_LINE)');
  assert.match(r.asked[0].body, /Your Drum sound now is Orba 2 Drum: after, you can put it back\./);
  assert.doesNotMatch(r.asked[0].body, /SUBS13/);
  // what went to the simulated Orba: one new folder and WAV (pool User), the kit last; never a factory file
  const writes = fileOps(t).filter(o => o.startsWith('write'));
  assert.equal(writes.length, 2);
  assert.match(writes[0], /^write \/SamplePools\/User\/UserDrums_[0-9a-f]{32}\/Fingersnap_[0-9a-f]{32}\.wav$/);
  assert.match(writes[1], /^write \/Presets\/Drum\/MyKit1_[0-9a-f]{32}\.artipreset$/);
  assert.ok(!fileOps(t).some(o => /Factory|ArtiphonBasic/.test(o)), 'no factory path is ever written');
  const kit = r.api.kit();
  const g = checkKitAgainstTemplate(kit.presetBytes, { presetName: kit.presetName });
  assert.deepEqual(g.pads.map(p => [p.pad, p.name]), [[3, 'Fingersnap']], 'pad 3 is a user sound (pool User)');
  const tplRefs = new Set(kitFactoryRefs(DRUM_TEMPLATE).map(f => `${f.dir}/${f.name}`));
  assert.equal(g.factoryRefs.length, 12);
  assert.ok(g.factoryRefs.every(f => tplRefs.has(`${f.dir}/${f.name}`)), 'only the template’s own factory sounds: never a new factory reference');
  assert.doesNotMatch(presetBytesToText(kit.presetBytes), new RegExp(FINGER_SNAP), 'the library’s file is copied, not referred to');
  assert.deepEqual([...kit.samples.values()][0], padWavFromMono(wavToMono(mockWav(7200, 900))), 'the copy is the library sound, cut as a pad sound');
  // loaded: 03@0026 and its commit only, then the done screen
  assert.deepEqual(appSets(t), [0x0026, 0x0022]);
  assert.equal(t.regs.drumName, 'MyKit1');
  assert.equal(r.api.screen(), 'done');
  assert.deepEqual(r.D().last.before, 'Orba 2 Drum');
  assert.ok(r.D().marks.kitNames.includes('MyKit1'));
  assert.equal(r.D().marks.d2PassedAt, undefined);
  r.run('drumkit.keep');
  assert.equal(r.api.screen(), 'start');
  // The same kit again after the Drum sound changed: it is on the Orba, so it only loads, and the warning is not asked again.
  r.store.set({ device: { ...r.store.get().device, state: { drumName: 'Orba 2 Drum' } } });
  r.run('drumkit.toKit');
  const before = fileOps(t).length;
  await r.run('drumkit.putOn');
  assert.equal(r.asked[1].title, 'Load MyKit1 as your Drum sound?');
  assert.doesNotMatch(r.asked[1].body, /no fix for that is known/);
  assert.match(r.asked[1].body, /MyKit1 is on your Orba already, so nothing is sent\./);
  assert.equal(fileOps(t).length, before, 'nothing written again');
  assert.equal(r.api.screen(), 'done');
});

test('My drum kit: Hear plays the sound as the pad gets it (silence cut, 4 s at most, mono 48 kHz), not the whole file', async () => {
  const r = await kitRig({ deps: { decode: async () => ({ mono: SIX }) } });
  await r.run('drumkit.pad', { pad: 5 });
  assert.equal(r.D().src, 'builtin', 'no Artiphon library: Built-in first');
  await r.run('drumkit.source', { key: 'downloads' });
  r.run('drumkit.select', { index: 0 });
  await r.run('drumkit.hear');
  assert.equal(r.played.length, 1);
  const [it] = r.played[0];
  const cut = padSoundFromMono(SIX);
  assert.equal(it.buffer.length, 4 * 48000, 'cut to 4 s');
  assert.deepEqual(it.buffer, cut.mono, 'the very samples the pad gets');
  assert.equal(it.dur, 4);
  assert.ok(SIX.subarray(0, 4800).every(v => v === 0), 'the file starts with 0.1 s of silence');
  assert.ok(Math.max(...it.buffer.subarray(0, 2000).map(Math.abs)) > 0.8, 'the silence before it is cut and the sound made full scale');
});

test('My drum kit: the picks are kept on this PC (source, file, name and the cut WAV); the next visit starts from them; each send is a new kit', async () => {
  const files = new Map();
  const host = { data: { read: async (a, n) => files.get(`${a}/${n}`) ?? null, write: async (a, n, t) => { files.set(`${a}/${n}`, t); return true; }, list: async a => [...files.keys()].filter(k => k.startsWith(`${a}/`)).map(k => k.slice(a.length + 1)), remove: async (a, n) => files.delete(`${a}/${n}`) } };
  const setStore = {};
  const settings = { get: () => setStore, save: p => Object.assign(setStore, p) };
  let orbaOk = false, backupOk = false;
  const installs = [], loads = [];
  const transfer = {
    busy: false, stopped: null,
    planKit: k => { checkKitAgainstTemplate(k.presetBytes, { presetName: k.presetName }); return { preset: { name: k.presetName }, wavs: [...k.samples.keys()], totalBytes: k.totalBytes }; },
    installKit: async (kit, o) => { installs.push([kit.title, o.resume, o.consent.kind]); return { ok: true }; },
    loadKit: async (kit, o) => { loads.push([kit.title, o.consent.kind]); return { ok: true }; },
  };
  const addsound = {
    transfer,
    orba: () => ({ item: { ok: orbaOk }, expectedVersion: 'v1' }),
    preflight: () => ({ auto: [{ id: 'backup', ok: backupOk, needsFor: { send: true, load: true }, why: 'There is no complete backup.' }, { id: 'orba', ok: orbaOk, needsFor: { send: true, load: true }, why: 'Press List what is on my Orba… first.' }], whyNot: () => null }),
  };
  const taps = [];
  const device = { on: (ev, fn) => { if (ev === 'midi') taps.push(fn); }, state: { midiMode: 0, activePart: 3 } };
  const a = await kitRig({ mock: false, host, settings, addsound, device });
  // A tap on the Orba's pad 2 (a stock kit's note 38 on channel 10) opens pad 2.
  taps[0](new Uint8Array([0x99, 38, 90]));
  await new Promise(r => setTimeout(r, 0));
  assert.equal(a.D().picking, 1);
  await a.run('drumkit.source', { key: 'builtin' });
  a.run('drumkit.select', { index: a.D().rows.findIndex(x => x.name === 'Clap') });
  await a.run('drumkit.use');
  const rec = JSON.parse(files.get('drumkits/recipe.json'));
  assert.deepEqual(rec.pads.map(p => p && [p.source, p.name, p.file]), [null, ['builtin', 'Clap', 'Built-in: Clap'], null, null, null, null, null, null]);
  const id = rec.pads[1].id;
  assert.ok(files.has(`drumkits/pad-${id}.txt`), 'the cut WAV is kept too');
  // a tap on the kit's own note 52 (pad 3) jumps to pad 3 from the pick screen
  taps[0](new Uint8Array([0x99, 52, 90]));
  await new Promise(r => setTimeout(r, 0));
  assert.equal(a.D().picking, 2);
  // a tap on the same pad (to hear it) keeps the screen as it is: the list and the selection stay
  await a.run('drumkit.source', { key: 'builtin' });
  a.run('drumkit.select', { index: 3 });
  const rowsNow = a.D().rows;
  taps[0](new Uint8Array([0x99, 52, 90]));
  await new Promise(r => setTimeout(r, 0));
  assert.equal(a.D().picking, 2);
  assert.equal(a.D().sel, 3, 'the selection stays');
  assert.equal(a.D().rows, rowsNow, 'the list is not read again');
  // Another visit (the app started again): the picks are there.
  const b = await kitRig({ mock: false, host, settings, addsound, device });
  assert.equal(b.D().picks[1].name, 'Clap');
  assert.equal(screenModel(b.D()).main.label, 'Change my kit');
  b.run('drumkit.toKit');
  // A missing requirement is said in plain words, with what to do.
  assert.match(b.api.blocker('send', { except: ['orba'] }), /^First make a backup of your Orba, once: close this app, then double-click Back up my Orba/);
  backupOk = true;
  assert.equal(b.api.blocker('send', { except: ['orba'] }), null, 'the listing is not asked of the user');
  b.ctx.actions.define({ id: 'addsound.listOrba', run: async args => { b.ran.push(['listed', args]); orbaOk = true; } });
  await b.run('drumkit.putOn');
  assert.match(b.asked[0].body, /^First the app reads what is on your Orba \(about 20 seconds\)\. That only reads\./);
  assert.deepEqual(b.ran.find(x => x[0] === 'listed'), ['listed', { auto: true }], 'the app lists the Orba by itself (read only)');
  assert.deepEqual(installs, [['MyKit1', false, 'install']]);
  assert.deepEqual(loads, [['MyKit1', 'load']]);
  assert.deepEqual(b.api.kit().pads.map(p => [p.pad, p.name]), [[2, 'Clap']]);
  assert.deepEqual([...b.api.kit().samples.values()][0], fromBase64(files.get(`drumkits/pad-${id}.txt`)), 'built from the kept WAV');
  assert.deepEqual(setStore.drumKit.kitNames, ['MyKit1']);
  assert.equal(setStore.drumKit.d2PassedAt, undefined);
  assert.ok(JSON.parse(files.get('drumkits/current.json')).sentAt, 'the kit on this PC knows it was sent');
  b.run('drumkit.keep');
  // A changed pad is a new kit with a new name; nothing is overwritten.
  await b.run('drumkit.pad', { pad: 5 });
  await b.run('drumkit.source', { key: 'builtin' });
  b.run('drumkit.select', { index: b.D().rows.findIndex(x => x.name === 'Cowbell') });
  await b.run('drumkit.use');
  b.run('drumkit.toKit');
  await b.run('drumkit.putOn');
  assert.deepEqual(installs, [['MyKit1', false, 'install'], ['MyKit2', false, 'install']]);
  assert.deepEqual(b.api.kit().pads.map(p => p.pad), [2, 5]);
});

test('My drum kit: Use my PC pads’ sounds fills all 8 pads in one press (a pad that plays its own Orba 2 Drum sound keeps it)', async () => {
  const mono = new Float32Array(9600); for (let i = 0; i < mono.length; i++) mono[i] = Math.sin(i / 5) * Math.exp(-i / 2000);
  const slots = [{ kind: 'factory', pool: 'ArtiphonBasic', sub: 'FactoryDrums', file: ORBA_PAD_SOUNDS[0].file, name: 'Kick' }, ...[1, 2, 3, 4, 5, 6, 7].map(k => ({ kind: 'builtin', id: 'clap', name: `Clap ${k}` }))];
  const pads = { started: Promise.resolve(), subscribe() { return () => {}; }, pads: () => slots.map(slot => ({ status: 'ok', slot })), padSamples: () => mono, currentSet: () => ({ name: 'Party set' }) };
  const r = await kitRig({ pads });
  await new Promise(res => setTimeout(res, 0));
  assert.equal(r.D().pcPads, true);
  assert.deepEqual(screenModel(r.D(), { pcPads: true }).side.map(x => x.label), ['Use my PC pads’ sounds']);
  await r.run('drumkit.fromPcPads');
  assert.equal(r.D().picks[0], null);
  assert.deepEqual(r.D().picks.slice(1).map(p => [p.source, p.name, p.file]), [1, 2, 3, 4, 5, 6, 7].map(k => ['pcpads', `Clap ${k}`, 'PC pads: Party set']));
  assert.equal(r.api.screen(), 'kit');
  assert.equal(r.asked.length, 0, 'no picks before: nothing to ask');
  // With picks there, it asks once (as Clear all pads does); Not now keeps every pick.
  const kept = r.D().picks;
  let answer = false;
  const q = await kitRig({ pads, confirm: () => answer });
  await new Promise(res => setTimeout(res, 0));
  q.store.set({ drumKit: { ...q.D(), picks: kept } });
  await q.run('drumkit.fromPcPads');
  assert.equal(q.asked.length, 1);
  assert.equal(q.asked[0].title, 'Use your PC pads’ sounds?');
  assert.match(q.asked[0].body, /Your picks now go\./);
  assert.equal(q.D().picks, kept, 'Not now: the picks stay');
  answer = true;
  await q.run('drumkit.fromPcPads');
  assert.equal(q.asked.length, 2);
  assert.notEqual(q.D().picks[1].id, kept[1].id, 'Yes: the PC pads’ sounds');
});

test('My drum kit: a kit this app made plays its pads on notes 48-60 (the stock kits 36-70); the Practice and Pads screens follow the Drum sound', () => {
  assert.deepEqual(drumPadNotes('MyKit7'), [...PAD_NOTES]);
  assert.deepEqual(drumPadNotes('mykit12'), [...PAD_NOTES]);
  assert.deepEqual(drumPadNotes('Orba 2 Drum'), [36, 38, 42, 49, 43, 45, 51, 70]);
  assert.deepEqual(drumPadNotes(''), [36, 38, 42, 49, 43, 45, 51, 70], 'not known: the stock notes');
  assert.equal(isAppKitName('Party', ['party']), true, 'a kit name this app sent');
  assert.equal(isAppKitName('MyKitchen'), false);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map(p => padOfNote(PAD_NOTES[p - 1])), [1, 2, 3, 4, 5, 6, 7, 8]);
});

// ---- the engine: Play pad goes only through device.sendToPart, and Stop all sound ends it ------------------
test('the engine: Play pad sends a note-on to the Drum part and its note-off; stopNotes (panic) ends a sounding pad at once; a refused note-off asks for a panic', async () => {
  const sent = [];
  let accept = true, panics = 0;
  const r = await kitRig({ device: { sendToPart: (part, msg) => { sent.push([part, ...msg]); return accept; }, panic: () => { panics++; } } });
  r.run('drumkit.playPad', { pad: 2 });
  assert.deepEqual(sent, [['drum', 0x90, 50, 100]]);
  assert.equal(r.api.isSounding(), true, 'the transfer gate sees the pad note');
  r.api.stopNotes();
  assert.deepEqual(sent, [['drum', 0x90, 50, 100], ['drum', 0x80, 50, 0]], 'the note-off at once');
  assert.equal(r.api.isSounding(), false);
  r.api.stopNotes();
  assert.equal(sent.length, 2, 'nothing left sounding');
  r.run('drumkit.playPad', { pad: 1 });
  accept = false;
  r.api.stopNotes();
  assert.equal(panics, 1, 'all notes off, which a hold keeps for its end');
  assert.throws(() => r.run('drumkit.playPad', { pad: 3 }), /nothing was played/);
  for (const id of ['drumkit.putOn', 'drumkit.keep', 'drumkit.putBack']) assert.equal(r.defs.get(id).external, false, `${id}: only from the app window`);
  for (const id of ['drumkit.check', 'drumkit.sendConnect', 'drumkit.loadConnect', 'drumkit.sendKit', 'drumkit.loadKit', 'drumkit.newKit', 'drumkit.make', 'drumkit.open']) assert.ok(!r.defs.has(id), `${id} is gone`);
});

test('the engine: a kit run tells My sounds its kind and kit; a send that stops part way is finished by the next press (resume), never under a new name', async () => {
  const told = [], installs = [];
  let failNext = true;
  const transfer = {
    stopped: null, busy: false,
    planKit: k => ({ preset: { name: k.presetName }, wavs: [...k.samples.keys()], totalBytes: k.totalBytes }),
    installKit: async (kit, o) => { installs.push([kit.title, o.resume]); if (failNext) { failNext = false; throw new Error('Sending stopped early: the Orba stopped answering.'); } return { ok: true }; },
    loadKit: async () => ({ ok: true }),
  };
  const r = await kitRig({ addsound: { transfer, kitRunStarted: x => told.push(['start', x]), kitRunEnded: () => told.push(['end']) } });
  await r.run('drumkit.pad', { pad: 4 });
  r.run('drumkit.select', { index: r.D().rows.findIndex(x => x.name === 'Clap') });
  await r.run('drumkit.use');
  r.run('drumkit.toKit');
  await r.run('drumkit.putOn');
  assert.match(r.said.at(-1)[0], /Sending stopped early/);
  assert.equal(r.api.screen(), 'kit', 'back on the kit screen, with the reason said');
  assert.equal(r.D().error, 'Sending stopped early: the Orba stopped answering.');
  assert.deepEqual(told, [['start', { kind: 'install', title: 'MyKit1' }], ['end']]);
  await r.run('drumkit.putOn');
  assert.deepEqual(installs, [['MyKit1', false], ['MyKit1', true]], 'the same kit again, finished');
  assert.deepEqual(told.slice(2), [['start', { kind: 'install', title: 'MyKit1' }], ['end'], ['start', { kind: 'load', title: 'MyKit1' }], ['end']]);
  assert.equal(r.api.screen(), 'done');
});

// A real-Orba rig (the gates on) with fakes: the listing, the Connect check and the transfer.
async function gatedRig({ installKit = async () => ({ ok: true }), loadKit = async () => ({ ok: true }), confirm = null, drumNameAfter = null, data = null, device = {} } = {}) {
  const live = { awake: false, orbaOk: false, connectOpen: null, rechecks: 0, seen: [] };
  const host = { keepAwake: async on => { live.awake = !!on; }, ...(data ? { data } : {}) };
  let rig = null;
  const transfer = {
    busy: false, stopped: null,
    planKit: k => ({ preset: { name: k.presetName }, wavs: [...k.samples.keys()], totalBytes: k.totalBytes }),
    installKit: async (kit, o) => { live.seen.push(['install', kit.title, live.awake]); return installKit(kit, o); },
    loadKit: async (kit, o) => { live.seen.push(['load', kit.title, live.awake]); rig?.resetName(); return loadKit(kit, o); },
  };
  const addsound = {
    transfer,
    orba: () => ({ item: { ok: live.orbaOk }, expectedVersion: 'v1' }),
    recheckConnect: async () => { live.rechecks++; },
    preflight: () => ({ auto: [{ id: 'connect', ok: !live.connectOpen, needsFor: { send: true, load: true }, why: live.connectOpen }], whyNot: () => null }),
  };
  const r = await kitRig({ mock: false, host, addsound, confirm, drumNameAfter, device });
  rig = r;
  await r.run('drumkit.pad', { pad: 2 });
  await r.run('drumkit.source', { key: 'builtin' });
  r.run('drumkit.select', { index: r.D().rows.findIndex(x => x.name === 'Clap') });
  await r.run('drumkit.use');
  r.run('drumkit.toKit');
  return { ...r, live, host };
}

test('the engine: the first kit run lists the Orba itself, keeps the PC awake through the send and the load, and says why a listing did not work', async () => {
  const r = await gatedRig();
  assert.ok(r.live.rechecks >= 1, 'the Connect check runs when the screen shows');
  // Connect open: said in the main button's place, with what to do; nothing is asked or sent.
  r.live.connectOpen = 'Artiphon Connect is open. Close it first.';
  assert.equal(r.api.blocker('send', { except: ['orba'] }), 'Artiphon Connect is open. Close it. Within 10 seconds, Put my kit on my Orba comes back here.');
  assert.equal(screenModel(r.D(), { blocker: r.api.blocker }).why, 'Artiphon Connect is open. Close it. Within 10 seconds, Put my kit on my Orba comes back here.');
  const checks = r.live.rechecks;
  await r.run('drumkit.putOn');
  assert.equal(r.live.rechecks, checks + 1, 'checked again just before the question');
  assert.deepEqual([r.asked.length, r.live.seen], [0, []]);
  r.live.connectOpen = 'This app could not check whether Artiphon Connect is open. Close Connect if it is open. The app checks again every 10 seconds.';
  assert.equal(r.api.blocker('send', { except: ['orba'] }), r.live.connectOpen, 'a check that could not run keeps its own words');
  r.live.connectOpen = null;
  // The listing refused (Connect seen only by the listing): its own reason, never "try again in a moment".
  r.store.set({ addSound: { job: { phase: 'idle', error: null } } });
  r.ctx.actions.define({ id: 'addsound.listOrba', run: async () => {
    r.host.keepAwake(true);
    r.store.set({ addSound: { job: { phase: 'idle', error: { text: 'Artiphon Connect is open. Nothing was sent.', next: 'Close it, then try again.' } } } });
    r.host.keepAwake(false);
  } });
  await r.run('drumkit.putOn');
  assert.equal(r.D().error, 'Your Orba could not be listed, so nothing was sent. Artiphon Connect is open. Close it, then try again.');
  assert.deepEqual(r.live.seen, [], 'nothing sent');
  assert.equal(r.live.awake, false);
  // The listing works, and turns keep-awake off at its end (as checkOrba does): the send and the load are awake again.
  r.ctx.actions.define({ id: 'addsound.listOrba', run: async () => { r.host.keepAwake(true); r.live.orbaOk = true; r.host.keepAwake(false); } });
  await r.run('drumkit.putOn');
  assert.deepEqual(r.live.seen, [['install', 'MyKit1', true], ['load', 'MyKit1', true]], 'awake while sending and while loading');
  assert.equal(r.live.awake, false, 'and off after the run');
  assert.equal(r.api.screen(), 'done');
});

test('the engine: a kit whose file on the Orba is not the PC’s (or is gone) is forgotten, so the next press sends a new kit, said in plain words', async () => {
  const H = c => c.repeat(32);
  let failInstall = `/SamplePools/User/UserDrums_${H('a')}/Clap_${H('b')}.wav is on the Orba with different bytes; files are never overwritten (spec D1, F2)`;
  let failLoad = null;
  const r = await gatedRig({
    installKit: async () => { if (failInstall) { const m = failInstall; failInstall = null; throw new Error(m); } return { ok: true }; },
    loadKit: async () => { if (failLoad) { const m = failLoad; failLoad = null; throw new Error(m); } return { ok: true }; },
  });
  r.live.orbaOk = true;
  await r.run('drumkit.putOn');
  assert.equal(r.D().error, 'MyKit1 could not be finished: a file of it on your Orba is not the one this PC has. Nothing was overwritten. Press Put my kit on my Orba again: the app sends your kit as a new kit.');
  assert.doesNotMatch(r.D().error, /SamplePools|spec|_[0-9a-f]{32}/, 'no paths or spec words');
  assert.equal(r.api.kit(), null, 'the kit is forgotten');
  assert.equal(r.D().kit, null);
  await r.run('drumkit.putOn');
  assert.deepEqual(r.live.seen.map(x => x.slice(0, 2)), [['install', 'MyKit1'], ['install', 'MyKit2'], ['load', 'MyKit2']], 'a new kit, a new name: nothing overwritten');
  r.run('drumkit.keep');
  // A sent kit that is gone from the Orba: the load-only press refuses, the kit is forgotten, the next press sends anew.
  r.store.set({ device: { ...r.store.get().device, state: { drumName: 'Orba 2 Drum' } } });
  r.run('drumkit.toKit');
  failLoad = `refused: /Presets/Drum/MyKit2_${H('c')}.artipreset is not on the Orba; nothing loaded`;
  await r.run('drumkit.putOn');
  assert.match(r.asked.at(-1).title, /^Load MyKit2/);
  assert.equal(r.D().error, 'MyKit2 could not be loaded: a file of it is missing on your Orba or is not the one this PC has. Nothing was loaded. Press Put my kit on my Orba again: the app sends your kit as a new kit.');
  assert.equal(r.api.kit(), null);
  await r.run('drumkit.putOn');
  assert.deepEqual(r.live.seen.slice(3).map(x => x.slice(0, 2)), [['load', 'MyKit2'], ['install', 'MyKit3'], ['load', 'MyKit3']]);
  // A factory sound that is missing: a new kit would not help, so the kit is kept and the words say so as before.
  r.run('drumkit.keep');
  r.store.set({ device: { ...r.store.get().device, state: { drumName: 'Orba 2 Drum' } } });
  r.run('drumkit.toKit');
  failLoad = `refused: /SamplePools/ArtiphonBasic/FactoryDrums/orba2_factory_drums_1_kick_${H('d')}.wav is not on the Orba; nothing loaded`;
  await r.run('drumkit.putOn');
  assert.equal(r.api.kit()?.title, 'MyKit3', 'kept');
});

test('the engine: a kit load counts only when the Orba names the kit as its Drum sound; otherwise it is marked failed, kept with the kit, and the next press asks again in full', async () => {
  const files = new Map();
  const data = { read: async (a, n) => files.get(`${a}/${n}`) ?? null, write: async (a, n, t) => { files.set(`${a}/${n}`, t); return true; }, list: async a => [...files.keys()].filter(k => k.startsWith(`${a}/`)).map(k => k.slice(a.length + 1)), remove: async (a, n) => files.delete(`${a}/${n}`) };
  let nameAfter = '1981', answer = true;
  const r = await gatedRig({ drumNameAfter: () => nameAfter, confirm: () => answer, data });
  r.live.orbaOk = true;
  r.store.set({ device: { ...r.store.get().device, state: { drumName: '1981' } } });
  // The Orba still names the kit before: two replies came, but the load did not happen.
  await r.run('drumkit.putOn');
  assert.deepEqual(r.live.seen.map(x => x.slice(0, 2)), [['install', 'MyKit1'], ['load', 'MyKit1']]);
  assert.equal(r.D().error, 'MyKit1 did not become your Drum sound: the Orba still names 1981. Press Put my kit on my Orba to try again: the app asks first.');
  assert.equal(r.api.screen(), 'kit', 'never the done screen');
  assert.equal(r.D().last, null, 'no Keep my kit for a kit that did not load');
  assert.equal(r.D().marks.firstKitLoadAt, undefined, 'a load the Orba does not name is not a first real load');
  assert.equal(r.api.kit().failedWhy, 'mismatch');
  assert.ok(r.api.kit().failedAt);
  assert.equal(r.D().kit.failedWhy, 'mismatch');
  assert.equal(JSON.parse(files.get('drumkits/current.json')).failedWhy, 'mismatch', 'kept with the kit on this PC');
  // The app started again: the kit still knows.
  const again = await kitRig({ mock: false, host: { data } });
  assert.equal(again.api.kit().failedWhy, 'mismatch');
  assert.ok(again.api.kitState().failedAt);
  // The next press: said first, the whole restart warning again (never the short one), and its own button. Not now: nothing loads.
  answer = false;
  await r.run('drumkit.putOn');
  const q = r.asked.at(-1);
  assert.equal(q.title, 'Try MyKit1 again?');
  assert.equal(q.confirmLabel, 'Try MyKit1 again');
  assert.match(q.body, /^Last time MyKit1 did not load as your Drum sound: the Orba named another Drum sound after it\. Loading it again may do the same\./);
  assert.match(q.body, /no fix for that is known/, 'the whole warning again');
  assert.match(q.body, /MyKit1 is on your Orba already, so nothing is sent\./);
  assert.equal(r.live.seen.length, 2, 'Not now: nothing loaded');
  // The kit screen says it too, once the error line is gone.
  const m = screenModel({ ...r.D(), error: '' }, { kit: r.api.kitState() });
  assert.ok(m.lines.includes('MyKit1 did not load as your Drum sound last time. Put my kit on my Orba asks before it tries again.'), m.lines.join(' | '));
  assert.equal(m.main?.id, 'drumkit.putOn', 'the press stays offered: it asks first');
  // Another name: said, with the Sounds screen. No name at all: not known.
  answer = true; nameAfter = 'Electro';
  await r.run('drumkit.putOn');
  assert.match(r.D().error, /^MyKit1 did not become your Drum sound: the Orba names its Drum sound Electro\. Tap the pads to hear what plays\. To change it, pick a Drum sound on the Sounds screen \(F2\)\.$/);
  nameAfter = '';
  await r.run('drumkit.putOn');
  assert.match(r.D().error, /^The Orba did not say its Drum sound after the load, so it is not known whether MyKit1 loaded\./);
  assert.equal(r.api.kit().failedWhy, 'noName');
  assert.match(r.asked.at(-1).body, /^Last time MyKit1 did not load as your Drum sound: the Orba named another Drum sound after it\./, 'each question names the last try');
  // The Orba names the kit: the done screen, the first real load, and the mark cleared on the kit and on this PC.
  nameAfter = null;
  await r.run('drumkit.putOn');
  assert.equal(r.api.screen(), 'done');
  assert.ok(r.D().marks.firstKitLoadAt);
  assert.equal(r.api.kit().failedAt, null);
  assert.equal(JSON.parse(files.get('drumkits/current.json')).failedAt, null);
  assert.equal(r.live.seen.filter(x => x[0] === 'install').length, 1, 'sent once: every later press only loads');
});

test('the engine: a kit load whose assign went out and then got no answer is marked failed (noAnswer); a refusal before the assign marks nothing', async () => {
  // The error as soundtransfer.js loadKit builds it (failWith: kind 'timeout', details = its facts + stopped + transcript).
  const noAnswerError = kit => Object.assign(new Error('the Orba did not answer after the load'), { kind: 'timeout',
    details: { presetName: kit.presetName, title: kit.title, assignSent: true, loadSent: true, mode: 'observe', stopped: 'the Orba did not answer after it', transcript: 'app-kitload-x.json' } });
  let next = 'noAnswer';
  const r = await gatedRig({ loadKit: async kit => {
    const n = next; next = null;
    if (n === 'noAnswer') throw noAnswerError(kit);
    if (n === 'refuse') throw new Error('refused: Artiphon Connect is open. Close it first.');
    return { ok: true };
  } });
  r.live.orbaOk = true;
  await r.run('drumkit.putOn');
  assert.equal(r.D().error, 'The Orba did not answer after the load');
  assert.equal(r.api.kit().failedWhy, 'noAnswer');
  assert.equal(r.D().marks.firstKitLoadAt, undefined);
  // Not known, so never said as "did not load".
  const m = screenModel({ ...r.D(), error: '' }, { kit: r.api.kitState() });
  assert.ok(m.lines.includes('It is not known whether MyKit1 loaded as your Drum sound last time. Put my kit on my Orba asks before it tries again.'), m.lines.join(' | '));
  // An Orba that stopped answering and then names the kit is no proof: the not-known mark stays.
  r.store.set({ device: { ...r.store.get().device, status: 'ready', mode: 'control', state: { drumName: 'MyKit1' } } });
  await new Promise(res => setTimeout(res, 0));
  assert.equal(r.api.kit().failedWhy, 'noAnswer');
  r.store.set({ device: { ...r.store.get().device, state: { drumName: 'Orba 2 Drum' } } });
  await r.run('drumkit.putOn');
  assert.equal(r.asked.at(-1).title, 'Try MyKit1 again?');
  assert.match(r.asked.at(-1).body, /^Last time it is not known whether MyKit1 loaded as your Drum sound: the Orba did not answer after the load\. Loading it again may do the same\./);
  assert.equal(r.api.screen(), 'done', 'named this time');
  assert.equal(r.api.kit().failedAt, null);
  r.run('drumkit.keep');
  // Refused before the assign (nothing went out): no mark, and the next question is the usual one.
  r.store.set({ device: { ...r.store.get().device, state: { drumName: 'Orba 2 Drum' } } });
  next = 'refuse';
  await r.run('drumkit.putOn');
  assert.equal(r.D().error, 'Artiphon Connect is open. Close it first.');
  assert.equal(r.api.kit().failedAt, null);
  await r.run('drumkit.putOn');
  assert.equal(r.asked.at(-1).title, 'Load MyKit1 as your Drum sound?');
});

test('the engine: the Drum name after a load is read from the Orba, tried once more; a read that never answers is not known, never a name kept from before', async () => {
  let fails = 1, reads = 0;
  const device = { state: { drumName: 'MyKit1' }, read: async id => { reads++; if (fails > 0) { fails--; throw new Error('drumName: no reply (timeout)'); } return id === 'drumName' ? 'MyKit1' : undefined; } };
  const r = await gatedRig({ device });
  r.live.orbaOk = true;
  await r.run('drumkit.putOn');
  assert.equal(reads, 2, 'tried once more');
  assert.equal(r.api.screen(), 'done', 'the second read named the kit');
  r.run('drumkit.keep');
  // Both reads get no answer: not known, even though the device's kept state names the kit.
  fails = 2; reads = 0;
  r.store.set({ device: { ...r.store.get().device, state: { drumName: 'Orba 2 Drum' } } });
  await r.run('drumkit.putOn');
  assert.equal(reads, 2);
  assert.match(r.D().error, /^The Orba did not say its Drum sound after the load, so it is not known whether MyKit1 loaded\./);
  assert.equal(r.api.kit().failedWhy, 'noName');
  assert.equal(r.D().last?.decision, 'keep', 'no new done screen');
});

test('the engine: a kit marked mismatch that the Orba later names as its Drum sound (ready, in control) loses its mark and counts as a real load', async () => {
  let nameAfter = 'Orba 2 Drum';
  const r = await gatedRig({ drumNameAfter: () => nameAfter });
  r.live.orbaOk = true;
  await r.run('drumkit.putOn');
  assert.equal(r.api.kit().failedWhy, 'mismatch');
  assert.equal(r.D().marks.firstKitLoadAt, undefined);
  // Not in control: nothing changes yet.
  r.store.set({ device: { ...r.store.get().device, status: 'ready', mode: 'observe', state: { drumName: 'MyKit1' } } });
  await new Promise(res => setTimeout(res, 0));
  assert.equal(r.api.kit().failedWhy, 'mismatch');
  r.store.set({ device: { ...r.store.get().device, status: 'ready', mode: 'control', state: { drumName: 'MyKit1' } } });
  await new Promise(res => setTimeout(res, 0));
  assert.equal(r.api.kit().failedAt, null);
  assert.equal(r.api.kit().failedWhy, null);
  assert.ok(r.D().marks.firstKitLoadAt, 'the Orba named it: a real load');
});
