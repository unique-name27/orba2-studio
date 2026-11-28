# Orba 2 — research brief (2026-11-28)

What we know about the Artiphon Orba 2 for building a Windows desktop companion app.
Sources: holofermes/orba-protocol (MIT code, CC BY 4.0 spec), holofermes/orba-console (MIT),
subskybox/Orba, ignis32/Sf2toOrba2, the official Orba 2 manuals, archived Artiphon support pages,
and live read-only probing of the user's own unit (see `device-baseline-2026-11-28.txt`).

## Status
- Artiphon filed Chapter 7 (liquidation) on 2025-08-15. Support site is gone; every Artiphon
  cloud bucket (firmware, factory sounds, app installers) lists files but refuses downloads (403).
- Final firmware 1.3.1 (2024-07-01) and final app Artiphon Connect 1.0.670 (2025-01-16).
- The user's PC has Artiphon Connect at `D:\Artiphon Connect` and the factory library at
  `C:\Users\Public\Documents\Artiphon\Common` (Presets: 48 Drum, 54 Bass, 70 Chord, 70 Lead;
  71 .artisong songs; 36 .artistem; 340 PNG covers; 24 WAV). This may be the only surviving copy.

## The device as seen from Windows (verified)
- USB 34B0:0202 composite: CDC-ACM `COM3` (only used for the mass-storage toggle) + USB-MIDI.
- MIDI in (PC side): one port `Artiphon Orba 2 USB` carrying everything the Orba plays.
- MIDI out (PC side): four ports = the Orba's per-part synth inputs. Expected order (unverified on
  Windows): `Artiphon Orba 2 USB` = Lead (also the SysEx control port), `MIDIOUT2` = Chord,
  `MIDIOUT3` = Bass, `MIDIOUT4` = Drum. Notes sent there play the Orba's internal sounds.
- Live probe: all documented GET registers answer with valid CRC.

## Control protocol (SysEx, verified live on this unit)
`F0 00 encode7([82 01 msgId lenHi lenLo payload… crcHi crcLo]) F7` — 8→7-bit LSB-first repack,
CRC-16 poly 0xA001 init 0 over 82…payload, big-endian. Send to `Artiphon Orba 2 USB` out,
replies arrive on the input (msgId echoed). GET `02 dom aH aL` → reply `02 dom aH aL value…`;
SET `03 dom aH aL value…` → ACK `30 20 00 00 00`.

| register | dom@addr | values | baseline on user's unit |
|---|---|---|---|
| active part | 01@0003 | 0 Lead 1 Chord 2 Bass 3 Drum | 3 |
| USB port layout | 01@0015 | 0 = 4 ports, 1 = merged | 0 |
| master volume | 03@0001 | 0–100? | 100 |
| speaker enable | 03@000c | 0/1 | 1 |
| MIDI mode | 03@000d | 0 per-part, 1 MPE, 2 single | 0 |
| pitch-bend range | 03@000e | 00/0c/18/30 | 0x30 |
| battery % | 03@000f | 0–100 | 100 |
| key | 03@0012 | signed semitone (baseline reads 24 — encoding to confirm) | 24 |
| scale | 03@0013 | 0 Major 1 NatMin 2 HarmMin 3 MelMin 4 MajPent 5 MinPent 6 Dorian 7 Phrygian 8 Lydian 9 Mixolydian 10 Locrian (6–10 were hidden in the official app) | 0 |
| haptics | 03@001d | 0/1 | 1 |
| metronome | 03@0020 | 0 off, 1 while recording, 2 continuous | 1 |
| preset names | 03@0015 song, 0019 lead, 001a chord, 001b bass, 001c drum | ASCII | "Orba 2 Lead" etc. |
| preset select | 03@0026 drum, 0027 bass, 0028 chord, 0029 lead, 002a song | SET 129-byte null-padded filename, then commit SET 03@0022 00 (not for song) | |
| transport | 07@0002 (SET) | 01 rec/overdub, 02 erase active loop, 03 erase song, 04 record fresh, 05 play, 06 pause | |
| transport state | 07@0001 | | 0 |
| tempo | 07@0007 | u16 BE = BPM×100 | 120.00 |
| loop present | 07@0008 | | 0 |
| quantize | 07@0003 Lead, 0004 Chord, 0005 Bass, 0006 Drum | 0 off, 1 grid, 2 groove(swing) | 1,1,1,1 |
| part FX | 02@50pp, pp = part base (Lead 00, Chord 08, Bass 10, Drum 18) + 0 vol, 1 pan, 2 reverb, 3 delay | SET needs trailing `00 01 04`; 0–255 | vol 200, rev/dly vary |

Also from the binary (numeric ids unknown, DO NOT probe): EnterBootload, RestoreDefaults,
SaveCalData, SerialNumber, AutoPowerdownEnable, DisableBatteryChg, file ops (list dir, read,
CRC, delete, copy), bulk transfers (file, synth patch, modifiers, curves).
**Never blind-scan registers** — a domain-01 sweep rebooted a unit.

## Performance MIDI (what the Orba sends)
Tap = notes (velocity), Press = channel pressure, Vibrato = pitch bend (tiny by default), Radiate
= CC74, Tilt = CC1, Spin = CC112, Move = CC113, Shake = note 69 + CC2 (drum, pad 8 held), Bump =
note 39. Part change on the device → Program Change burst on all 16 channels (use as "re-read
state"). Channels in per-part mode: Lead 1, Chord 16, Bass 9, Drum 10. No MIDI clock in or out,
no poly aftertouch, no audio over USB. Gesture→MIDI routing lives inside each preset.

## Content & storage
- Writing ASCII `M` to COM3 (115200) re-enumerates the Orba as a FAT32 USB drive (its data
  partition: `Presets/<Drum|Bass|Chord|Lead>/*.artipreset` + `.crc` sidecars, `SamplePools/`,
  `Songs/*.artisong`, `Stems/`, `PersistentState.xml`). Writing `M` again (or power cycle)
  returns to normal mode.
- **Brick risk:** malformed/edited presets on that partition have put units into permanent boot
  loops (no recovery known). Any write to the device needs strict validation; reading is safe.
- Formats are XML: `.artipreset` (PresetEntry > SoundPreset > SynthPatch/SampleSet/KitPatch,
  SeekerList, TuningEntry, ChordModifierParams, Visuals/CoverArt), `.artisong` (PresetRefs +
  LoopData base64 eventData: 8-byte note events `[0x10, dtLo, dtHi, note, velOn, velOff, durLo,
  durHi]` at 480 PPQ), `.artistem`, `.artibundle` (zip). File names must end `_<32 hex>`.
- Samples: mono 16-bit LE PCM 48 kHz WAV; official limit 20 s; 12 drum slots or 1 melodic sample.
- The official app's "Send to Orba" used a serial file-transfer protocol that is not documented.

## Firmware — out of scope
NXP main MCU with encrypted XiP image + ESP32 BLE co-processor. Updates go via a mass-storage
bootloader drive `ORBA2UPDATE` (Vol+ + Power). No 1.3.1 image is available anywhere; only a
1.1.17 recovery image inside Connect.exe. **The app must never touch firmware, bootloader
drives, the ESP32, or unknown registers.** Recovery: Vol− + Power 15 s = forced off.

## User wish list (from community + the earlier session)
Reliable USB connection, sound browser with art/search/favorites, all 11 scales and any key,
per-part quantize/FX, looper control, custom samples, gesture sensitivity, MIDI clock sync (the
Orba lacks it), recording to MIDI/audio, backup of everything, a sequencer/arp, song chaining,
accessibility (large targets, full keyboard control, hands-free looper via key/pedal).

## Verified on the user's unit (2026-11-28)
- SET replies are `01 00 00` (not the spec's `30 20 00 00 00`) and the value is applied.
- Write + read-back round trip: 2–4 ms over USB on Windows. Pad-table write + commit: ~12 ms for all three.
- Verified writes (each restored): tempo, quantize.lead, metronome, fx.chord.reverb, key label, pad tables 03@0008/0009/000a + commit 01@000b.
- Windows' own cached data maps the four PC-side outputs, in order, to Lead, Chord, Bass, Drum.

- Looper state `07@0001`: 0 = stopped/idle, 2 = recording (armed). With no notes played, a second record press discards the take and returns to 0; `loopPresent` stays 0. Play/pause with no loop stay at 0. Overdub/playing values still need a run where pads are played.

- Preset select + commit works (stock 1981 Lead loaded, name read back "1981", original LeadPiano_b4fd… restored, read back "Orba 2 Lead"); ~30 ms of protocol time + settle. FX values did NOT reset on this swap (200/0/129/100 kept).
- Default sounds on this unit: Drum Orba2Drums_2baa8a91…, Bass Orba2Bass_1cc6a7f4…, Chord StringSection_2c6abf62… ("Orba 2 Chord"), Lead LeadPiano_b4fd5439… ("Orba 2 Lead").


## Firmware on this unit
- Artiphon Connect's own logs (OneDrive\Documents\Artiphon\Orba\EventLog.txt, 2026-04-10) record **main firmware 1.0.8**, ESP32 `esp32_temari_1_4_269002f`, MIDI mode ChannelPerPart. 1.0.8 is an early (2022) build; the final release was 1.3.1 and no copy of it survives. Features that needed 1.3.x (official 'Select Your Scale') may not exist here — our pad-table method is used instead.
- The official app moved content with native ArtiComm file operations (group 9: open/close/delete/rename/copy/CRC/list/mkdir) plus bulk-transfer registers — never the 'M' mass-storage toggle. Future sample/preset install should use those (write temp name, verify CRC, rename), not mass storage. Not implemented in v1.
- Windows port map (from Windows MIDI Services' cached jack names): out 1 'Artiphon Orba 2 USB' = 'Orba 2 Lead' (+ control), MIDIOUT2 = 'Orba 2 Chord', MIDIOUT3 = 'Orba 2 Bass', MIDIOUT4 = 'Orba 2 Drum'.

