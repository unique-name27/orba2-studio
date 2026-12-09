// The user's own drum kit (src/core/drumkit.js, install.js and files.js drum parts, the transfer's kit runs, the
// kit screen's model, the Sounds page bypass). Connect's own kits are copies in test/fixtures/drumkit/ (read only
// from the user's Artiphon folder once, never at test time). No hardware: the simulated Orba only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DRUM_PRESETS, PAD_NOTES, CONNECT_KIT, USER_PITCH, buildKitText, checkKitAgainstTemplate, buildDrumKit, kitFactoryRefs, padNameFrom, nextKitName,
  padWavFromMono, missingRefs, padOfNote, isUserKitFile, kitRemoveBlock, mockConnectKit, mockWav, sizesOf,
} from '../src/core/drumkit.js';
import { DRUM_TEMPLATE, DRUM_TEMPLATE_SIZE, DRUM_TEMPLATE_CRC } from '../src/core/vendor/drum-template.js';
import { presetBytesToText, presetTextToBytes, parseXml, writeXml } from '../src/core/artipreset.js';
import { planDrumKitInstall, installDrumKit, checkDrumFactoryOnOrba, verifyDrumKitOnOrba, USER_POOLS } from '../src/core/install.js';
import { FileSession, encodeCommand, field, crc16arc, joinPath, removeAllowedByPolicy, drumRemoveAllowedByPolicy, WHITELIST, SET, GET, checkFile } from '../src/core/files.js';
import { MockTransport, MOCK_CONTENT_VERSION } from '../src/core/mock.js';
import { createSoundTransfer } from '../src/renderer/soundtransfer.js';
import { seedMockDrums } from '../src/renderer/engines/drumkit.js';
import { screenOf, screenModel } from '../src/renderer/drumkitscreen.js';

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
  assert.equal(WHITELIST.filter(e => e.gate === 'loadSound').length, 3);
  assert.ok(!WHITELIST.some(e => e.param === 0x0021));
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
function harness(t) {
  let state = null, clock = 1_000_000;
  const host = { connectCheck: async () => null, saveTranscript: async () => {}, transferState: { get: async () => state, set: async o => { state = o; }, clear: async () => { state = null; } } };
  let active = false;
  const hold = async () => {
    if (active) throw new Error('busy');
    active = true;
    let done = false;
    return { transport: { request: (p, o) => (done ? Promise.reject(new Error('ended')) : t.request(p, o)) }, release: async () => { done = true; active = false; return { mode: 'control', modeReason: '' }; } };
  };
  const tr = createSoundTransfer({ hold, host, sessionOptions: { timeoutMs: 60 }, sleep: async () => {}, now: () => clock });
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

// ---- the screen model -----------------------------------------------------------------------------------------
test('the kit screen: one step per screen in ladder order; the kit maker only after D2 passed; hidden presses say why', () => {
  const base = { phase: 'idle', marks: {}, last: null, pads: {}, picking: null, kit: null, missing: [] };
  assert.equal(screenOf(base), 'check');
  assert.equal(screenOf({ ...base, marks: { d1At: 'x' } }), 'send');
  assert.equal(screenOf({ ...base, marks: { d1At: 'x', d2SentAt: 'x' } }), 'load');
  assert.equal(screenOf({ ...base, marks: { d1At: 'x', d2SentAt: 'x' }, last: { kind: 'connect', title: 'SUBS13', pad: 2, decision: null } }), 'decide');
  assert.equal(screenOf({ ...base, marks: { d1At: 'x', d2SentAt: 'x', d2LoadedAt: 'x' } }), 'load', 'loaded, but not kept: not passed');
  const passed = { ...base, marks: { d1At: 'x', d2SentAt: 'x', d2PassedAt: 'x' } };
  assert.equal(screenOf(passed), 'pads');
  assert.equal(screenOf({ ...passed, picking: 2 }), 'pick');
  assert.equal(screenOf({ ...passed, kit: { title: 'MyKit1', pads: [{ index: 0, pad: 1, name: 'Kick' }] } }), 'kit');
  assert.equal(screenOf({ ...passed, phase: 'sending' }), 'busy');
  const m1 = screenModel(base, { blocker: () => 'Plug in your Orba 2 and turn it on.' });
  assert.equal(m1.main, null);
  assert.equal(m1.why, 'Plug in your Orba 2 and turn it on.');
  assert.equal(screenModel(base).main.id, 'drumkit.check');
  const dec = screenModel({ ...base, last: { kind: 'connect', title: 'SUBS13', pad: 2, before: 'Orba 2 Drum', beforeFile: 'Orba2Drums_2baa8a91a56d4b97aba80e3167b21e2f.artipreset', decision: null, played: false } });
  assert.equal(dec.main.label, 'Play pad 2');
  assert.deepEqual(dec.side.map(a => a.id), ['drumkit.putBack'], 'Keep only after pad 2 was played');
  const dec2 = screenModel({ ...base, last: { kind: 'connect', title: 'SUBS13', pad: 2, before: 'Orba 2 Drum', beforeFile: 'x', decision: null, played: true } });
  assert.deepEqual(dec2.side.map(a => a.id), ['drumkit.keep', 'drumkit.putBack']);
  const pads = screenModel(passed);
  assert.equal(pads.main, null);
  assert.match(pads.why, /at least one pad/);
  assert.equal(screenModel({ ...passed, pads: { 0: { name: 'Kick' } } }).main.id, 'drumkit.make');
  const pick = screenModel({ ...passed, picking: 2 });
  assert.equal(pick.main, null);
  assert.equal(screenModel({ ...passed, picking: 2, chosen: 'tok' }).main.label, 'Use this sound');
  const kit = screenModel({ ...passed, kit: { title: 'MyKit1', pads: [{ index: 0, pad: 1, name: 'Kick' }], sentAt: null } });
  assert.equal(kit.main.id, 'drumkit.sendKit');
  assert.equal(screenModel({ ...passed, kit: { title: 'MyKit1', pads: [{ index: 0, pad: 1, name: 'Kick' }], sentAt: 'x' } }).main.id, 'drumkit.loadKit');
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

// ---- the engine: Play pad goes only through device.sendToPart, and Stop all sound ends it ------------------
test('the engine: Play pad sends a note-on to the Drum part and its note-off; stopNotes (panic) ends a sounding pad at once', async () => {
  const { createStore } = await import('../src/renderer/store.js');
  const { default: engine } = await import('../src/renderer/engines/drumkit.js');
  const sent = [], defs = new Map(), said = [];
  let accept = true;
  const store = createStore({ ui: { view: 'now' }, device: { status: 'ready', mode: 'control', state: { drumName: 'Orba 2 Drum' } } });
  const ctx = {
    store, flags: { mock: true }, host: {}, engines: {},
    device: { sendToPart: (part, msg) => { sent.push([part, ...msg]); return accept; } },
    actions: { define: d => defs.set(d.id, d), run: () => {} },
    ui: { status: (t, k) => said.push([t, k]), confirm: async () => false },
  };
  const api = await engine.install(ctx);
  defs.get('drumkit.playPad').run({ pad: 2 });
  assert.deepEqual(sent, [['drum', 0x90, 50, 100]]);
  api.stopNotes();
  assert.deepEqual(sent, [['drum', 0x90, 50, 100], ['drum', 0x80, 50, 0]], 'the note-off at once');
  api.stopNotes();
  assert.equal(sent.length, 2, 'nothing left sounding');
  accept = false;
  assert.throws(() => defs.get('drumkit.playPad').run({ pad: 3 }), /nothing was played/);
  for (const d of defs.values()) assert.ok(!/^drumkit\.(check|sendConnect|loadConnect|putBack|sendKit|loadKit|keep)$/.test(d.id) || d.external === false, `${d.id}: only from the app window`);
  assert.ok(!defs.has('drumkit.open'), 'the screen opens with view.drumkit (key D)');
});

test('the engine (review fix): Keep only after Play pad; Load my kit needs D2; a sounding pad is seen by the transfer gate; a refused note-off asks for a panic', async () => {
  const { createStore } = await import('../src/renderer/store.js');
  const { default: engine } = await import('../src/renderer/engines/drumkit.js');
  const defs = new Map(), said = [];
  let accept = true, panics = 0;
  const store = createStore({ ui: { view: 'now' }, device: { status: 'ready', mode: 'control', state: { drumName: 'Orba 2 Drum' } } });
  const ctx = {
    store, flags: { mock: true }, host: {}, engines: {},
    device: { sendToPart: () => accept, panic: () => { panics++; } },
    actions: { define: d => defs.set(d.id, d), run: () => {} },
    ui: { status: (t, k) => said.push([t, k]), confirm: async () => false },
  };
  const api = await engine.install(ctx);
  assert.equal(defs.get('drumkit.keep').external, false, 'Keep sets the D2 mark: the app window only');
  store.set({ drumKit: { ...store.get().drumKit, last: { kind: 'connect', title: 'SUBS13', presetName: 'x', before: 'Orba 2 Drum', beforeFile: null, pad: 2, decision: null, played: false } } });
  assert.throws(() => defs.get('drumkit.keep').run(), /Play pad 2 first/);
  assert.equal(store.get().drumKit.marks.d2PassedAt, undefined, 'no D2 mark without a played pad');
  defs.get('drumkit.playPad').run({ pad: 2 });
  assert.equal(api.isSounding(), true, 'the transfer gate sees the pad note');
  defs.get('drumkit.keep').run();
  assert.ok(store.get().drumKit.marks.d2PassedAt, 'played, then kept: D2 passed');
  api.stopNotes();
  assert.equal(api.isSounding(), false);
  // A note-off that cannot go out (a transfer holds the Orba): all notes off, which the hold keeps for its end.
  defs.get('drumkit.playPad').run({ pad: 1 });
  accept = false;
  api.stopNotes();
  assert.equal(panics, 1);
  accept = true;
  // Load my kit: refused before D2 passed, even with a kit marked as sent.
  const fresh = new Map();
  const ctx2 = { ...ctx, store: createStore({ ui: { view: 'now' }, device: { status: 'ready', mode: 'control', state: {} } }), actions: { define: d => fresh.set(d.id, d), run: () => {} } };
  await engine.install(ctx2);
  said.length = 0;
  await fresh.get('drumkit.loadKit').run();
  assert.match(said.at(-1)?.[0] || '', /must play on your Orba/);
});

test('the engine: each kit run tells My sounds its kind and kit, and syncs the stop at its end; a second kit skips a name already sent', async () => {
  const { createStore } = await import('../src/renderer/store.js');
  const { default: engine } = await import('../src/renderer/engines/drumkit.js');
  const defs = new Map(), said = [], told = [], installs = [], asked = [];
  let stop = null, failNext = false;
  const transfer = {
    get stopped() { return stop; }, get busy() { return false; },
    checkKitFactory: async () => { stop = 'Checking SUBS13 stopped early: the Orba stopped answering.'; throw new Error(stop); },
    planKit: k => ({ preset: { name: k.presetName }, wavs: [...k.samples.keys()], totalBytes: 1000 }),
    installKit: async (kit, o) => { installs.push([kit.title, o.resume]); if (failNext) { failNext = false; throw new Error('Sending stopped early: the Orba stopped answering.'); } return { ok: true }; },
  };
  const addsound = { transfer, sideBusy: () => null, kitRunStarted: r => told.push(['start', r]), kitRunEnded: () => told.push(['end', stop]) };
  const store = createStore({ ui: { view: 'drumkit' }, device: { status: 'ready', mode: 'control', state: { drumName: 'Orba 2 Drum' } } });
  const ctx = {
    store, flags: { mock: true }, host: {}, engines: { addsound },
    device: { sendToPart: () => true },
    actions: { define: d => defs.set(d.id, d), run: () => {} },
    ui: { status: (t, k) => said.push([t, k]), confirm: async o => { asked.push(o.body); return true; } },
  };
  const api = await engine.install(ctx);
  await defs.get('drumkit.check').run();
  assert.deepEqual(told, [['start', { kind: 'verify', title: 'SUBS13' }], ['end', stop]], 'a stopped check is synced to My sounds at once');
  stop = null; told.length = 0;
  // D2 passed (Play pad, then Keep), then a 1-pad kit is made and sent.
  store.set({ drumKit: { ...store.get().drumKit, last: { kind: 'connect', title: 'SUBS13', presetName: 'x', before: 'Orba 2 Drum', beforeFile: null, pad: 2, decision: null, played: false } } });
  defs.get('drumkit.playPad').run({ pad: 2 });
  defs.get('drumkit.keep').run();
  api.stopNotes();
  const mono = new Float32Array(48000);
  for (let i = 100; i < mono.length; i++) mono[i] = 0.25 * Math.sin(i / 7);
  const wav = padWavFromMono(mono);
  const pads = { 3: { name: 'Clap', file: 'Clap.wav', seconds: 1, wav } };
  store.set({ drumKit: { ...store.get().drumKit, pads } });
  await defs.get('drumkit.make').run();
  assert.equal(store.get().drumKit.kit.title, 'MyKit1');
  await defs.get('drumkit.sendKit').run();
  assert.deepEqual(told, [['start', { kind: 'install', title: 'MyKit1' }], ['end', null]]);
  assert.deepEqual(store.get().drumKit.marks.kitNames, ['MyKit1']);
  // The Orba was not listed again: the next kit is still MyKit2.
  defs.get('drumkit.newKit').run();
  store.set({ drumKit: { ...store.get().drumKit, pads } });
  await defs.get('drumkit.make').run();
  assert.equal(store.get().drumKit.kit.title, 'MyKit2');
  // A send that stops part way: Send again finishes the same kit (resume), and its question says so.
  failNext = true;
  await defs.get('drumkit.sendKit').run();
  assert.equal(store.get().drumKit.kit.sentAt, null, 'not sent');
  await defs.get('drumkit.sendKit').run();
  assert.deepEqual(installs, [['MyKit1', false], ['MyKit2', false], ['MyKit2', true]]);
  assert.match(asked.at(-1), /^Part of MyKit2 may be on your Orba from the send that stopped\. The app checks those files and writes the rest/);
  assert.match(asked.at(-2), /^The app writes 2 new files/);
  assert.ok(store.get().drumKit.kit.sentAt, 'sent');
});

test('the engine: Start a new kit forgets the kit saved on this PC (drumkits/current.json), as Keep does', async () => {
  const { createStore } = await import('../src/renderer/store.js');
  const { default: engine } = await import('../src/renderer/engines/drumkit.js');
  const defs = new Map(), writes = [];
  const store = createStore({ ui: { view: 'drumkit' }, device: { status: 'ready', mode: 'control', state: {} } });
  const ctx = {
    store, flags: {}, engines: {},
    host: { data: { read: async () => null, write: async (...a) => { writes.push(a); return true; } } },
    device: { on: () => {}, sendToPart: () => true },
    actions: { define: d => defs.set(d.id, d), run: () => {} },
    ui: { status: () => {}, confirm: async () => false },
  };
  await engine.install(ctx);
  defs.get('drumkit.newKit').run();
  assert.deepEqual(writes, [['drumkits', 'current.json', '']]);
});
