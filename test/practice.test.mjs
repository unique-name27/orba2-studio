// Practice: chord names per scale, pad notes per part, the speed trainer, the ear game, the arpeggiator and the
// beats (with a fake clock), and the panic stop. Nothing here talks to an Orba: the device is a fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  KIT_NOTES, STANDARD_SHAPES, parseChordShapes, shapeKindFor, chordNotes, chordSymbol, pcsKey, padNotes, chordPads, padNames,
  speedConfig, speedProblem, nextTempo, speedSteps, createSpeedTrainer, createEarGame, arpOrder, stepMs, BEATS, beatNotes,
  createStepClock,
} from '../src/renderer/practice-core.js';
import { createPractice, PAD_KEYS, NOT_CHECKED } from '../src/renderer/engines/practice.js';

const src = p => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const flush = () => new Promise(r => setImmediate(r));

/** Fake timers: advance(ms) runs every timer due, in time order. */
function fakeClock(start = 1000) {
  let T = start, seq = 0;
  const timers = new Map();
  const add = (fn, ms, rep) => { const id = ++seq; timers.set(id, { at: T + Math.max(0, ms), fn, ms: Math.max(1, ms), rep }); return id; };
  return {
    now: () => T,
    setTimeout: (fn, ms) => add(fn, ms, false), clearTimeout: id => timers.delete(id),
    setInterval: (fn, ms) => add(fn, ms, true), clearInterval: id => timers.delete(id),
    pending: () => timers.size,
    advance(ms) {
      const end = T + ms;
      for (;;) {
        let next = null;
        for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t];
        if (!next) break;
        const [id, t] = next;
        T = t.at;
        if (t.rep) t.at += t.ms; else timers.delete(id);
        t.fn();
      }
      T = end;
    },
  };
}

/** A fake ctx: device (records sendToPart and set), store, actions, ui, settings. */
function rig({ state = {}, status = 'ready', mode = 'control', library = [], readPreset = null } = {}) {
  const clock = fakeClock();
  const handlers = new Map();
  const device = {
    status, mode, held: null, padTables: null,
    state: { tempo: 12000, key: 24, scale: 0, midiMode: 0, activePart: 0, chordName: 'Orba 2 Chord', ...state },
    sent: [], sets: [],
    on(ev, fn) { if (!handlers.has(ev)) handlers.set(ev, new Set()); handlers.get(ev).add(fn); return () => handlers.get(ev).delete(fn); },
    emit(ev, ...a) { for (const fn of handlers.get(ev) || []) fn(...a); },
    sendToPart(part, bytes, at) { if (this.held) return false; const b = [...bytes]; const off = (b[0] & 0xf0) === 0x80; if (this.status !== 'ready' && !off) return false; this.sent.push({ part, bytes: b, at: at ?? clock.now() }); return true; },
    async set(id, v, opts) { this.sets.push({ id, v, opts }); this.state[id] = v; return v; },
  };
  let st = { device: { status, mode, state: device.state }, settings: { practice: {} }, library: { presets: library }, ui: { view: 'practice' } };
  const subs = new Set();
  const store = { get: () => st, set(p) { st = { ...st, ...p }; for (const fn of subs) fn(st, new Set(Object.keys(p))); }, subscribe(fn) { subs.add(fn); return () => subs.delete(fn); } };
  const defs = new Map();
  const statuses = [];
  const actions = {
    define(d) { defs.set(d.id, { external: true, ...d }); },
    get: id => defs.get(id),
    run: async (id, args = {}) => defs.get(id).run(args),
  };
  const tones = [];
  const ctx = {
    device, store, actions, flags: {}, engines: {},
    ui: { status: (t, l = 'info') => statuses.push({ t, l }) },
    host: { readPreset: readPreset || (async () => null) },
    settings: { get: () => st.settings, save: patch => { st = { ...st, settings: { ...st.settings, ...patch } }; } },
  };
  const eng = createPractice(ctx, { ...clock, rng: () => 0.3, tone: { play: n => { tones.push(n); return true; }, stop: () => tones.push('stop') } });
  ctx.engines.practice = eng;
  const midi = bytes => device.emit('midi', new Uint8Array(bytes), clock.now());
  return { ctx, eng, device, store, defs, statuses, clock, tones, midi };
}
const ons = sent => sent.filter(s => (s.bytes[0] & 0xf0) === 0x90 && s.bytes[2] > 0);
const offs = sent => sent.filter(s => (s.bytes[0] & 0xf0) === 0x80);

// ---- chord names ---------------------------------------------------------------------------------

test('chord names: C Major and A Natural Minor follow the factory chord lists; pad 7 in Major is G, not B dim', () => {
  assert.equal(shapeKindFor(0), 'major');
  assert.equal(shapeKindFor(1), 'minor');
  for (let s = 2; s <= 10; s++) assert.equal(shapeKindFor(s), null, `scale ${s}: not known`);
  assert.deepEqual(chordPads({ root: 0, scale: 0 }).map(c => c.symbol), ['C', 'Dm', 'Em', 'F', 'G', 'Am', 'G', 'C']);
  assert.deepEqual(chordPads({ root: 9, scale: 1 }).map(c => c.symbol), ['Am', 'G/B', 'C', 'Dm', 'Em', 'F', 'G', 'Am']);
  assert.deepEqual(chordPads({ root: 2, scale: 0 }).map(c => c.symbol), ['D', 'Em', 'F#m', 'G', 'A', 'Bm', 'A', 'D'], 'D Major');
  assert.deepEqual(chordPads({ root: 0, scale: 0 })[6].notes, [55, 59, 62, 71], 'B pad: G under B, D, B');
  assert.equal(chordPads({ root: 2, scale: 6 }), null, 'Dorian: not known');
});

test('chord names: the Play screen rows; other scales show the note each chord pad starts on', () => {
  const c = padNames({ root: 0, scale: 0 });
  assert.deepEqual(c.lead, ['C', 'D', 'E', 'G', 'A', 'C', 'D', 'E']);
  assert.deepEqual(c.bass, ['C', 'D', 'E', 'F', 'G', 'A', 'B', 'C']);
  assert.deepEqual(c.chord, ['C', 'Dm', 'Em', 'F', 'G', 'Am', 'G', 'C']);
  assert.equal(c.chordKnown, true);
  const d = padNames({ root: 2, scale: 6 });
  assert.equal(d.chordKnown, false);
  assert.deepEqual(d.chord, ['D', 'E', 'F', 'G', 'A', 'B', 'C', 'D']);
  assert.deepEqual(padNames({ root: 2, scale: 6, leadAll: true }).lead, ['D', 'E', 'F', 'G', 'A', 'B', 'C', 'D']);
  // Each part's choice (2026-12-20): the names follow it when no table was written this session; a written table wins.
  assert.deepEqual(padNames({ root: 0, scale: 0, notes: { lead: 'chromatic' } }).lead, ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G']);
  assert.deepEqual(padNames({ root: 0, scale: 0, notes: { bass: 'pentatonic' } }).bass, ['C', 'D', 'E', 'G', 'A', 'C', 'D', 'E']);
  assert.deepEqual(padNames({ root: 0, scale: 0, notes: { lead: 'chromatic' }, tables: { lead: [60, 62, 64, 67, 69, 72, 74, 76] } }).lead, ['C', 'D', 'E', 'G', 'A', 'C', 'D', 'E']);
  assert.deepEqual(padNames({ root: 0, scale: 0, notes: {} }).lead, padNames({ root: 0, scale: 0 }).lead, 'no Lead choice: the Orba\'s own 5');
  assert.deepEqual(padNames({ root: 0, scale: 4 }).chord, ['C', 'D', 'E', 'G', 'A', 'C', 'D', 'E'], 'Major Pentatonic: notes only');
});

test('chord symbols: triads, sevenths, slash chords, and null for odd sets', () => {
  assert.equal(chordSymbol([59, 62, 65]), 'Bdim');
  assert.equal(chordSymbol([60, 64, 67, 71]), 'Cmaj7');
  assert.equal(chordSymbol([62, 65, 69, 72]), 'Dm7');
  assert.equal(chordSymbol([50, 55, 59, 65]), 'G7/D');
  assert.equal(chordSymbol([64, 67, 72]), 'C/E');
  assert.equal(chordSymbol([60, 67]), 'C5');
  assert.equal(chordSymbol([60]), null);
  assert.equal(chordSymbol([60, 61, 62]), null);
  assert.equal(pcsKey([48, 55, 60, 64]), '0,4,7');
  assert.deepEqual(chordNotes(48, [0, 7, 12, 16]), [48, 55, 60, 64]);
  assert.deepEqual(chordNotes(57, [0, 3, 7, 0]), [57, 60, 64], 'a repeated 0 is one note');
});

test('chord shapes from a sound: parsed from its ChordModifierParams; a sound with seventh chords names them', () => {
  const xml = `<SoundPreset>\r\n      <ChordModifierParams majorChordList="0, 11, 16, 19; 0, 10, 15, 19; 0, 10, 15, 19; 0, 4, 11, 19; 0, -5, 4, 10; 0, 3, 10, 19; 0, 6, 8, 15; 0, 4, 9, 14; "\r\n                           minorChordList="0, 10, 15, 19; 0, 6, 10, 15; 0, 11, 16, 19; 0, 10, 15, 19; 0, 3, 10, 19; 0, 4, 11, 19; 0, 4, 7, 10; 0, 3, 7, 12; "/>`;
  const sh = parseChordShapes(xml);
  assert.equal(sh.major.length, 8);
  assert.deepEqual(sh.major[4], [0, -5, 4, 10]);
  const names = chordPads({ root: 0, scale: 0, shapes: sh }).map(c => c.symbol);
  assert.deepEqual(names.slice(0, 5), ['Cmaj7', 'Dm7', 'Em7', 'Fmaj7', 'G7/D']);
  assert.equal(parseChordShapes('<PresetEntry/>'), null);
  assert.equal(parseChordShapes('<ChordModifierParams majorChordList="0, 4, 7;" minorChordList="0, 3, 7;"/>'), null, 'not 8 pads');
  assert.equal(STANDARD_SHAPES.major.length, 8);
  assert.equal(STANDARD_SHAPES.minor.length, 8);
});

test('the engine reads the loaded Chord sound’s lists from the PC library when it has that sound', async () => {
  const xml = '<ChordModifierParams majorChordList="0, 11, 16, 19; 0, 10, 15, 19; 0, 10, 15, 19; 0, 4, 11, 19; 0, -5, 4, 10; 0, 3, 10, 19; 0, 6, 8, 15; 0, 4, 9, 14;" minorChordList="0, 10, 15, 19; 0, 6, 10, 15; 0, 11, 16, 19; 0, 10, 15, 19; 0, 3, 10, 19; 0, 4, 11, 19; 0, 4, 7, 10; 0, 3, 7, 12;"/>';
  const asked = [];
  const r = rig({ state: { chordName: '7th Chords' }, library: [{ part: 'chord', name: '7th Chords', fileName: '7thChords_557b67d0994149f78cc7e98a4f654b6f.artipreset' }],
    readPreset: async (part, f) => { asked.push([part, f]); return xml; } });
  await flush(); await flush();
  assert.deepEqual(asked, [['chord', '7thChords_557b67d0994149f78cc7e98a4f654b6f.artipreset']]);
  const n = r.eng.padNames();
  assert.equal(n.shapesFrom, 'sound');
  assert.equal(n.chord[0], 'Cmaj7');
  r.device.state.chordName = 'Orba 2 Chord';
  r.device.emit('change', 'chordName', 'Orba 2 Chord');
  assert.equal(r.eng.padNames().shapesFrom, 'common', 'a sound the library does not have: the common lists');
  assert.equal(r.eng.padNames().chord[0], 'C');
});

// ---- pad notes per part ------------------------------------------------------------------------------

test('pad notes: Lead, Chord, Bass from the pad tables; Drum from the kit tuning', () => {
  assert.deepEqual(KIT_NOTES, [36, 38, 42, 49, 43, 45, 51, 70]);
  assert.deepEqual(padNotes('drum'), KIT_NOTES);
  assert.deepEqual(padNotes('lead', { root: 0, scale: 0 }), [60, 62, 64, 67, 69, 72, 74, 76]);
  assert.deepEqual(padNotes('chord', { root: 0, scale: 0 }), [48, 50, 52, 53, 55, 57, 59, 60]);
  assert.deepEqual(padNotes('bass', { root: 2, scale: 1 }), [50, 52, 53, 55, 57, 58, 60, 62]);
  assert.deepEqual(padNotes('lead', { root: 0, scale: 6, leadAll: true }), [60, 62, 63, 65, 67, 69, 70, 72]);
  const written = { lead: [61, 63, 65, 68, 70, 73, 75, 77] };
  assert.deepEqual(padNotes('lead', { root: 0, scale: 0, tables: written }), written.lead, 'the tables the app wrote win');
});

test('the 8 PC pads send the active part’s pad note, with a note-off after it; keys Shift+1..8, external', () => {
  const r = rig({ state: { activePart: 3 } });   // Drum
  // merged 2026-12-08: Shift+1..8 (S, D, G and V are other screens' keys now; the Pads screen has Num 1-8)
  assert.deepEqual(PAD_KEYS, ['Shift+Digit1', 'Shift+Digit2', 'Shift+Digit3', 'Shift+Digit4', 'Shift+Digit5', 'Shift+Digit6', 'Shift+Digit7', 'Shift+Digit8']);
  for (let i = 1; i <= 8; i++) {
    const d = r.defs.get(`practice.pad${i}`);
    assert.deepEqual(d.keys, [PAD_KEYS[i - 1]]);
    assert.equal(d.external, true, 'the Remote, hotkeys and auto-click tools may play');
    assert.ok(!d.danger && !d.noKey);
  }
  r.eng.playPad(3);
  assert.deepEqual(r.device.sent.map(s => [s.part, s.bytes]), [['drum', [0x90, 49, 127]]]);
  r.clock.advance(200);
  assert.deepEqual(r.device.sent.at(-1).bytes, [0x80, 49, 0]);
  r.device.state.activePart = 1;                   // Chord: its pad note
  r.eng.playPad(1);
  assert.deepEqual(r.device.sent.at(-1), { part: 'chord', bytes: [0x90, 50, 127], at: r.clock.now() });
  r.eng.playPad(1);                                // again before the off: off first, then on
  assert.deepEqual(r.device.sent.slice(-2).map(s => s.bytes), [[0x80, 50, 0], [0x90, 50, 127]]);
  r.device.status = 'searching';
  assert.throws(() => r.eng.playPad(0), /Connect your Orba 2 first/);
  r.device.status = 'ready'; r.device.held = 'Sending a sound';
  assert.throws(() => r.eng.playPad(0), /busy: Sending a sound/);
});

// ---- speed trainer -------------------------------------------------------------------------------------

test('speed steps: +2 up to the target, never past it; settings stay in range', () => {
  const cfg = speedConfig({ start: 80, target: 89, step: 2, unit: 'loops', every: 2 });
  assert.deepEqual(speedSteps(cfg), [80, 82, 84, 86, 88, 89]);
  assert.equal(nextTempo(88, cfg), 89);
  assert.deepEqual(speedConfig({}), { start: 80, target: 120, step: 2, unit: 'loops', every: 2 });
  assert.deepEqual(speedConfig({ start: 10, target: 999, step: 50, unit: 'minutes', every: 99 }), { start: 50, target: 200, step: 10, unit: 'minutes', every: 10 });
  assert.match(speedProblem(speedConfig({ start: 120, target: 100 })), /higher than/);
  assert.equal(speedProblem(cfg), null);
});

test('speed trainer clock: every 2 loops of 4 bars at the tempo it set; every N minutes; stop gives the old tempo', async () => {
  const c = fakeClock(0);
  const set = [];
  const t = createSpeedTrainer({ now: c.now, setTempo: async b => { set.push(b); } });
  await t.start({ start: 60, target: 64, step: 2, unit: 'loops', every: 2 }, { beforeBpm: 120, loopBars: 4 });
  assert.deepEqual(set, [60]);
  // 2 loops x 4 bars x 4 beats = 32 beats = 32 s at 60 BPM.
  c.advance(31900); assert.equal(await t.tick(), null);
  c.advance(200); assert.equal(await t.tick(), 62);
  assert.equal(t.info().bpm, 62);
  c.advance(30000); assert.equal(await t.tick(), null, '32 beats at 62 BPM take 31 s');
  c.advance(1000); assert.equal(await t.tick(), 64);
  assert.equal(t.info().atTarget, true);
  c.advance(60000); assert.equal(await t.tick(), null, 'stays at the target');
  assert.equal(t.stop(), 120);
  assert.equal(t.running, false);
  const m = createSpeedTrainer({ now: c.now, setTempo: async b => { set.push(b); } });
  await m.start({ start: 100, target: 110, step: 5, unit: 'minutes', every: 1 }, { beforeBpm: 90 });
  c.advance(59000); assert.equal(await m.tick(), null);
  c.advance(1000); assert.equal(await m.tick(), 105);
  await assert.rejects(m.start({ start: 120, target: 100 }), /higher than/);
});

test('speed trainer in the engine: writes the tempo register without journal entries; Stop puts the tempo from before Start back', async () => {
  const r = rig({ state: { tempo: 12000 } });
  await r.ctx.actions.run('practice.speedSet', { start: 80, target: 84, step: 2, unit: 'loops', every: 1 });
  await r.eng.speedStart();
  assert.deepEqual(r.device.sets, [{ id: 'tempo', v: 8000, opts: { journal: false } }]);
  // 1 loop of 4 bars = 16 beats = 12 s at 80 BPM.
  r.clock.advance(12250); await flush();
  assert.deepEqual(r.device.sets.at(-1), { id: 'tempo', v: 8200, opts: { journal: false } });
  assert.equal(r.eng.snapshot().speed.bpm, 82);
  r.clock.advance(60000); await flush();
  assert.equal(r.device.sets.at(-1).v, 8400);
  assert.equal(await r.eng.speedStop(), true);
  assert.deepEqual(r.device.sets.at(-1), { id: 'tempo', v: 12000, opts: { journal: false } }, 'back to 120 BPM');
  assert.match(r.statuses.at(-1).t, /Tempo back to 120 BPM/);
  const n = r.device.sets.length;
  r.clock.advance(60000); await flush();
  assert.equal(r.device.sets.length, n, 'nothing more after Stop');
  r.device.mode = 'observe';
  await assert.rejects(r.eng.speedStart(), /Orba Control enabled/);
});

test('speed trainer: losing the Orba stops it and says the tempo was not put back', async () => {
  const r = rig();
  await r.eng.speedStart();
  r.device.status = 'searching';
  r.device.emit('status', 'searching');
  assert.equal(r.eng.snapshot().speed, null);
  assert.match(r.statuses.at(-1).t, /not put back/);
});

// ---- ear game -----------------------------------------------------------------------------------------

test('ear game scoring: any octave of the note counts, only the first answer counts, no repeat twice in a row', () => {
  let x = 0;
  const g = createEarGame({ rng: () => [0.5, 0.5, 0.1, 0.9][x++ % 4] });
  const lead = [60, 62, 64, 67, 69, 72, 74, 76];
  const r1 = g.newNote('lead', lead);
  assert.equal(r1.kind, 'note');
  assert.equal(lead[r1.pad] % 12, r1.pc);
  assert.equal(g.answer([r1.note + 12]).right, true, 'an octave up counts');
  assert.equal(g.answer([r1.note]), null, 'only the first answer counts');
  const r2 = g.newNote('lead', lead);
  assert.notEqual(r2.pc, r1.pc, 'not the same note twice in a row');
  assert.equal(g.answer([r2.note + 1]).right, false);
  assert.deepEqual(g.score(), { right: 1, tries: 2 });
  const pads = chordPads({ root: 0, scale: 0 });
  const c = g.newChord(pads);
  assert.equal(c.kind, 'chord');
  assert.equal(g.answer([...c.notes].reverse().map(n => n - 12)).right, true, 'any order and octave');
  const c2 = g.newChord(pads);
  assert.notEqual(c2.key, c.key);
  assert.equal(g.answer([60, 63, 67]).right, c2.key === '0,3,7');
  g.reset();
  assert.deepEqual(g.score(), { right: 0, tries: 0 });
  assert.equal(g.round, null);
});

test('ear game in the engine: plays the tone on the PC, hears the answer from the Orba’s Lead channel, ignores its own echo', () => {
  const r = rig();
  const round = r.eng.earNext();
  assert.deepEqual(r.tones.at(-1), [round.note], 'the PC plays the note');
  assert.equal(r.device.sent.length, 0, 'nothing goes to the Orba');
  r.midi([0x98, round.note, 90]);                       // Bass channel: not the Lead pads
  assert.equal(r.eng.snapshot().ear.result, null);
  r.midi([0x90, round.note + 12, 90]);                  // Lead, an octave up
  const res = r.eng.snapshot().ear;
  assert.equal(res.result.right, true);
  assert.match(res.result.text, /^Right! It was [A-G]#?, pad \d\.$/);
  assert.deepEqual(res.score, { right: 1, tries: 1 });
  // A chord round: the cluster of one Chord pad is one answer.
  r.ctx.settings.save({ practice: { ear: { mode: 'chord' } } });
  const c = r.eng.earNext();
  for (const n of c.notes) r.midi([0x9f, n, 80]);
  r.clock.advance(100);
  assert.equal(r.eng.snapshot().ear.result.right, true);
  // A wrong chord says what was played.
  const c2 = r.eng.earNext();
  const other = chordPads({ root: 0, scale: 0 }).find(p => p.key !== c2.key);
  for (const n of other.notes) r.midi([0x9f, n, 80]);
  r.clock.advance(100);
  assert.match(r.eng.snapshot().ear.result.text, new RegExp(`^Not quite: you played ${other.symbol.replace('/', '\\/')}\\. It was`));
  // Echo: a note the app itself just sent to Lead is not an answer.
  r.ctx.settings.save({ practice: { ear: { mode: 'note' } } });
  const n3 = r.eng.earNext();
  r.eng.playPad(n3.pad);                                // the app sends that Lead note
  r.midi([0x90, n3.note, 100]);                         // ...and the Orba echoes it
  assert.equal(r.eng.snapshot().ear.result, null);
  r.clock.advance(400);
  r.midi([0x90, n3.note, 100]);
  assert.equal(r.eng.snapshot().ear.result.right, true);
  // Find the chord outside Major and Natural Minor is refused with the reason.
  r.ctx.settings.save({ practice: { ear: { mode: 'chord' } } });
  r.device.state.scale = 6;
  assert.throws(() => r.eng.earNext(), /Major and Natural Minor/);
});

// ---- arpeggiator ---------------------------------------------------------------------------------------

test('arpeggio order: up, down, up and down without repeating the ends', () => {
  assert.deepEqual(arpOrder([64, 60, 67, 72], 'up'), [60, 64, 67, 72]);
  assert.deepEqual(arpOrder([64, 60, 67, 72], 'down'), [72, 67, 64, 60]);
  assert.deepEqual(arpOrder([64, 60, 67, 72], 'updown'), [60, 64, 67, 72, 67, 64]);
  assert.deepEqual(arpOrder([60, 64], 'updown'), [60, 64]);
  assert.deepEqual(arpOrder([60, 60, 64], 'up'), [60, 64]);
  assert.equal(stepMs(120, 8), 250);
  assert.equal(stepMs(120, 16), 125);
  assert.equal(stepMs(90, 8), 60000 / 90 / 2);
});

test('step clock: notes go out ahead with timestamps one step apart, each with its note-off; stop silences', () => {
  const c = fakeClock(0);
  const sent = [];
  const seq = [60, 64, 67];
  const k = createStepClock({ now: c.now, send: (p, b, at) => { sent.push({ p, b, at: at ?? c.now() }); return true; }, bpm: () => 120, part: 'lead',
    next: i => [{ note: seq[i % 3] }], lookahead: 60, later: c.setTimeout });
  k.kick(0);
  for (let t = 0; t < 1000; t += 20) { k.pump(); c.advance(20); }
  const on = ons(sent.map(s => ({ bytes: s.b, at: s.at })));
  assert.deepEqual(on.slice(0, 4).map(s => [s.bytes[1], s.at]), [[60, 0], [64, 250], [67, 500], [60, 750]]);
  const off = sent.filter(s => s.b[0] === 0x80 && s.b[1] === 60)[0];
  assert.equal(off.at, 200, 'gate: 80 % of the step');
  const before = sent.length;
  const stopped = k.stop();
  assert.ok(stopped.length >= 1);
  assert.ok(sent.slice(before).every(s => s.b[0] === 0x80), 'only note-offs after stop');
  c.advance(200);
  const n = sent.length;
  for (let t = 0; t < 500; t += 20) { k.pump(); c.advance(20); }
  assert.equal(sent.length, n, 'nothing after stop');
});

test('arpeggiator in the engine: a chord held on the Chord pads (channel 16) plays one octave up on Lead at the Orba’s tempo', () => {
  const r = rig({ state: { tempo: 12000 } });
  r.ctx.settings.save({ practice: { arp: { order: 'up', division: 16 } } });
  r.eng.arpStart();
  for (const n of [48, 52, 55]) r.midi([0x9f, n, 90]);
  r.clock.advance(600);
  const lead = ons(r.device.sent).filter(s => s.part === 'lead');
  assert.deepEqual(lead.slice(0, 4).map(s => s.bytes[1]), [60, 64, 67, 60]);
  const gaps = lead.slice(1, 4).map((s, i) => Math.round(s.at - lead[i].at));
  assert.deepEqual(gaps, [125, 125, 125], '1/16 notes at 120 BPM');
  // Releasing the chord ends the notes; the arpeggiator waits for the next chord.
  for (const n of [48, 52, 55]) r.midi([0x8f, n, 0]);
  r.clock.advance(300);
  const count = ons(r.device.sent).length;
  r.clock.advance(1000);
  assert.equal(ons(r.device.sent).length, count, 'nothing while no chord is held');
  r.midi([0x9f, 50, 90]); r.midi([0x9f, 53, 90]);
  r.clock.advance(200);
  assert.ok(ons(r.device.sent).length > count, 'a new chord starts it again');
  r.ctx.actions.run('practice.arpStop');
  assert.equal(r.eng.snapshot().arp.running, false);
});

// ---- beats -------------------------------------------------------------------------------------------

test('beat patterns: four 8-step beats on the kit’s pad notes', () => {
  assert.equal(BEATS.length, 4);
  for (const b of BEATS) {
    assert.equal(b.steps.length, 8, b.label);
    assert.ok(b.steps.flat().every(p => p >= 1 && p <= 8), b.label);
    assert.ok(b.steps.flat().includes(1) && b.steps.flat().includes(2), `${b.label}: kick and snare`);
  }
  assert.deepEqual(beatNotes(BEATS[0], 0), [36, 42]);
  assert.deepEqual(beatNotes(BEATS[0], 2), [38, 42]);
  assert.deepEqual(beatNotes(BEATS[0], 10), beatNotes(BEATS[0], 2), 'loops every 8 steps');
  assert.deepEqual(beatNotes(BEATS[3], 0), [36, 51]);
});

test('beats in the engine: 1/8 notes on the Drum part at the Orba’s tempo, accents on the beat', () => {
  const r = rig({ state: { tempo: 10000 } });   // 100 BPM: 300 ms a step
  r.eng.beatStart();
  r.clock.advance(1600);
  const drum = ons(r.device.sent).filter(s => s.part === 'drum');
  const kicks = drum.filter(s => s.bytes[1] === 36).map(s => Math.round(s.at - drum[0].at));
  assert.deepEqual(kicks.slice(0, 3), [0, 1200, 1500], 'Rock: kick on steps 1, 5 and 6');
  assert.equal(drum[0].bytes[2], 127, 'the PC plays at full strength (quiet at 100 on the real Orba)');
  assert.ok(drum.some(s => s.bytes[2] === 96));
  assert.ok(r.device.sent.every(s => s.part === 'drum'));
  r.ctx.actions.run('practice.beatStop');
  const n = r.device.sent.length;
  r.clock.advance(2000);
  assert.ok(r.device.sent.slice(n).every(s => (s.bytes[0] & 0xf0) === 0x80), 'only note-offs after Stop');
});

test('My drum kit: with a kit this app made as the Drum sound, the beats and the Drum PC pads send that kit’s notes (48-60)', () => {
  assert.deepEqual(beatNotes(BEATS[0], 0, [48, 50, 52, 53, 55, 57, 59, 60]), [48, 52], 'pad 1 and pad 3 of the kit');
  assert.deepEqual(beatNotes(BEATS[0], 0, [1, 2]), [36, 42], 'not 8 notes: the stock kits’ notes');
  assert.deepEqual(padNotes('drum', { drumNotes: [48, 50, 52, 53, 55, 57, 59, 60] }), [48, 50, 52, 53, 55, 57, 59, 60]);
  const r = rig({ state: { tempo: 10000, drumName: 'MyKit2', activePart: 3 } });
  r.eng.beatStart();
  r.clock.advance(700);
  const notes = ons(r.device.sent).filter(s => s.part === 'drum').map(s => s.bytes[1]);
  assert.deepEqual(notes.slice(0, 3), [48, 52, 52], 'Rock: kick + closed hat, then hat');
  r.ctx.actions.run('practice.beatStop');
  r.device.sent.length = 0;
  r.eng.playPad(1);
  assert.deepEqual(r.device.sent[0].bytes, [0x90, 50, 127], 'PC pad 2 is the kit’s pad 2');
  // A stock kit again: the stock notes.
  r.device.state.drumName = 'Orba 2 Drum';
  r.clock.advance(1000);
  r.device.sent.length = 0;
  r.eng.playPad(1);
  assert.deepEqual(r.device.sent[0].bytes, [0x90, 38, 127]);
});

test('step clock (review fix): after a refused send it stops, and a new kick() plays again', () => {
  const c = fakeClock(0);
  let ok = true;
  const sent = [];
  const k = createStepClock({ now: c.now, send: (p, b, at) => { if (!ok) return false; sent.push({ b, at }); return true; }, bpm: () => 120, part: 'drum',
    next: () => [{ note: 36 }], lookahead: 60, later: c.setTimeout });
  k.kick(0);
  ok = false;
  assert.equal(k.pump(), false);
  assert.equal(k.failed, true);
  assert.equal(k.waiting, true, 'stopped');
  ok = true;
  k.kick(0);
  assert.equal(k.failed, false, 'kick clears it');
  assert.equal(k.pump(), true);
  assert.ok(sent.some(s => s.b[0] === 0x90 && s.b[1] === 36), 'it plays again');
  ok = false; k.pump(); c.advance(300); k.pump();
  assert.equal(k.failed, true);
  k.reset();
  assert.equal(k.failed, false, 'reset clears it too');
});

test('beats and transfers (review fix): a hold stops the beat; after it, Start the beat plays again; busyWhy names what plays', () => {
  const r = rig();
  let panics = 0;
  r.device.panic = () => { panics++; };
  assert.equal(r.eng.busyWhy(), null);
  r.eng.beatStart();
  assert.match(r.eng.busyWhy(), /beat/);
  r.device.held = 'Sending a sound';
  r.clock.advance(600);
  assert.equal(r.eng.snapshot().beat.running, false, 'the beat stopped during the hold');
  assert.equal(r.eng.busyWhy(), null);
  r.device.held = null;
  const n = ons(r.device.sent).length;
  r.eng.beatStart();
  r.clock.advance(600);
  assert.equal(r.eng.snapshot().beat.running, true, 'it runs again, no reload needed');
  assert.ok(ons(r.device.sent).length > n, 'and plays');
  r.eng.stopBeats();
  r.eng.arpStart();
  assert.match(r.eng.busyWhy(), /arpeggiator/);
  r.eng.stopArp();
  // A pad note whose note-off comes during a hold: nothing can go out, so the engine asks for a panic (kept for the hold's end).
  r.eng.playPad(0);
  assert.match(r.eng.busyWhy(), /pads/);
  r.device.held = 'Sending a sound';
  r.clock.advance(1000);
  assert.equal(panics, 1);
  assert.equal(r.eng.busyWhy(), null);
});

// ---- panic ---------------------------------------------------------------------------------------------

test('panic: stopAll ends the pads, the arpeggiator, the beat and the tone, with a note-off for every note it started', () => {
  const r = rig();
  r.eng.beatStart();
  r.eng.arpStart();
  for (const n of [48, 52, 55]) r.midi([0x9f, n, 90]);
  r.clock.advance(150);
  r.eng.playPad(0);
  r.eng.earNext();
  r.eng.stopAll();
  const snap = r.eng.snapshot();
  assert.equal(snap.arp.running, false);
  assert.equal(snap.beat.running, false);
  assert.equal(r.tones.at(-1), 'stop');
  r.clock.advance(3000);
  // Every note-on this engine sent has a note-off at or after it.
  for (const on of ons(r.device.sent)) {
    assert.ok(r.device.sent.some(s => s.part === on.part && s.bytes[0] === 0x80 && s.bytes[1] === on.bytes[1] && s.at >= on.at), `note ${on.part} ${on.bytes[1]} ends`);
  }
  const n = ons(r.device.sent).length;
  r.clock.advance(3000);
  assert.equal(ons(r.device.sent).length, n, 'nothing new after the panic');
  // app.js calls it in the panic path, before the all-notes-off.
  const app = src('renderer/app.js');
  // merged 2026-12-08: the whole panicNow body (it grew past 900 characters with every package's stop line)
  const panic = app.slice(app.indexOf('const panicNow = () => {'), app.indexOf('\n};', app.indexOf('const panicNow = () => {')));
  assert.match(panic, /ctx\.engines\.practice\?\.stopAll\?\.\(\)/);
  assert.ok(panic.indexOf('practice?.stopAll') < panic.indexOf('notes?.allOff'));
});

// ---- wiring -------------------------------------------------------------------------------------------

test('wiring: the screen and engine are appended; the honest line; notes only through sendToPart', () => {
  // merged 2026-12-08 (review fix): Practice comes after Pads and Songs (key E, no Alt+number); its engine comes before the bridge.
  assert.match(src('renderer/views/index.js'), /padsView, songsView, practiceView,/);
  assert.match(src('renderer/input.js'), /'view\.practice': 'KeyE'/);
  const engIdx = src('renderer/engines/index.js'), list = engIdx.slice(engIdx.indexOf('export const ENGINES'));
  assert.ok(list.indexOf('practiceEngine') > 0 && list.indexOf('practiceEngine') < list.indexOf('bridgeEngine'));
  assert.match(src('renderer/index.html'), /href=".\/look.css">[\s\S]*href=".\/practice.css">/);
  assert.equal(NOT_CHECKED, 'Sending notes to the Orba has not been checked by ear on firmware 1.1.17 yet.');
  const eng = src('renderer/engines/practice.js'), core = src('renderer/practice-core.js'), view = src('renderer/views/practice.js');
  for (const s of [eng, core, view]) {
    assert.doesNotMatch(s, /\bF[6-9]\b|\bF1[0-2]\b|'Home'|'End'|PageDown|Numpad/, 'no keys the automation tools or the Pads screen use');
    assert.doesNotMatch(s, /\[0xf0\b|selectPreset|\.transport\(|setKeyScale/, 'no SysEx, sound loads, looper or key writes');
  }
  assert.doesNotMatch(view, /\.disabled\s*=|aria-disabled/, 'nothing greyed: hidden and said why');
  const css = src('renderer/practice.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /border-radius|box-shadow|gradient|purple|glow/i, 'square and flat');
  for (const m of css.matchAll(/^([^{@}\n][^{}\n]*)\{/gm)) for (const sel of m[1].split(',')) assert.match(sel.trim(), /^#main /, sel);
});
