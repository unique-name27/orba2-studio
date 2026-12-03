// Unit tests for the Standard MIDI File writer/reader (src/core/smf.js) and the capture engine
// that feeds it (src/renderer/engines/capture.js, run here with a fake clock, device and host).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeSmf, readSmf, notesOf, vlq, readVlq, keySignature, msToTicks, ticksToMs } from '../src/core/smf.js';
import { createCapture, collect, parseJournal, render } from '../src/renderer/engines/capture.js';

const hex = a => Array.from(a, b => b.toString(16).padStart(2, '0')).join(' ');
const ascii = s => Array.from(s, c => c.charCodeAt(0));

// ---- SMF writer ---------------------------------------------------------------------------------

test('header: MThd, length 6, format 1, conductor + one track per part, 480 PPQ', () => {
  const f = writeSmf({ tracks: [{ name: 'Lead', events: [] }, { name: 'Drum', events: [] }] });
  assert.equal(hex(f.subarray(0, 14)), '4d 54 68 64 00 00 00 06 00 01 00 03 01 e0');
  assert.equal(hex(writeSmf({ ppq: 96 }).subarray(8, 14)), '00 01 00 01 00 60');
  const r = readSmf(f);
  assert.equal(r.format, 1);
  assert.equal(r.ntrks, 3);
  assert.equal(r.ppq, 480);
  assert.throws(() => writeSmf({ ppq: 0 }), RangeError);
});

test('VLQ edge cases: 0, 127, 128, 16383, 16384 and the 4-byte limit', () => {
  const cases = [
    [0, [0x00]], [127, [0x7f]], [128, [0x81, 0x00]], [16383, [0xff, 0x7f]], [16384, [0x81, 0x80, 0x00]],
    [0x1fffff, [0xff, 0xff, 0x7f]], [0x200000, [0x81, 0x80, 0x80, 0x00]], [0x0fffffff, [0xff, 0xff, 0xff, 0x7f]],
  ];
  for (const [v, bytes] of cases) {
    assert.deepEqual(vlq(v), bytes, `vlq(${v})`);
    assert.deepEqual(readVlq(bytes), { value: v, length: bytes.length });
    assert.deepEqual(readVlq([0x55, ...bytes, 0x7f], 1), { value: v, length: bytes.length });
  }
  for (const bad of [-1, 0x10000000, 1.5, NaN]) assert.throws(() => vlq(bad), RangeError);
  assert.throws(() => readVlq([0x81]), RangeError);                       // runs past the end
  assert.throws(() => readVlq([0xff, 0xff, 0xff, 0xff, 0x7f]), RangeError); // longer than 4 bytes
});

test('delta times 0 / 127 / 128 / 16383 / 16384 are written as VLQs and read back', () => {
  const gaps = [0, 127, 128, 16383, 16384];
  let tick = 0;
  const events = gaps.map((g, i) => ({ tick: (tick += g), bytes: [0xb0, 1, i] }));
  const f = writeSmf({ tracks: [{ events }] });
  const r = readSmf(f);
  assert.deepEqual(r.tracks[1].events.filter(e => e.kind === 'midi').map(e => e.tick), events.map(e => e.tick));
  // Raw track bytes: [delta][b0 01 i] for each event, then 00 ff 2f 00.
  const trk = Array.from(f.subarray(f.length - r.tracks[1].length));
  assert.equal(hex(trk), ['00 b0 01 00', '7f b0 01 01', '81 00 b0 01 02', 'ff 7f b0 01 03', '81 80 00 b0 01 04', '00 ff 2f 00'].join(' '));
});

test('chunk lengths: every chunk length matches its data and the chunks fill the file', () => {
  const f = writeSmf({
    name: 'Chunks', keySig: { sf: 2, mi: 0 },
    tracks: [
      { name: 'Lead', events: [{ tick: 0, bytes: [0x90, 60, 100] }, { tick: 240, bytes: [0x80, 60, 0] }] },
      { name: 'Bass', events: [] },
      { name: 'Drum', events: [{ tick: 10, bytes: [0x99, 36, 120] }, { tick: 20, bytes: [0x89, 36, 0] }] },
    ],
  });
  let p = 0;
  const ids = [];
  while (p < f.length) {
    const id = String.fromCharCode(...f.subarray(p, p + 4));
    const len = ((f[p + 4] << 24) >>> 0) + (f[p + 5] << 16) + (f[p + 6] << 8) + f[p + 7];
    ids.push(id);
    if (id === 'MTrk') assert.equal(hex(f.subarray(p + 8 + len - 3, p + 8 + len)), 'ff 2f 00', 'track ends with End of Track');
    if (id === 'MThd') assert.equal(len, 6);
    p += 8 + len;
  }
  assert.equal(p, f.length, 'chunks fill the file exactly');
  assert.deepEqual(ids, ['MThd', 'MTrk', 'MTrk', 'MTrk', 'MTrk']);
});

test('meta events: track names, tempo, key signature, time signature, end of track', () => {
  const f = writeSmf({ tempoBpm: 120, keySig: { sf: -3, mi: 1 }, name: 'Song', tracks: [{ name: 'Lead', events: [{ tick: 0, bytes: [0x90, 60, 100] }, { tick: 480, bytes: [0x80, 60, 0] }] }] });
  const all = hex(f);
  assert.ok(all.includes('00 ff 51 03 07 a1 20'), 'tempo 120 BPM = 500000 µs per quarter');
  assert.ok(all.includes('00 ff 59 02 fd 01'), 'key signature 3 flats, minor');
  assert.ok(all.includes('00 ff 58 04 04 02 18 08'), 'time signature 4/4');
  assert.ok(all.includes(`00 ff 03 04 ${hex(ascii('Lead'))}`), 'track name Lead');
  assert.ok(all.includes(`00 ff 03 04 ${hex(ascii('Song'))}`), 'conductor track name');
  const r = readSmf(f);
  assert.equal(r.tempoBpm, 120);
  assert.deepEqual(r.keySig, { sf: -3, mi: 1 });
  assert.deepEqual(r.timeSig, { num: 4, den: 4 });
  assert.deepEqual(r.tracks.map(t => t.name), ['Song', 'Lead']);
  for (const t of r.tracks) {
    const last = t.events.at(-1);
    assert.equal(last.kind, 'meta');
    assert.equal(last.type, 0x2f);
  }
  assert.equal(r.tracks[1].endTick, 480);
  assert.ok(hex(writeSmf({ tempoBpm: 90 })).includes('ff 51 03 0a 2c 2b'), '90 BPM = 666667 µs');
  assert.equal(readSmf(writeSmf({ keySig: null })).keySig, null);
  assert.throws(() => writeSmf({ keySig: { sf: 8, mi: 0 } }), RangeError);
  assert.throws(() => writeSmf({ tempoBpm: 0 }), RangeError);
});

test('events are sorted by tick, equal ticks keep their order, no running status', () => {
  const f = writeSmf({ tracks: [{ events: [
    { tick: 960, bytes: [0x80, 64, 0] },
    { tick: 0, bytes: [0x90, 60, 100] },
    { tick: 480, bytes: [0x90, 64, 90] },
    { tick: 480, bytes: [0x80, 60, 0] },
    { tick: 480, bytes: [0xb0, 1, 5] },
  ] }] });
  const r = readSmf(f);
  const ev = r.tracks[1].events.filter(e => e.kind === 'midi');
  assert.deepEqual(ev.map(e => e.tick), [0, 480, 480, 480, 960]);
  assert.deepEqual(ev.slice(1, 4).map(e => e.bytes), [[0x90, 64, 90], [0x80, 60, 0], [0xb0, 1, 5]]);
  assert.equal(r.tracks[1].runningStatusCount, 0, 'every event carries its status byte');
  // Two notes in a row on the same channel: the status byte is repeated.
  const two = hex(writeSmf({ tracks: [{ events: [{ tick: 0, bytes: [0x90, 60, 100] }, { tick: 0, bytes: [0x90, 64, 100] }] }] }));
  assert.ok(two.includes('00 90 3c 64 00 90 40 64'));
});

test('the reader understands running status written by other programs', () => {
  const trk = [0x00, 0x90, 0x3c, 0x64, 0x60, 0x3c, 0x00, 0x00, 0xff, 0x2f, 0x00];   // note on, then running-status "note on vel 0"
  const file = [...ascii('MThd'), 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, ...ascii('MTrk'), 0, 0, 0, trk.length, ...trk];
  const r = readSmf(file);
  assert.equal(r.format, 0);
  assert.equal(r.tracks[0].runningStatusCount, 1);
  assert.deepEqual(notesOf(r.tracks[0]), [{ channel: 0, note: 60, velocity: 100, start: 0, end: 96 }]);
  assert.throws(() => readSmf(ascii('RIFF0000')), /not a MIDI file/);
});

test('note on/off round trip, with a forced channel', () => {
  const played = [
    { note: 60, velocity: 100, start: 0, end: 480 },
    { note: 64, velocity: 80, start: 240, end: 720 },
    { note: 67, velocity: 127, start: 480, end: 1440 },
    { note: 60, velocity: 1, start: 1440, end: 1441 },
  ];
  const events = [];
  for (const n of played) events.push({ tick: n.end, bytes: [0x80, n.note, 0] }, { tick: n.start, bytes: [0x90, n.note, n.velocity] });
  const r = readSmf(writeSmf({ tracks: [{ name: 'Drum', channel: 9, events }] }));
  assert.deepEqual(notesOf(r.tracks[1]), played.map(n => ({ channel: 9, ...n })));
  assert.ok(r.tracks[1].events.filter(e => e.kind === 'midi').every(e => (e.bytes[0] & 0x0f) === 9));
});

test('bad events are refused', () => {
  const one = bytes => writeSmf({ tracks: [{ events: [{ tick: 0, bytes }] }] });
  assert.throws(() => one([0x90, 128, 100]), /data byte/);
  assert.throws(() => one([0x90, 60]), /needs 2/);
  assert.throws(() => one([0xc0, 1, 2]), /needs 1/);
  assert.throws(() => one([0xf8]), /not a channel message/);
  assert.throws(() => one([0x3c, 0x40]), /not a channel message/);
  assert.throws(() => one([]), /empty/);
  assert.throws(() => one([0xf0, 0x7e, 0x01]), /F7/);
});

test('key signatures from root + scale, and tick maths', () => {
  assert.deepEqual(keySignature(0, 0), { sf: 0, mi: 0 });    // C major
  assert.deepEqual(keySignature(9, 1), { sf: 0, mi: 1 });    // A natural minor
  assert.deepEqual(keySignature(7, 0), { sf: 1, mi: 0 });    // G major
  assert.deepEqual(keySignature(5, 0), { sf: -1, mi: 0 });   // F major
  assert.deepEqual(keySignature(2, 6), { sf: -1, mi: 1 });   // D Dorian -> D minor
  assert.deepEqual(keySignature(4, 5), { sf: 1, mi: 1 });    // E minor pentatonic -> E minor
  assert.deepEqual(keySignature(10, 9), { sf: -2, mi: 0 });  // Bb Mixolydian -> Bb major
  assert.deepEqual(keySignature(0, 2), { sf: -3, mi: 1 });   // C harmonic minor -> C minor
  assert.deepEqual(keySignature(6, 8), { sf: 6, mi: 0 });    // F# Lydian -> F# major
  for (let r = 0; r < 12; r++) for (let s = 0; s < 11; s++) { const k = keySignature(r, s); assert.ok(k.sf >= -7 && k.sf <= 7); }
  assert.equal(msToTicks(500, 120), 480);
  assert.equal(msToTicks(1000, 90), 720);
  assert.equal(msToTicks(-5, 120), 0);
  assert.equal(ticksToMs(960, 120), 1000);
});

// ---- capture engine (fake clock, device and host) ----------------------------------------------

function rig({ files = {}, state = {}, gap = 4 } = {}) {
  let T = 10000;
  const handlers = new Map();
  const device = {
    status: 'ready',
    state: { tempo: 12000, key: 24, scale: 0, midiMode: 0, activePart: 0, ...state },
    sent: [], panics: 0,
    on(ev, fn) { if (!handlers.has(ev)) handlers.set(ev, new Set()); handlers.get(ev).add(fn); return () => handlers.get(ev).delete(fn); },
    emit(ev, ...a) { for (const fn of handlers.get(ev) || []) fn(...a); },
    sendToPart(part, bytes, ts) { if (this.status !== 'ready') return false; this.sent.push({ part, bytes: [...bytes], ts }); return true; },
    panic() { this.panics++; },
  };
  const data = { ...files };
  const saved = [];
  const host = {
    data: {
      async append(_a, name, text) { data[name] = (data[name] || '') + text; return true; },
      async write(_a, name, text) { data[name] = text; return true; },
      async read(_a, name) { return data[name] ?? null; },
      async list() { return Object.keys(data); },
      async remove(_a, name) { delete data[name]; return true; },
    },
    async saveAuto(o) { saved.push(o); return `C:\\Docs\\Orba 2 Studio\\${o.subdir}\\${o.name}`; },
    async saveFile(o) { saved.push(o); return 'C:\\Docs\\chosen.mid'; },
  };
  let st = {};
  const store = { get: () => st, set(p) { st = { ...st, ...p }; } };
  const defs = {};
  const statuses = [];
  let settings = { captureGapSec: gap };
  const ctx = {
    device, host, store, actions: { define(d) { defs[d.id] = d; } }, ui: { status: (t, l) => statuses.push([t, l]) },
    settings: { get: () => settings, save: p => { settings = { ...settings, ...p }; } },
  };
  const api = createCapture(ctx, { now: () => T, wallNow: () => Date.UTC(2026, 10, 28, 14, 0, 0) + T, timers: false });
  const play = (t, bytes) => { T = t; device.emit('midi', Uint8Array.from(bytes), t); };
  return { api, device, data, saved, defs, statuses, store, play, at: t => { T = t; }, now: () => T };
}
const smfOf = saved => readSmf(Buffer.from(saved.data, 'base64'));

function playTwoTakes(r) {
  r.play(10000, [0x90, 60, 100]);      // take 1: lead
  r.play(10500, [0x80, 60, 0]);
  r.play(11000, [0x99, 36, 110]);      // drum hit with no note-off: must not hold the take open
  r.play(11200, [0x90, 62, 90]);
  r.play(11300, [0xb0, 1, 70]);        // tilt while the note sounds
  r.play(11600, [0x80, 62, 0]);
  r.play(17000, [0x9f, 48, 90]);       // 5.4 s of silence -> take 2: chord
  r.play(17400, [0x8f, 48, 0]);
}

test('capture: takes split at silence; clock and active sensing are ignored', () => {
  const r = rig();
  playTwoTakes(r);
  r.play(17450, [0xf8]);
  r.play(17460, [0xfe]);
  const takes = r.api.takes();
  assert.equal(takes.length, 2);
  assert.deepEqual(takes.map(t => t.notes), [3, 1]);
  assert.deepEqual(takes[0].parts.map(p => p.name), ['Lead', 'Drum']);
  assert.deepEqual(takes[1].parts.map(p => p.name), ['Chord']);
  assert.equal(takes[0].open, false);
  assert.equal(takes[1].open, true);
  assert.equal(r.api.stats().events, 8);
  r.at(22000); r.api._tick();
  assert.equal(r.api.takes()[1].open, false, 'closed by the 1 s tick after the gap');
  const c = r.store.get().capture;
  assert.equal(c.takes[0].id, 2, 'store lists newest first');
  assert.equal(c.notes, 4);
  r.api.dispose();
});

test('capture: save the last 30 s as a type-1 file with tempo, key and one track per part', async () => {
  const r = rig({ state: { key: 33, scale: 1, tempo: 9000 } });   // A natural minor, 90 BPM
  playTwoTakes(r);
  r.at(20000);
  const out = await r.api.saveLast(30);
  assert.ok(out);
  assert.equal(r.saved.length, 1);
  assert.equal(r.saved[0].subdir, 'Captures');
  assert.equal(r.saved[0].encoding, 'base64');
  assert.match(r.saved[0].name, /^Orba \d{4}-\d\d-\d\d \d\d-\d\d-\d\d \(last 30 s\)\.mid$/);
  assert.match(out.path, /Captures\\Orba .*\(last 30 s\)\.mid$/);
  const f = smfOf(r.saved[0]);
  assert.equal(f.format, 1);
  assert.equal(f.ppq, 480);
  assert.equal(Math.round(f.tempoBpm * 1000) / 1000, 90);
  assert.deepEqual(f.keySig, { sf: 0, mi: 1 });
  assert.deepEqual(f.tracks.slice(1).map(t => t.name), ['Lead', 'Chord', 'Drum']);
  const lead = notesOf(f.tracks[1]);
  assert.deepEqual(lead.map(n => [n.note, n.start, n.end]), [[60, 0, msToTicks(500, 90)], [62, msToTicks(1200, 90), msToTicks(1600, 90)]]);
  assert.ok(f.tracks[1].events.some(e => e.kind === 'midi' && e.bytes[0] === 0xb0), 'controllers are kept');
  assert.equal(notesOf(f.tracks[2])[0].channel, 15, 'chord keeps channel 16');
  const drum = notesOf(f.tracks[3]);
  assert.equal(drum.length, 1);
  assert.equal(drum[0].channel, 9);
  assert.equal(drum[0].end - drum[0].start, msToTicks(250, 90), 'a drum hit with no release gets a short length');
  assert.match(r.statuses.at(-1)[0], /^Saved 4 notes \(the last 30 seconds\)/);
  assert.equal(r.store.get().capture.lastSaved.notes, 4);

  // Take 2 alone; nothing played in the last 30 s two minutes later.
  await r.api.saveTake(2);
  assert.match(r.saved[1].name, /\(take 2\)\.mid$/);
  assert.equal(smfOf(r.saved[1]).tracks.length, 2);
  r.at(200000);
  assert.equal(await r.api.saveLast(30), null);
  assert.equal(r.statuses.at(-1)[1], 'warn');
  r.api.dispose();
});

test('capture: a note still held when saving is released at the moment of saving', async () => {
  const r = rig();
  r.play(10000, [0x90, 60, 100]);
  r.play(10400, [0xe0, 0, 70]);         // bend while held
  r.at(12000);
  await r.api.saveLast(30);
  const f = smfOf(r.saved[0]);
  const [n] = notesOf(f.tracks[1]);
  assert.equal(n.end - n.start, msToTicks(2000, 120));
  assert.ok(f.tracks[1].events.some(e => e.kind === 'midi' && (e.bytes[0] & 0xf0) === 0xe0));
  r.api.dispose();
});

test('capture: other MIDI modes get one track per channel', async () => {
  const r = rig({ state: { midiMode: 2 } });
  r.play(10000, [0x92, 60, 100]);
  r.play(10500, [0x82, 60, 0]);
  r.at(11000);
  await r.api.saveTake();
  assert.deepEqual(smfOf(r.saved[0]).tracks.slice(1).map(t => t.name), ['Channel 3']);
  r.api.dispose();
});

test('collect: re-struck notes without a release are ended at the new strike', () => {
  const c = collect([
    { t: 0, b: [0x90, 60, 100] },
    { t: 100, b: [0x90, 60, 90] },
    { t: 200, b: [0x80, 60, 0] },
    { t: 300, b: [0x80, 60, 0] },     // second release: nothing left to end, dropped
  ]);
  assert.deepEqual(c.events.map(e => [e.t, e.b[0]]), [[0, 0x90], [100, 0x80], [100, 0x90], [200, 0x80]]);
  assert.equal(c.notes, 2);
});

test('capture: journal lines, closed marker, and crash recovery', async () => {
  const r = rig();
  playTwoTakes(r);
  await r.api._flush();
  const file = Object.keys(r.data).find(f => f.endsWith('.jsonl'));
  assert.match(file, /^session-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d+Z\.jsonl$/);
  const lines = r.data[file].trim().split('\n').map(l => JSON.parse(l));
  assert.ok(lines[0].session && lines[0].startedAt);
  assert.equal(lines[0].tempo, 120);
  assert.equal(lines[0].key, 24);
  assert.equal(lines[0].scale, 0);
  assert.equal(lines.filter(l => Array.isArray(l.b)).length, 8);
  r.api.close();
  await new Promise(res => setTimeout(res, 0));
  assert.ok(r.data[file].includes('"closed":true'));
  assert.equal(r.data[file.replace('.jsonl', '.closed')], '1');
  r.api.dispose();

  // A crashed session: journal without a closed marker, last line cut short.
  const crashed = { 'session-2026-11-27T20-15-00.000Z.jsonl': `${r.data[file].split('\n').filter(l => l && !l.includes('closed')).join('\n')}\n{"t":99`, [file]: r.data[file], [file.replace('.jsonl', '.closed')]: '1' };
  const r2 = rig({ files: crashed });
  await r2.api.ready;
  const rec = r2.store.get().capture.recovery;
  assert.equal(rec.length, 1, 'only the unclosed session is offered');
  assert.equal(rec[0].notes, 4);
  const out = await r2.api.recover(rec[0].name);
  assert.ok(out);
  assert.match(r2.saved[0].name, /\(recovered\)\.mid$/);
  assert.equal(r2.data['session-2026-11-27T20-15-00.000Z.closed'], '1');
  assert.equal(r2.store.get().capture.recovery.length, 0);
  const f = smfOf(r2.saved[0]);
  assert.deepEqual(f.tracks.slice(1).map(t => t.name), ['Lead', 'Chord', 'Drum']);
  r2.api.dispose();

  const j = parseJournal('{"session":"s","startedAt":"x","tempo":100,"key":26,"scale":6}\n{"t":1,"b":[144,60,100]}\n{"t":2,"b":[128,60');
  assert.equal(j.events.length, 1);
  assert.equal(j.closed, false);
  assert.deepEqual([j.ctx.tempo, j.ctx.key, j.ctx.scale], [100, 26, 6]);
});

test('capture: replay sends channel-1 messages to each part ahead of time; Stop panics', () => {
  const r = rig();
  playTwoTakes(r);
  r.at(30000);
  assert.equal(r.api.replay(1), true);
  for (let i = 0; i < 400 && r.api.isReplaying(); i++) { r.at(r.now() + 25); r.api._pump(); }
  assert.equal(r.api.isReplaying(), false, 'finished on its own');
  const parts = new Set(r.device.sent.map(s => s.part));
  assert.ok(parts.has('lead') && parts.has('drum'));
  assert.ok(r.device.sent.every(s => (s.bytes[0] & 0x0f) === 0), 'channel forced to 1');
  assert.ok(r.device.sent.some(s => s.part === 'drum' && s.bytes[0] === 0x90 && s.bytes[1] === 36));
  const timed = r.device.sent.filter(s => s.ts != null);
  assert.ok(timed.length >= 5 && timed.every((s, i) => i === 0 || s.ts >= timed[i - 1].ts), 'timestamps in order');

  r.device.sent.length = 0;
  r.api.replay(1);
  r.at(r.now() + 25); r.api._pump();
  assert.equal(r.api.stopReplay(), true);
  assert.equal(r.api.isReplaying(), false);
  assert.ok(r.device.panics >= 1);
  assert.equal(r.api.replay(2), false, 'take 2 is still open (no pause seen yet)');
  r.api._tick();
  assert.equal(r.api.replay(2), true, 'the 1 s tick closed it after the pause');
  r.api.stopReplay();
  r.device.status = 'searching';
  assert.equal(r.api.replay(1), false, 'needs a connected Orba');
  r.api.dispose();
});

// ---- long takes and one-shot lengths ----

test('a long take (200,000 events, about 800 KB) is written without overflowing the stack', () => {
  const events = [];
  for (let i = 0; i < 200000; i++) events.push({ tick: i, bytes: [0xb0, 1, i & 0x7f] });
  const f = writeSmf({ tracks: [{ name: 'Lead', events }] });
  assert.ok(f instanceof Uint8Array);
  assert.ok(f.length > 800000);
  const r = readSmf(f);
  assert.equal(r.tracks.length, 2);
  assert.equal(r.tracks[1].events.filter(e => e.kind === 'midi').length, 200000);
  assert.equal(r.tracks[1].endTick, 199999);
});

test('collect: a take that ends on a drum hit gives that hit its full one-shot length', () => {
  const c = collect([
    { t: 0, b: [0x90, 60, 100] }, { t: 200, b: [0x80, 60, 0] },
    { t: 500, b: [0x99, 38, 100] }, { t: 1000, b: [0x99, 36, 100] },   // drum hits with no note-off
  ], [], { oneShot: new Set([9]) });
  const offs = c.events.filter(e => (e.b[0] & 0xf0) === 0x80 && (e.b[0] & 0x0f) === 9).map(e => [e.b[1], e.t]);
  assert.deepEqual(offs, [[38, 750], [36, 1250]]);
  assert.equal(c.tEnd, 1250, 'the take end covers the last hit');
  const f = readSmf(render(c, { tempo: 120, key: 24, scale: 0, midiMode: 0 }, 't').bytes);
  const drum = notesOf(f.tracks.find(t => t.name === 'Drum'));
  assert.deepEqual(drum.map(n => [n.note, n.start, n.end]), [[38, 480, 720], [36, 960, 1200]]);
});
