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
   (`src/core/registers.js`). No other module builds SysEx. No serial/HID/USB code in v1
   (the main process cancels `select-serial-port`).
2. No SET before the **Original Baseline** exists: a double read, CRC-clean, saved once to
   `userData/baseline.json` and never overwritten (`device.ensureBaseline()`).
3. Every SET: validate → send → ACK → read back → journal entry with the before value (undo).
4. Transport `0x04` (record fresh) is never sent. Erase loop `0x02` / erase song `0x03` only
   via a guarded confirm (two buttons in different positions, locked during click bursts),
   never from hotkeys, the pipe, the CLI, macros or the Remote.
5. Preset select only for filenames in `src/core/vendor/stock-library.json` (183 presets on a
   stock Orba 2) or per-unit confirmed files. Confirm by name readback (PresetEntry name).
6. Persistent device settings (MIDI mode, pitch-bend range, USB layout) live behind an
   "Advanced" confirm. Pan, master volume SET and speaker SET stay hidden (encoding unverified).
7. Anomalies (≥5 CRC errors/min, unexpected reply shape, timeouts mid-sequence) → device drops to
   read-only "observe" mode and explains why.

## Process model
- **Main process** `src/main/`: window + permissions, read-only library & vault, settings,
  baseline/journal/capture files in `userData`, single-instance + `--do <action>` CLI relay,
  named pipe `\\.\pipe\orba2-studio` (`do <actionId>`), Looper Remote window, desktop shortcuts.
- **Main window renderer** `src/renderer/`: owns Web MIDI (backgroundThrottling off), the device,
  the store, the action registry, all engines and all views.
- **Remote window** `src/renderer/remote.html`: always-on-top, non-activating, giant buttons.
  It sends action ids via IPC (main relays to the main window) and receives status pushes.

## Renderer modules
| file | role |
|---|---|
| `core/device.js`, `core/transport.js`, `core/registers.js` | device link, allowlist, safety |
| `core/scales.js` | scale intervals, pad-table generation, key encoding |
| `core/mock.js` | simulated Orba (`--mock`) |
| `renderer/store.js` | observable app state |
| `renderer/actions.js` | action registry: every user-triggerable thing has an id |
| `renderer/input.js` | keyboard map, burst guard, remapping |
| `renderer/ui.js` | DOM helpers + components (button, tile, stepper, chips, confirm, status) |
| `renderer/app.js` | bootstrap, nav, header, dock, view switching |
| `renderer/views/<id>.js` | one file per screen (contract below) |
| `renderer/engines/<name>.js` | non-UI logic: capture, looper, scenes, earcons, keyscale |

### Store
`store.get()` returns the state tree; `store.set(partial)` shallow-merges top-level keys and
notifies; `store.update(key, fn)`; `store.subscribe(fn)` → unsubscribe. Top-level keys:
`device` (mirror of `OrbaDevice.state` + `status`), `ui` (view, uiScale, contrast…), `library`,
`settings` (persisted via `host.setSettings`), `capture`, `looper`, `scenes`, `status` (fixed
status-line text).

### Actions
`actions.define({ id, label, group, run(args, ctx), enabled?(state), danger?: 'confirm',
external?: true|false, keys?: ['Space'] })`. `actions.run(id, args, { source })` where source
is `key|click|remote|pipe|cli|midi`. Burst guard 350 ms per action (configurable). `danger`
actions are never runnable from non-UI sources. Toggles also get explicit on/off variants
(`transport.play`, `transport.pause`, …).

### Default keys (avoid F6–F12, Home, End, PageDown — used by the user's automation tools)
F1 Play · F2 Sounds · F3 Mix · F4 Looper · F5 Capture · Alt+1…9 any screen ·
1 Drum, 2 Bass, 3 Chord, 4 Lead (matches the Orba's [A]+pad 1–4) · Space looper record/overdub ·
P play/pause · R timed record · T tap tempo · +/− tempo · K / Shift+K key up/down ·
L / Shift+L scale next/prev · , / . previous/next sound for the active part · Q quantize cycle ·
M metronome cycle · N save last 2 min · U undo · X panic (all notes off) · Esc cancel.
All remappable by pressing the new key. Auto-repeat ignored.

### View contract
```js
export default {
  id: 'sounds', title: 'Sounds', icon: '◎',
  mount(el, ctx) { /* build DOM into el; subscribe; return nothing */ },
  unmount() { /* remove listeners/subscriptions */ },
};
// ctx = { store, device, actions, host, ui, engines }
```
Layout is fixed (no reflow, no toasts): header status slots, left nav, content, bottom dock.
Targets ≥ 64 px (≥ 120 px on the Remote). UI scale 100–250 % via `host.setZoom`. High contrast
and reduced motion via `data-contrast` / `data-motion` on `<html>`. Every control has an
accessible name; status changes go to an `aria-live` region and optional earcons/speech.

## Engines (v1)
- **keyscale**: key label (octave-preserving) + scale label + 8-byte pad tables at
  `03@0008` (Lead, base 60, pentatonic-thinned for 7-note scales), `03@0009`, `03@000a`
  (Chord/Bass, base 48, diatonic), each followed by commit `01@000b 01`.
- **capture**: always-on ring buffer of incoming MIDI + 1 s JSONL journal (crash recovery),
  take splitting at silence, "save last 30 s / 2 / 5 min / take" → SMF type 1, 480 PPQ, one
  track per part, tempo + key meta. Replay a take through the Orba's part ports.
- **looper**: count-in (host click + numerals + optional speech), record N bars → auto close →
  play; overdub one pass; transport sends bypass the poll queue; state learned from `07@0001`.
- **scenes**: factory songs whose 4 presets are all in the stock list ("Ready") + My Scenes
  snapshots; diff preview; pre-recall snapshot; undo.
- **earcons**: Web Audio clicks/tones for count-in, record start, loop closed, refused, battery.

## Testing
`npm test` (node:test, unit + mock device) · `npx electron . --mock --screenshot=out.png
--view=<id>` for every view · `npx electron . --selftest=<names>` against the real unit
(read-only unless named `write-*`, which restore the baseline). Never touch COM3. Never scan.
