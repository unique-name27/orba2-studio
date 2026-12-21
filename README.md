# Orba 2 Studio

An unofficial app for the **Artiphon Orba 2**, for Windows or in a browser. Plug the Orba into your computer with USB. You can then:

- browse and switch sounds,
- mix the parts,
- use the looper hands-free,
- keep a history of what you played,
- put **your own Bass sounds** on the Orba.

New in this version, and mostly not tried on a real Orba yet (see [New in this version](#new-in-this-version)):

- the Play screen picks Pentatonic, Diatonic or Chromatic notes for Lead, Chord and Bass without needing firmware 1.3 (new since 0.13.0, heard on one real Orba 2 on firmware 1.1.17),
- on firmware 1.3, the Play screen sets the Orba's own scale for Lead, Chord and Bass (new in 0.13, not tried on a real Orba 2 on firmware 1.3 yet),
- a square **?** beside each screen's title and headings explains what it is (new in 0.12),
- the Orba's drum pads can play sounds on your PC,
- play the Orba's songs, or save them as MIDI files,
- practice with a speed trainer, an ear game and simple beats,
- a set list of scenes, and hands-free gestures,
- cut a take, save one loop pass, and record the sound,
- put **your own drum kit** on the Orba (loaded and played on one real Orba 2 so far),
- My sounds now makes your own sounds for **Bass, Lead and Chord** (one Lead sound and one Chord sound loaded and played on one real Orba 2 so far).

Artiphon closed in 2025, so there is no official app support any more. An Orba owner made this app. Artiphon did not make it and does not support it.

**This is a beta version. Use it at your own risk.** It has been tested on one Orba 2, on firmware 1.1.17. Please read [Before you use My sounds](#before-you-use-my-sounds) and [Firmware](#firmware).

## Get it

**In a browser, nothing to install:** open https://unique-name27.github.io/orba2-studio/ in Chrome or Edge on a computer and press **Connect my Orba**, or **Try it without an Orba** to look around first. The browser version plays and controls the Orba, but it never reads or changes the files on it. Adding your own sounds and drum kits, backups and saving your Orba's song are only in the Windows app.

**The Windows app:**

1. Go to [Releases](https://github.com/unique-name27/orba2-studio/releases) and download `Orba2Studio-<version>-windows-x64.zip`.
2. Unzip it anywhere, for example to your Desktop.
3. Open the folder and double-click **Orba 2 Studio.exe**.

Windows may say "Windows protected your PC", because the app is not signed. Press **More info**, then **Run anyway**. Windows may show the same warning for **Back up my Orba**.

You need Windows 10 (version 1809 or newer) or Windows 11, 64-bit, an Orba 2 and a USB cable that carries data. It does not run on Windows 8.1, on 32-bit Windows or on Windows RT. Do not use it with the first Orba.

### If the app does not find your Orba

The app looks for a MIDI device with "Orba" in its name. If it says it is still looking:

- Turn the Orba on, and plug its cable straight into the PC, not into a hub or a dock.
- Try another cable. Some USB cables only charge and carry no data.
- Close other music apps, Artiphon Connect too. Only one app at a time can use the Orba.
- Unplug the Orba, wait 10 seconds and plug it in again.
- Open **Diagnostics** (**Alt+9**) and press **Copy diagnostics**. It lists every MIDI device Windows shows and which Windows this is. Send that text with your question.

### Try it without an Orba

The app has a simulated Orba. Open the app folder, click the address bar at the top, type `powershell` and press Enter. Then type:

```powershell
& ".\Orba 2 Studio.exe" --mock
```

Nothing touches a real Orba in this mode.

## What is in it

There are thirteen screens. Each one's key is shown next to its name. **Alt+1** to **Alt+9** open the first nine screens, as they did in version 0.10, and **Alt+0** opens Pads.

A square **?** sits beside each screen's title and most headings. Press it to read what that thing is and what it is for, in a few plain sentences; **Esc** or a press anywhere else closes the note. The **?** at the top left explains the window itself. Once you know your way around, **Settings > Appearance > ? buttons: Hide** hides them all.

| Screen | Key | What it does |
| --- | --- | --- |
| Play | F1 | The four parts, the key and all 11 scales, tempo, quantize, metronome and the looper. Each of Lead, Chord and Bass can play **Pentatonic** (5 notes of the scale, like the Orba's own Lead), **Diatonic** (every note, like the Orba's own Chord and Bass; pick it on Lead to hear modes such as Dorian) or **Chromatic** (every note from the key note up). It also shows what each pad plays in the key and scale |
| Sounds | F2 | All the factory sounds (with their covers if Artiphon Connect's sound library is on this PC). Pick one and press Load. **My sounds** is here too. Press **List what is on my Orba…** once: the app then offers exactly the sounds on your Orba, your own ones too. Your own sounds' names and covers come from `Documents\Artiphon\Common\Presets`, where Artiphon Connect keeps them. Until the listing, they and any sound pack sounds show as "Not checked". |
| Mix | F3 | Volume, reverb and delay for each part |
| Looper | F4 | Play, pause, record and erase loops (erasing always asks first) |
| Note history | F5 | Keeps the notes you played in the last 15 minutes, so you can save a take after you play it. Now also: cut a take, save one loop pass, record the sound |
| Scenes | Alt+6 | Save a setup and bring it back later. Apply always shows what will change first. Now with a set list |
| Live view | Alt+7 | A picture of the Orba that lights up as you play, with the last note and chord |
| Settings | Alt+8 | How the app looks and sounds, the keyboard map, shortcuts, hands-free gestures and the Orba's own settings |
| Diagnostics | Alt+9 | Connection details, for when something goes wrong |
| Pads | Alt+0 | The Orba's drum pads play sounds on this PC (new) |
| Songs | G | The Orba songs on this PC: play them on the Orba, or save them as MIDI files (new) |
| Practice | E | Speed trainer, ear game, pads on the PC, arpeggiator and simple beats (new) |
| My drum kit | D | Your own drum kit on the Orba (new, tried on one real Orba 2) |

Every screen works from the keyboard, and the buttons are big and stay in fixed places.

### My sounds

Press **My sounds** on the Sounds screen, or the **A** key.

- Make your own sound for **Bass, Lead or Chord** from your own audio file (WAV, MP3, FLAC, OGG or M4A), and hear it on the PC first. The app asks which part it is for. Bass needs a low note (F#0 to F3); Lead and Chord also take higher notes (up to F6).
- **Put it on your Orba and use it**: one press and one question. The app sends every file, reads each one back to check it, then loads it as your Bass, Lead or Chord sound.
- **Lead and Chord sounds are new.** One of each has loaded and played on one real Orba 2 so far. On your Orba, the first Lead sound and the first Chord sound are only sent. Their load is its own step, with its own question, and after it the app asks whether you hear it.
- Then choose **Keep** it, or **Put back** the sound you had before.
- Sounds you made in Artiphon Connect are listed too, and you can use them.
- **Remove** your own sounds from the Orba when you no longer need them.

## New in this version

Everything in this section was tried with the simulated Orba only, with these exceptions. **Play from the PC** on the Practice screen sounded very quiet on a real Orba, so it now plays at full strength. **My drum kit** loaded a kit with all 8 pads changed on one real Orba 2 (firmware 1.1.17), and every pad played its new sound. **My sounds** loaded one Lead sound and one Chord sound it made on that same Orba 2, and both played. The check that the Orba names the kit after the load (new in 0.11.1) was tried on the simulated Orba only. The **?** buttons and the part switch fix below were tried with that same Orba 2 plugged in. The changes new in 0.13 were tried with the simulated Orba only. The Pentatonic, Diatonic or Chromatic choice (new since 0.13.0) was heard on that same Orba 2. Apart from that, sending notes to the Orba has not been checked by ear on firmware 1.1.17.

**Firmware 1.3: the Orba's own scale for each part (new in 0.13).** A tester on firmware 1.3.1 found that every key came out pentatonic. Firmware 1.3 picks each part's notes with its own scale setting, which only the official app could change. The app now reads the Orba's firmware version when it connects. On firmware 1.3 or newer, the Play screen shows Pentatonic, Diatonic or Chromatic for Lead, Chord and Bass. See [Firmware](#firmware).

**Pentatonic, Diatonic or Chromatic for each part (new since 0.13.0).** Firmware 1.3 added a choice like this for Lead, Chord and Bass on the Orba itself. The Play screen now offers Pentatonic, Diatonic or Chromatic for each of them, made with the pad notes this app already sends with every key and scale change, so it does not need firmware 1.3. Unlike firmware 1.3's, its Diatonic and Pentatonic follow the scale you pick, modes such as Dorian included. It replaces the Lead choice: **Lead: all 7 notes** is now Diatonic on Lead. On Chord, each pad still plays the chord shape its sound gives it, so Pentatonic and Chromatic chords may sound unusual. On firmware 1.3, the Orba's own setting may decide the notes instead (see [Firmware](#firmware)). On one real Orba 2 on firmware 1.1.17, in A Major, Lead Chromatic, Lead Diatonic, Bass Pentatonic and Chord Chromatic each played as expected by ear, and Chord Chromatic sounded good. The other scales and choices, and firmware 1.3, have not been tried.

**Songs check each sound (fixed in 0.13).** **Play it on my Orba** on the Songs screen now checks that the Orba loaded each of the song's sounds. If it did not, the song does not play, the app puts your earlier sound back when it knows which one it was, and it says what to do.

**Live view shows every note (fixed in 0.13).** A note outside the key the app set now lights the nearest pad, and the line under the drawing says so. Before, those notes did not show.

**Failed loads say how to get sound back (new in 0.13).** When a sound you load on the Sounds screen does not load, the message now says: press **U** to undo, or turn the Orba off and on.

**? buttons (new in 0.12).** A square **?** beside each screen's title and most headings explains what it is, in a few plain sentences. See [What is in it](#what-is-in-it).

**Switching parts (fixed in 0.12).** On a real Orba 2, switching parts from the app could show "Active part: the Orba kept …, not …" and a red line, because the Orba reports the new part a moment late. The app now waits for it, and the switch shows no error.

**Orba Control Enabled / Disabled (new in 0.12).** The box under the screen list says whether the app can change your Orba (Enabled) or only watches it (Disabled), and why. After several failed replies, **Try again** turns Orba Control back on once the Orba answers every read.

**Stop all sound** (**X**) stops everything these screens play, with a note-off for every note they started.

### My sounds: your own Lead and Chord sounds (new in 0.12)

**Read this first.** So far one Lead sound and one Chord sound from this app have been loaded on one real Orba 2 (firmware 1.1.17). Both played, and both were still there after the Orba was switched off and on. Both were made from the same low note (A1), with 9 sound files each. Lead and Chord sounds made from other notes, such as the higher notes that use 5 to 7 sound files, have not been loaded on any Orba yet, and none of this proves every sound plays on every Orba. If your Orba does not like one, it may restart, or keep restarting, and no fix is known.

- After you pick a file, the app asks **Which part is it for?**: Bass, Lead or Chord. Only the parts that fit the file's note are shown.
- The first Lead sound and the first Chord sound from this app are only sent. Loading one is its own step: the app says what is new, asks once, loads it, then asks **Do you hear it?**. **No** offers to put your old sound back.
- A Chord sound uses the chords of the Orba's own Chord sound. The app does not change the chords.

### Pads (Alt+0)

The Orba's 8 drum pads play 8 sounds you pick, on this PC. Nothing is sent to the Orba.

- Hits only come in while **Drum** is the active part on the Orba. The screen says which part is active.
- At first the pads use the samples of the Orba's own drum kit, from Artiphon Connect's library on this PC. Without that library, they use drum sounds the app makes.
- **Change a pad**: tap it on the Orba or on the screen, pick a sound from the list, press **Hear**, then **Use this sound**.
- The PC pads are off until you press **PC pads: off** to turn them on. Opening the screen does not turn them on.
- **Pad sets**: keep several sets of 8 sounds and switch with **Next set**. **Num 1** to **Num 8** play the pads on any screen, with **Num Lock** on. With Num Lock off those keys are Home, End and Page Down, so the app does nothing with them.
- **More… > Pad feel from the Orba**: pressing a pad harder makes ringing hits swell, and sliding your finger out on a pad makes them darker. This is not the same as the hands-free gestures in Settings.
- **Mute Orba drums** (it asks first) sets the Orba's Drum volume to 0, so you hear only the PC. **Unmute Orba drums** puts the old level back.
- **Save last 2 min (WAV)** saves what the PC pads played in `Documents\Orba 2 Studio\Pad recordings`.
- **Send to a music program**: pick a MIDI port, and your music program gets the pads as notes. On Windows, make a port with loopMIDI first. The Orba's own ports are never offered.

### Songs (G)

One list of the Orba songs on this PC: copies saved from your Orba, your own songs, the factory songs and the songs in your Orba backups. Each one shows its tempo, key, sounds and loops.

- **Play it on my Orba** (**Shift+G**): the app sets the song's sounds (only ones that are on your Orba), its tempo and key, and plays its loops until you press **Stop** or **Esc**. This changes your Orba's four sounds, tempo and key to the song's; **U** (Undo) puts them back, one change for each press. If the Orba does not load one of the song's sounds, the song does not play, and the app puts your earlier sound back when it knows which one it was.
- **Save as MIDI file**: saves the song's loops in `Documents\Orba 2 Studio\Songs as MIDI`.
- **Save my Orba's song**: reads the song on your Orba two times and keeps a copy on this PC when both reads are the same. It only reads. If your Orba has no saved song yet, it says so.
- **Play a MIDI file**: pick a file from Music, Documents, Downloads or Desktop, choose a part for each track, then press **Play it**.

Only the notes of the loops are played and saved, not the knob and bend moves. The app never writes a song onto the Orba.

### Note history (F5): cut, loop pass, record the sound

- **See a take's notes** (**V**): the take as a piano roll. **]** and **[** cut the start one beat at a time, **Shift+[** and **Shift+]** the end. **Save as MIDI** and **Replay as cut** use only the part you kept.
- **Save one loop pass** (**O**): saves one pass of the playing loop as a MIDI file. The app knows the loop's length after **Timed record** (**R**) in this session; otherwise it saves the last 4 bars and says so. The Orba has only been seen sending a Bass loop over USB, so other parts may come out empty.
- **Record the sound** (**W**): records a sound input of your PC (the Orba's headphone socket into line in, or a microphone) as a WAV file, and the notes you play as a MIDI file with the same name, in `Documents\Orba 2 Studio\Captures`. It stops by itself after 10 minutes. It starts only from the app window.

### Scenes (Alt+6): set list and gestures

- **Set list**: press **+ Add to the set list** on each scene, in show order. Then **Next in set list** (**S**) applies the next one, and **Shift+S** goes back. It works like Apply scene, so Undo recall still works. The Looper Remote has a **Next in set list** button too, as a wide button at the bottom.
- **Hands-free gestures** (in Settings): a Bump or a Shake of the Orba can run Next in set list, Next scene, Timed record or Play / Pause. Both are off until you turn them on. A gesture never runs anything that erases or asks first. If one fires by itself while you play, set it to Off.

### Practice (E)

Pick one of five:

- **Speed trainer**: raises the Orba's tempo a little every few loops or minutes. Stop puts your tempo back.
- **Ear game**: the PC plays a note or a chord, and you play it on the Orba.
- **Play from the PC**: 8 big pads, or **Shift+1** to **Shift+8**, play the active part's pads on the Orba.
- **Arpeggiator**: hold a chord on the Chord pads, and the app plays it note by note on Lead.
- **Simple beats**: four ready beats on the Drum part.

The arpeggiator and the beats follow the Orba's tempo, but they do not lock to its looper.

### My drum kit (D): your own drum kit

**Read this first.** A kit made by this app has been loaded on one real Orba 2 so far (firmware 1.1.17, December 2026): all 8 pads changed, the kit sent and loaded, and every pad played its new sound. That is one Orba, not yours. If your Orba does not like a kit, it may restart, or keep restarting, and no fix is known. My drum kit asks for the same checks as My sounds (see below) before it sends anything.

1. Pick a sound for each of the 8 drum pads. Click a pad on the screen, or tap it on the Orba while Drum is the part you play. Pick a sound from a list: **Orba drums** (the Orba's own drum sounds, from Artiphon Connect's library on this PC), **Built-in**, **My sounds**, **Sounds to add**, or your Downloads, Documents, Music or Desktop folder. **Hear** plays the sound the way the pad will play it. **Use this sound** goes on to the next pad. **Keep** leaves the pad as it is. A pad you do not change keeps the Orba 2 Drum sound.
2. Or press **Use my PC pads' sounds** to take all 8 sounds of the Pads screen in one press.
3. Press **Put my kit on my Orba**. It asks you once. Then the app reads what is on your Orba (only the first time), sends your kit and loads it as your Drum sound.
4. Tap the pads. Press **Keep my kit**, or put your old Drum sound back (only for a stock kit). The load counts only when the Orba itself names your kit as its Drum sound. If it names another sound, or does not say, the app says so, and the next press asks "Try MyKit1 again?" before it tries.

The app keeps your picks, so next time you start from your last kit. Each pad sound is cut to at most 4 seconds. An Orba drum sound is sent as a copy, as your own sound. A new kit always gets a new name (MyKit1, MyKit2 …), so nothing on the Orba is replaced. The Sounds screen does not load your kits. Removing a kit from the Orba is not in the app yet. After a kit loads, **U** (Undo) can also put back the stock Drum kit that was there before, when the app knows which one it was. When your Drum sound is a kit from this app, the beats on the Practice screen and the Pads screen use that kit's pad notes.

## Before you use My sounds

1. **Make a backup of your Orba first, once.** Close Orba 2 Studio and plug in the Orba. Then double-click **Back up my Orba** in the app folder, next to Orba 2 Studio.exe. It only reads the Orba and takes about a minute. My sounds sends nothing until a backup is on your PC.
2. The first time, My sounds asks you to press **List what is on my Orba…**. It only reads the Orba and takes about 20 seconds.
3. Charge the Orba. It must be at least half charged.
4. Plug the USB cable straight into the PC, with no hub. Disconnect any phone or tablet from the Orba's Bluetooth. Do not restart the PC or touch the cable while a sound is sent.
5. Close Artiphon Connect while you use Orba 2 Studio.

Do the same before you use **My drum kit**.

**Use it at your own risk.** Broken sound files have made some Orbas restart again and again, and no fix is known for that. This app only sends Bass, Lead and Chord sounds that it made itself, in Artiphon Connect's format, or that you made in Artiphon Connect on this PC. Its Bass sounds have played on one real Orba 2; so have one Lead sound and one Chord sound. On the My drum kit screen it also sends drum kits in the shape Artiphon Connect makes them; that was tried on one real Orba 2 only (firmware 1.1.17). It reads every file back after sending it. It was tested on one Orba 2 on firmware 1.1.17. Sending sounds has not been tried on any other firmware, older or newer.

### What the app never does

- It never changes the Orba's firmware or uses its update drives.
- It never touches the Orba's wireless chip.
- It never removes factory sounds.
- It never removes the Bass, Lead or Chord sound you are using now.
- It never removes a sound that one of your songs uses.
- My sounds never sends, loads or removes a sound until you press a button and say yes.
- It never writes a song or a MIDI file onto the Orba.

## Firmware

The app was made and tested on Orba 2 firmware 1.1.17. The last Orba 2 firmware is 1.3.1, from July 2024. A tester on firmware 1.3.1 reports that the app finds the Orba, changes its settings and loads sounds that are on it.

When it connects, the app reads the Orba's firmware version, as Artiphon Connect did, and **Diagnostics** shows it.

**The Orba's own scale for each part (firmware 1.3, new in 0.13).** Firmware 1.3 added its own scale setting for Lead, Chord and Bass, so the pads may not follow the key and scale the app sets. On firmware 1.3 or newer, the Play screen shows **The Orba's own scale for each part** under Key and scale, with the official app's three choices: Pentatonic, Diatonic and Chromatic. The app sends the same messages Artiphon Connect sent; they come from a study of Connect, because no one had published them. Diatonic and Pentatonic are minor only when the scale above is Natural Minor, and major for every other scale, as in the official app, so press again after you change to or from Natural Minor. **U** (Undo) puts back the earlier choice, unless your Orba was on its own starting setting, which the app cannot set. Scenes do not save it. On older firmware, or when the Orba does not report its version, the app never reads or changes this setting, and the box is not shown. If the Orba does not answer when the app reads this setting, the box is hidden too, and Diagnostics says so.

Not tried yet on firmware newer than 1.1.17:

- The Orba's own scale for each part. It was tried with the simulated Orba only.
- Sending and removing sounds in My sounds. If the Orba answers in a way the app does not expect, the transfer stops and the app goes read-only.
- Sending and loading drum kits in My drum kit. One kit was loaded on firmware 1.1.17 only.
- Key and scale. The app writes the key and scale and the notes of each part's pads, as the open [orba-protocol](https://github.com/holofermes/orba-protocol) notes describe. On firmware 1.3, the Orba's own scale setting above also decides which notes the pads play.

The app never changes the firmware. Artiphon's update server no longer gives out firmware, and no copy of 1.2 or 1.3 has been found, so there is no known way to update an Orba 2 to 1.3.

## Your data

Orba 2 Studio does not use the internet. Your settings, your sounds, the Orba backup, the pad sets, the set list, the saved songs and the logs all stay on your PC, in `%APPDATA%\orba2-studio`. Saved takes, recordings, songs as MIDI files and the Sounds to add folder are in `Documents\Orba 2 Studio`. The app uses a sound input (line in or microphone) only while **Record the sound** records, and never a camera. The Back up my Orba log is `%TEMP%\orba2-studio-backup.txt`. **Save a problem report** (in My sounds) puts the details of a problem into a folder on your PC. Nothing is uploaded.

## Run it from the source code

For developers. You need [Node.js](https://nodejs.org/) 22.12 or newer.

```powershell
git clone https://github.com/unique-name27/orba2-studio.git
```

```powershell
cd orba2-studio
```

```powershell
npm install
```

```powershell
npm start
```

| Command | What it does |
| --- | --- |
| `npm start` | Starts the app for a real Orba |
| `npm run mock` | Starts the app with the simulated Orba |
| `npm run backup` | Makes the Orba backup, like **Back up my Orba** (close the app first) |
| `npm test` | Runs the tests (no Orba needed) |
| `npm run build:win` | Makes the Windows zip in `dist/` |

How it works:

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) covers the design and the safety rules.
- [docs/SOUND-TRANSFER-SPEC.md](docs/SOUND-TRANSFER-SPEC.md) covers how sounds are sent.
- [docs/RESEARCH.md](docs/RESEARCH.md) has facts about the Orba 2.

## Thanks

- The Orba 2 USB-MIDI protocol comes from [holofermes](https://github.com/holofermes): orba-protocol and orba-console, MIT License. The files and their licenses are in `src/core/vendor/`.
- Built with [Electron](https://www.electronjs.org/).

Artiphon and Orba are trademarks of Artiphon. This project is not affiliated with Artiphon.

## License

Free to use for noncommercial purposes under the [PolyForm Noncommercial License 1.0.0](LICENSE). Parts made by others keep their own licenses.
