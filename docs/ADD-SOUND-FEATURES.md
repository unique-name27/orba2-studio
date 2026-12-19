# Add sound: candidate features (2026-11-29)

Gathered from four angles (what the Orba allows, making sounds easily, hands-free use, readiness for real hardware),
then ranked. "Risk" is device risk per docs/SOUND-TRANSFER-SPEC.md. Effort: S small, M medium, L large.
Nothing here is built yet unless marked. The Add sound screen (v0) and all eight v1 features below are built and
tested on the simulated Orba only (2026-11-30). None of it has run on the real Orba yet.

## Part 1 of "My sounds on the Sounds page": built 2026-12-03, simulator only

Part 1 replaces the Add sound screen. It has run on the simulated Orba only, not on the real Orba.

- **The setup is gone.** The five first-time checks (spec R13, v1 item 1 below; removed 2026-12-03) and the start-up check are removed. Every send,
  load and check still reads back every file of that one sound before anything is loaded, and every press that changes
  the Orba still asks first. What the old setup recorded is carried over once, when the app starts: the Connect sound
  its first step checked counts as checked, the port layout it saw is kept, and a test tone that failed is marked
  "Did not work". Nothing on the Orba is changed by that. On this PC, that mark is the only change in the sound
  folders: it is written into the test tone's own record (its sound.json), and no sound file is touched.
- **My sounds is on the Sounds page.** The Add sound item is gone from the nav (9 items now). The Sounds page has a big
  My sounds button, in the same place on every tab, and key A opens it (a key set for Add sound moves to it). My sounds
  is the same one-step screen as before, with every button spot in the same pixel place. "All sounds" on its list goes
  back to the grid. If the app was closed on the Add sound screen, it opens on My sounds once.
- **Main changes on the My sounds list.** Main there is now "Add a sound". Before, it opened the marked sound; now a press
  on a sound in the list opens it. The list says so until Main has been pressed there once.
- **The listing.** "List what is on my Orba…" reads the Orba's sound folders and writes nothing. Each sound's place
  then shows: Your Bass now, On your Orba, On this PC only, Stopped part way, Cannot be finished, Did not work, or Made
  in Artiphon Connect. It is needed once per Orba content version: the first use of this build is that listing (Send,
  Use and Check lead to it until it has run), and after that only when the Orba changed, for example after an update.
- **The grid.** Load is in one fixed spot, the right end of the second row, clear of every My sounds button spot. When
  it cannot be used it is hidden and the line under the page number says why; Preview, the page arrows and Clear are
  hidden with a reason too. Nothing is greyed. Colours are flat and corners square, and a Lead sound without a cover
  picture is grey on this page. The top line says "Bass now: X, one of your sounds" when the Bass is one of yours.
  A sound made in Artiphon Connect that My sounds lists shows "In My sounds", and Load's spot becomes "Open in My
  sounds" for it.
- **Remove is part 2** (below). It is no longer under "Not yet".

## Part 2 of "My sounds": remove one of my sounds, built 2026-12-07, simulator only

Part 2 removes one of the user's own sounds from the Orba. It has run on the simulated Orba only; its first real
use is test step R14 in docs/SOUND-TRANSFER-SPEC.md, on a throwaway sound, with the user at the Orba.

- **Where.** "Remove from my Orba…" is on the screen of one of your sounds in My sounds, never its main button. It
  is hidden, with the reason on the line under the text, when it cannot run: the sound is your Bass now, or the
  copy on this PC is still being read.
- **One question.** "Remove {t} from your Orba?" says how much space it frees and that the copy on this PC stays.
  Its one button, Remove, lists the Orba first if the app has not listed it since it started, then only reads
  ("Checking {t} on your Orba"), then removes without asking again: the settings file first, then the sound files,
  file by file. It cannot be stopped part way.
- **Nothing is removed** when any check fails, and the screen says why in plain words: the Bass, a song, a saved
  slot or another sound that uses it, files that are not the ones this app has, or a file the app cannot check.
- **Simple since 2026-12-07.** The first version had a restart rule (the first remove stopped after the settings
  file, and the Orba had to be switched off and on with the app watching before the rest). The user chose a
  simple remove instead: the whole sound in one go, with nothing more to do. The engine keeps the rule's pure
  function for its tests, but never asks for it.
- **If it stops.** A lost answer leads to the usual stop screens; "List what is left of {t}…" then reads what is
  still there. The copy on this PC always stays (On this PC only, removed on that date), so the sound can be sent
  again. Help has an 11th topic, "Removing a sound". A problem report says how many sounds were removed.

## Your own Lead and Chord sounds: built 2026-12-14, first loaded on a real Orba 2026-12-15

My sounds now makes the user's own sounds for Bass, Lead and Chord. **On 2026-12-15 the first Lead sound and the first
Chord sound from this app loaded and played on one real Orba 2** (firmware 1.1.17), with the user at the Orba and their
OK: spec rungs R15 (Lead), R16a (a stock sample-Chord swap) and R16b (Chord), spec §6.8. SawBassA1 became the Lead and
SawChord1 the Chord, 9 sound files each; the user heard both, kept them, and both were still there after the Orba was
switched off and on. Lead and Chord sounds with 5-7 sound files, other sources and higher notes have run on the
simulated Orba only.

- **Which part.** Every new sound has one more step, also for Bass: after the file is read, "Which part is {t} for?"
  shows one big square cell per part that fits, and Main reads "Make it a {Part} sound". A new sound is now "New
  sound n of 4". A part that does not fit the sound's note is not shown (never greyed).
- **Higher notes for Lead and Chord** (the user's choice). Bass keeps 8-10 sound files (F#0 to F3). Lead and Chord
  allow 5-10 (F#0 to F6), so a 440 Hz note can be a Lead or a Chord sound; the screen then says "Too high for Bass".
  5, 6 and 7 files are a shape no Orba has loaded yet (spec §3.6).
- **Templates.** No Connect-made Lead or Chord user sound exists, so the app makes its own two templates: INCEPTION
  (the Bass sound Connect made, which played on this Orba) with the part's own settings taken from the stock Orba 2
  Lead and Orba 2 Chord in this Orba's backup. Each part has its own gate; anything else is refused.
- **The first Lead and the first Chord.** The first sound of each part only sends. Its load is its own screen and
  question ("Load {t}: the first Lead sound from this app"), which says that a sound of that part from this app has
  loaded and played on one real Orba 2 (firmware 1.1.17) but not on yours yet, and needs a way back (a Lead the Orba
  has). After the load: "Do you hear {t} on the Lead?", then Keep or
  put the old one back. It passes only on a real Orba, and only with "Yes, I hear it".
- **Everywhere else** the words follow the sound's part: badges ("Lead now"), the list's tiles ("Lead · E1"), the
  Sounds grid's top line ("Lead now: X, one of your sounds"), put back, remove and the close question.
- **Not yet:** custom chords (the chord lists are the stock ones), Check the Orba for Lead and Chord sounds (it still
  reads only the Bass name).

## Your own drum kit: built 2026-12-08, simulator only

Eight of the user's own sounds on the Orba's eight drum pads. It has run on the simulated Orba only; nothing of it was
tried on a real Orba. (2026-12-13: the later whole-kit screen, My drum kit, loaded a kit with all 8 pads changed on
the real Orba, firmware 1.1.17, and every pad played its new sound. Since then a load counts only when the Orba names
the kit as its Drum sound; a load that does not is kept as failed with the kit, and the next press asks again in full.) Connect already made such kits (SUBS1, SUBS2, SUBS13, 2026-04-10-15-02, in the Artiphon user
folder), so there is a template: the app's kits are exactly Connect's shape (spec §3.5), and the gate rebuilds every
kit from the template and refuses any other byte.

- **Its own screen, Drum kit (key D).** One step per screen, the main button always bottom right, the other presses
  in one row bottom left; a press that cannot run is hidden and the line in its place says why.
- **Steps 1-4 first (spec rungs D1, D2).** 1: Check the Orba (read-only: the 12 factory drum sounds SUBS13 plays are
  there; any missing one is named and nothing is sent). 2: Send SUBS13 unchanged, read only from the Artiphon folder.
  3: Load SUBS13, with its own question in plain words (the restart risk, the Drum sound now, the way back).
  4: Play pad 2, then "It played: keep SUBS13" (a mark kept in settings: D2 passed) or "Put <the stock kit> back".
- **Then the kit maker (spec rung D3).** Tap a pad on the Orba (on a real Orba only) or on the drawing, pick one of
  your sounds from the in-app list (the same five folders as Add sound, never the Windows file picker), Use this
  sound. 1-8 pads; the other pads keep the Orba's own drum sounds. Make the kit (MyKit1, MyKit2 ...), Send it, Load
  it (the first app-made kit has its own question), Play, Keep or Put back. A pad sound is cut to at most 4 s, its
  silence before the sound cut, brought to full scale, 48 kHz 16-bit mono.
- **The Sounds screen never loads a user kit.** Only the kit screen's own gate does (`FileSession.loadDrumPreset`:
  every kit file listed and read back first, then the assign 03@0026 and the commit 03@0022; never 03@0021).
- **Not yet:** removing a kit from the Orba (the rule is written, `drumRemoveAllowedByPolicy` and `kitRemoveBlock`,
  but no remove flow uses it), kits in the 200 MB count of My sounds, more than one saved kit at a time.

## Simpler My sounds screens: built 2026-12-07, simulator only

The user found My sounds hard to find, with too many steps and unclear words. Nothing here changes what is checked
before the Orba is written to; only the screens around it are fewer.

- **One press for a new sound.** "Put {t} on my Orba…" asks once ("Put {t} on your Orba and use it as your Bass?"),
  with the load's warning in the same question. After the send, the load starts by itself: Sending, then Loading,
  then Keep or Put back. If the load cannot start (for example the battery is low), the sound stays on the Orba and
  the line says why; "Use {t} as my Bass…" is still on its screen. "Send {t} to my Orba…" on a sound that is on
  this PC only (never sent, or removed) works the same way: one question, then sent, loaded, Keep or Put back.
  "Finish sending" (after a Stop) and sounds made in Artiphon Connect still only send.
- **The four things are one line, not a screen.** The "Check four things" screen is gone. The first send, load or
  remove of each app run (and the first after an unplug) adds one line to its question: no phone on Bluetooth, the
  cable straight into this PC (no hub), no restart, hands off the cable. Its Yes counts as the four.
- **After a swap, remove the old one.** When a new Bass is kept and the old Bass was one of your own sounds still on
  the Orba, the Done screen and the new Bass's own screen offer "Remove {old} from my Orba…".
- **Hear it on this PC** is on every sound made in this app, beside Use. "Check {t} on my Orba…" stays for sounds
  made in Artiphon Connect, sounds that did not work, and sounds the last listing did not show.
- **Fewer words.** The "Ready: USB connected · …" line is gone. "List what is on my Orba…" is no longer on the My
  sounds list: a remove lists the Orba by itself, and a send or a load that needs a listing first shows its own
  List button.
- **My sounds is easier to see.** Its button on the Sounds page has the main-button look and a second line, "Add or
  remove".

One review of this change found 4 real problems; all are fixed, each with a test:
- A Stop pressed while the last file of a new sound was sent still went on to the load. Now a Stop ends it there:
  the sound is on the Orba, nothing is loaded, and "Use {t} as my Bass…" is the next press.
- An unplug while a send, load or remove question was open did not ask the four things again. Now the same question
  comes again with the four things before anything runs.
- The load after a send checked its gates only before reading the sound on this PC. Now it checks them again after
  the read, and the time between the send and the load counts as busy for every other press (the sound library and
  Undo too).
- A remove that did not end could point to "List what is on my Orba…" after the Orba changed, with no such button on
  the screen. Now that button takes the place of "List what is left of {t}…" until the Orba is listed again.

## v1 (before the first real use): built 2026-11-30, simulator only

Status: all eight are built. A review found 22 real problems; all are fixed and rechecked. Before the first real run
(2026-12-01), two more safety reviews of the last changes found 14 more problems. 2 had to be fixed first: the answers
were hidden after a restart, and the panel switched by itself. All 14 are fixed. 404 tests pass (16 files), and the
whole ladder ran end to end on the simulated Orba. The screen was checked in mock screenshots at 1360x860 and 1088x688.
Still to do, with the user at the Orba: run the five first-time checks (spec R13) on the real Orba. The first try on
2026-12-01 stopped before step 1, at the user's choice; nothing was sent. Known limits of this version:
- If the test tone fails in First time 4 (it did not sound right, or the Orba did not answer after the load), the app
  marks it for good and never loads a sound it made on this Orba again. Start again cannot clear the mark, and there is
  no way out of it in the app yet. Sounds made in Artiphon Connect and the stock sounds still load from the Sounds screen.
- When control of the Orba does not come back after a send or a check, the app asks for a restart of the app. That a
  restart brings control back is read from the code and the simulator, not yet seen on the real Orba.
- States the simulator cannot show (control not coming back, INCEPTION missing on the PC, a leftover marker after a
  crash, a Connect sound left undecided at close) are covered by unit tests only.

| # | Feature | What you get | Effort / risk |
|---|---|---|---|
| 1 | Guided first real send (rung R13; **removed 2026-12-03** by Part 1 above, kept here as history) | The first time a new sound goes to the real Orba, the app walks you through five short checks one at a time (check INCEPTION read-only, send a test tone, load INCEPTION so the way back is ready, load the test tone, put INCEPTION back) and stops at the first sign of trouble. Send and Load stay locked on a real Orba until it passes. | M / low |
| 2 | Offline check against the runs that already worked | Before the screen is allowed near the Orba, a PC-only test proves the app sends exactly what already worked on your Orba (same commands, order and sizes as the INCEPTION install and load) and that nothing else talks to the Orba during a send. | S / none |
| 3 | Pre-flight checklist with a space limit and a backup check | One list above Send: what the app checked itself (battery, Artiphon Connect closed, cable, control) and the few things it cannot see (Bluetooth off, cable straight into the PC). Shows "your sounds use X MB of 200 MB" and requires a current Orba backup. | S / none |
| 4 | Keep it, or put the old Bass back | After a load, two equal buttons: Keep, or Put the old Bass back. If you have not chosen, the app reminds you before closing, so the Orba is never switched off on an untried sound by accident. | M / low |
| 5 | Help when a send stops | One panel with numbered recovery steps, and one press to save a problem report (transcripts, logs, state) in a local folder. | M / low |
| 6 | Every button on screen at 125 % | At the 125 % size (1088x688) the nav and the Add sound screen fit without scrolling, so auto-click spots and voice numbers always hit the right thing. | M / none |
| 7 | Focus, Esc and button-name fixes | Focus never jumps away, Esc does what the screen says, and every button has a short, unique name you can say. (Most review fixes for this are already in.) | M / none |
| 8 | Where-am-I key and spoken confirms | One key speaks the current step and what comes next (and, during a send, files and time left). The two confirm questions are read aloud when speech is on. | S / none |

## Community feedback (r/orba, TabYoYoTab, received 2026-11-30)

What they said (their memory, not checked on this Orba), and what it means here:

| Point | What it means for this app |
|---|---|
| Firmware 1.1.17 was "pretty OK"; 1.1.19 "might have been a tad better". | This Orba runs 1.1.17. The app never changes firmware (a safety rule). Checked 2026-12-08 against Artiphon's firmware listings: there is no 1.1.19. After 1.1.17 came 1.2.2 (2023-11), 1.2.3 (2024-03), 1.3.0 (beta) and 1.3.1 (2024-07-01, the last). |
| Saving songs is "the biggy" most people need. | Moves up: **Save my songs to the PC** (read the /Songs files, which is the same read-only path as the backup, rungs R5 and R7, already proven). Saving the Orba's own autosave and writing songs back stay in "Not yet". |
| Custom Chord presets: the chords are defined in the preset, and an app would make them easier than editing by hand. | Still "Not yet": it edits a preset (edited presets have bricked units). Correction (2026-12-14): the app has sent the Chord assign (03@0028) 4 times, from the Sounds screen (journal, 2026-11-29 and 2026-12-02), all synth-only factory Chords, with the Chord name afterwards not recorded. The Chord sounds My sounds now makes (below) keep the stock chord lists; the app never offers custom chords. |
| Other scales, such as modal ones. | Built: all 11 scales, Dorian to Locrian included, through the scale register 03@0013 and the pad tables. No preset is touched. Round 2 (below): on Lead the modes were thinned to 5 notes, so they sounded like pentatonic; Lead can now play all 7. |
| A preset can be followed by a "portion" preset that changes some of its settings. | "Not yet": unproven, and a load of an unusual preset shape carries the first-load risk (F1). Worth collecting the community's shared files first. |
| Firmware after the Chorda and the Orba 3 ignores the chords and scales in presets and reads them from the firmware. | Any Chord-preset feature must be checked on this Orba's firmware first, so the user does not edit something the Orba ignores. |
| They have a spare Orba 2 with the last firmware, can test the app on it, and might try a Chorda (which may need a handshake). | A second unit for risky first loads and other firmware. To use it, the app has to be shared with them (the repo is local, not pushed); that is the user's call. |

## Later (good, not needed for v1)

| Feature | What you get | Effort / risk |
|---|---|---|
| What is on my Orba | One press lists which of your sounds are really on the Orba; also stops the Sounds screen offering presets this Orba does not have. | M / low |
| Back up my Orba from the app | One button copies presets and songs to the PC (about 25 s); the factory sample library later. | M / low |
| Bring high or low notes into range | A sound whose note is too high or low is offered an octave shift instead of being refused. | S / none |
| Set the note by ear | Pick another detected note, fine-tune, or play the matching note on the Orba. | M / none |
| Trim and fade | Choose where the sound starts and ends with fixed buttons, plus a short fade. | M / none |
| Tone shaping baked into the audio | Darker, Brighter, More punch, Short tail, applied to the audio (safe: the preset is unchanged). | M / none |
| Keep the recipe | Each sound remembers how it was made; "edit a copy" makes it again under new names. | M / none |
| Record from the PC microphone | Hum, sing or play into the mic and make a sound straight away. | M / none |
| Try it with your pads before sending | Hear roughly how it will play from your Orba pads, on the PC. | M / low |
| Mix settings that go with the sound | Each sound keeps its own volume, reverb and delay. | S / low |
| Sounds-to-add folder | Drop files into one folder and pick them from a big list (no Windows file dialog). | M / none |
| One fixed Next step button | One big button in the same place always does the next safe step (never a load without its own yes). | M / low |
| Screen keys for the PC-only steps | Single keys for Hear, Note lower/higher; Send and Load stay click/Enter only. | S / none |
| Transfer panel on the Looper Remote, plus a Stop hotkey | Watch and stop a send from the small always-on-top window. | M / low |
| Sound cues for long sends | A tick per checked file, a done sound, an alarm if it needs you. | S / none |
| Make several sounds at once | Drop several files; each is checked and named; sending stays one at a time. | M / low |
| Share a sound as one file | Export and import a made sound; the preset is always rebuilt and checked on import. | M / low |
| Save my songs to the PC (community: "the biggy") | Copy the Orba's /Songs files to the PC with the read-only backup path, each read back byte for byte. | S / low |
| Save the Orba's loops as MIDI | Factory and backed-up songs now; the Orba's own autosave needs its own test step. | M / low |
| Keep a record when a sound is removed from this PC | The app still knows which files it left on the Orba. | S / none |
| Compact transcripts | Full records even for long sounds (today a 20 s sound overflows the record). | S / none |
| Tune the note detector on real recordings | Clean bass notes stop being refused as "no clear note". | S / none |
| PC housekeeping | Clean up the app's old simulator folders (about 1.1 GB now) and old transcripts. | S / none |

## Not yet (unsafe or unproven; what would have to be proven first)

| Feature | Why not yet |
|---|---|
| Load sounds into Drum, Chord or Lead | Corrected 2026-12-14: the app loads stock and factory sounds into every part from the Sounds screen with the per-part assigns 03@0026-0029 (Drum, Chord, Bass, Lead; registers.js SELECT) and the commit 03@0022, not with 03@0021/0023/0024 (never sent). The journal has 9 Lead and 4 Chord assigns (2026-11-29 and 2026-12-02); the Chord ones were synth-only factory Chords, the Chord name afterwards not recorded. A stock sample-Chord swap with the name read back, spec rung R16a, passed on 2026-12-15 (Big Strings, then Orba 2 Chord back; spec §6.8). Lead and Chord: the user's own sounds loaded on 2026-12-15 (above). Drum: the user's own kit loaded on 2026-12-13 (above). |
| Install missing factory sounds | The first factory install (R10) has never run, and every first load carries the boot-loop risk (F1). |
| Install missing factory songs | Song writes and song select are unproven; one song can mean four first loads at once. |
| Lead and Chord user sounds | **Built 2026-12-14; first loaded and played on one real Orba 2 on 2026-12-15** (see "Your own Lead and Chord sounds" above). No Connect-made template exists, so the app makes its own two from INCEPTION and the stock Lead and Chord on this Orba, each with its own gate (spec §3.6). The first real loads, spec rungs R15 (Lead) and R16b (Chord), passed with the user at the Orba (spec §6.8), with one 9-file sound per part; R16a (the stock Chord swap) passed on the name reads. Still unproven: 5-7 sound files and other sources (spec F5), and any other Orba. |
| Loop points for held notes | Creates a preset shape no user sound on this unit has had; needs its own test step. |
| Sound characters (envelope, filter, reverb) | Any change to the synth settings is boot-loop territory; free sliders should never be built. |
| High notes with 6-7 samples | Bass still: no unit has loaded a user preset with fewer than 8 samples; use the octave shift instead. Lead and Chord now allow 5-10 files (F#0 to F6, the user's choice 2026-12-14); 5, 6 and 7 files are a shape no Orba has loaded yet, so the first load of each count is new (spec §3.6). |

## Also found (pre-existing, offline fix)

The built-in stock list claims 6 presets this Orba does not have (Drum FakearDrum and Pieces, Bass Micronoise,
Lead BackandFourth, BackRoads and ChordaLead; checked against the 2026-11-29 backup), so the Sounds screen can ask
the Orba to load a file it does not have. The backup's file list is enough to remove them, with no device traffic.

## Community feedback (r/orba, TabYoYoTab, received 2026-12-08, on firmware newer than 1.1.17)

| Point | What changed |
|---|---|
| An old Surface 3 did not find the Orba; a Surface Pro 8 did, and could change modes. | No cause is known (Windows version, a 32-bit system, the cable or a hub could each do it). The README now states the Windows needed and has an "If the app does not find your Orba" list. After 8 seconds of looking, the status line says what to try. Diagnostics lists every MIDI port Windows shows, and the Windows version and bitness. |
| Sounds not loaded on his Orba gave silence until a restart; sounds that were on it loaded fine. | The cause was the app, not the firmware: Load was offered for the whole stock list (the "Also found" item above). List what is on my Orba… now also reads /Presets and its four part folders (names only, read-only). After a listing, Load is offered only for those sounds. A load the Orba does not confirm (its name stays the same, or goes blank) now says so. |
| Only stock sounds were shown; his own User sounds could not be loaded. | The listing's sounds that are not on the stock list or this PC show by their file name ("only on your Orba"), and Load works for them. |
| Visuals fine, could be prettier. | No change for now. |
| Nothing worrying, no crashes. | Kept as a data point: finding the Orba, every register read, writes and preset loads work on newer firmware. |

### Round 2 (same tester, 2026-12-08, firmware 1.3.1)

| Point | What changed |
|---|---|
| The scale only switches between major and minor pentatonic; modal scales do not seem to be recognised. "Do they really work with the old firmware?" | Partly the app's own rule: like the official app and the holofermes console, it thinned Lead to 5 notes, so on Lead Dorian and Phrygian became minor pentatonic and Lydian and Mixolydian major pentatonic. Chord and Bass always got all 7. Play now has **Lead: all 7 notes** (saved, off by default; same register and table shape, only the notes differ). Restore the original settings puts Lead back to 5 notes. Honest answer to his question: the pad-table writes were acknowledged on firmware 1.0.8, but no scale, modal or not, has been checked by ear on any firmware. |
| On 1.3.1, presets are treated as pentatonic; on older firmware a preset's diatonic scale was used. | Firmware behaviour, not the app's. Firmware 1.3 has its own per-part scale setting (Chromatic, Diatonic, Pentatonic). Connect 1.0.670 reads it at 03@003A on 1.3.0 and later, but its write address and values are not documented anywhere, so the app does not touch it (registers.js rule: no address that is not documented). Play says the app's scales are not yet tried on firmware 1.3. *Superseded in round 3: 03@003A is Bass only; the full set (Lead 0038, Chord 0039, Bass 003A) and its values came from a closer study of Connect, and the app now offers it on 1.3.0 and later.* |
| Custom presets: point the app at `Documents\Artiphon\Common\Presets`. | The app already reads it (and a Documents folder moved to OneDrive), one level deep: `Presets\Drum`, `Bass`, `Chord`, `Lead`. They were hidden because, before a listing, only stock sounds count as on the Orba and **On my Orba** is on by default. Before a listing, every library sound off the stock list (his own, and sound packs, which newer firmware may also carry) now shows as "Not checked", with "may be on your Orba, but the app has not checked yet", never "not on your Orba"; the header says how many are not checked. After **List what is on my Orba…** they load. |
| The app named the custom preset that was playing, but its sound list did not have it. | Play and Mix show the name the Orba reports from its name register. The Sounds list comes from the stock list until a listing, as above. |

### Round 3 (same tester, 2026-12-19, firmware 1.3.1)

| Point | What changed |
|---|---|
| Key and scale did nothing: every choice came out pentatonic. | Firmware 1.3's own per-part scale. The app now reads the firmware version at connect (GET 01@0001, as Connect does) and, on 1.3.0 or later only, shows **The Orba's own scale for each part** on Play: Pentatonic, Diatonic or Chromatic for Lead, Chord and Bass, sending exactly the bytes Connect sent (03@0038/39/3A, RESEARCH.md "Firmware 1.3 scale"). Not tried on a real 1.3 Orba yet. |
| The live display showed only the notes of the app's chosen scale. | Notes outside the app's key were dropped. They now light the nearest pad, and the line under the drawing says so until the key changes. |
| Loading the 1981 song left the Orba silent until a restart. | The app's fault: the Songs screen never checked that the Orba took each sound. Each one is now checked by the name read back; if any did not load, the song is not played, the earlier sound is put back and the message says what to do. |
| The Lead Koto preset would not load. | Most likely not on that Orba under that file name; the app noticed and said so. Every failed load now also says how to get sound back (U, or turn the Orba off and on). |
| Recording worked; nothing harmful happened. | Kept as a data point for firmware 1.3.1. |
