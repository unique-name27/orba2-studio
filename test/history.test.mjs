// Note history additions (package history): the piano-roll layout, the beat cuts, one loop pass, the 16-bit PCM
// store, the WAV writer and the sample-rate converter (src/renderer/history-math.js); the permission rule
// (src/main/permissions.js) and its wiring in main.js; and the history engine (src/renderer/engines/history.js) on a
// real capture engine with a fake clock, device, host and recorder. Nothing here opens a sound input or a port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  BEATS_PER_BAR, FALLBACK_BARS, WAV_RATE, MAX_REC_MS, ONE_SHOT_MS, noteName, bpmOf, rollNotes, laneOrder, laneName, rollLayout,
  cutRange, keptNotes, beatsWords, loopPass, floatToInt16, createPcmStore, wavBytes, createResampler, resampleChunks, clockOf,
} from '../src/renderer/history-math.js';
import { createCapture, collect, render } from '../src/renderer/engines/capture.js';
import { createHistory } from '../src/renderer/engines/history.js';
import { DEFAULT_KEYS, RESERVED, prettyKey } from '../src/renderer/input.js';
import { readSmf, notesOf } from '../src/core/smf.js';

const require = createRequire(import.meta.url);
const { permissionAllowed, audioOnly, onlyAppUrls } = require('../src/main/permissions.js');
const src = rel => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

// ---- small helpers ----------------------------------------------------------------------------------------
test('noteName, bpmOf, beatsWords, clockOf', () => {
  assert.deepEqual([60, 61, 36, 0, 127].map(noteName), ['C4', 'C#4', 'C2', 'C-1', 'G9']);
  assert.deepEqual([120, 20, 300, 10, 400, 0, -5, NaN, 'x', undefined, 97.5].map(bpmOf), [120, 20, 300, 20, 300, 120, 120, 120, 120, 120, 97.5]);
  assert.deepEqual([1, 2, 1.5, 0.66, 0].map(beatsWords), ['1 beat', '2 beats', '1.5 beats', '0.7 beats', '0 beats']);
  assert.deepEqual([0, 999, 7000, 83000, 600000, -5].map(clockOf), ['0:00', '0:00', '0:07', '1:23', '10:00', '0:00']);
  assert.equal(BEATS_PER_BAR, 4); assert.equal(FALLBACK_BARS, 4); assert.equal(WAV_RATE, 48000); assert.equal(MAX_REC_MS, 600000);
});

// ---- piano roll ---------------------------------------------------------------------------------------------
test('rollNotes: pairs each note-on with its note-off (0x80 or velocity 0), per channel; a re-strike ends the old note', () => {
  const ev = [
    { t: 0, b: [0x90, 60, 100] }, { t: 10, b: [0x99, 36, 90] }, { t: 100, b: [0x80, 60, 0] },
    { t: 200, b: [0x90, 62, 80] }, { t: 250, b: [0x90, 62, 70] }, { t: 300, b: [0x90, 62, 0] },
    { t: 400, b: [0xb0, 1, 9] }, { t: 500, b: [0x90, 64, 50] },   // 64 never released: ends at the last event
  ];
  const n = rollNotes(ev, ch => (ch === 9 ? 'drum' : 'lead'));
  assert.deepEqual(n.map(x => [x.part, x.note, x.on, x.off, x.vel]), [
    ['lead', 60, 0, 100, 100], ['drum', 36, 10, 500, 90], ['lead', 62, 200, 250, 80], ['lead', 62, 250, 300, 70], ['lead', 64, 500, 500, 50]]);
  // Drum hits (one-shot channels) are drawn at most ONE_SHOT_MS long, like the files give them.
  const d = rollNotes(ev, ch => (ch === 9 ? 'drum' : 'lead'), new Set([9]));
  assert.equal(d.find(x => x.part === 'drum').off, 10 + ONE_SHOT_MS);
  assert.deepEqual(rollNotes([]), []);
  assert.equal(rollNotes([{ t: 0, b: [0x93, 50, 1] }, { t: 5, b: [0x83, 50, 0] }])[0].part, 'ch4', 'default lane name: the channel');
});

test('laneOrder and laneName: Lead, Chord, Bass, Drum from the top, then channels in number order, all in words', () => {
  assert.deepEqual(laneOrder(['drum', 'ch12', 'lead', 'ch2', 'bass', 'drum', 'chord']), ['lead', 'chord', 'bass', 'drum', 'ch2', 'ch12']);
  assert.deepEqual(['lead', 'chord', 'bass', 'drum', 'ch5', 'odd'].map(laneName), ['Lead', 'Chord', 'Bass', 'Drum', 'Channel 5', 'odd']);
});

test('rollLayout: a label column, a bar axis, one lane per part with its own pitch range; notes placed by time and pitch', () => {
  const notes = [
    { part: 'drum', note: 36, on: 0, off: 100, vel: 90 },
    { part: 'lead', note: 60, on: 0, off: 500, vel: 100 },
    { part: 'lead', note: 72, on: 1000, off: 1500, vel: 100 },
  ];
  const L = rollLayout(notes, { width: 476, height: 222, t0: 0, t1: 2000, beatMs: 500, labelW: 76, axisH: 22, laneGap: 6, minRows: 7 });
  assert.deepEqual(L.plot, { x: 76, y: 22, w: 400, h: 200 });
  assert.deepEqual(L.lanes.map(l => [l.key, l.name, l.count]), [['lead', 'Lead', 2], ['drum', 'Drum', 1]]);
  const [lead, drum] = L.lanes;
  assert.equal(lead.top, 22); assert.equal(lead.height, 97); assert.equal(drum.top, 22 + 97 + 6);
  assert.deepEqual([lead.lo, lead.hi, lead.low, lead.high], [60, 72, 60, 72], '13 semitones: no padding');
  assert.deepEqual([drum.lo, drum.hi], [33, 39], 'a single pitch is padded to 7 rows');
  close(lead.rowH, 97 / 13);
  const r = L.rects.find(x => x.note === 72);
  assert.equal(r.x, 76 + 200); assert.equal(r.w, 100); assert.equal(r.y, 22);
  const low = L.rects.find(x => x.note === 60);
  close(low.y, 22 + 12 * (97 / 13));
  assert.ok(L.rects.every(x => x.w >= 3 && x.h >= 2), 'every note can be seen');
  assert.deepEqual(L.beats.map(b => [b.n, b.x, b.bar, b.label]), [[0, 76, true, '1'], [1, 176, false, ''], [2, 276, false, ''], [3, 376, false, ''], [4, 476, true, '2']]);
  assert.equal(L.xOf(1000), 276);
  // A narrow roll keeps a third of its width for the plot at least; no notes: no lanes, nothing to draw.
  assert.equal(rollLayout(notes, { width: 120, height: 100, t0: 0, t1: 2000, beatMs: 500 }).plot.x, 40);
  // A 15 minute take at 300 BPM: at most 2000 lines, all of the bars still there.
  const long = rollLayout(notes, { width: 800, height: 200, t0: 0, t1: 15 * 60000, beatMs: 200 });
  assert.ok(long.beats.length <= 2001 && long.beats.every(b => b.n % 4 === 0 && b.bar), String(long.beats.length));
  assert.equal(long.beats.at(-1).n, 4500);
  const none = rollLayout([], { width: 300, height: 100, t0: 0, t1: 0, beatMs: 500 });
  assert.deepEqual([none.lanes.length, none.rects.length], [0, 0]);
});

// ---- beat cuts ----------------------------------------------------------------------------------------------
test('cutRange: one beat per press from the first note; the first end cut stops on the last whole beat', () => {
  // 120 BPM: 500 ms a beat; a take of 3.6 beats (1800 ms).
  const base = { t0: 1000, t1: 2800, bpm: 120 };
  const c0 = cutRange(base);
  assert.deepEqual([c0.beatMs, c0.total, c0.from, c0.to, c0.cut, c0.keptBeats], [500, 3.6, 1000, 2800, false, 3.6]);
  assert.deepEqual([c0.canStartEarlier, c0.canStartLater, c0.canEndEarlier, c0.canEndLater], [false, true, true, false]);
  const s1 = cutRange({ ...base, startCut: 1 });
  assert.deepEqual([s1.from, s1.to, s1.startBeat, s1.cut], [1500, 2800, 1, true]);
  const s2 = cutRange({ ...base, startCut: 2 });
  assert.deepEqual([s2.from, s2.canStartLater], [2000, false], 'at least one beat stays: 2..3.6');
  assert.equal(cutRange({ ...base, startCut: 9 }).startCut, 2, 'clamped');
  const e1 = cutRange({ ...base, endCut: 1 });
  assert.deepEqual([e1.endBeat, e1.to, e1.keptBeats], [3, 2500, 3], 'the 0.6 beat tail and nothing more');
  const e2 = cutRange({ ...base, endCut: 2 });
  assert.deepEqual([e2.endBeat, e2.to], [2, 2000]);
  const e3 = cutRange({ ...base, endCut: 3 });
  assert.deepEqual([e3.endBeat, e3.to, e3.canEndEarlier, e3.canEndLater], [1, 1500, false, true], 'one beat kept');
  assert.equal(cutRange({ ...base, endCut: 7 }).endCut, 3, 'clamped');
  // Both ends: never fewer than one beat between the cuts.
  const both = cutRange({ ...base, startCut: 1, endCut: 1 });
  assert.deepEqual([both.from, both.to, both.keptBeats, both.canStartLater, both.canEndEarlier], [1500, 2500, 2, true, true]);
  const tight = cutRange({ ...base, startCut: 2, endCut: 1 });
  assert.deepEqual([tight.from, tight.to, tight.keptBeats, tight.canStartLater, tight.canEndEarlier], [2000, 2500, 1, false, false]);
  assert.equal(cutRange({ ...base, startCut: 2, endCut: 3 }).endCut, 1, 'the end cut gives way to the start cut');
  // Every press moves the kept range: forward then back again lands where it started.
  for (let s = 0; s <= 2; s++) for (let e = 0; e <= 3; e++) {
    const c = cutRange({ ...base, startCut: s, endCut: e });
    assert.ok(c.to - c.from >= 500 - 1e-6, `s${s} e${e} keeps a beat`);
    if (c.canStartLater) assert.ok(cutRange({ ...base, startCut: c.startCut + 1, endCut: c.endCut }).from > c.from);
    if (c.canEndEarlier) assert.ok(cutRange({ ...base, startCut: c.startCut, endCut: c.endCut + 1 }).to < c.to);
  }
});

test('cutRange: a whole number of beats, a take too short to cut, another tempo', () => {
  const four = cutRange({ t0: 0, t1: 2000, bpm: 120, endCut: 1 });
  assert.deepEqual([four.total, four.endBeat, four.to], [4, 3, 1500], 'a take of exactly 4 beats: the first end cut takes a whole beat (never a press that changes nothing)');
  assert.equal(cutRange({ t0: 0, t1: 2000, bpm: 120, endCut: 2 }).to, 1000);
  const short = cutRange({ t0: 0, t1: 600, bpm: 120 });
  assert.deepEqual([short.canStartLater, short.canEndEarlier, short.canStartEarlier, short.canEndLater], [false, false, false, false]);
  const slow = cutRange({ t0: 0, t1: 6000, bpm: 60, startCut: 1, endCut: 1 });
  assert.deepEqual([slow.beatMs, slow.from, slow.to], [1000, 1000, 5000]);
  assert.equal(cutRange({ t0: 0, t1: 6000, bpm: 0 }).beatMs, 500, 'no tempo: 120 BPM');
});

test('keptNotes counts the notes that start inside the kept range', () => {
  const notes = [{ on: 0 }, { on: 499.9 }, { on: 500 }, { on: 999 }, { on: 1000 }];
  assert.equal(keptNotes(notes, 500, 1000), 2);
  assert.equal(keptNotes(notes, 0, Infinity), 5);
  assert.equal(keptNotes(null, 0, 1), 0);
});

// ---- one loop pass ------------------------------------------------------------------------------------------
test('loopPass: the looper’s bars x tempo; without them the last 4 bars at today’s tempo', () => {
  const known = loopPass({ now: 100000, bpm: 120, loop: { bars: 2, beats: 8, bpm: 120 } });
  assert.deepEqual([known.known, known.aligned, known.beats, known.bars, known.ms, known.from, known.to], [true, false, 8, 2, 4000, 96000, 100000]);
  const unknown = loopPass({ now: 100000, bpm: 90 });
  assert.deepEqual([unknown.known, unknown.beats, unknown.bars, unknown.bpm], [false, 16, 4, 90]);
  close(unknown.ms, 16 * (60000 / 90));
  close(unknown.from, 100000 - 16 * (60000 / 90));
  assert.equal(loopPass({ now: 5000, bpm: 0 }).bpm, 120, 'no tempo: 120 BPM');
  assert.equal(loopPass({ now: 5000, bpm: 120, loop: { bars: 0, beats: 0 } }).known, false, 'an empty loop is not a length');
  assert.equal(loopPass({ now: 5000, bpm: 120, fallbackBars: 2 }).ms, 4000);
});

test('loopPass: with the moment the loop started, the pass is the last whole one since then', () => {
  const loop = { bars: 1, beats: 4, bpm: 120 };   // 2000 ms a pass
  const p = loopPass({ now: 17300, bpm: 120, loop, anchor: { at: 10000, bpm: 120 } });
  assert.deepEqual([p.aligned, p.from, p.to], [true, 14000, 16000]);
  const exact = loopPass({ now: 16000, bpm: 120, loop, anchor: { at: 10000, bpm: 120 } });
  assert.deepEqual([exact.from, exact.to], [14000, 16000], 'a pass that has just ended');
  const tooSoon = loopPass({ now: 11000, bpm: 120, loop, anchor: { at: 10000, bpm: 120 } });
  assert.deepEqual([tooSoon.aligned, tooSoon.to], [false, 11000], 'no whole pass yet: ends now');
  const tempo = loopPass({ now: 17300, bpm: 100, loop, anchor: { at: 10000, bpm: 120 } });
  assert.deepEqual([tempo.aligned, tempo.to], [false, 17300], 'the tempo changed: where the loop starts is not known');
});

// ---- PCM store, WAV, sample rates ------------------------------------------------------------------------------
test('floatToInt16: full scale, clipping, rounding, NaN as silence', () => {
  assert.deepEqual([...floatToInt16(Float32Array.from([0, 1, -1, 2, -2, 0.5, -0.5, NaN]))], [0, 32767, -32768, 32767, -32768, 16384, -16384, 0]);
});

test('createPcmStore: blocks to 16-bit chunks, a mono block feeds both sides, peak and clipping, and a hard limit', () => {
  const st = createPcmStore({ channels: 2, maxFrames: 5 });
  assert.equal(st.push([Float32Array.from([0.25, -0.5])]), 2, 'mono into stereo');
  assert.deepEqual(st.chunks[0].map(a => [...a]), [[8192, -16384], [8192, -16384]]);
  assert.equal(st.peak, 0.5); assert.equal(st.clipped, false);
  assert.equal(st.push([Float32Array.from([1, 0, 0, 0]), Float32Array.from([0, 0, 0, 0])]), 3, 'only 3 frames fit');
  assert.deepEqual([st.frames, st.full, st.clipped, st.peak], [5, true, true, 1]);
  assert.equal(st.push([Float32Array.from([0.1])]), 0, 'full: nothing more');
  assert.equal(st.push([]), 0); assert.equal(st.push(null), 0);
  assert.equal(createPcmStore({ channels: 7 }).channels, 2);
  assert.equal(createPcmStore({ channels: 0 }).channels, 1);
});

test('wavBytes: a 44-byte RIFF header for 16-bit PCM at 48 kHz, then the samples interleaved little-endian', () => {
  const chunks = [[Int16Array.from([1, -2]), Int16Array.from([3, -4])], [Int16Array.from([0x1234]), Int16Array.from([-1])]];
  const w = wavBytes(chunks, { channels: 2, sampleRate: 48000 });
  assert.equal(w.length, 44 + 3 * 2 * 2);
  const v = new DataView(w.buffer);
  const str = (a, n) => String.fromCharCode(...w.subarray(a, a + n));
  assert.equal(str(0, 4), 'RIFF'); assert.equal(v.getUint32(4, true), 36 + 12); assert.equal(str(8, 4), 'WAVE');
  assert.equal(str(12, 4), 'fmt '); assert.equal(v.getUint32(16, true), 16);
  assert.equal(v.getUint16(20, true), 1, 'PCM');
  assert.equal(v.getUint16(22, true), 2, 'stereo');
  assert.equal(v.getUint32(24, true), 48000);
  assert.equal(v.getUint32(28, true), 48000 * 4, 'byte rate');
  assert.equal(v.getUint16(32, true), 4, 'block align');
  assert.equal(v.getUint16(34, true), 16, 'bits');
  assert.equal(str(36, 4), 'data'); assert.equal(v.getUint32(40, true), 12);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(i => v.getInt16(44 + i * 2, true)), [1, 3, -2, -4, 0x1234, -1]);
  const mono = wavBytes([[Int16Array.from([7, 8, 9])]], { channels: 1 });
  assert.deepEqual([mono.length, new DataView(mono.buffer).getUint16(22, true), new DataView(mono.buffer).getUint32(24, true)], [50, 1, 48000]);
  const empty = wavBytes([], { channels: 1 });
  assert.deepEqual([empty.length, new DataView(empty.buffer).getUint32(40, true)], [44, 0]);
});

test('createResampler: the right number of samples, a steady level kept, a tone kept, streaming = one go', () => {
  for (const [from, to] of [[44100, 48000], [96000, 48000], [16000, 48000], [48000, 48000]]) {
    const n = 4410;
    const rs = createResampler(from, to);
    const x = new Float32Array(n).fill(0.5);
    let got = 0;
    const parts = [];
    for (let i = 0; i < n; i += 1000) { const y = rs.push(x.subarray(i, Math.min(n, i + 1000))); got += y.length; parts.push(y); }
    const tail = rs.flush(); got += tail.length; parts.push(tail);
    assert.equal(got, Math.round(n * to / from), `${from} -> ${to}: length`);
    const all = new Float32Array(got); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
    const mid = all.subarray(Math.floor(got * 0.25), Math.floor(got * 0.75));
    for (const s of mid) close(s, 0.5, 0.01);
  }
  // A 1 kHz tone at 44.1 kHz keeps its level at 48 kHz, and pushing in pieces gives the same samples as one push.
  const from = 44100, to = 48000, n = 8820;
  const tone = Float32Array.from({ length: n }, (_, i) => 0.8 * Math.sin(2 * Math.PI * 1000 * i / from));
  const one = createResampler(from, to); const a = [...one.push(tone), ...one.flush()];
  const two = createResampler(from, to); const b = [...two.push(tone.subarray(0, 3001)), ...two.push(tone.subarray(3001)), ...two.flush()];
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) close(a[i], b[i], 1e-5);
  const core = a.slice(500, a.length - 500);
  const rms = Math.sqrt(core.reduce((s, v) => s + v * v, 0) / core.length);
  close(rms, 0.8 / Math.SQRT2, 0.01);
  for (let i = 500; i < a.length - 500; i += 97) close(a[i], 0.8 * Math.sin(2 * Math.PI * 1000 * i / to), 0.02);
  assert.throws(() => createResampler(0, 48000));
});

test('resampleChunks: each channel converted, chunks stay paired, the same rate is left alone', () => {
  const chunks = [[new Int16Array(441).fill(1000), new Int16Array(441).fill(-1000)], [new Int16Array(441).fill(1000), new Int16Array(441).fill(-1000)]];
  const out = resampleChunks(chunks, 2, 44100, 48000);
  const frames = out.reduce((n, c) => n + c[0].length, 0);
  assert.equal(frames, 960);
  for (const c of out) { assert.equal(c.length, 2); assert.equal(c[0].length, c[1].length); }
  const midL = out[1][0], midR = out[1][1];
  assert.ok(Math.abs(midL[10] - 1000) <= 20 && Math.abs(midR[10] + 1000) <= 20, `${midL[10]} ${midR[10]}`);
  assert.equal(resampleChunks(chunks, 2, 48000, 48000), chunks);
});

// ---- the permission rule (safety rule 1) -----------------------------------------------------------------------
const APP = ['file:///C:/app/src/renderer/index.html'];
test('permissions: MIDI and SysEx for the app’s own pages; audio capture only, never video; nothing for other pages', () => {
  const ok = (perm, o = {}) => permissionAllowed(perm, { urls: APP, ...o });
  assert.equal(ok('midi'), true);
  assert.equal(ok('midiSysex'), true);
  assert.equal(ok('media', { kind: 'request', details: { mediaTypes: ['audio'] } }), true, 'the microphone or line in');
  assert.equal(ok('media', { kind: 'request', details: { mediaTypes: ['video'] } }), false, 'a camera: never');
  assert.equal(ok('media', { kind: 'request', details: { mediaTypes: ['audio', 'video'] } }), false, 'sound with video: refused as a whole');
  assert.equal(ok('media', { kind: 'request', details: { mediaTypes: [] } }), false, 'nothing named: refused');
  assert.equal(ok('media', { kind: 'request', details: {} }), false);
  assert.equal(ok('media', { kind: 'request', details: null }), false);
  assert.equal(ok('media', { kind: 'check', details: { mediaType: 'audio' } }), true);
  assert.equal(ok('media', { kind: 'check', details: { mediaType: 'video' } }), false);
  assert.equal(ok('media', { kind: 'check', details: { mediaType: 'unknown' } }), false);
  assert.equal(ok('media', { kind: 'other', details: { mediaType: 'audio', mediaTypes: ['audio'] } }), false);
  for (const p of ['display-capture', 'notifications', 'geolocation', 'clipboard-read', 'hid', 'usb', 'openExternal', 'fullscreen', 'pointerLock', 'speaker-selection', 'unknown', '']) {
    assert.equal(ok(p, { kind: 'request', details: { mediaTypes: ['audio'] } }), false, p);
    assert.equal(ok(p, { kind: 'check', details: { mediaType: 'audio' } }), false, p);
  }
  // Pages that are not the app's own get nothing, not even MIDI.
  for (const urls of [['https://example.com/'], [...APP, 'https://example.com/'], [], [null, 'null', ''], ['http://localhost/'], ['devtools://devtools/x']]) {
    assert.equal(permissionAllowed('midi', { urls }), false, JSON.stringify(urls));
    assert.equal(permissionAllowed('media', { urls, kind: 'request', details: { mediaTypes: ['audio'] } }), false, JSON.stringify(urls));
  }
  assert.equal(permissionAllowed('midi', { urls: [...APP, null, 'null', ''] }), true, 'unknown URLs are skipped, known ones must all be the app’s');
});

test('permissions: a --mock run gets nothing at all (no Web MIDI, no microphone)', () => {
  for (const [perm, kind, details] of [['midi'], ['midiSysex'], ['media', 'request', { mediaTypes: ['audio'] }], ['media', 'check', { mediaType: 'audio' }]]) {
    assert.equal(permissionAllowed(perm, { mock: true, urls: APP, kind, details }), false, perm);
  }
  assert.equal(permissionAllowed('midi'), false, 'no URLs known: refused');
  assert.equal(audioOnly('request', { mediaTypes: ['audio', 'audio'] }), true);
  assert.equal(onlyAppUrls('file:///x'), false, 'a string is not a list');
});

test('main.js: both permission handlers go through permissions.permissionAllowed with the mock flag and the page URLs; device choosers stay refused', () => {
  const main = src('main/main.js');
  assert.match(main, /const permissions = require\('\.\/permissions'\);/);
  assert.match(main, /const allowed = \(kind, wc, perm, details, \.\.\.urls\) => permissions\.permissionAllowed\(perm, \{ mock: FLAGS\.mock, kind, details, urls: pageUrls\(wc, \.\.\.urls\) \}\);/);
  assert.match(main, /ses\.setPermissionRequestHandler\(\(wc, perm, cb, details\) => cb\(allowed\('request', wc, perm, details, details\?\.requestingUrl\)\)\);/);
  assert.match(main, /ses\.setPermissionCheckHandler\(\(wc, perm, origin, details\) => allowed\('check', wc, perm, details, details\?\.requestingUrl, origin\)\);/);
  // Devices: only the first Orba's serial port (docs/ORBA1.md; test/orba1.test.mjs checks the rule itself).
  assert.match(main, /ses\.setDevicePermissionHandler\(details => permissions\.deviceAllowed\(details, \{ mock: FLAGS\.mock \}\)\);/);
  assert.match(main, /callback\(permissions\.pickOrba1Port\(portList, \{ mock: FLAGS\.mock \}\)\)/);
  for (const ev of ['select-serial-port', 'select-hid-device', 'select-usb-device']) assert.ok(main.includes(`ses.on('${ev}'`), ev);
  assert.doesNotMatch(main, /midiAllowed|ALLOWED_PERMISSIONS/, 'the old rule is gone, not kept beside the new one');
  // The rule file itself: no electron, no I/O.
  const rule = src('main/permissions.js');
  assert.doesNotMatch(rule, /require\('(electron|node:fs|fs|node:child_process)'\)/);
  // --history-shot is read only on simulated runs.
  assert.match(main, /if \(FLAGS\.mock && \/\^\(roll\|cut\|record\|recording\)\$\/\.test\(String\(flag\('history-shot'\) \?\? ''\)\)\) FLAGS\.historyShot = flag\('history-shot'\);/);
});

test('docs/ARCHITECTURE.md rule 1 says what the permission rule now is', () => {
  const doc = readFileSync(new URL('../docs/ARCHITECTURE.md', import.meta.url), 'utf8');
  const rule1 = doc.slice(doc.indexOf('\n1. '), doc.indexOf('\n2. ')).replace(/\s+/g, ' ');
  assert.ok(rule1, 'rule 1 is there');
  assert.match(rule1, /audio/i); assert.match(rule1, /never video/i); assert.match(rule1, /permissions\.js/);
});

// ---- capture.js: the additions do not change the old files ---------------------------------------------------
test('capture render(): without endAt the file is as before; with endAt every track lasts at least to there', () => {
  const c = collect([{ t: 1000, b: [0x90, 60, 100] }, { t: 1500, b: [0x80, 60, 0] }], [], {});
  const ctx = { tempo: 120, key: 24, scale: 0, midiMode: 0 };
  const a = render(c, ctx, 'x'), b = render(c, ctx, 'x', {}), long = render(c, ctx, 'x', { endAt: 5000 });
  assert.deepEqual([...a.bytes], [...b.bytes]);
  const ends = f => readSmf(f.bytes).tracks.map(t => t.endTick);
  assert.deepEqual(ends(a), [0, 480], 'each track ends at its own last event, as before');
  assert.ok(ends(long).every(t => t === 3840), `4 s at 120 BPM = 8 beats = 3840 ticks: ${ends(long)}`);
  assert.deepEqual(ends(render(c, ctx, 'x', { endAt: 900 })), ends(a), 'an end before the start changes nothing');
});

// ---- the history engine on a real capture engine ------------------------------------------------------------
function rig({ state = {}, recorder = null, looper = null, flags = {} } = {}) {
  let T = 10000;
  const handlers = new Map();
  const device = {
    status: 'ready', state: { tempo: 12000, key: 24, scale: 0, midiMode: 0, activePart: 0, ...state }, sent: [], panics: 0,
    on(ev, fn) { if (!handlers.has(ev)) handlers.set(ev, new Set()); handlers.get(ev).add(fn); return () => handlers.get(ev).delete(fn); },
    emit(ev, ...a) { for (const fn of handlers.get(ev) || []) fn(...a); },
    sendToPart(part, bytes, ts) { if (this.status !== 'ready') return false; this.sent.push({ part, bytes: [...bytes], ts }); return true; },
    panic() { this.panics++; },
  };
  const data = {};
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
    async reveal(p) { saved.revealed = p; return true; },
  };
  let st = {};
  const store = { get: () => st, set(p) { st = { ...st, ...p }; } };
  const defs = {};
  const statuses = [];
  const escapes = [];
  let settings = { captureGapSec: 4 };
  const ctx = {
    device, host, store, flags,
    actions: { define(d) { defs[d.id] = { group: 'General', external: true, ...d }; }, run: async (id, args) => defs[id].run(args || {}) },
    ui: { status: (t, l) => statuses.push([t, l]), pushEscape: fn => { escapes.push(fn); return () => { const i = escapes.indexOf(fn); if (i >= 0) escapes.splice(i, 1); }; } },
    settings: { get: () => settings, save: p => { settings = { ...settings, ...p }; } },
    engines: {},
  };
  const cap = createCapture(ctx, { now: () => T, wallNow: () => Date.UTC(2026, 11, 8, 14, 0, 0) + T, timers: false });
  ctx.engines.capture = cap;
  if (looper) ctx.engines.looper = looper;
  const hist = createHistory(ctx, { recorder, timers: false, wallNow: () => Date.UTC(2026, 11, 8, 14, 0, 0) + T });
  ctx.engines.history = hist;
  const play = (t, bytes) => { T = t; device.emit('midi', Uint8Array.from(bytes), t); };
  const last = () => statuses.at(-1)?.[0] || '';
  const isOn = id => (defs[id].enabled ? !!defs[id].enabled(st, ctx) : true);
  return { cap, hist, ctx, device, saved, defs, statuses, store, play, last, isOn, escapes, at: t => { T = t; }, now: () => T, settings: () => settings };
}
const smfOf = s => readSmf(s.encoding === 'base64' ? Buffer.from(s.data, 'base64') : Buffer.from(s.data));
const allNotes = f => f.tracks.flatMap(t => notesOf(t).map(n => ({ ...n, track: t.name })));

/** 8 lead notes one beat apart (120 BPM), each 200 ms, from 10000; a drum hit on beats 1 and 5; then a pause. */
function playBeats(r, from = 10000) {
  for (let i = 0; i < 8; i++) {
    r.play(from + i * 500, [0x90, 60 + i, 100]);
    if (i % 4 === 0) r.play(from + i * 500 + 1, [0x99, 36, 110]);
    r.play(from + i * 500 + 200, [0x80, 60 + i, 0]);
  }
  r.at(from + 3700 + 5000); r.cap._tick();   // the pause ends the take
}

test('history: the store key, the action group, keys that clash with nothing, and the sound input only from the app window', () => {
  const r = rig();
  const hs = r.store.get().history;
  assert.equal(hs.mode, 'list');
  assert.deepEqual([hs.roll, hs.rec.phase, hs.loop.known], [null, 'idle', false]);
  const mine = Object.values(r.defs).filter(d => d.id.startsWith('history.'));
  assert.ok(mine.length >= 14 && mine.every(d => d.group === 'Note history'), mine.map(d => d.id).join());
  const keys = Object.fromEntries(mine.filter(d => d.keys).map(d => [d.id, d.keys]));
  assert.deepEqual(keys, {
    'history.loopPass': ['KeyO'], 'history.roll': ['KeyV'], 'history.startLater': ['BracketRight'], 'history.startEarlier': ['BracketLeft'],
    'history.endEarlier': ['Shift+BracketLeft'], 'history.endLater': ['Shift+BracketRight'], 'history.recToggle': ['KeyW'],
  });
  // No default key is reserved for the user's automation tools or already taken by another action anywhere.
  const taken = new Set(Object.values(DEFAULT_KEYS).flat());
  const walk = dir => readdirSync(new URL(`../src/renderer/${dir}`, import.meta.url), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(`${dir}${e.name}/`) : e.name.endsWith('.js') ? [`${dir}${e.name}`] : []));
  for (const f of walk('')) {
    if (f === 'engines/history.js') continue;
    for (const m of src(`renderer/${f}`).matchAll(/keys: \[([^\]]*)\]/g)) for (const k of m[1].matchAll(/'([^']+)'/g)) taken.add(k[1]);
  }
  for (const k of Object.values(keys).flat()) {
    assert.ok(!RESERVED.has(k.split('+').pop()), `${k} is reserved`);
    assert.ok(!taken.has(k), `${k} is in use`);
  }
  assert.equal(prettyKey('Shift+BracketLeft'), 'Shift+[');
  assert.equal(prettyKey('BracketRight'), ']');
  // Opening a sound input: never from the Remote, the pipe or the CLI.
  assert.equal(r.defs['history.recToggle'].external, false);
  assert.equal(r.defs['history.recStart'].external, false);
  assert.equal(r.defs['history.pickInput'].noKey, true);
  for (const d of mine) assert.ok(!d.danger, `${d.id}: nothing here writes to the Orba`);
  r.cap.dispose(); r.hist.dispose();
});

test('history roll: opens the newest finished take, lanes in words, a frozen copy; Esc and Back return to the list', () => {
  const r = rig();
  playBeats(r);
  assert.equal(r.isOn('history.saveCut'), false, 'no take open yet');
  assert.equal(r.hist.openRoll(), true);
  const hs = r.store.get().history;
  assert.equal(hs.mode, 'roll');
  assert.deepEqual([hs.roll.id, hs.roll.notes, hs.roll.open, hs.roll.bpm], [1, 10, false, 120]);
  assert.deepEqual(hs.roll.parts, ['lead', 'drum']);
  const m = r.hist.rollModel();
  assert.deepEqual(m.notes.filter(n => n.part === 'lead').map(n => n.note), [60, 61, 62, 63, 64, 65, 66, 67]);
  assert.ok(m.notes.filter(n => n.part === 'drum').every(n => n.off - n.on <= 250), 'drum hits drawn short');
  assert.equal(m.t0, 10000); assert.equal(m.t1, 13700);
  assert.match(r.last(), /^Take 1: 10 notes, 7\.4 beats at 120 BPM\.$/);
  assert.equal(r.escapes.length, 1, 'Esc goes back');
  r.escapes.at(-1)();
  assert.equal(r.store.get().history.mode, 'list');
  assert.equal(r.escapes.length, 0);
  assert.equal(r.hist.openRoll(1), true);
  assert.equal(r.defs['history.back'].run(), true);
  assert.equal(r.store.get().history.roll, null);
  assert.equal(r.hist.openRoll(99), false);
  assert.match(r.last(), /no longer in the note history/);
  r.cap.dispose(); r.hist.dispose();
});

test('history roll: no takes yet, and a take still being played (shown up to now, Replay refused with its reason)', () => {
  const r = rig();
  assert.equal(r.hist.openRoll(), false);
  assert.match(r.last(), /No takes yet/);
  r.play(10000, [0x90, 60, 100]); r.play(10400, [0x80, 60, 0]); r.play(11000, [0x90, 62, 100]);
  r.at(11200);
  assert.equal(r.hist.openRoll(), true);
  assert.equal(r.store.get().history.roll.open, true);
  assert.match(r.last(), /still being played: this shows it up to now/);
  assert.equal(r.isOn('history.replayCut'), false);
  assert.match(r.defs['history.replayCut'].whyNot(r.store.get()), /still being played when you opened it/);
  assert.equal(r.isOn('history.saveCut'), true, 'saving what is there is fine');
  r.cap.dispose(); r.hist.dispose();
});

test('history cuts: one beat per press both ways, limits said in words, and the actions follow the limits', () => {
  const r = rig();
  playBeats(r);
  r.hist.openRoll();
  assert.equal(r.isOn('history.startEarlier'), false);
  assert.equal(r.isOn('history.endLater'), false);
  assert.equal(r.hist.cut('startEarlier'), false);
  assert.equal(r.last(), 'The start is at the first note already.');
  assert.equal(r.defs['history.startLater'].run(), true);
  assert.equal(r.defs['history.startLater'].run(), true);
  let c = r.store.get().history.roll.cut;
  assert.deepEqual([c.startCut, c.from], [2, 11000]);
  assert.equal(r.last(), 'Take 1 starts at beat 3 and ends after the last note. It keeps 7 of 10 notes (5.4 beats).');
  assert.equal(r.defs['history.endEarlier'].run(), true);
  c = r.store.get().history.roll.cut;
  assert.deepEqual([c.endCut, c.endBeat, c.to], [1, 7, 13500]);
  assert.equal(r.store.get().history.roll.kept, 6, 'beats 3 to 7: lead 62-66 and the drum hit on beat 5; 67 starts on the cut, so it goes');
  assert.equal(r.defs['history.startEarlier'].run(), true);
  assert.equal(r.defs['history.endLater'].run(), true);
  c = r.store.get().history.roll.cut;
  assert.deepEqual([c.startCut, c.endCut, c.cut], [1, 0, true]);
  // To the limit: at least one beat stays.
  for (let i = 0; i < 20; i++) r.hist.cut('startLater');
  c = r.store.get().history.roll.cut;
  assert.equal(c.canStartLater, false);
  assert.equal(r.isOn('history.startLater'), false);
  assert.match(r.defs['history.startLater'].whyNot(), /At least one beat has to stay/);
  for (let i = 0; i < 20; i++) r.hist.cut('endEarlier');
  c = r.store.get().history.roll.cut;
  assert.ok(c.to - c.from >= 500 - 1e-6);
  r.defs['history.back'].run();
  assert.equal(r.hist.cut('startLater'), false);
  assert.match(r.last(), /Open a take first/);
  r.cap.dispose(); r.hist.dispose();
});

test('history save: the cut take as MIDI, time 0 at the new start, held notes let go at the cut, the file as long as the cut', async () => {
  const r = rig();
  // A note held across the end cut: 66 from 13000 to 13900.
  for (let i = 0; i < 6; i++) { r.play(10000 + i * 500, [0x90, 60 + i, 100]); r.play(10000 + i * 500 + 200, [0x80, 60 + i, 0]); }
  r.play(13000, [0x90, 66, 100]); r.play(13900, [0x80, 66, 0]);
  r.at(19000); r.cap._tick();
  r.hist.openRoll();
  r.hist.cut('startLater'); r.hist.cut('endEarlier');   // keep 10500 .. 13500 (beats 2-7)
  const c = r.store.get().history.roll.cut;
  assert.deepEqual([c.from, c.to], [10500, 13500]);
  const out = await r.defs['history.saveCut'].run();
  assert.ok(out?.path.endsWith('.mid'));
  const s = r.saved.at(-1);
  assert.equal(s.subdir, 'Captures');
  assert.match(s.name, /^Orba 2026-12-08 \d\d-00-10 \(take 1, beats 2-7\)\.mid$/);
  const f = smfOf(s);
  const notes = allNotes(f);
  assert.deepEqual(notes.map(n => [n.note, n.start, n.end]), [[61, 0, 192], [62, 480, 672], [63, 960, 1152], [64, 1440, 1632], [65, 1920, 2112], [66, 2400, 2880]],
    'beat 2 is tick 0; 66 held past the cut ends there (13500 = tick 2880)');
  assert.ok(f.tracks.every(t => t.endTick === 2880), 'the file lasts exactly the 6 kept beats');
  assert.match(f.tracks[0].name, /take 1, beats 2-7/);
  // Uncut: the whole take, as the plain Save gives it.
  r.hist.cut('startEarlier'); r.hist.cut('endLater');
  await r.hist.saveCut();
  assert.match(r.saved.at(-1).name, /\(take 1\)\.mid$/);
  const plain = await r.cap.saveTake(1);
  assert.deepEqual(allNotes(smfOf(r.saved.at(-1))).map(n => [n.note, n.start, n.end]), allNotes(smfOf(r.saved.at(-2))).map(n => [n.note, n.start, n.end]));
  assert.ok(plain);
  r.cap.dispose(); r.hist.dispose();
});

test('history replay: the cut take through device.sendToPart only, from the cut, ended by Stop with note-offs and panic', () => {
  const r = rig();
  playBeats(r);
  r.hist.openRoll();
  r.hist.cut('startLater'); r.hist.cut('startLater'); r.hist.cut('endEarlier');   // 11000 .. 13500
  const t0 = r.now();
  assert.equal(r.defs['history.replayCut'].run(), true);
  assert.equal(r.cap.isReplaying(), true);
  assert.equal(r.store.get().capture.replaying, 1);
  for (let i = 0; i < 80; i++) { r.at(r.now() + 25); r.cap._pump(); }   // 2 s: every kept note has gone out, the replay still runs
  const ons = r.device.sent.filter(x => (x.bytes[0] & 0xf0) === 0x90 && x.bytes[2] > 0);
  assert.deepEqual(ons.filter(x => x.part === 'lead').map(x => x.bytes[1]), [62, 63, 64, 65, 66], 'beats 3..7 only');
  assert.equal(ons[0].ts - (t0 + 60), 0, 'the first kept note plays first, at once');
  assert.ok(r.device.sent.every(x => x.bytes[0] >> 4 >= 8 && (x.bytes[0] & 0x0f) === 0), 'channel 1 on each part’s own port, as replay() sends');
  assert.equal(r.cap.stopReplay(), true);
  assert.ok(r.device.panics >= 1);
  assert.equal(r.cap.isReplaying(), false);
  // Not connected: refused with the reason.
  r.device.status = 'searching';
  assert.equal(r.isOn('history.replayCut'), false);
  assert.match(r.defs['history.replayCut'].whyNot({ device: { status: 'searching' } }), /Connect your Orba 2/);
  assert.equal(r.hist.replayCut(), false);
  r.cap.dispose(); r.hist.dispose();
});

test('history loop pass: no loop length known -> the last 4 bars at today’s tempo, and the status says so', async () => {
  const r = rig({ state: { tempo: 12000 } });
  for (let i = 0; i < 40; i++) { r.play(10000 + i * 250, [0x98, 36 + (i % 4), 100]); r.play(10000 + i * 250 + 100, [0x88, 36 + (i % 4), 0]); }
  r.at(20000);
  const out = await r.defs['history.loopPass'].run();
  assert.equal(out.pass.known, false);
  assert.deepEqual([out.pass.from, out.pass.to, out.pass.bars], [12000, 20000, 4]);
  const s = r.saved.at(-1);
  assert.match(s.name, /\(loop pass, 4 bars\)\.mid$/);
  const f = smfOf(s);
  const notes = allNotes(f);
  assert.equal(notes.length, 32, 'the notes of 12000..20000');
  assert.equal(notes[0].start, 0);
  assert.ok(f.tracks.every(t => t.endTick === 7680), '4 bars of 480 ticks a beat');
  assert.equal(f.tracks[1].name, 'Bass');
  assert.match(r.last(), /does not know this loop’s length \(it learns it from Timed record in this session\), so it saved the last 4 bars at 120 BPM/);
  assert.equal(r.statuses.at(-1)[1], 'warn');
  r.cap.dispose(); r.hist.dispose();
});

test('history loop pass: the looper’s loop and where it started (Timed record) -> exactly the last whole pass', async () => {
  const subs = new Set();
  const looper = { state: { phase: 'idle', loop: null }, subscribe(fn) { subs.add(fn); return () => subs.delete(fn); } };
  const emit = s => { looper.state = { ...looper.state, ...s }; for (const fn of subs) fn({ ...looper.state }); };
  const r = rig({ looper, state: { tempo: 12000 } });
  emit({ phase: 'countin', kind: 'timed', startAt: 9000 });
  emit({ phase: 'recording', kind: 'timed', startAt: 10000 });
  emit({ phase: 'closing', kind: 'timed' });
  emit({ phase: 'closing', kind: 'timed', loop: { bars: 1, beats: 4, part: 'bass', partName: 'Bass', bpm: 120 } });
  emit({ phase: 'idle', kind: null });
  await Promise.resolve();
  assert.deepEqual(r.hist.anchor, { at: 10000, bpm: 120 });
  assert.deepEqual(r.store.get().history.loop, { known: true, bars: 1, aligned: true });
  for (let i = 0; i < 40; i++) { r.play(10000 + i * 250, [0x98, 40, 100]); r.play(10000 + i * 250 + 100, [0x88, 40, 0]); }
  r.at(17300);
  const out = await r.hist.saveLoopPass();
  assert.deepEqual([out.pass.known, out.pass.aligned, out.pass.from, out.pass.to], [true, true, 14000, 16000]);
  assert.equal(allNotes(smfOf(r.saved.at(-1))).length, 8);
  assert.match(r.last(), /^Saved one loop pass: 1 bar at 120 BPM, 8 notes, as Orba .+\(loop pass, 1 bar\)\.mid in Documents › Orba 2 Studio › Captures\.$/);
  // Anything else pressing Play, Pause or Record: where the loop is is not known any more.
  r.device.emit('transport', 'playPause');
  assert.equal(r.hist.anchor, null);
  r.at(17500);
  const out2 = await r.hist.saveLoopPass();
  assert.deepEqual([out2.pass.aligned, out2.pass.from, out2.pass.to], [false, 15500, 17500]);
  assert.match(r.last(), /may start in the middle of the loop/);
  // An erased loop: back to the fallback.
  emit({ loop: null });
  assert.deepEqual(r.store.get().history.loop, { known: false, bars: null, aligned: false });
  r.cap.dispose(); r.hist.dispose();
});

test('history loop pass: nothing came from the Orba -> nothing saved, said plainly', async () => {
  const r = rig();
  r.at(30000);
  assert.equal(await r.hist.saveLoopPass(), null);
  assert.equal(r.saved.length, 0);
  assert.match(r.last(), /No notes came from the Orba in the last 4 bars \(8 s\)\. Is a loop playing\?/);
  r.cap.dispose(); r.hist.dispose();
});

/** A stand-in recorder: start/stop on the same fake clock; blocks pushed by the test. */
function fakeRecorder(r, { inputs = [{ id: 'a', label: 'Line in (Realtek)' }, { id: 'b', label: 'USB mic' }], fail = null } = {}) {
  const rec = { calls: [], running: false, simulated: false, cb: null, frames: 0 };
  rec.listInputs = async () => { rec.calls.push('list'); if (typeof inputs === 'function') return inputs(); return inputs.map(x => ({ ...x })); };
  rec.start = async (id, cb) => {
    rec.calls.push(['start', id]);
    if (fail) throw Object.assign(new Error(fail), { name: 'NotAllowedError' });
    rec.running = true; rec.cb = cb; rec.startedAt = r.now(); rec.frames = 0;
    return { rate: 48000, channels: 2 };
  };
  rec.block = (frames, peak = 0.3) => { rec.frames += frames; rec.cb.onBlock({ frames: rec.frames, peak, clipped: peak >= 0.999, elapsedMs: rec.frames / 48 }); };
  rec.stop = async () => {
    rec.calls.push('stop'); rec.running = false;
    const n = rec.frames;
    const ch0 = new Int16Array(n).fill(100), ch1 = new Int16Array(n).fill(-100);
    return { chunks: n ? [[ch0, ch1]] : [], channels: 2, frames: n, sampleRate: 48000, startedAt: rec.startedAt, stoppedAt: rec.startedAt + n / 48, clipped: false };
  };
  rec.takeNow = () => { rec.calls.push('takeNow'); rec.running = false; const n = rec.frames; return { chunks: [[new Int16Array(n), new Int16Array(n)]], channels: 2, frames: n, sampleRate: 48000, startedAt: rec.startedAt, stoppedAt: rec.startedAt + n / 48 }; };
  rec.cancel = async () => { rec.calls.push('cancel'); };
  return rec;
}

test('history recorder: inputs listed, one picked and kept in settings, Record then Stop saves a WAV and a MIDI of the same name', async () => {
  let rec;
  const r = rig({ recorder: { listInputs: (...a) => rec.listInputs(...a), start: (...a) => rec.start(...a), stop: (...a) => rec.stop(...a), takeNow: () => rec.takeNow(), cancel: () => rec.cancel() } });
  rec = fakeRecorder(r);
  await r.defs['history.recorder'].run();
  let q = r.store.get().history.rec;
  assert.equal(r.store.get().history.mode, 'record');
  assert.deepEqual(q.inputs.map(i => i.label), ['Line in (Realtek)', 'USB mic']);
  assert.equal(q.inputId, 'a', 'the first is picked when none was before');
  assert.equal(r.defs['history.pickInput'].run({ id: 'b' }), true);
  assert.equal(r.settings().historyInputId, 'b');
  assert.equal(r.hist.pickInput('zzz'), false);
  assert.match(r.last(), /not in the list any more/);
  r.at(20000);
  assert.equal(await r.defs['history.recToggle'].run(), true);
  assert.deepEqual(rec.calls.at(-1), ['start', 'b']);
  q = r.store.get().history.rec;
  assert.deepEqual([q.phase, q.label, q.number], ['recording', 'USB mic', 1]);
  assert.equal(r.escapes.length, 0, 'Esc does not leave a running recording');
  assert.equal(r.defs['history.back'].enabled(), false);
  assert.equal(r.hist.back(), false);
  assert.equal(r.hist.pickInput('a'), false, 'the input cannot change while recording');
  // Notes played meanwhile, and 1.5 s of sound.
  r.play(20100, [0x90, 60, 100]); r.play(20600, [0x80, 60, 0]); r.play(21000, [0x9f, 48, 90]); r.play(21400, [0x8f, 48, 0]);
  rec.block(48000); rec.block(24000);
  q = r.store.get().history.rec;
  assert.deepEqual([q.notes, Math.round(q.elapsedMs)], [2, 1500]);
  r.at(21500);
  const s = await r.defs['history.recStop'].run();
  assert.equal(s.stem, 'Orba 2026-12-08 ' + s.stem.slice(16, 24) + ' (recording 1)');
  const wav = r.saved.find(x => x.name.endsWith('.wav'));
  const mid = r.saved.find(x => x.name.endsWith('.mid'));
  assert.equal(wav.name.replace(/\.wav$/, ''), mid.name.replace(/\.mid$/, ''), 'the same name stem');
  assert.equal(wav.subdir, 'Captures'); assert.equal(mid.subdir, 'Captures');
  assert.ok(wav.data instanceof Uint8Array && !wav.encoding, 'raw bytes over IPC');
  const v = new DataView(wav.data.buffer);
  assert.deepEqual([v.getUint16(22, true), v.getUint32(24, true), v.getUint16(34, true), v.getUint32(40, true)], [2, 48000, 16, 72000 * 4]);
  const f = smfOf(mid);
  assert.deepEqual(allNotes(f).map(n => [n.note, n.start, n.end]), [[60, 96, 576], [48, 960, 1344]], 'time 0 = the start of the sound');
  assert.ok(f.tracks.every(t => t.endTick === 1440), 'the MIDI file is as long as the WAV (1.5 s)');
  assert.match(r.last(), /^Saved Orba .+ \(recording 1\)\.wav \(0:01\) and Orba .+ \(recording 1\)\.mid \(2 notes\) in Documents › Orba 2 Studio › Captures\.$/);
  q = r.store.get().history.rec;
  assert.deepEqual([q.phase, q.lastSaved.notes, q.lastSaved.seconds], ['idle', 2, 1.5]);
  assert.equal(r.escapes.length, 1, 'Esc goes back again');
  await r.defs['history.showSaved'].run();
  assert.ok(r.saved.revealed.endsWith('(recording 1).wav'));
  r.cap.dispose(); r.hist.dispose();
  assert.ok(rec.calls.includes('cancel'));
});

test('history recorder: no notes -> a WAV only; no sound -> nothing; a refused input -> a plain sentence; the 10 minute limit stops it', async () => {
  let rec;
  const proxy = { listInputs: () => rec.listInputs(), start: (...a) => rec.start(...a), stop: () => rec.stop(), takeNow: () => rec.takeNow(), cancel: () => rec.cancel() };
  const r = rig({ recorder: proxy });
  rec = fakeRecorder(r);
  await r.hist.openRecorder();
  await r.hist.recStart();
  rec.block(4800);
  await r.hist.recStop();
  assert.deepEqual(r.saved.map(x => x.name.slice(-4)), ['.wav']);
  assert.match(r.last(), /no notes were played, so there is no MIDI file/);
  await r.hist.recStart();
  await r.hist.recStop();
  assert.equal(r.saved.length, 1, 'no sound: nothing saved');
  assert.match(r.last(), /No sound came from the input/);
  // The limit: the recorder says it is full; the engine stops and saves by itself.
  await r.hist.recStart();
  rec.block(4800);
  rec.cb.onLimit();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await new Promise(res => setImmediate(res));
  assert.equal(r.store.get().history.rec.phase, 'idle');
  assert.match(r.last(), /reached 10 minutes and stopped by itself/);
  // Windows refuses the microphone.
  rec = fakeRecorder(r, { fail: 'Windows did not let the app use the sound input.' });
  assert.equal(await r.hist.recStart(), false);
  assert.equal(r.store.get().history.rec.phase, 'idle');
  assert.match(r.last(), /Windows did not let the app use the sound input/);
  r.cap.dispose(); r.hist.dispose();
});

test('history recorder: no inputs at all, an input list that fails, and W from another screen only opens the recorder', async () => {
  let rec;
  const proxy = { listInputs: () => rec.listInputs(), start: (...a) => rec.start(...a), stop: () => rec.stop(), cancel: () => rec.cancel() };
  const r = rig({ recorder: proxy });
  rec = fakeRecorder(r, { inputs: [] });
  await r.hist.lookInputs();
  assert.match(r.store.get().history.rec.problem, /No sound input was found/);
  assert.equal(r.isOn('history.recStart'), false);
  rec = fakeRecorder(r, { inputs: () => { throw Object.assign(new Error('x'), { name: 'NotAllowedError' }); } });
  await r.hist.lookInputs();
  assert.match(r.store.get().history.rec.problem, /Let desktop apps access your microphone/);
  rec = fakeRecorder(r);
  r.hist.back();
  assert.equal(r.store.get().history.mode, 'list');
  assert.equal(await r.hist.recToggle(), false, 'the first W shows the recorder');
  assert.equal(r.store.get().history.mode, 'record');
  assert.equal(rec.calls.filter(c => c[0] === 'start').length, 0, 'nothing recording yet');
  r.cap.dispose(); r.hist.dispose();
});

test('history recorder: the window closes during a recording -> what is there is saved at once', async () => {
  let rec;
  const proxy = { listInputs: () => rec.listInputs(), start: (...a) => rec.start(...a), stop: () => rec.stop(), takeNow: () => rec.takeNow(), cancel: () => rec.cancel() };
  const r = rig({ recorder: proxy });
  rec = fakeRecorder(r);
  await r.hist.openRecorder();
  await r.hist.recStart();
  rec.block(9600);
  r.hist._pagehide();
  assert.ok(rec.calls.includes('takeNow'));
  await new Promise(res => setImmediate(res));
  assert.equal(r.saved.filter(x => x.name.endsWith('.wav')).length, 1, 'the WAV request went out');
  r.cap.dispose(); r.hist.dispose();
});

test('history: viewGone closes the roll, keeps a running recording and says so', async () => {
  let rec;
  const proxy = { listInputs: () => rec.listInputs(), start: (...a) => rec.start(...a), stop: () => rec.stop(), cancel: () => rec.cancel() };
  const r = rig({ recorder: proxy });
  rec = fakeRecorder(r);
  playBeats(r);
  r.hist.openRoll();
  r.hist.viewGone();
  assert.equal(r.store.get().history.mode, 'list');
  await r.hist.openRecorder();
  await r.hist.recStart();
  r.hist.viewGone();
  assert.equal(r.store.get().history.mode, 'record');
  assert.match(r.last(), /Still recording the sound from Line in \(Realtek\)/);
  r.cap.dispose(); r.hist.dispose();
});

// ---- the files around it ----------------------------------------------------------------------------------------
test('wiring: engine order, the stylesheet, the view hooks, panic, and the recorder never plays what it records', () => {
  const idx = src('renderer/engines/index.js');
  // merged 2026-12-08: the history engine comes right after the engines it uses (capture, looper), before the bridge.
  assert.match(idx, /scenesEngine, addsoundEngine,\s*historyEngine,/);
  assert.ok(idx.indexOf('historyEngine,') < idx.lastIndexOf('bridgeEngine]'), 'before the bridge');
  const html = src('renderer/index.html');
  assert.ok(html.indexOf('./look.css') < html.indexOf('./history.css'), 'history.css after look.css');
  const css = src('renderer/history.css').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const rule of css.split('}').map(x => x.trim()).filter(x => x && !x.startsWith('@media') && !x.startsWith(':root'))) {
    const sel = rule.replace(/^@media[^{]*\{\s*/, '').split('{')[0].trim();
    if (sel) assert.ok(sel.split(',').every(p => p.trim().startsWith('#main')), `#main-prefixed: ${sel}`);
  }
  assert.doesNotMatch(css, /border-radius|box-shadow|text-shadow|filter:|#a58ff3|purple|violet/i, 'square, flat, no purple');
  const view = src('renderer/views/capture.js');
  assert.match(view, /import \{ historyEntry, historyTakeCell, mountHistory \} from '\.\.\/history-view\.js';/);
  assert.match(view, /offs\.push\(mountHistory\(el, ctx\)\);/);
  const hv = src('renderer/history-view.js');
  assert.doesNotMatch(hv, /'data-action':/, 'sub-screen buttons are ui.actionButton or plain buttons, never hand-made action buttons');
  // Panic: the cut replay is the capture engine's replay, which panicNow() already stops.
  assert.match(src('renderer/app.js'), /const cap = ctx\.engines\.capture; if \(cap\?\.isReplaying\?\.\(\)\) cap\.stopReplay\(\);/);
  const recSrc = src('renderer/history-rec.js');
  assert.match(recSrc, /sink\.gain\.value = 0;/);
  assert.match(recSrc, /echoCancellation: false, noiseSuppression: false, autoGainControl: false/);
  assert.match(recSrc, /video: false/);
  assert.match(recSrc, /d\.kind === 'audioinput'/);
  // Notes reach the Orba only through device.sendToPart (the capture engine's replay); no SysEx, no registers here.
  for (const f of ['renderer/engines/history.js', 'renderer/history-view.js', 'renderer/history-rec.js', 'renderer/history-math.js', 'renderer/history-worklet.js']) {
    const t = src(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(t, /sendToPart|sysex|\[0xf0|registers\.js|device\.set\(|device\.transport\(|device\.send\(/i, f);
  }
});
