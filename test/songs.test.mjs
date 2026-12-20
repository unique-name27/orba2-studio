// The Songs screen (no hardware): the .artisong reader and its LoopData decode (src/core/artisong.js), the song list
// (engines/songs.js buildRows), a song as a type-1 MIDI file read back with core/smf.js, the MIDI file player's
// routing and scheduling (src/renderer/songplay.js, fake clock and fake device), the engine's play / stop / save
// flows with a fake device, the PC file side (src/main/songlib.js on a temp folder) and the Orba song read
// (soundtransfer.js readSavedSong) on the simulated Orba.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import {
  parseArtisong, decodeLoopEvents, loopNotes, songBars, songSmfPlan, keyText, loopParts, songFileStem, fromBase64, toBase64,
  SONG_PARTS, LOOP_PPQ, EVENT_LEN,
} from '../src/core/artisong.js';
import { writeSmf, readSmf, notesOf, keySignature } from '../src/core/smf.js';
import { createNotePlayer, readMidiForPlay, defaultRouting, midiPlayerLanes, msPerTickOf, CHANNEL_PART, LOOKAHEAD_MS, START_IN_MS } from '../src/renderer/songplay.js';
import songsEngine, { buildRows, songMidi, songLanes, orbaBpmOf, EAR_NOTE, NOT_ON_ORBA_WORDS } from '../src/renderer/engines/songs.js';
import { createStore } from '../src/renderer/store.js';
import { createActions } from '../src/renderer/actions.js';
import { OrbaDevice } from '../src/core/device.js';
import { MockTransport, MOCK_AUTOSAVE_SONG } from '../src/core/mock.js';
import { SET, AUTOSAVE_SONG, crc16arc } from '../src/core/files.js';
import { createSoundTransfer, SONG_HOLD_REASON, HOLD_REASONS } from '../src/renderer/soundtransfer.js';

const require = createRequire(import.meta.url);
const songlib = require('../src/main/songlib.js');

const FIX = new URL('./fixtures/songs/', import.meta.url);
const fixture = name => readFileSync(new URL(readdirSync(FIX).find(f => f.startsWith(name)), FIX), 'utf8');
const BEACH = fixture('BeachDay_'), CHILL = fixture('ChillhopDream_'), S1981 = fixture('1981_');
const wait = (ms = 0) => new Promise(r => setTimeout(r, ms));
const src = p => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');

// ---- artisong.js: parse and LoopData decode --------------------------------------------------------------------

test('parse: Beach Day (factory): name, tempo, key and scale, flags, the four parts with their sounds and loops', () => {
  const s = parseArtisong(BEACH);
  assert.equal(s.ok, true);
  assert.equal(s.name, 'Beach Day');
  assert.equal(s.tempo, 60);
  assert.equal(s.key, 'G');
  assert.equal(s.root, 7);
  assert.equal(s.scaleName, 'Major');
  assert.equal(s.scale, 0);
  assert.equal(keyText(s), 'G Major');
  assert.equal(s.factory, true);
  assert.equal(s.readOnly, true);
  assert.deepEqual(s.tags, ['world', 'real', 'fun', 'acoustic']);
  assert.deepEqual(s.problems, []);
  assert.deepEqual(s.parts.map(p => [p.part, p.name, p.channel, p.wire]), [['drum', 'Drums', 10, 9], ['bass', 'Bass', 9, 8], ['chord', 'Chords', 16, 15], ['lead', 'Lead', 1, 0]]);
  assert.deepEqual(s.parts.map(p => p.preset?.name), ['Island', 'Island', 'Steel Drums', 'Island Brass']);
  assert.equal(s.parts[0].preset.fileName, 'Airhorn_0bba4975d6ac4bbb8d65907b2897a0e0.artipreset');
  const [drum, bass, chord, lead] = s.parts;
  assert.deepEqual([drum.loop.bars, drum.loop.writeIndex, drum.loop.size, drum.loop.hasLoop, drum.loop.lenTicks], [4, 464, 464, true, 4 * 4 * LOOP_PPQ]);
  assert.equal(drum.loop.decode.ok, true);
  assert.equal(drum.loop.decode.notes.length, 58);
  assert.equal(drum.loop.decode.bytesRead, 464);
  assert.deepEqual(drum.loop.decode.other, {});
  assert.deepEqual(drum.loop.decode.notes[0], { tick: 0, note: 36, velocity: 61, release: 23, length: 27 });
  assert.equal(drum.loop.decode.endTick, 7679, 'the last event is inside the 4-bar loop (7,680 ticks)');
  assert.deepEqual([bass.loop.hasLoop, bass.loop.decode, bass.loop.size], [false, null, 0], 'an empty part');
  assert.equal(chord.loop.decode.notes.length, 96);
  assert.deepEqual(chord.loop.decode.other, { 4: 24, 7: 24 });
  assert.equal(chord.loop.decode.bytesRead, 960);
  assert.equal(lead.loop.decode.notes.length, 32);
  assert.deepEqual(lead.loop.decode.other, { 4: 65, 5: 43, 7: 48 });
  assert.deepEqual(loopParts(s).map(p => p.part), ['drum', 'chord', 'lead']);
  assert.equal(songBars(s), 4);
});

test('parse: Chillhop Dream has four loops; 1981 has none (no MIDI file to make)', () => {
  const c = parseArtisong(CHILL);
  assert.equal(c.name, 'Chillhop Dream');
  assert.equal(keyText(c), 'E Major');
  assert.deepEqual(c.parts.map(p => p.loop.decode?.notes.length), [39, 6, 36, 10]);
  assert.deepEqual(c.parts.map(p => p.loop.decode?.bytesRead), [312, 312, 464, 382]);
  const s = parseArtisong(S1981);
  assert.equal(s.ok, true);
  assert.equal(s.tempo, 112);
  assert.equal(keyText(s), 'D Natural Minor');
  assert.equal(loopParts(s).length, 0);
  assert.equal(songBars(s), 0);
  assert.deepEqual(songMidi(s), { empty: true });
  assert.deepEqual(songLanes(s), []);
});

test('parse: what is not a song is refused in plain words, never thrown', () => {
  assert.deepEqual(parseArtisong(null), { ok: false, problem: 'it is not text' });
  assert.equal(parseArtisong('<Preset name="x"/>').ok, false);
  assert.match(parseArtisong('<Preset name="x"/>').problem, /no SongEntry/);
  assert.equal(parseArtisong('x'.repeat(600 * 1024)).ok, false);
  // A song with no Mode elements (the simulated Orba's stand-in song): its sounds in file order, said so.
  const plain = parseArtisong('<SongEntry name="Orba 2 Song" tempo="90"><PresetRef name="A" fileName="A_1.artipreset"/><PresetRef name="B" fileName="B_2.artipreset"/></SongEntry>');
  assert.equal(plain.ok, true);
  assert.deepEqual(plain.parts.map(p => p.preset?.fileName ?? null), ['A_1.artipreset', 'B_2.artipreset', null, null]);
  assert.match(plain.problems.join(' '), /file order/);
  assert.equal(loopParts(plain).length, 0);
  // Loop data that is not base64, or bytes with no length in bars: named as a problem, no loop.
  const bad = parseArtisong('<SongEntry name="X"><Mode name="Lead"><LoopData nBars="4" writeIndex="8" eventData="***"/></Mode><Mode name="Bass"><LoopData nBars="0" writeIndex="8" eventData="AAAAAAAAAAA="/></Mode></SongEntry>');
  assert.equal(bad.ok, true);
  assert.equal(loopParts(bad).length, 0);
  assert.match(bad.problems.join(' '), /Lead: its loop data is not readable/);
  assert.match(bad.problems.join(' '), /Bass: its loop has data but no length in bars/);
});

test('decode: event lengths by type, dt from the previous event, writeIndex, an unknown type or a cut event stops', () => {
  assert.deepEqual(EVENT_LEN, { 0: 8, 4: 4, 5: 6, 6: 4, 7: 4 });
  const note = (dt, n, v, r, len) => [0x00, dt & 0xff, dt >> 8, n, v, r, len & 0xff, len >> 8];
  const bytes = [...note(0, 60, 100, 40, 480), 0x05, 0x10, 0x00, 0, 0x00, 0x20, 0x04, 0x20, 0x01, 0, ...note(300, 64, 90, 30, 0x1234)];
  const d = decodeLoopEvents(Uint8Array.from(bytes));
  assert.equal(d.ok, true);
  assert.deepEqual(d.notes, [{ tick: 0, note: 60, velocity: 100, release: 40, length: 480 }, { tick: 16 + 288 + 300, note: 64, velocity: 90, release: 30, length: 0x1234 }]);
  assert.deepEqual(d.other, { 5: 1, 4: 1 });
  assert.equal(d.events, 4);
  assert.equal(d.bytesRead, bytes.length);
  // Only the first writeIndex bytes are read (the rest of the buffer is old data).
  assert.equal(decodeLoopEvents(Uint8Array.from(bytes), { writeIndex: 8 }).notes.length, 1);
  // A type with no known length stops the decode where it is, with a plain problem.
  const u = decodeLoopEvents(Uint8Array.from([...note(0, 60, 100, 40, 10), 0x03, 0, 0, 0]));
  assert.equal(u.ok, false);
  assert.equal(u.stoppedAt, 8);
  assert.match(u.problem, /unknown type 3 at byte 8/);
  assert.equal(u.notes.length, 1, 'the notes before it are kept');
  const cut = decodeLoopEvents(Uint8Array.from(note(0, 60, 100, 40, 10).slice(0, 6)));
  assert.equal(cut.ok, false);
  assert.match(cut.problem, /cut short at byte 0/);
  // base64 both ways (pure, no Buffer)
  const all = Uint8Array.from({ length: 256 }, (_, i) => i);
  assert.deepEqual(fromBase64(toBase64(all)), all);
  assert.equal(toBase64(Uint8Array.from([1, 2])), 'AQI=');
  assert.equal(fromBase64('***'), null);
});

test('loopNotes: a note ends before the same note starts again, also across the loop end; velocity kept in 1-127', () => {
  const part = { loop: { hasLoop: true, lenTicks: 1920, decode: { notes: [
    { tick: 0, note: 60, velocity: 0, length: 1000 },      // runs into the next 60 at 480
    { tick: 480, note: 60, velocity: 200, length: 100 },
    { tick: 1800, note: 62, velocity: 50, length: 500 },   // past the loop end into its own start on the next pass (1920 + 100)
    { tick: 100, note: 62, velocity: 50, length: 0 },
  ] } } };
  const ns = loopNotes(part);
  assert.deepEqual(ns, [
    { start: 0, end: 480, note: 60, velocity: 1 },
    { start: 100, end: 101, note: 62, velocity: 50 },
    { start: 480, end: 580, note: 60, velocity: 127 },
    { start: 1800, end: 2020, note: 62, velocity: 50 },
  ]);
  assert.deepEqual(loopNotes({ loop: { hasLoop: false } }), []);
});

test('songBars: the common length of the loops (2 and 3 bars: 6), at most 64 bars', () => {
  const p = bars => ({ loop: { hasLoop: true, bars } });
  assert.equal(songBars({ parts: [p(2), p(3)] }), 6);
  assert.equal(songBars({ parts: [p(4), p(8), p(2)] }), 8);
  assert.equal(songBars({ parts: [p(7), p(9), p(11)] }), 11, 'over 64: the longest loop');
  assert.equal(songBars({ parts: [] }), 0);
});

// ---- a song as a MIDI file -----------------------------------------------------------------------------------

test('song to MIDI: Beach Day is a type-1 file, Drums/Bass/Chords/Lead on channels 10/9/16/1, its tempo and key', () => {
  const s = parseArtisong(BEACH);
  const m = songMidi(s, { stamp: '2026-12-08 1200' });
  assert.equal(m.name, 'Beach Day 2026-12-08 1200.mid');
  assert.equal(m.notes, 186);
  assert.equal(m.bars, 4);
  const r = readSmf(m.bytes);
  assert.equal(r.format, 1);
  assert.equal(r.ntrks, 5, 'the conductor track and one per part');
  assert.equal(r.ppq, LOOP_PPQ);
  assert.equal(r.tempoBpm, 60);
  assert.deepEqual(r.keySig, { sf: 1, mi: 0 }, 'G major: one sharp');
  assert.deepEqual(r.tracks.slice(1).map(t => t.name), ['Drums', 'Bass', 'Chords', 'Lead']);
  const per = r.tracks.slice(1).map(t => notesOf(t));
  assert.deepEqual(per.map(n => n.length), [58, 0, 96, 32]);
  assert.deepEqual(per.map(n => [...new Set(n.map(x => x.channel))]), [[9], [], [15], [0]]);
  assert.deepEqual(SONG_PARTS.map(p => p.wire), [9, 8, 15, 0]);
  const first = per[0][0];
  assert.deepEqual([first.start, first.end, first.note, first.velocity], [0, 27, 36, 61]);
  // Every note of a part matches the loop's own notes.
  const drumNotes = loopNotes(s.parts[0]);
  assert.deepEqual(per[0].map(n => [n.start, n.end, n.note]), drumNotes.map(n => [n.start, n.end, n.note]));
});

test('song to MIDI: Chillhop Dream keeps every part; a loop shorter than the song repeats to fill it', () => {
  const c = parseArtisong(CHILL);
  const r = readSmf(songMidi(c).bytes);
  assert.equal(r.tempoBpm, 100);
  assert.deepEqual(r.keySig, { sf: 4, mi: 0 });
  assert.deepEqual(r.tracks.slice(1).map(t => [...new Set(notesOf(t).map(n => n.channel))]), [[9], [8], [15], [0]]);
  assert.deepEqual(r.tracks.slice(1).map(t => notesOf(t).length), [39, 6, 36, 10]);
  // A 2-bar Lead with a 4-bar Drums: the Lead plays twice.
  const song = { name: 'Two', tempo: 120, root: 0, scale: 0, parts: SONG_PARTS.map(p => ({ part: p.part, loop: { hasLoop: false } })) };
  song.parts[0] = { part: 'drum', loop: { hasLoop: true, bars: 4, lenTicks: 4 * 1920, decode: { notes: [{ tick: 0, note: 36, velocity: 90, length: 100 }] } } };
  song.parts[3] = { part: 'lead', loop: { hasLoop: true, bars: 2, lenTicks: 2 * 1920, decode: { notes: [{ tick: 0, note: 72, velocity: 90, length: 100 }] } } };
  const plan = songSmfPlan(song, { keySignature });
  assert.equal(plan.bars, 4);
  assert.equal(plan.notes, 3);
  const rr = readSmf(writeSmf(plan.smf));
  assert.deepEqual(notesOf(rr.tracks[4]).map(n => n.start), [0, 3840]);
  assert.equal(songFileStem('Beach: Day / 2?'), 'Beach Day 2');
  assert.equal(songFileStem('***'), 'Orba song');
});

// ---- the song list ---------------------------------------------------------------------------------------------

test('library rows: one row per song text, saved copies first (newest first), then mine, factory, backups; not-songs skipped', () => {
  const scan = { songs: [
    { kind: 'backup', label: 'In a backup of my Orba', file: 'BeachDay_8e8ad6a43286481f9d916b270d254280.artisong', text: BEACH },
    { kind: 'factory', label: 'Factory songs', file: 'BeachDay_8e8ad6a43286481f9d916b270d254280.artisong', text: BEACH },
    { kind: 'factory', label: 'Factory songs', file: '1981_c97ef3cee4104a5795dd2f54f939da82.artisong', text: S1981 },
    { kind: 'user', label: 'My songs on this PC', file: 'ChillhopDream_20d7773d3c434f5aad6b40e5662a27bd.artisong', text: CHILL },
    { kind: 'saved', label: 'Saved from my Orba', file: 'orba-song-2026-12-01T10-00-00-000Z.artisong', text: S1981 },
    { kind: 'saved', label: 'Saved from my Orba', file: 'orba-song-2026-12-08T10-00-00-000Z.artisong', text: CHILL },
    { kind: 'factory', label: 'Factory songs', file: 'Broken.artisong', text: '<NotASong/>' },
  ] };
  const { rows, skipped } = buildRows(scan);
  assert.equal(skipped, 1);
  assert.deepEqual(rows.map(r => [r.kind, r.title]), [
    ['saved', 'Chillhop Dream'], ['saved', '1981'], ['user', 'Chillhop Dream'], ['factory', '1981'], ['factory', 'Beach Day']]);
  const beach = rows.find(r => r.title === 'Beach Day');
  assert.deepEqual(beach.places, ['In a backup of my Orba', 'Factory songs'], 'the same file and text in two places is one row');
  assert.equal(beach.kind, 'factory');
  assert.deepEqual([beach.loops, beach.bars], [3, 4]);
  assert.equal(rows[0].savedAt, Date.UTC(2026, 11, 8, 10, 0, 0, 0));
  assert.equal(new Set(rows.map(r => r.id)).size, rows.length, 'ids are unique');
  // The same name with other text (an edited copy) is its own row.
  const edited = buildRows({ songs: [scan.songs[1], { ...scan.songs[1], kind: 'user', label: 'My songs on this PC', text: BEACH.replace('tempo="60', 'tempo="61') }] });
  assert.equal(edited.rows.length, 2);
  assert.equal(orbaBpmOf(60), 60);
  assert.equal(orbaBpmOf(20), 50);
  assert.equal(orbaBpmOf(260.4), 200);
  assert.equal(orbaBpmOf(null), null);
});

// ---- MIDI files: reading and routing ------------------------------------------------------------------------

const midiOf = tracks => writeSmf({ tempoBpm: 90, tracks: tracks.map(([name, ch, notes]) => ({ name, events: notes.flatMap(([t, n, len]) => [{ tick: t, bytes: [0x90 | ch, n, 100] }, { tick: t + len, bytes: [0x80 | ch, n, 0] }]) })) });

test('MIDI routing: channel 10 -> Drums, 9 -> Bass, 16 -> Chords, 1 -> Lead, the others by order (unused parts first)', () => {
  const f = readMidiForPlay(midiOf([['Kit', 9, [[0, 36, 100]]], ['Melody', 0, [[0, 72, 100]]], ['Pad', 2, [[0, 60, 900]]], ['Sub', 3, [[0, 40, 100]]], ['Bells', 4, [[480, 84, 100]]]]));
  assert.equal(f.ok, true);
  assert.equal(Math.round(f.tempoBpm * 1000) / 1000, 90, 'the file\'s tempo (its microseconds per beat, rounded)');
  assert.equal(f.notes, 5);
  assert.deepEqual(f.lanes.map(l => [l.id, l.name, l.channel, l.count]), [['1:9', 'Kit', 9, 1], ['2:0', 'Melody', 0, 1], ['3:2', 'Pad', 2, 1], ['4:3', 'Sub', 3, 1], ['5:4', 'Bells', 4, 1]]);
  const r = defaultRouting(f.lanes);
  assert.deepEqual([...r.entries()], [['1:9', 'drum'], ['2:0', 'lead'], ['3:2', 'chord'], ['4:3', 'bass'], ['5:4', 'lead']]);
  assert.deepEqual(CHANNEL_PART, { 9: 'drum', 8: 'bass', 15: 'chord', 0: 'lead' });
  // A file with no channel matches: Lead, Chords, Bass in order.
  const g = readMidiForPlay(midiOf([['A', 3, [[0, 60, 10]]], ['B', 4, [[0, 60, 10]]], ['C', 5, [[0, 60, 10]]]]));
  assert.deepEqual([...defaultRouting(g.lanes).values()], ['lead', 'chord', 'bass']);
  // Off leaves a lane out of the player.
  r.set('5:4', 'off');
  assert.deepEqual(midiPlayerLanes(f, r).map(l => [l.id, l.target]), [['1:9', 'drum'], ['2:0', 'lead'], ['3:2', 'chord'], ['4:3', 'bass']]);
  // One track with two channels: two lanes.
  const two = readMidiForPlay(writeSmf({ tracks: [{ name: 'Both', events: [{ tick: 0, bytes: [0x99, 36, 90] }, { tick: 10, bytes: [0x89, 36, 0] }, { tick: 0, bytes: [0x90, 60, 90] }, { tick: 10, bytes: [0x80, 60, 0] }] }] }));
  assert.deepEqual(two.lanes.map(l => l.id), ['1:0', '1:9']);
});

test('MIDI files that cannot be played are refused in plain words', () => {
  assert.match(readMidiForPlay(null).problem, /too small/);
  assert.match(readMidiForPlay(new Uint8Array(10)).problem, /too small/);
  assert.match(readMidiForPlay(new Uint8Array(40)).problem, /could not be read/);
  assert.match(readMidiForPlay(writeSmf({ tracks: [{ name: 'x', events: [] }] })).problem, /no notes/);
  assert.match(readMidiForPlay(new Uint8Array(2 * 1024 * 1024 + 1)).problem, /larger than 2 MB/);
  assert.equal(msPerTickOf(120, 480), 60000 / (120 * 480));
});

// ---- the note player (fake clock, fake output) ---------------------------------------------------------------

function fakeClock() {
  let t = 1000;
  const timers = new Map();
  let next = 1;
  const api = {
    now: () => t,
    setTimeout: (f, ms) => { const id = next++; timers.set(id, { f, at: t + ms, every: 0 }); return id; },
    clearTimeout: id => { timers.delete(id); },
    setInterval: (f, ms) => { const id = next++; timers.set(id, { f, at: t + ms, every: ms }); return id; },
    clearInterval: id => { timers.delete(id); },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, x] = due;
        t = Math.max(t, x.at);
        if (x.every) x.at += x.every; else timers.delete(id);
        x.f();
      }
      t = end;
    },
    pending: () => timers.size,
  };
  return api;
}
const fakeOut = (fail = () => false) => {
  const sent = [];
  return { sent, on: (p, n, v, at) => (fail(sent) ? false : (sent.push({ on: true, p, n, v, at }), true)), off: (p, n, at) => (sent.push({ on: false, p, n, at }), true) };
};

test('player (ahead, the Orba): every event goes out early with its own time; loops repeat by their own length', () => {
  const c = fakeClock(), out = fakeOut();
  const lanes = [{ id: 'drum', target: 'drum', lenTicks: 480, notes: [{ start: 0, end: 120, note: 36, velocity: 90 }] },
    { id: 'lead', target: 'lead', lenTicks: 960, notes: [{ start: 240, end: 480, note: 72, velocity: 80 }] }];
  const ends = [];
  const p = createNotePlayer({ lanes, msPerTick: 1, loop: true, out, ...c, onEnd: (r, o) => ends.push([r, o.stopped]) });
  assert.equal(p.start(), true);
  const t0 = 1000 + START_IN_MS;
  c.advance(2000);
  const at = (part, on) => out.sent.filter(e => e.p === part && e.on === on).map(e => e.at);
  assert.deepEqual(at('drum', true).slice(0, 4), [t0, t0 + 480, t0 + 960, t0 + 1440]);
  assert.deepEqual(at('drum', false).slice(0, 2), [t0 + 120, t0 + 600]);
  assert.deepEqual(at('lead', true).slice(0, 2), [t0 + 240, t0 + 1200]);
  // Nothing is sent much earlier than its time.
  for (const e of out.sent) assert.ok(e.at >= t0);
  assert.equal(p.playing(), true);
  assert.equal(p.lengthMs(), Infinity);
  assert.deepEqual(ends, []);
});

test('player stop: a note-off for every note still sounding, timed after its own note-on, then once more after the lookahead', () => {
  const c = fakeClock(), out = fakeOut();
  const lanes = [{ id: 'chord', target: 'chord', lenTicks: 1000, notes: [{ start: 0, end: 900, note: 60, velocity: 90 }, { start: 0, end: 900, note: 64, velocity: 90 }] }];
  const ends = [];
  const p = createNotePlayer({ lanes, msPerTick: 1, loop: true, out, ...c, onEnd: (r, o) => ends.push([r, o.stopped]) });
  p.start();
  c.advance(200);
  assert.equal(p.held(), 2);
  const onAt = out.sent.find(e => e.on).at;
  const before = out.sent.length;
  assert.equal(p.stop('Stopped.'), true);
  assert.deepEqual(ends, [['Stopped.', true]]);
  const offs = out.sent.slice(before);
  assert.deepEqual(offs.map(e => [e.on, e.p, e.n]), [[false, 'chord', 60], [false, 'chord', 64]]);
  for (const e of offs) assert.ok(e.at > onAt, 'the off is timed after its on');
  assert.equal(p.held(), 0);
  assert.equal(p.playing(), false);
  c.advance(LOOKAHEAD_MS + 60);
  assert.deepEqual(out.sent.slice(before + 2).map(e => [e.on, e.n]), [[false, 60], [false, 64]], 'once more after the lookahead');
  const n = out.sent.length;
  c.advance(5000);
  assert.equal(out.sent.length, n, 'nothing after the stop');
  assert.equal(c.pending(), 0, 'no timer left');
  assert.equal(p.stop(), false, 'a second stop does nothing');
});

test('player: an output that cannot take a note stops it; a file plays once and ends by itself', () => {
  const c = fakeClock();
  let ok = 2;
  const out = fakeOut(() => ok-- <= 0);
  const ends = [];
  const p = createNotePlayer({ lanes: [{ id: 'x', target: 'lead', lenTicks: 100, notes: [{ start: 0, end: 50, note: 60, velocity: 90 }] }], msPerTick: 1, loop: true, out, ...c, onEnd: (r, o) => ends.push([r, o.stopped]) });
  p.start();
  c.advance(1000);
  assert.equal(ends.length, 1);
  assert.match(ends[0][0], /could not be sent/);
  assert.equal(ends[0][1], true);
  assert.equal(p.playing(), false);
  // Once (a MIDI file): ends with "It finished." after its last note, all notes off.
  const c2 = fakeClock(), out2 = fakeOut(), ends2 = [];
  const q = createNotePlayer({ lanes: [{ id: 'y', target: 'bass', notes: [{ start: 0, end: 100, note: 40, velocity: 90 }, { start: 200, end: 300, note: 43, velocity: 90 }] }], msPerTick: 1, loop: false, out: out2, ...c2, onEnd: (r, o) => ends2.push([r, o.stopped]) });
  assert.equal(q.lengthMs(), 300);
  q.start();
  c2.advance(1000);
  assert.deepEqual(ends2, [['It finished.', false]]);
  assert.equal(out2.sent.filter(e => e.on).length, 2);
  assert.equal(out2.sent.filter(e => !e.on).length, 2);
  assert.equal(c2.pending(), 0);
});

test('player (on time, the PC pads): one timer per event at its own time; stop clears the timers', () => {
  const c = fakeClock(), out = fakeOut();
  const p = createNotePlayer({ lanes: [{ id: 'd', target: 'drum', lenTicks: 400, notes: [{ start: 0, end: 10, note: 36, velocity: 90 }, { start: 200, end: 210, note: 38, velocity: 90 }] }], msPerTick: 1, loop: true, mode: 'onTime', out, ...c });
  p.start();
  c.advance(START_IN_MS + 250);
  assert.deepEqual(out.sent.filter(e => e.on).map(e => [e.n, e.at]), [[36, 1000 + START_IN_MS], [38, 1000 + START_IN_MS + 200]]);
  p.stop();
  const n = out.sent.length;
  c.advance(2000);
  assert.equal(out.sent.length, n);
  assert.equal(c.pending(), 0);
  assert.throws(() => createNotePlayer({ lanes: [], msPerTick: 0, out }), /tempo/);
});

// ---- the engine: play a song / a MIDI file on a fake device, stop, save ------------------------------------------

function engineRig({ allowed = null, select = null, readOrbaSong = null, saveOrbaCopy = null, midiFiles = [] } = {}) {
  const statuses = [], errors = [], runs = [];
  const store = createStore({ device: { status: 'ready', mode: 'control', state: { tempo: 12000 } }, addSound: {}, settings: {} });
  const actions = createActions({ onStatus: (t, l) => statuses.push([t, l]), onError: t => errors.push(t), burstMs: () => 0 });
  const beach = parseArtisong(BEACH);
  const files = Object.fromEntries(beach.parts.map(p => [p.part, p.preset.fileName]));
  const allowedByPart = allowed || { drum: new Set([files.drum]), bass: new Set([files.bass]), chord: new Set([files.chord]), lead: new Set() };
  const dev = {
    held: null, mode: 'control', loadedFiles: {}, sent: [], selects: [], panics: 0,
    sendToPart(part, bytes, at) { this.sent.push({ part, bytes: [...bytes], at }); return true; },
    panic() { this.panics++; },
    async selectPreset(part, file, opts) { if (select) await select(part, file); this.selects.push({ part, file, before: opts?.before ?? null }); this.loadedFiles[part] = file; },
  };
  const ctx = {
    store, actions, device: dev, flags: {}, settings: { save() {} },
    allowedByPart, allowedFiles: new Set(Object.values(allowedByPart).flatMap(s => [...s])), orbaListed: true,
    engines: { addsound: readOrbaSong ? { readOrbaSong, songBlocker: () => null } : undefined },
    ui: { status: (t, l) => statuses.push([t, l]), confirm: async () => true, pushEscape: () => () => {} },
    host: {
      songs: {
        scan: async () => ({ songs: [
          { kind: 'factory', label: 'Factory songs', file: 'BeachDay.artisong', text: BEACH },
          { kind: 'factory', label: 'Factory songs', file: '1981.artisong', text: S1981 },
        ], truncated: false }),
        saveOrbaCopy: saveOrbaCopy || (async () => ({ name: 'orba-song-2026-12-08T10-00-00-000Z.artisong', size: 1 })),
        listMidi: async () => ({ files: midiFiles.map(f => ({ token: f.token, name: f.name, where: 'Music', size: f.bytes.length, mtimeMs: 0 })) }),
        openMidi: async token => ({ name: 'x', bytes: midiFiles.find(f => f.token === token).bytes }),
      },
      saveAuto: async o => { runs.push(['saveAuto', o]); return `C:/x/${o.name}`; },
    },
  };
  actions.define({ id: 'tempo.set', label: 'Set tempo', run: a => { runs.push(['tempo.set', a]); } });
  actions.define({ id: 'key.set', label: 'Set key and scale', run: a => { runs.push(['key.set', a]); } });
  actions.setContext(ctx);
  const eng = songsEngine.install(ctx);
  ctx.engines.songs = eng;
  return { ctx, store, actions, dev, eng, statuses, errors, runs, files };
}
const onsOffs = sent => {
  const held = new Map();
  for (const e of sent) {
    const k = `${e.part}:${e.bytes[1]}`;
    if ((e.bytes[0] & 0xf0) === 0x90 && e.bytes[2] > 0) held.set(k, (held.get(k) || 0) + 1);
    else held.set(k, (held.get(k) || 0) - 1);
  }
  return [...held.values()].filter(n => n > 0).length;
};

test('engine: Play sets only the allowed sounds (names the one skipped), tempo and key by their actions, loops until Stop', async () => {
  const x = engineRig();
  const rows = await x.eng.rescan();
  const beach = rows.find(r => r.title === 'Beach Day');
  assert.equal(await x.actions.run('songs.open', { id: beach.id }, { source: 'key' }), true);
  assert.equal(x.store.get().songs.step, 'song');
  assert.equal(await x.actions.run('songs.play', {}, { source: 'key' }), true, x.errors.join(' '));
  assert.deepEqual(x.dev.selects.map(s => [s.part, s.file]), [['drum', x.files.drum], ['bass', x.files.bass], ['chord', x.files.chord]], 'Lead is not allowed: skipped');
  assert.deepEqual(x.runs.filter(r => r[0] !== 'saveAuto'), [['tempo.set', { bpm: 60 }], ['key.set', { root: 7, scale: 0 }]]);
  const said = x.statuses.map(s => s[0]).join('\n');
  assert.match(said, new RegExp(`Not changed: Lead \\(Island Brass: ${NOT_ON_ORBA_WORDS}\\)`));
  assert.match(said, /loop until you press Stop/);
  assert.equal(x.eng.isPlaying(), true);
  assert.equal(x.store.get().songs.play.kind, 'song');
  await wait(700);   // 60 BPM: about 2 ms a tick, the first drum notes at ticks 0, 120 and 240
  const ons = x.dev.sent.filter(e => e.bytes[0] === 0x90);
  assert.ok(ons.length >= 2, `notes went out (${ons.length})`);
  assert.ok(ons.some(e => e.part === 'drum' && e.bytes[1] === 36 && e.bytes[2] === 61), 'Beach Day\'s first drum note');
  assert.ok(x.dev.sent.every(e => [0x90, 0x80].includes(e.bytes[0])), 'only note-on and note-off, always on channel 1 for sendToPart');
  assert.ok(x.dev.sent.every(e => ['drum', 'chord', 'lead'].includes(e.part)), 'only the parts with loops');
  // Stop (the panic line calls the same stop): every started note gets its off, then the device panic.
  assert.equal(x.eng.stop('Stopped (Stop all sound).'), true);
  assert.equal(onsOffs(x.dev.sent), 0, 'no note left sounding');
  assert.equal(x.eng.isPlaying(), false);
  assert.equal(x.dev.panics, 1);
  const n = x.dev.sent.filter(e => e.bytes[0] === 0x90).length;
  await wait(300);
  assert.equal(x.dev.sent.filter(e => e.bytes[0] === 0x90).length, n, 'no note-on after the stop');
  assert.equal(x.dev.panics, 2, 'and once more 200 ms later');
  assert.equal(x.store.get().songs.play, null);
  assert.equal(x.eng.stop(), false, 'nothing playing: quiet');
});

test('engine: Stop while the sounds are being set means its loops never start', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const x = engineRig({ select: () => gate });
  const rows = await x.eng.rescan();
  await x.actions.run('songs.open', { id: rows.find(r => r.title === 'Beach Day').id }, { source: 'key' });
  const playing = x.actions.run('songs.play', {}, { source: 'key' });
  await wait(20);
  assert.equal(x.store.get().songs.play?.kind, 'setup');
  assert.match(x.eng.playWhy(), /being set up/);
  assert.equal(x.eng.stop('Stopped.'), true);
  release();
  await playing;
  await wait(250);
  assert.equal(x.dev.sent.length, 0, 'no note was sent');
  assert.equal(x.dev.selects.length, 1, 'no more sounds after the stop');
  assert.equal(x.eng.isPlaying(), false);
  assert.match(x.statuses.map(s => s[0]).join('\n'), /stopped while its sounds were being set/);
});

test('engine: a sound the Orba does not take stops the song before its loops; the earlier sound is put back (feedback 2026-12-19)', async () => {
  const x = engineRig();
  const OLD = { drum: 'OldKit_00000000000000000000000000000001.artipreset', bass: null, chord: 'OldChord_00000000000000000000000000000002.artipreset' };
  x.ctx.engines.library = { loadedFile: part => OLD[part] ?? null };
  x.dev.state = { drumName: 'Old Kit', bassName: 'Old Bass', chordName: 'Old Chord' };
  const chordName = parseArtisong(BEACH).parts.find(p => p.part === 'chord').preset.name;
  assert.ok(chordName && chordName !== 'Old Chord');
  // Drum and Bass keep reporting their old names (not taken); Chord reports a new one (taken).
  x.dev.noteNotTaken = function (part, file) { if (this.loadedFiles[part] === file) this.loadedFiles[part] = null; };
  x.dev.selectPreset = async function (part, file, opts) {
    this.selects.push({ part, file, before: opts?.before ?? null, journal: opts?.journal ?? true });
    this.loadedFiles[part] = file;
    if (part === 'chord' && !Object.values(OLD).includes(file)) this.state.chordName = chordName;
    return this.state[`${part}Name`];
  };
  const rows = await x.eng.rescan();
  await x.actions.run('songs.open', { id: rows.find(r => r.title === 'Beach Day').id }, { source: 'key' });
  assert.equal(await x.actions.run('songs.play', {}, { source: 'key' }), false);
  assert.deepEqual(x.dev.selects.map(s => [s.part, s.file]),
    [['drum', x.files.drum], ['bass', x.files.bass], ['chord', x.files.chord], ['drum', OLD.drum]], 'only Drum had an earlier sound to put back');
  const err = x.errors.join(' ');
  assert.match(err, /^Beach Day was not played: your Orba did not load the Drums and Bass sounds\./);
  assert.match(err, /The earlier Drums sound was put back\. Load another Bass sound on the Sounds page\./);
  assert.match(err, /List what is on my Orba/);
  assert.match(err, /turn it off and on again/);
  assert.equal(x.dev.sent.length, 0, 'no note was sent');
  assert.equal(x.eng.isPlaying(), false);
  assert.equal(x.store.get().songs.play, null);
  assert.deepEqual(x.runs.filter(r => r[0] !== 'saveAuto'), [], 'no tempo or key change either');
  assert.equal(x.dev.selects.at(-1).journal, false, 'the put-back is not journaled, so U never reloads the failed sound');
  assert.equal(x.dev.loadedFiles.bass, null, 'a load the Orba did not take is forgotten');
  assert.equal(x.dev.loadedFiles.drum, OLD.drum);
  // Play again (review finding 1): the Bass is tried again and checked again, never skipped as "already loaded".
  x.errors.length = 0;
  await wait(550);   // songs.play's own burst guard (500 ms)
  const n = x.dev.selects.length;
  assert.equal(await x.actions.run('songs.play', {}, { source: 'key' }), false);
  assert.ok(x.dev.selects.slice(n).some(s => s.part === 'bass' && s.file === x.files.bass), 'Bass loaded again');
  assert.match(x.errors.join(' '), /did not load the Drums and Bass sounds/);
  assert.equal(x.dev.sent.length, 0, 'still no note');
});

test('engine: a sound change that stops halfway (Control paused) never starts the loops; one that fails with Control on still plays (review 2026-12-19)', async () => {
  for (const paused of [true, false]) {
    const x = engineRig();
    x.dev.selectPreset = async function (part, file) {
      this.selects.push({ part, file });
      if (part === 'drum') { if (paused) this.mode = 'observe'; throw new Error('timeout for 02 03 00 1c'); }
      this.loadedFiles[part] = file;
    };
    const rows = await x.eng.rescan();
    await x.actions.run('songs.open', { id: rows.find(r => r.title === 'Beach Day').id }, { source: 'key' });
    const ok = await x.actions.run('songs.play', {}, { source: 'key' });
    if (paused) {
      assert.equal(ok, false);
      assert.match(x.errors.join(' '), /^Beach Day was not played: a sound change stopped halfway \(Drums \(timeout for 02 03 00 1c\)\), so the app paused Control to be safe\. If your Orba is silent, turn it off and on again\.$/);
      assert.deepEqual(x.runs.filter(r => r[0] !== 'saveAuto'), [], 'no tempo or key change');
      await wait(100);
      assert.equal(x.dev.sent.length, 0, 'no note was sent');
      assert.equal(x.eng.isPlaying(), false);
      assert.equal(x.store.get().songs.play, null);
    } else {
      assert.equal(ok, true, x.errors.join(' '));
      assert.match(x.statuses.map(s => s[0]).join('\n'), /Could not change: Drums \(timeout for 02 03 00 1c\)/);
      assert.equal(x.eng.isPlaying(), true);
      x.eng.stop('Stopped.');
    }
  }
});

test('engine: the song file\'s own name for a sound counts as a good load (review finding 3)', async () => {
  const x = engineRig();
  const beach = parseArtisong(BEACH);
  const want = Object.fromEntries(beach.parts.map(p => [p.part, p.preset?.name]));
  x.dev.state = { drumName: 'Old Kit', bassName: 'Old Bass', chordName: 'Old Chord' };
  // The library knows these files by other names: only the song's own name matches what the Orba reports.
  x.ctx.engines.library = { loadedFile: () => null, get: f => ({ fileName: f, name: 'Library Name', stem: 'LibStem', _keys: ['libraryname'], source: 'stock' }) };
  x.dev.selectPreset = async function (part, file, opts) { this.selects.push({ part, file }); this.loadedFiles[part] = file; this.state[`${part}Name`] = want[part]; return want[part]; };
  const rows = await x.eng.rescan();
  await x.actions.run('songs.open', { id: rows.find(r => r.title === 'Beach Day').id }, { source: 'key' });
  assert.equal(await x.actions.run('songs.play', {}, { source: 'key' }), true, x.errors.join(' '));
  x.eng.stop('Stopped.');
});

test('notLoadedWords: one sound, the web version, nothing to put back', async () => {
  const { notLoadedWords } = await import('../src/renderer/engines/songs.js');
  assert.equal(notLoadedWords('1981', ['Lead'], { notBack: ['Lead'], web: true }),
    '1981 was not played: your Orba did not load the Lead sound. Your Orba may not have it (other firmware can carry other factory sounds). ' +
    'Load another Lead sound on the Sounds page. The desktop app can list what is on your Orba. If your Orba stays silent, turn it off and on again.');
});

test('engine: Play is refused in plain words when the Orba is not ready, read-only or busy', async () => {
  const x = engineRig();
  const rows = await x.eng.rescan();
  await x.actions.run('songs.open', { id: rows.find(r => r.title === 'Beach Day').id }, { source: 'key' });
  x.store.set({ device: { status: 'disconnected' } });
  assert.equal(x.eng.playWhy(), 'Connect your Orba 2 first.');
  x.store.set({ device: { status: 'ready', mode: 'observe', modeReason: 'Another app has the Orba.' } });
  assert.match(x.eng.playWhy(), /read-only right now: Another app has the Orba/);
  x.store.set({ device: { status: 'ready', mode: 'control' } });
  x.dev.held = 'Sending a sound';
  assert.match(x.eng.playWhy(), /busy with a sound transfer/);
  assert.equal(await x.actions.run('songs.play', {}, { source: 'key' }), false);
  assert.equal(x.dev.selects.length, 0);
  assert.equal(x.dev.sent.length, 0);
});

test('engine: a MIDI file plays on the parts it is routed to (Off leaves a track out) and stops with note-offs', async () => {
  const bytes = midiOf([['Kit', 9, [[0, 36, 200], [480, 38, 200]]], ['Tune', 0, [[0, 72, 400]]], ['Pad', 2, [[0, 60, 900]]]]);
  const x = engineRig({ midiFiles: [{ token: 't1', name: 'Groove', bytes }] });
  assert.equal(await x.actions.run('songs.midi', {}, { source: 'key' }), true);
  assert.equal(await x.actions.run('songs.midiFolder', { key: 'music' }, { source: 'key' }), true);
  assert.equal(x.store.get().songs.midi.files.length, 1);
  assert.equal(await x.actions.run('songs.midiOpen', { token: 't1' }, { source: 'key' }), true, x.errors.join(' '));
  assert.equal(x.store.get().songs.step, 'routes');
  assert.deepEqual(x.store.get().songs.midi.routing, [['1:9', 'drum'], ['2:0', 'lead'], ['3:2', 'chord']]);
  assert.equal(await x.actions.run('songs.midiRoute', { lane: '3:2', part: 'off' }, { source: 'key' }), true);
  assert.equal(x.eng.padsOk(), false, 'no PC pad sounds in this build: only the Orba');
  assert.equal(await x.actions.run('songs.midiTarget', { target: 'pc' }, { source: 'key' }), false);
  assert.equal(await x.actions.run('songs.midiTempo', { tempo: 'orba' }, { source: 'key' }), true);
  assert.equal(await x.actions.run('songs.midiPlay', {}, { source: 'key' }), true, x.errors.join(' '));
  assert.match(x.statuses.at(-1)[0], /at 120 BPM/);
  await wait(250);
  assert.ok(x.dev.sent.length > 0);
  assert.deepEqual([...new Set(x.dev.sent.map(e => e.part))].sort(), ['drum', 'lead']);
  x.eng.stop();
  assert.equal(onsOffs(x.dev.sent), 0);
  assert.equal(x.dev.panics, 1);
  // Every track Off: refused, said why.
  for (const lane of ['1:9', '2:0']) await x.actions.run('songs.midiRoute', { lane, part: 'off' }, { source: 'key' });
  assert.match(x.eng.midiWhy(), /Every track is set to Off/);
  await wait(250);
});

test('engine: Save as MIDI file goes to Documents > Orba 2 Studio > Songs as MIDI; a song with no loops says so', async () => {
  const x = engineRig();
  const rows = await x.eng.rescan();
  await x.actions.run('songs.open', { id: rows.find(r => r.title === 'Beach Day').id }, { source: 'key' });
  assert.equal(await x.actions.run('songs.saveMidi', {}, { source: 'key' }), true, x.errors.join(' '));
  const [, o] = x.runs.find(r => r[0] === 'saveAuto');
  assert.equal(o.subdir, 'Songs as MIDI');
  assert.equal(o.encoding, 'base64');
  assert.match(o.name, /^Beach Day \d{4}-\d{2}-\d{2} \d{4}\.mid$/);
  assert.equal(readSmf(fromBase64(o.data)).ntrks, 5);
  await wait(850);   // the action's own guard against a double press
  await x.actions.run('songs.open', { id: rows.find(r => r.title === '1981').id }, { source: 'key' });
  assert.equal(await x.actions.run('songs.saveMidi', {}, { source: 'key' }), false);
  assert.match(x.errors.at(-1), /no loops with notes/);
});

test('engine: Save my Orba\'s song reads it (only from the app window), keeps the copy, and says so; a mismatch keeps nothing', async () => {
  const saved = [];
  let mode = 'ok';
  const readOrbaSong = async () => {
    if (mode === 'differs') { const e = new Error('refused: the two reads differ'); e.kind = 'differs'; throw e; }
    return { ok: true, bytes: new TextEncoder().encode(CHILL), size: CHILL.length };
  };
  const x = engineRig({ readOrbaSong, saveOrbaCopy: async data => { saved.push(data); return { name: 'orba-song-2026-12-08T10-00-00-000Z.artisong', size: 1 }; } });
  assert.equal(x.actions.get('songs.saveFromOrba').external, false);
  assert.equal(await x.actions.run('songs.saveFromOrba', {}, { source: 'remote' }), false, 'never from the remote, the pipe or the CLI');
  assert.equal(saved.length, 0);
  assert.equal(await x.actions.run('songs.saveFromOrba', {}, { source: 'click' }), true, x.errors.join(' '));
  assert.equal(saved.length, 1);
  assert.equal(new TextDecoder().decode(fromBase64(saved[0])), CHILL);
  assert.equal(x.store.get().songs.save.phase, 'done');
  assert.match(x.store.get().songs.save.text, /Saved "Chillhop Dream" from your Orba/);
  mode = 'differs';
  await wait(850);   // the action's own guard against a double press
  assert.equal(await x.actions.run('songs.saveFromOrba', {}, { source: 'click' }), true);
  assert.equal(saved.length, 1, 'nothing kept');
  assert.equal(x.store.get().songs.save.phase, 'failed');
  assert.match(x.store.get().songs.save.text, /two reads of the song were not the same/);
});

test('source: Songs reaches the Orba only through sendToPart, panic and selectPreset; never the song select or a file write', () => {
  const eng = src('renderer/engines/songs.js'), view = src('renderer/views/songs.js'), play = src('renderer/songplay.js'), core = src('core/artisong.js');
  const calls = new Set([...eng.matchAll(/(?<![.\w?])device\.(\w+)/g)].map(m => m[1]));   // the device object, not the store's s.device
  // state: read only, the part's name before a load, so a load the Orba did not take is caught (feedback 2026-12-19).
  // noteNotTaken only clears the app's own record of a load the Orba did not take. mode: read only, so a sound change
  // that stopped halfway (Control paused) never starts the loops (review 2026-12-19).
  assert.deepEqual([...calls].sort(), ['held', 'loadedFiles', 'mode', 'noteNotTaken', 'panic', 'selectPreset', 'sendToPart', 'state']);
  assert.ok([...eng.matchAll(/(?<![.\w?])device\.state\b(.{0,3})/g)].every(m => !/^\s*=[^=]/.test(m[1])), 'device.state is never assigned');
  for (const [name, text] of [['engine', eng], ['view', view], ['player', play], ['artisong', core]]) {
    for (const re of [/registers\.js'/, /\bSELECT\b/, /eraseSong/, /\bwriteFile\b/, /\bdeleteFile\b/, /\bmkdir\b/, /FileSession/, /holdForFiles/, /\bset(?:Register|Value)\(/, /sysex/i, /\bfiles\.js'/]) {
      assert.doesNotMatch(text, re, `${name}: ${re}`);
    }
  }
  assert.doesNotMatch(view, /device\./, 'the screen never talks to the device');
  assert.match(src('renderer/app.js'), /ctx\.engines\.songs\?\.stop\?\.\(/, 'Stop all sound stops Songs too');
  assert.equal(EAR_NOTE, "Playing on the Orba's sounds has not been checked by ear on firmware 1.1.17 yet. If a part plays the wrong sound, run the port check in Diagnostics.");
});

// ---- main: songlib.js on a temp folder ---------------------------------------------------------------------------

test('songlib: roots in order, a read-only scan of *.artisong, a new dated copy (never over a file), MIDI files checked', async () => {
  const base = mkdtempSync(join(tmpdir(), 'orba-songs-'));
  try {
    const factory = join(base, 'Public'), user = join(base, 'Mine'), backups = join(base, 'device-backup'), saved = join(base, 'songs');
    for (const d of [join(factory, 'Songs'), join(user, 'Songs'), join(backups, '2026-12-01T10-00-00-000Z', 'files', 'Songs'), join(backups, '2026-12-05T10-00-00-000Z', 'files', 'Songs'), join(backups, 'not-a-backup')]) mkdirSync(d, { recursive: true });
    writeFileSync(join(factory, 'Songs', 'BeachDay.artisong'), BEACH);
    writeFileSync(join(factory, 'Songs', 'notes.txt'), 'x'.repeat(40));
    writeFileSync(join(user, 'Songs', 'Chill.artisong'), CHILL);
    writeFileSync(join(backups, '2026-12-05T10-00-00-000Z', 'files', 'Songs', '1981.artisong'), S1981);
    const roots = await songlib.songRoots({ artiphonRoots: [{ kind: 'factory', dir: factory }, { kind: 'user', dir: user }, { kind: 'other', dir: base }], backupRoot: backups, savedRoot: saved });
    assert.deepEqual(roots.map(r => [r.kind, r.backupId ?? null]), [['saved', null], ['factory', null], ['user', null], ['backup', '2026-12-05T10-00-00-000Z'], ['backup', '2026-12-01T10-00-00-000Z']]);
    const scan = await songlib.scanSongs(roots);
    assert.deepEqual(scan.songs.map(s => [s.kind, s.file, s.label]), [['factory', 'BeachDay.artisong', 'Factory songs'], ['user', 'Chill.artisong', 'My songs on this PC'], ['backup', '1981.artisong', 'In a backup of my Orba']]);
    assert.equal(scan.songs[0].text, BEACH);
    assert.ok(scan.songs.every(s => !('full' in s) && !s.text.includes(base)), 'no paths go to the page');
    // A new dated copy; the same time twice gets -1, never an overwrite.
    const bytes = Buffer.from(S1981);
    const now = () => Date.UTC(2026, 11, 8, 20, 15, 0, 0);
    const a = await songlib.saveOrbaCopy(saved, bytes, { now });
    const b = await songlib.saveOrbaCopy(saved, bytes, { now });
    assert.equal(a.name, 'orba-song-2026-12-08T20-15-00-000Z.artisong');
    assert.equal(b.name, 'orba-song-2026-12-08T20-15-00-000Z-1.artisong');
    assert.ok(songlib.SAVED_RE.test(a.name) && songlib.SAVED_RE.test(b.name));
    assert.equal(readFileSync(join(saved, a.name), 'utf8'), S1981);
    await assert.rejects(songlib.saveOrbaCopy(saved, Buffer.from('<Preset/>')), /not a song/);
    await assert.rejects(songlib.saveOrbaCopy(saved, Buffer.alloc(0)), /not a song/);
    const again = await songlib.scanSongs(await songlib.songRoots({ savedRoot: saved }));
    assert.deepEqual(again.songs.map(s => s.kind), ['saved', 'saved']);
    // MIDI: a real one opens; a file that is not MIDI does not.
    const mid = join(base, 'Groove.mid');
    writeFileSync(mid, midiOf([['A', 0, [[0, 60, 10]]]]));
    writeFileSync(join(base, 'fake.mid'), 'x'.repeat(40));
    const got = await songlib.readMidi(mid);
    assert.equal(got.name, 'Groove');
    assert.equal(readMidiForPlay(Uint8Array.from(got.bytes)).ok, true);
    await assert.rejects(songlib.readMidi(join(base, 'fake.mid')), /not a MIDI file/);
    await assert.rejects(songlib.readMidi(join(base, 'gone.mid')), /no longer there/);
    mkdirSync(join(base, 'a', 'b', 'c'), { recursive: true });
    writeFileSync(join(base, 'a', 'Deep.midi'), readFileSync(mid));
    writeFileSync(join(base, 'a', 'b', 'c', 'TooDeep.mid'), readFileSync(mid));
    const listed = await songlib.listMidi({ dir: base, label: 'Music' });
    assert.deepEqual(listed.files.map(f => [f.name, f.where]).sort(), [['Deep', 'Music › a'], ['Groove', 'Music'], ['fake', 'Music']], 'two levels deep, .mid and .midi');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

// ---- the Orba's song: readSavedSong on the simulated Orba (two reads, read-only, no marker) --------------------------

async function transferRig() {
  const t = new MockTransport({ files: { latencyMs: 0, removeSeeds: true } });
  const dev = new OrbaDevice(t);
  const on = new Promise(r => { const off = dev.on('mode', m => { if (m === 'control') { off(); r(); } }); });
  await dev.init();
  await on;
  await wait();
  let state = null;
  const reasons = [], transcripts = [];
  const host = {
    connectCheck: async () => null,
    saveTranscript: async file => { transcripts.push(file); },
    transferState: { get: async () => state, set: async o => { state = o; }, clear: async () => { state = null; } },
  };
  const hold = async (r, o) => { reasons.push(r); return dev.holdForFiles(r, o); };
  const tr = createSoundTransfer({ hold, host, sessionOptions: { timeoutMs: 200 }, sleep: async () => {}, recoveryWaitMs: 0 });
  await tr.init();
  let k = 0;   // each confirmation its own time (a used one is refused), never ahead of the clock
  return { t, dev, tr, reasons, transcripts, marker: () => state, consent: () => ({ kind: 'song', at: Date.now() - 1000 - (k++) }), stop: () => dev._stopPolling?.() };
}
const isOp = (p, op) => p[0] === SET && p[1] === 0x09 && ((p[2] << 8) | p[3]) === op;
const MUTATING_OPS = [0x0001, 0x0003, 0x0008];

test('readSavedSong: the autosave song, read twice in a read-only session under its own hold; nothing written; no marker', async () => {
  const x = await transferRig();
  try {
    assert.equal(AUTOSAVE_SONG.name, MOCK_AUTOSAVE_SONG);
    const want = x.t.fs.get(AUTOSAVE_SONG.dir, AUTOSAVE_SONG.name).data;
    const res = await x.tr.readSavedSong({ consent: x.consent() });
    assert.equal(res.ok, true);
    assert.deepEqual(res.bytes, want);
    assert.equal(res.size, want.length);
    assert.equal(res.crc16, crc16arc(want));
    assert.equal(parseArtisong(new TextDecoder().decode(res.bytes)).ok, true);
    assert.deepEqual(x.reasons, [SONG_HOLD_REASON]);
    assert.ok(!Object.values(HOLD_REASONS).includes(SONG_HOLD_REASON));
    assert.equal(x.t.requests.filter(p => isOp(p, 0x0000)).length, 3, 'the version file and the song twice');
    for (const op of MUTATING_OPS) assert.equal(x.t.requests.filter(p => isOp(p, op)).length, 0);
    assert.equal(x.t.requests.filter(p => p[0] === SET && p[1] === 0x01 && ((p[2] << 8) | p[3]) === 0x0005).length, 0, 'no ProcessRx');
    assert.equal(x.marker(), null, 'no transfer marker for a read');
    assert.equal(x.dev.held, null);
    assert.equal(x.dev.mode, 'control', x.dev.modeReason);
    assert.equal(x.tr.stopped, null);
    // A used confirmation is refused before anything is sent.
    const c = x.consent();
    await x.tr.readSavedSong({ consent: c });
    const n = x.t.requests.length;
    await assert.rejects(x.tr.readSavedSong({ consent: c }), /already used/);
    await assert.rejects(x.tr.readSavedSong({ consent: { kind: 'list', at: Date.now() } }), /no confirmation/);
    assert.equal(x.t.requests.length, n);
  } finally { x.stop(); }
});

test('readSavedSong: two reads that differ (the Orba saved in between) are refused and nothing is returned', async () => {
  const x = await transferRig();
  try {
    let opens = 0;
    x.t.fault(p => {
      if (isOp(p, 0x0000) && String.fromCharCode(...p.slice(4 + 128, 4 + 128 + AUTOSAVE_SONG.name.length)) === AUTOSAVE_SONG.name && ++opens === 2) {
        const f = x.t.fs.get(AUTOSAVE_SONG.dir, AUTOSAVE_SONG.name);
        f.data = Uint8Array.from([...f.data, 0x20]);
      }
      return false;
    });
    await assert.rejects(x.tr.readSavedSong({ consent: x.consent() }), e => e.kind === 'differs' && /not the same/.test(e.message));
    assert.equal(opens, 2);
    assert.equal(x.dev.held, null);
    assert.equal(x.dev.mode, 'control', 'a mismatch is not a stop');
    for (const op of MUTATING_OPS) assert.equal(x.t.requests.filter(p => isOp(p, op)).length, 0);
  } finally { x.stop(); }
});

test('readSavedSong: an Orba with no saved song is refused after the listing, nothing is opened, and nothing latches', async () => {
  const x = await transferRig();
  try {
    assert.ok(x.t.fs.remove(AUTOSAVE_SONG.dir, AUTOSAVE_SONG.name));
    await assert.rejects(x.tr.readSavedSong({ consent: x.consent() }), e => e.kind === 'nosong' && /no saved song yet/.test(e.message) && !e.details?.stopped);
    assert.equal(x.t.requests.filter(p => isOp(p, 0x0000)).length, 1, 'only the version file was opened');
    for (const op of MUTATING_OPS) assert.equal(x.t.requests.filter(p => isOp(p, op)).length, 0);
    assert.equal(x.tr.stopped, null, 'no latch: the next send is not refused');
    assert.equal(x.dev.held, null);
    assert.equal(x.dev.mode, 'control', x.dev.modeReason);
  } finally { x.stop(); }
});

test('review fix: a player that follows a stopped one (or a stopped replay) starts after their last note-offs; the busy check knows a song plays', () => {
  const eng = src('renderer/engines/songs.js');
  assert.match(eng, /const AFTER_STOP_MS = LOOKAHEAD_MS \+ 120;/);
  assert.equal(eng.split('let afterStop = stop(\'Stopped.\');\n      if (quietOthers()) afterStop = true;').length - 1, 2, 'the song and the MIDI file');
  assert.match(eng, /\.\.\.\(afterStop \? \{ startInMs: AFTER_STOP_MS \} : \{\}\)/);
  assert.ok(LOOKAHEAD_MS + 120 > LOOKAHEAD_MS + 50 && LOOKAHEAD_MS + 120 > 150, 'after the replay’s all-notes-off and the player’s trailing offs');
  assert.match(eng, /isBusy: \(\) => \(!!player && playInfo\?\.target !== 'pc'\) \|\| starting/);
});

test('the copied fixtures are only in test/fixtures/songs', () => {
  assert.deepEqual(readdirSync(FIX).sort(), ['1981_c97ef3cee4104a5795dd2f54f939da82.artisong', 'BeachDay_8e8ad6a43286481f9d916b270d254280.artisong', 'ChillhopDream_20d7773d3c434f5aad6b40e5662a27bd.artisong']);
  assert.ok(existsSync(new URL('./fixtures/songs/', import.meta.url)));
});
