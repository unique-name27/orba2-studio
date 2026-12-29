# The first Orba ("Orba 1")

Orba 2 Studio also works with the first Orba, with fewer features. This file says how, and what is not checked yet.
Every fact about the Orba 1 here comes from [holofermes/orba-console](https://github.com/holofermes/orba-console)
(MIT), which drives an Orba 1 over USB.

**Status: tried on one real Orba 1 on 2026-12-29, in the web version (Chrome on macOS).** What was seen there is in
[Seen on a real Orba 1](#seen-on-a-real-orba-1); what was not is in [Not checked yet](#not-checked-yet).

## How an Orba 1 differs

| | Orba 2 | Orba 1 |
| --- | --- | --- |
| Control link over USB | SysEx on its USB MIDI port | Raw ArtiComm frames on its USB serial (CDC) interface. Its MIDI port carries notes only: SysEx sent there is never answered |
| Frame | `F0 00 <7-bit packed packet> F7` | the packet itself: `82 01 msgId lenHi lenLo payload… crcHi crcLo` |
| USB ids | 34B0:0202 | 0000:5740 |
| Sounds | files on the Orba, selected by file name (03@0026-0029 + commit) | no files. A sound is about 99 values (a drum kit: 172) written to the audio engine in one `SET 02` message, then its name to the part's name register |
| Registers the app reads | all of `registers.js` | `ORBA1_REGISTER_IDS` in `src/core/orba1.js`: active part, USB port layout, MIDI mode, pitch-bend range, battery, key, scale, the names, tempo, quantize |
| Mix, looper state, metronome, haptics, speaker, master volume | yes | not read and not written (see below) |
| Files: My sounds, My drum kit, backups, Save my Orba's song | desktop app | none: refused before anything is sent |

## What works

Play and the part keys, Sounds (the 71 stock Orba 1 sounds: 15 Drum, 17 Bass, 21 Chord, 18 Lead), key and scale,
tempo, quantize, the looper keys (Record, Play, Pause, the guarded erases), Note history, Live view, Practice, Pads,
MIDI mode and pitch-bend range in Settings, Undo.

What does not, and what the app says instead:

- **Mix**: the Orba 1's mixer sits at other addresses and orba-console found it not audible. The Mix screen says so;
  `fx.*` is never read or written.
- **Looper state**: 07@0001 and 07@0008 were not seen read on an Orba 1, so the dock shows "not shown by this Orba".
  The looper keys are still sent.
- **Metronome, haptics, speaker, master volume**: not seen read on an Orba 1, so not asked.
- **Scenes made from factory songs, songs' own sounds**: they name Orba 2 sound files, which an Orba 1 refuses with
  "That sound is for the Orba 2."
- **Notes sent to a part** (Practice, Songs, previews): with one MIDI port the Orba 1 ignores the MIDI channel and
  plays every note with the active part (heard on a real Orba 1). Switch the part first.

## Connecting

The serial port can only be opened after a click (a browser rule), so an Orba 1 needs one more step than an Orba 2:

1. Plug the Orba 1 in and start the app (or, on the web page, press **Connect my Orba** first).
2. Press **Connect an Orba 1** at the bottom of the window. The browser lists only the Orba 1 (filter 0000:5740); in
   the desktop app it is picked without a list.
3. Next time the page opens the Orba 1 it was allowed before without asking.

The web version needs Web Serial: Chrome or Edge on a computer. On Linux the Orba 1 may get no serial port at all
(orba-console falls back to raw WebUSB there); this app does not, so Linux is not supported yet.

## Safety

The Orba 2 rules of `ARCHITECTURE.md` hold for the Orba 1 too: one path to the device (`OrbaDevice`), a baseline
before any SET, validate → send → ACK → read back → journal. What is added, and how it is kept narrow:

- **One serial port, one device.** `src/core/serial.js` is the only serial code. It opens a port only when its USB ids
  are the Orba 1's; `src/main/permissions.js` gives the desktop app the same rule (`pickOrba1Port`, `deviceAllowed`).
  The Orba 2's own serial port (the one Artiphon Connect uses) can never be picked: its ids differ.
- **No new register is read.** The Orba 1 list is a subset of `registers.js`. At the first read after a connect, an
  Orba 1 register that does not answer is left out for that connection instead of failing it (`_readAll({ probe })`).
- **Two new messages**, both recognized by shape (`orba1SoundKind`): the sound values (every address inside one
  part's own area: Drum 1000-10FF, Bass 2000-207F, Chord 3000-307F, Lead 4000-407F) and the sound's name (63 bytes of
  plain text into 03@0019-001C). Only sounds of the vendored table go out, only into their own part. The web
  version's wire guard has its own Orba 1 list (`webAllows(payload, 'orba1')`): no file select, no mix, no files.
- **Its own baseline.** A baseline is saved with its model. One taken from an Orba 2 is never used for an Orba 1 (or
  the other way round) and is never replaced: the other model's baseline lives for the session only.

## Files

- `src/core/orba1.js`: USB ids, the register list, raw frames and their parser, the sound table and its two messages.
- `src/core/serial.js`: the Web Serial link.
- `src/core/transport.js`: picks the link by model; an Orba 1 is "connected" only while its serial link is open.
- `src/core/device.js`: `model`, `has(id)`, `_applyOrba1Sound`, the per-model baseline, the file refusal.
- `src/core/vendor/orba1-sounds.json`: the stock sounds as values, built by `tools/make_orba1_sounds.mjs` from an
  orba-console checkout.
- `src/core/mock.js`: `new MockTransport({ model: 'orba1' })`, a simulated Orba 1 that gives no answer to anything
  outside its list.
- `test/orba1.test.mjs`.

## Seen on a real Orba 1

One Orba 1, 2026-12-29, the web version in Chrome on macOS, over USB:

- The serial port (0000:5740) opened from **Connect an Orba 1**, and again without a question on the next page load.
- All 16 registers of `ORBA1_REGISTER_IDS` answered, and two reads in a row matched, so the baseline was taken and
  Control went on.
- SETs were acknowledged and read back: the active part, key and scale (both labels, the three pad tables and
  their commits), quantize.
- A Lead sound (99 values in one message) and a Drum kit (172 values) loaded. The name read back as written
  ("Loaded Ohm into Lead"), and the Lead sound was heard to change.
- Undo put back the quantize, key and scale, the Drum kit and the Lead sound.
- Its MIDI port is "Artiphon Orba MIDI": one input, one output. Notes sent to it sounded. Sent on channels 1, 10
  and 16 they all played the active part: on this port the Orba 1 ignores the channel.

## Not checked yet

- The desktop app (Electron): its serial permission rule is tested (`test/orba1.test.mjs`), but the app was not run
  with a real Orba 1. Windows was not tried at all.
- The looper keys (Record, Play, Pause) and tempo changes on a real Orba 1.
- An Orba 1 that shows four MIDI ports (USB port layout "4 separate"): then each part should have its own port, as
  on Orba 2 firmware 1.0.x. The one tried reported that layout but showed one port.
- Linux (no serial port there, see Connecting).
- Whether replies echo the request's id was not looked at: both ways work (`orba1.js` `answers`).
