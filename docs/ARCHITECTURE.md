# Orba 2 Studio — architecture contract (v1)

Decided 2026-11-28 from the three-design judge panel (`design-panel-summary.txt`). Builders must
follow this file. Facts about the device live in `RESEARCH.md`.

## Product in one line
The app you open every time you pick up the Orba 2: instant USB connect, a cover-art sound
browser built from the factory library, mix / key / all 11 scales / tempo / quantize, a
hands-free looper, always-on MIDI capture ("save what I just played"), scenes, a live view —
all reachable by single keys, big fixed targets, a Looper Remote window and external triggers.
It never touches firmware, storage, the serial port or undocumented registers.

## Safety rules (non-negotiable)
1. The ONLY path to the device is `OrbaDevice` (`src/core/device.js`) → `REGISTERS` allowlist
   (`src/core/registers.js`). No other module builds SysEx. No serial/HID/USB code in v1 (the main
   process grants only `midi`/`midiSysex`, plus `media` for audio capture only (never video: every
   type in `details.mediaTypes`, or the check's `mediaType`, must be `audio`) for the Note history
   sound recorder, and all of it only to the app's own `file://` pages; a `--mock` run gets none of
   them; everything else is denied; the rule is `permissionAllowed` in `src/main/permissions.js`; it
   also denies device permissions and cancels the serial, HID and USB choosers). Changed with the
   user's OK on 2026-12-08 for the sound recorder.
   One exception, proposed with first-Orba support (`ORBA1.md`): `src/core/serial.js` opens one serial port, the
   Orba 1's control link, and only a port with the Orba 1's USB ids (0000:5740); `permissions.js` grants `serial`
   and picks that port only (`pickOrba1Port`, `deviceAllowed`). The Orba 2's serial port is still never opened, and
   `transport.js` is the only caller of `serial.js`.
2. No SET before the **Original Baseline** exists: a double read, CRC-clean, saved once to
   `userData/baseline.json` and never overwritten (`device.ensureBaseline()`).
3. Every SET: validate → send → ACK → read back → journal entry with the before value (undo).
   **SET ACK is `01 00 00` on this unit** (verified 2026-11-28; the spec documents
   `30 20 00 00 00`, both are accepted). The read-back stays the real check. The one register known to read
   back late is the active part (01@0003): it is read again, 100 ms apart, up to 15 reads (`LAGGING_READBACK`).
   Every other register gets 4 short settle reads (about 300 ms, `READBACK_SETTLE_MS`). A value the Orba kept is
   refused but not counted as a failed reply; after 5 failed replies in a minute Control goes off, and Try again
   (`resumeControl`) turns it back on once the Orba answers every read.
4. Transport `0x04` (record fresh) is never sent. Erase loop `0x02` / erase song `0x03` only
   via a guarded confirm (two buttons in different positions, locked during click bursts),
   never from hotkeys, the pipe, the CLI, macros or the Remote. Defence in depth:
   `device.transport('eraseActiveLoop' | 'eraseSong')` throws unless called with
   `{ confirmed: true }`, which only the two `danger: 'confirm'` actions in `app.js` pass.
5. Preset select only for filenames in `src/core/vendor/stock-library.json` (177 presets on a
   stock Orba 2) or per-unit confirmed files, **and only into their own part**: `app.js` builds
   `allowedByPart` (`stock.presets[part]` filenames, songs under `song`, plus
   `settings.confirmedFiles` with their part) and passes it to `OrbaDevice`; `selectPreset`
   refuses anything else with "That sound does not belong to this part." Confirm by name
   readback (PresetEntry name).
6. Persistent device settings (MIDI mode, pitch-bend range, haptics) live behind an
   "Advanced" confirm on the Settings screen. `speaker`, `usbPortLayout` and every `fx.*.pan`
   are `writable: false` in the allowlist (encoding unverified / no confirmed UI); master volume
   is read-only. **Undo** (U, pipe, CLI, hotkey) refuses when the newest journal entry is one of
   `midiMode`, `pitchBendRange`, `haptics`, `usbPortLayout`, `speaker` and points to Settings.
   `device.snapshot()` / `applySnapshot()` cover only the safe set: `tempo`, `metronome`,
   `quantize.*`, `fx.*.volume|reverb|delay`.
7. Anomalies (≥5 CRC errors/min, unexpected reply shape, timeouts mid-sequence) → device drops to
   read-only "observe" mode and explains why.
8. Stuck notes can always be cleared: the `panic` action is always enabled (key X, Remote,
   hotkey), and `app.js` calls `device.panic()` on `beforeunload`. See the device contract below.
9. File transfer (`src/core/files.js`, spec `SOUND-TRANSFER-SPEC.md`) is the only other path that
   builds device payloads, and only for group-9 file ops and group-1 bulk registers. One encoder
   (`encodeCommand`) refuses anything outside the spec §2.13 whitelist and re-checks every field
   slot (≤ 127 bytes, full path ≤ 108, allowed characters, no reserved names; the one exception is
   reading `/Songs/DefaultSavedSong.artisong`, below). Never overwrite a
   name a fresh listing shows; verify every write by read-back; resend only RxBulkTransfer blocks;
   delete only files the same `FileSession` wrote and whose Close answered 00 (never while a file
   may be open, never after a Close that got no answer or 0x12; only inside Connect's delete
   whitelist). Listing and read requests always go as one RxBulkTransfer message.
   `writeFile` / `mkdir` / `deleteFile` need `{ allowWrite: true }`; a `readOnly` session cannot
   encode OpenForWrite, DeleteFile, CreateDirectory or ProcessRx at all. Its users: the read-only
   `files-*` self-tests (rungs R2-R5, R7), the step-by-step tests in `filewrite.js`, and the Add sound
   screen through `src/renderer/soundtransfer.js`. That module makes exactly four kinds of session (write,
   load-only, look and remove-only) and never sends GetFileCRC. It deletes only one of the user's own sounds,
   only in a `removeOnly` session and only through `deleteCheckedFile` (rule K7b in docs/SOUND-TRANSFER-SPEC.md):
   each file listed and read back byte-identical to the PC copy in that session, not in the factory list read in
   it, no song, saved slot or other sound using it, and the name of the sound's part (Bass, Lead or Chord) another
   sound (the restart rule was dropped on 2026-12-07). One DeleteFile per file, the settings file first, never resent; DeleteDirectory is never sent. My sounds starts a
   remove only from a sound's own screen, after a read-only pre-check and a confirm. The five first-time checks (spec R13)
   were removed on 2026-12-03 (Part 1 of My sounds; `mysounds-migrate.js` carried their records over once).
   My sounds makes the user's own sounds for Bass, Lead and Chord, one part per sound, from the part table
   `src/core/ownparts.js` (`OWN_PARTS`: word, PresetEntry mode, folder, name register, stock sound, file-count window).
   Each part has its own template and gate (`soundbuild.js` `checkPresetAgainstTemplate(bytes, { part })`; spec §3.6),
   and a sound loads only through `FileSession.loadPartPreset(part, …)` (the part's folder listed and the sound read
   back byte for byte, then the part's assign 03@0027 Bass, 03@0029 Lead or 03@0028 Chord, and the commit 03@0022;
   never 03@0023 or 03@0024). The first Lead and the first Chord load are each their own step (FIRST, then HEARD,
   below); the first Lead and Chord sounds from this app loaded and played on one real Orba 2 on 2026-12-15 (spec
   R15, R16a, R16b; §6.8).
   The one reserved name that may be named at all: `/Songs/DefaultSavedSong.artisong` (the Orba's own saved
   song, `files.js` `AUTOSAVE_SONG`), for **reading only**, and only in a plain `readOnly` session (not
   remove-only, not load-sound). Only OpenForRead may carry it; OpenForWrite, DeleteFile and GetFileCRC still
   refuse it, as does every other caller of `checkFile` / `fileFields` (the backup still skips it). Its one user
   is the Songs screen's "Save my Orba's song" (`soundtransfer.js` `readSavedSong`): the look session, its own
   hold (`SONG_HOLD_REASON`), no transfer marker, the file read twice and refused unless both reads match; the
   copy goes to `userData/songs` on the PC. The app never writes a song or a MIDI file onto the Orba.
   Drum kits (the Drum kit screen, 2026-12-08; one kit loaded on the real Orba 2026-12-13, firmware 1.1.17; spec rungs D1-D3, §3.5): the same transfer runs them (`checkKitFactory`
   in the look session, `installKit` in the write session, `loadKit` in the load session), only for kits that pass
   `checkKitAgainstTemplate` (Connect's SUBS13 shape, `src/core/drumkit.js`). Kit files go only to `/Presets/Drum` and
   `/SamplePools/User/UserDrums_<32hex>`, new names only. A kit loads only through `FileSession.loadDrumPreset`
   (every kit file and factory drum sound listed, every kit file read back, then 03@0026 + 03@0022; 03@0021 is never
   sent). The drum remove rule `drumRemoveAllowedByPolicy` is separate from the Bass one and not used by any
   delete yet. The Sounds screen's Load never loads a user kit (app.js takes them out of the allowed sets). On a real
   Orba a kit is sent or loaded only after the same first-time checks as Add sound (`preflight().whyNot`).

## Process model
- **Main process** `src/main/`: window + permissions, read-only library & vault, settings,
  baseline/journal/capture files in `userData`, single-instance + `--do <action>` CLI relay,
  named pipe `\\.\pipe\orba2-studio` (`do <actionId>`), Looper Remote window, desktop shortcuts.
  Feature IPC (all `mainOnly`, no path ever reaches the page): `pads:listFactory` / `pads:readFactory`
  (`padsamples.js`, read-only, the Artiphon factory `SamplePools` WAVs only), `songs:scan` (`songlib.js`,
  read-only: Artiphon user and factory Songs, the app's device backups, `userData/songs`), `songs:saveOrbaCopy`
  (a NEW dated file in `userData/songs`, never an overwrite), `songs:listMidi` / `songs:openMidi` (tokens, like
  `audio:list`).
- **Main window renderer** `src/renderer/`: owns Web MIDI (backgroundThrottling off), the device,
  the store, the action registry, all engines and all views.
- **Remote window** `src/renderer/remote.html`: always-on-top, non-activating, giant buttons.
  It sends action ids via IPC (main relays to the main window) and receives status pushes.
  It loads `src/main/remote-preload.js`, which exposes only `window.orbaRemote`
  (`run(id)`, `hello()`, `onStatus(cb)`), never the main window's `window.host`. `remote.js`
  uses nothing else. The state it shows comes from the bridge snapshot (`transportName` uses the
  shared names below; `playing` is always false until the playing value is seen on hardware). While the
  set list has scenes, a full-width **Next in set list** button (`scenes.setlistNext`, in `REMOTE_BUTTONS`)
  sits on top; it is hidden otherwise.

## Renderer modules
| file | role |
|---|---|
| `core/device.js`, `core/transport.js`, `core/registers.js` | device link, allowlist, safety |
| `core/scales.js` | scale intervals, pad-table generation, key encoding |
| `core/mock.js` | simulated Orba (`--mock`; `--mock-model=orba1` for a first Orba) |
| `core/orba1.js`, `core/serial.js`, `core/vendor/orba1-sounds.json` | the first Orba (`ORBA1.md`): its register list, raw serial frames, sound table, and the Web Serial link |
| `renderer/store.js` | observable app state |
| `renderer/actions.js` | action registry: every user-triggerable thing has an id |
| `renderer/input.js` | keyboard map, burst guard, remapping |
| `renderer/escape.js` | the Esc stack shared by `ui.js` (`pushEscape`) and `input.js` (`runEscape`) |
| `renderer/ui.js` | DOM helpers + components (button, tile, stepper, chips, confirm, status, the "?" button `ui.help(id)`) |
| `renderer/help.js` | the "?" buttons' words (`HELP`, one entry per id, optional web words) and the note that opens under a "?" (`createHelp`); `test/help.test.mjs` checks every id a screen uses has words and every entry is used |
| `renderer/app.js` | bootstrap, nav, header, dock, view switching |
| `renderer/views/<id>.js` | one file per screen (contract below) |
| `renderer/engines/<name>.js` | non-UI logic: capture, looper, scenes, earcons, keyscale, history, setlist, gestures, songs, practice, pads, drumkit |
| `renderer/<pkg>.css` | each feature screen's own sheet, linked after `look.css` and scoped to its screen: `scenes.css` (`.sl-*`, `.gx`, the Remote's `#pad`), `practice.css` (`.pr-*`, `.pn-*`), `history.css` (`.hx-*`), `songs.css` (`.sg*`), `pads.css` (`.pd-*`), `drumkit.css` (`.dk-*`) |
| `renderer/history-math.js` | Note history additions, pure: piano-roll layout, beat cuts, one loop pass, 16-bit PCM store, WAV writer, sample-rate converter |
| `renderer/history-view.js` | Note history additions on screen: entry row, piano roll with cuts, sound recorder |
| `renderer/history-rec.js`, `renderer/history-worklet.js` | the sound recorder: a PC audio input (`getUserMedia`, audio only) through an AudioWorklet tap to 48 kHz 16-bit samples; simulated on `--mock` |
| `renderer/views/scenes-setlist.js`, `renderer/views/scenes-gestures.js` | the Scenes screen's set list mode (play and arrange steps); the Settings section for hands-free gestures |
| `core/artisong.js` | Orba song files, pure: name, tempo, key, scale, the four sounds, loop notes (`decodeLoopEvents`), song to MIDI plan |
| `renderer/songplay.js` | the note player for songs and MIDI files (timestamps ahead, loops, note-offs on stop) |
| `renderer/practice-core.js`, `renderer/padnames.js` | Practice, pure: pad notes and chord names, speed trainer, ear game, arpeggio and beat clocks; the Play screen's "What the pads play" table |
| `renderer/padsmodel.js`, `renderer/padsounds.js` | the Pads screen, pure: pad map, learn, pad sets, the kit parser, the music-program filter, the WAV render; the app's own built-in drum sounds |
| `core/drumkit.js`, `core/vendor/drum-template.js` | the user's drum kit: Connect's SUBS13 shape as a template, `buildDrumKit`, `checkKitAgainstTemplate`, pad WAV shaping, `isUserKitFile` |
| `renderer/drumkitscreen.js` | the Drum kit screen's step model (pure) |
| `core/ownparts.js`, `core/vendor/lead-template.js`, `core/vendor/chord-template.js` | the parts My sounds makes the user's own sounds for, in screen order: Bass, Lead, Chord. One frozen row per part (word, PresetEntry mode, preset folder, name register, stock sound, file-count window: Bass 8-10, Lead and Chord 5-10), plus `partOrBass`, `countFits`, `partsForCount`; pure data. The Lead and Chord templates are generated by `tools/make_part_template.mjs` (spec §3.6). `files.js` never imports it. |
| `renderer/engines/addsound.js`, `renderer/views/mysounds-model.js`, `renderer/views/mysounds.js` | My sounds: the engine, the pure screen model, the view. A new sound is "New sound n of 4" (Pick, Part, Send, Use): FILES (pick the file), **PART** ("Which part is {t} for?": one big square cell per part whose window holds the sound's file count, a part that does not fit is absent; Main "Make it a {Part} sound"), SEND, then the load. For the first Lead and the first Chord sound from this app (`firstFor(part)`, `settings.partFirstLoads`), SEND only sends; the load is **FIRST** (its own screen and confirm, the way back required) and then **HEARD** ("Do you hear {t} on the Lead?": "Yes, I hear it" shows after 3 s; No puts the part back). A pass is stored only on a real Orba. `PART_TRIED` in addsound.js was null for both parts until R15 and R16b really passed; since 2026-12-15 it names 'firmware 1.1.17' for both, set by hand in its own commit, so FIRST says a sound of that part loaded and played on one real Orba 2 but not on the user's yet. |
| `main/permissions.js` | the permission rule of safety rule 1, a pure function (`permissionAllowed`) |
| `main/padsamples.js`, `main/songlib.js` | read-only PC files for Pads (factory drum WAVs) and Songs (song folders, MIDI files), plus the one dated song copy |

### Store
`store.get()` returns the state tree; `store.set(partial)` shallow-merges top-level keys and
notifies; `store.update(key, fn)`; `store.subscribe(fn)` → unsubscribe. Top-level keys:
`device` (mirror of `OrbaDevice.state` + `status`), `ui` (view, uiScale, contrast…), `library`,
`settings` (persisted via `host.setSettings`), `capture`, `looper`, `scenes`, `automation`
(bridge: Remote open, vault progress, hotkeys, pipe), `status` (fixed status-line text), and the
feature engines' own keys: `setlist`, `history`, `songs`, `practice`, `drumKit` (the Pads screen keeps
its state inside its engine). New settings keys: `gestures`, `practice`, `padsOn`, `padsGestures`,
`padsVolume`, `padsDaw`, `historyInputId`, `drumKit`; each reads a missing value as its default.

### Actions
`actions.define({ id, label, group, run(args, ctx), enabled?(state), danger?: 'confirm',
external?: true|false, noKey?: true, keys?: ['Space'] })`. `actions.run(id, args, { source })`
where source is `key|click|remote|pipe|cli|hotkey|midi`. Burst guard 350 ms per action
(configurable). `danger` and `external: false` actions are never runnable from non-UI sources
(`remote|pipe|cli|hotkey`). Toggles also get explicit on/off variants (`transport.play`,
`transport.pause`, …).
- `noKey: true` marks an argument-only action (`tempo.set`, `key.set`, …): the keymap UI shows
  it as click-only and the bridge's `list` query leaves it out (the pipe and CLI pass `{}`).
- `external: false` also covers persistent or protective switches: `hotkeys.enable` (turning
  global hotkeys off stays external), the burst-guard setters.
- Buttons: `ui.actionButton(id)` shows availability with `aria-disabled="true"`, never the
  native `disabled` property (Chromium moves focus to `<body>` when a focused button becomes
  disabled), and ignores clicks while it is set. Views paint availability with
  `b.setAttribute('aria-disabled', String(!actions.isEnabled(id)))` (or `ui.setActionDisabled`)
  and must not set `.disabled` on action buttons. Key hints (`.kb[data-keyhint]`) and the nav
  follow keymap changes at once.

### Escape (one Esc cancels one thing)
`ui.pushEscape(fn)` returns `remove()`. On Esc, `input.js` calls only the most recently pushed
handler (a modal confirm dialog always wins); when the stack is empty it dispatches the legacy
document event `orba:escape`. Push only while something is actually cancellable (confirm dialog
open, timed take running, replay running, port check asking, search box focused with text) and
remove it as soon as it is not.

### Default keys (avoid F6–F12, Home, End, PageDown — used by the user's automation tools)
F1 Play · F2 Sounds · F3 Mix · F4 Looper · F5 Capture · Alt+1…9 the first nine screens, Alt+0 the
tenth (nav order: the nine v0.10 screens as they were — Play, Sounds, Mix, Looper, Note history, Scenes,
Live view, Settings, Diagnostics — then Pads (Alt+0), Songs, Practice, Drum kit) · G Songs · E Practice · D Drum kit ·
1 Drum, 2 Bass, 3 Chord, 4 Lead (matches the Orba's [A]+pad 1–4) · Space looper record/overdub ·
P play/pause · R timed record · Shift+R overdub one pass · T tap tempo · +/− tempo ·
K / Shift+K key up/down · L / Shift+L scale next/prev · , / . previous/next sound for the active
part · Q quantize cycle · M metronome cycle · N save last 2 min · Shift+N save last 5 min ·
U undo · X panic (all notes off) · A My sounds · I say where I am (Add sound) · Esc cancel.
Feature keys (declared on their actions): Num 1–8 the PC pads (Pads; only with Num Lock on: with it off they are
Home, End, Page Down and the arrows, and input.js runs nothing for them) · Shift+1–8 the Practice pads
on the Orba · S / Shift+S next/previous in set list · Shift+G play the open song · V a take's notes ·
[ ] start cut, Shift+[ Shift+] end cut · O save one loop pass · W record the sound. No two actions
share a default key.
All remappable by pressing the new key (except `danger` and `noKey` actions, which are
click-only). Auto-repeat ignored. Actions may declare their own default with `keys: [...]`
(app defaults and the user's remaps win).

### Device contract (shared names; `src/core/`)
- `registers.js` exports `TRANSPORT_STATE_NAMES = { 0: 'Stopped', 2: 'Recording' }` and
  `isRecordingState(ts)` (`ts === 2`), as seen on this unit (RESEARCH.md). Any other value is
  shown as `State N`. The dock, the bridge snapshot and the Remote all use these.
- `device.transport(action, { confirmed = false } = {})`: `eraseActiveLoop` / `eraseSong` throw
  unless `confirmed: true`. After a successful transport write the device emits
  `'transport'` (action) (the looper engine logs presses from every source).
- `new OrbaDevice(transport, { host, allowedFiles, allowedByPart })`, where `allowedByPart` is
  `{ drum, bass, chord, lead, song }` of `Set`s; `selectPreset(target, file)` refuses a file not
  in `allowedByPart[target]` (when provided). `app.js` refills the same Sets in place when
  `settings.confirmedFiles` or the scanned library changes (`ctx.allowedFiles`,
  `ctx.allowedByPart`, `ctx.stockByPart`). A confirmed entry is a filename or
  `{ file, part }`; a bare filename gets its part from the library folder (`.artisong` → song).
- `device.sendToPart` lets note-off (`0x8n`), CC120 and CC123 through whenever the transport
  ports exist, even when the status is not `ready`. `device.panic()` sends CC123 + CC120 +
  explicit note-offs (all 128 notes) to every part: on its own port (firmware 1.0.x), or on its
  own channel of the one shared port (1.1.17+, `transport.onPartChannel`). Not yet tested on
  hardware. The `panic` action first stops a running capture replay
  (`engines.capture.stopReplay()`, which sends its own all-off; it also ends a cut replay) and a sound preview
  (`engines.library.stopAudition()`, `engines.addsound.stopPreview()`), then everything the feature
  engines play (`practice.stopAll()`, `songs.stop()`, `pads.stopAll()`, `drumkit.stopNotes()`, each sending
  the note-offs for the notes it started), then runs `engines.notes.allOff()` if present, else
  `device.panic()` (one all-off path). With a confirm dialog open, Panic is the only key that runs.
- `device.snapshot()` / `applySnapshot()` only cover the safe set (rule 6).

### View contract
```js
export default {
  id: 'sounds', title: 'Sounds', icon: '◎',
  mount(el, ctx) { /* build DOM into el; subscribe; return nothing */ },
  unmount() { /* remove listeners/subscriptions */ },
};
// ctx = { store, device, actions, host, ui, engines }
```
Layout is fixed (no reflow on status changes, no toasts): header status slots, left nav,
content, bottom dock. Targets ≥ 64 px (≥ 120 px on the Remote), including chips (`.chip`) and
nav buttons. UI scale 100–250 % via `host.setZoom`. The shell never clips at any scale: every
grid track is `minmax(0, …)`, `#main` scrolls, the nav's screen list scrolls on its own (Panic
and the mode box always stay in view), and compact layouts kick in by CSS width (they follow
the zoom): ≤ 1200 px tighter dock, ≤ 900 px narrow nav (icon over a short name), header labels
hidden; wider than 900 px but under 1041 px tall, the screen list in two columns (name over
its key) so all thirteen screens fit without a scroll; ≤ 760 px dock without the looper info slot or key hints; ≤ 600 px Record/Play show their
symbol only and the header shows the connection as a dot (text in the tooltip). The dock
scrolls sideways only below the window minimum. Views must cope with a content area down to
about 420 px wide (use `minmax(0, …)` tracks, wrapping rows, `.grid.cols-4` for 4→2→1).
High contrast and reduced motion via `data-contrast` / `data-motion` on `<html>`. Every control
has an accessible name; status changes go to an `aria-live` region and optional
earcons/speech.

## Engines (v1)
- **keyscale**: key label (octave-preserving) + scale label + 8-byte pad tables at
  `03@0008` (Lead, base 60, pentatonic-thinned for 7-note scales), `03@0009`, `03@000a`
  (Chord/Bass, base 48, diatonic), each followed by commit `01@000b 01`.
- **capture**: always-on ring buffer of incoming MIDI + 1 s JSONL journal (crash recovery),
  take splitting at silence, "save last 30 s / 2 / 5 min / take" → SMF type 1, 480 PPQ, one
  track per part, tempo + key meta. Replay a take through the Orba's part ports.
- **history** (after capture and looper): on the Note history screen, a take's notes as a piano roll
  with its start and end cut one beat per press (`[` `]`, Shift for the end); Save as MIDI and Replay use
  the cut take (capture's `buildRange` / `replayRange`, so Stop, Esc and panic end it). Save one loop pass
  (O): the looper's loop length (bars x tempo, from Timed record), or the last 4 bars at today's tempo when
  unknown (said so). Record the sound (W): a PC sound input to a 48 kHz 16-bit WAV in Captures, with the notes
  played meanwhile as a MIDI file of the same name; opened only from the app window (`external: false`).
- **looper**: count-in (host click + numerals + optional speech), record N bars → auto close →
  play; overdub one pass; transport sends bypass the poll queue; state learned from `07@0001`.
- **scenes**: factory songs whose 4 presets are all in the stock list ("Ready") + My Scenes
  snapshots; diff preview; pre-recall snapshot; undo. Apply order: sounds, tempo, key/scale,
  quantize. The song-select register is never used. My scenes live in
  `userData/scenes/my-scenes.json`, undo snapshots (last 10) in
  `userData/scenes/undo-recall.json`.
- **earcons**: Web Audio clicks/tones for count-in, record start, loop closed, refused, battery.
  The earcons engine (first in `ENGINES`) also installs the Settings and Diagnostics actions
  (`installSettings(ctx, { play })` from `views/settings.js`, `installDiagnostics(ctx)` from
  `views/diagnostics.js`); a saved port map is applied there, before `device.init()`.
- **bridge**: runs actions from the Looper Remote, `--do`, the named pipe and global hotkeys
  through the same registry (with their real source), and pushes the status snapshot to the
  Remote. Its `list` query returns only actions that are not `danger`, not `external: false`
  and not `noKey`.

Feature engines (merged 2026-12-08; tried on the simulated Orba only, except My drum kit: one kit loaded and played
on the real Orba on 2026-12-13). They install after the
engines they use and before the bridge. None adds a register, and none builds SysEx: notes go
only through `device.sendToPart`, and files only through `soundtransfer.js`.
- **setlist** (Scenes screen, set list mode): My scenes and Ready factory scenes in show order, in
  `userData/scenes/setlist.json`. Next / Previous apply a scene through `scenes.recall` (so Undo recall
  works), skip scenes that are not ready and wrap after the last; Start again sends nothing.
- **gestures**: Bump (note 39) or Shake (note 69, or CC2 ≥ 64 on the Drum part) can run one of four
  actions (`settings.gestures`, off by default) through the registry with source `midi`: a 1.5 s
  quiet time, never a `danger` or `external: false` action, never while a confirm is open.
- **songs** (Songs screen): the song library from `songs:scan`, song to MIDI, Play on the Orba
  (`selectPreset` only for sounds in `allowedByPart`, tempo and key through their actions, loops until
  Stop), Play a MIDI file, and Save my Orba's song (`readSavedSong`, rule 9).
- **practice** (Practice screen): speed trainer (writes only the `tempo` register, and puts the old
  tempo back on Stop), ear game (a Web Audio tone on the PC), PC pads, arpeggiator and beats on the
  Orba through `sendToPart`.
- **pads** (Pads screen): plays the Orba's Drum pad hits on the PC with Web Audio (never sends to the
  Orba), pad sets in `userData/pads`, the music-program send (a non-Orba MIDI port only; never SysEx or
  Program Change), Mute / Unmute Orba drums through `mix.mute.drum` / `mix.unmute.drum`.
- **drumkit** (Drum kit screen): the drum kit rungs D1-D3 (rule 9) and Play pad through `sendToPart`.

## Testing
`npm test` (node:test, unit + mock device) · `npx electron . --mock --screenshot=out.png
--view=<id>` for every view (always with `--mock`; add `--width=1088 --height=688` to see the
125 % layout) · `npx electron . --selftest=<names>` against the real unit (read-only unless
named `write-*`, which restore the baseline; only when the user asks). Never touch COM3.
Never scan. With `--mock` every self-test runs on the simulated Orba, and the main process refuses
Web MIDI and audio capture to `--mock` runs (the sound recorder simulates its inputs there). Screenshot states for the
feature screens (mock only): `--practice=<step>[-run]`, `--history-shot=roll|cut|record|recording`,
`--mock-songs=list|song|midi|routes[-zoom]`, and `--view=` ids `pads-*`, `drumkit-*`, `scenes-setlist|arrange|browse`.
My sounds shots take their state from the file name (`--view=mysounds --screenshot=addsound-<shot>.png` or
`mysounds-<shot>.png`; `--view=sounds --screenshot=grid-<shot>.png` for the Sounds grid), for example `addsound-part`,
`addsound-part-high` (a 440 Hz note: Lead and Chord only), `addsound-first`, `addsound-first-confirm`,
`addsound-heard-wait`, `addsound-heard` (add `--mock-latency=0` for these four), `mysounds-sounds-parts` and
`grid-mine-lead`. `--mock-sounds=<n>` makes n saved sounds and `--mock-sound-parts=bass,lead,chord` gives each its
part in turn (Bass past the list's end; simulated runs only).
File-transfer self-tests (`src/renderer/filetests.js`, read-only, each in
its own run, Artiphon Connect closed): `files-gets` (R2), `files-list` (R3/R4), `files-read` (R5),
`files-backup` (R7: `userData/device-backup/<id>/` + SHA-256 `manifest.json`, resumable;
`--backup-samples` adds /SamplePools, `--backup-max-files=N` stops cleanly after N new files,
`--backup-new` starts a fresh backup instead of resuming; `--max-message=128` is the §4 R9 fallback
size for write chunks only, so it changes nothing in these read-only rungs: listing and read
requests always go as one message, as Connect sends them). Each saves its full frame transcript
to `userData/file-transcripts/`. A files-* name must be the only test in its run, and a self-test
on the real Orba is refused while Orba 2 Studio (or another real self-test) is running.
