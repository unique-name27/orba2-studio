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
2. No SET before the **Original Baseline** exists: a double read, CRC-clean, saved once to
   `userData/baseline.json` and never overwritten (`device.ensureBaseline()`).
3. Every SET: validate → send → ACK → read back → journal entry with the before value (undo).
   **SET ACK is `01 00 00` on this unit** (verified 2026-11-28; the spec documents
   `30 20 00 00 00`, both are accepted). The read-back stays the real check.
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
   slot (≤ 127 bytes, full path ≤ 108, allowed characters, no reserved names). Never overwrite a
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
   it, no song, saved slot or other sound using it, the Bass another sound, and the restart rule met. One
   DeleteFile per file, the settings file first, never resent; DeleteDirectory is never sent. My sounds starts a
   remove only from a sound's own screen, after a read-only pre-check and a confirm. On a real Orba, Add sound sends and
   loads the user's own sounds only after the five first-time checks (spec R13) passed, with the
   checklist ticked in this app session.

## Process model
- **Main process** `src/main/`: window + permissions, read-only library & vault, settings,
  baseline/journal/capture files in `userData`, single-instance + `--do <action>` CLI relay,
  named pipe `\\.\pipe\orba2-studio` (`do <actionId>`), Looper Remote window, desktop shortcuts.
- **Main window renderer** `src/renderer/`: owns Web MIDI (backgroundThrottling off), the device,
  the store, the action registry, all engines and all views.
- **Remote window** `src/renderer/remote.html`: always-on-top, non-activating, giant buttons.
  It sends action ids via IPC (main relays to the main window) and receives status pushes.
  It loads `src/main/remote-preload.js`, which exposes only `window.orbaRemote`
  (`run(id)`, `hello()`, `onStatus(cb)`), never the main window's `window.host`. `remote.js`
  uses nothing else. The state it shows comes from the bridge snapshot (`transportName` uses the
  shared names below; `playing` is always false until the playing value is seen on hardware).

## Renderer modules
| file | role |
|---|---|
| `core/device.js`, `core/transport.js`, `core/registers.js` | device link, allowlist, safety |
| `core/scales.js` | scale intervals, pad-table generation, key encoding |
| `core/mock.js` | simulated Orba (`--mock`) |
| `renderer/store.js` | observable app state |
| `renderer/actions.js` | action registry: every user-triggerable thing has an id |
| `renderer/input.js` | keyboard map, burst guard, remapping |
| `renderer/escape.js` | the Esc stack shared by `ui.js` (`pushEscape`) and `input.js` (`runEscape`) |
| `renderer/ui.js` | DOM helpers + components (button, tile, stepper, chips, confirm, status) |
| `renderer/app.js` | bootstrap, nav, header, dock, view switching |
| `renderer/views/<id>.js` | one file per screen (contract below) |
| `renderer/engines/<name>.js` | non-UI logic: capture, looper, scenes, earcons, keyscale, history |
| `renderer/history-math.js` | Note history additions, pure: piano-roll layout, beat cuts, one loop pass, 16-bit PCM store, WAV writer, sample-rate converter |
| `renderer/history-view.js`, `renderer/history.css` | Note history additions on screen: entry row, piano roll with cuts, sound recorder |
| `renderer/history-rec.js`, `renderer/history-worklet.js` | the sound recorder: a PC audio input (`getUserMedia`, audio only) through an AudioWorklet tap to 48 kHz 16-bit samples; simulated on `--mock` |
| `main/permissions.js` | the permission rule of safety rule 1, a pure function (`permissionAllowed`) |

### Store
`store.get()` returns the state tree; `store.set(partial)` shallow-merges top-level keys and
notifies; `store.update(key, fn)`; `store.subscribe(fn)` → unsubscribe. Top-level keys:
`device` (mirror of `OrbaDevice.state` + `status`), `ui` (view, uiScale, contrast…), `library`,
`settings` (persisted via `host.setSettings`), `capture`, `looper`, `scenes`, `automation`
(bridge: Remote open, vault progress, hotkeys, pipe), `status` (fixed status-line text).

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
F1 Play · F2 Sounds · F3 Mix · F4 Looper · F5 Capture · Alt+1…9 any screen ·
1 Drum, 2 Bass, 3 Chord, 4 Lead (matches the Orba's [A]+pad 1–4) · Space looper record/overdub ·
P play/pause · R timed record · Shift+R overdub one pass · T tap tempo · +/− tempo ·
K / Shift+K key up/down · L / Shift+L scale next/prev · , / . previous/next sound for the active
part · Q quantize cycle · M metronome cycle · N save last 2 min · Shift+N save last 5 min ·
U undo · X panic (all notes off) · Esc cancel.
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
  (`engines.capture.stopReplay()`, which sends its own all-off) and a sound preview
  (`engines.library.stopAudition()`), then runs `engines.notes.allOff()` if present, else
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
hidden; ≤ 760 px dock without the looper info slot or key hints; ≤ 600 px Record/Play show their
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

## Testing
`npm test` (node:test, unit + mock device) · `npx electron . --mock --screenshot=out.png
--view=<id>` for every view (always with `--mock`; add `--width=1088 --height=688` to see the
125 % layout) · `npx electron . --selftest=<names>` against the real unit (read-only unless
named `write-*`, which restore the baseline; only when the user asks). Never touch COM3.
Never scan. With `--mock` every self-test runs on the simulated Orba, and the main process refuses
Web MIDI and audio capture to `--mock` runs (the sound recorder simulates its inputs there). File-transfer self-tests (`src/renderer/filetests.js`, read-only, each in
its own run, Artiphon Connect closed): `files-gets` (R2), `files-list` (R3/R4), `files-read` (R5),
`files-backup` (R7: `userData/device-backup/<id>/` + SHA-256 `manifest.json`, resumable;
`--backup-samples` adds /SamplePools, `--backup-max-files=N` stops cleanly after N new files,
`--backup-new` starts a fresh backup instead of resuming; `--max-message=128` is the §4 R9 fallback
size for write chunks only, so it changes nothing in these read-only rungs: listing and read
requests always go as one message, as Connect sends them). Each saves its full frame transcript
to `userData/file-transcripts/`. A files-* name must be the only test in its run, and a self-test
on the real Orba is refused while Orba 2 Studio (or another real self-test) is running.
