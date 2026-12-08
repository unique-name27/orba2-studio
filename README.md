# Orba 2 Studio

An unofficial Windows app for the **Artiphon Orba 2**. Plug the Orba into your PC with USB. You can then:

- browse and switch sounds,
- mix the parts,
- use the looper hands-free,
- keep a history of what you played,
- put **your own Bass sounds** on the Orba.

Artiphon closed in 2025, so there is no official app support any more. An Orba owner made this app. Artiphon did not make it and does not support it.

**This is a test version.** It has been tested on one Orba 2, on firmware 1.1.17. Please read [Before you use My sounds](#before-you-use-my-sounds) and [Firmware](#firmware).

## Get it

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

There are nine screens. Each one's key is shown next to its name: **F1** to **F5**, then **Alt+6** to **Alt+9**.

| Screen | What it does |
| --- | --- |
| Play | The four parts, the key and all 11 scales, tempo, quantize, metronome and the looper. Lead plays 5 notes of a scale, like the Orba's own Lead; choose **Lead: all 7 notes** to hear modes such as Dorian on Lead too |
| Sounds | All the factory sounds (with their covers if Artiphon Connect's sound library is on this PC). Pick one and press Load. **My sounds** is here too. Press **List what is on my Orba…** once: the app then offers exactly the sounds on your Orba, your own ones too. Your own sounds' names and covers come from `Documents\Artiphon\Common\Presets`, where Artiphon Connect keeps them. Until the listing, they and any sound pack sounds show as "Not checked". |
| Mix | Volume, reverb and delay for each part |
| Looper | Play, pause, record and erase loops (erasing always asks first) |
| Note history | Keeps the notes you played in the last 15 minutes, so you can save a take after you play it |
| Scenes | Save a setup and bring it back later. Apply always shows what will change first. |
| Live view | A picture of the Orba that lights up as you play, with the last note and chord |
| Settings | How the app looks and sounds, the keyboard map, shortcuts and the Orba's own settings |
| Diagnostics | Connection details, for when something goes wrong |

Every screen works from the keyboard, and the buttons are big and stay in fixed places.

### My sounds

Press **My sounds** on the Sounds screen, or the **A** key.

- Make a Bass sound from your own audio file (WAV, MP3, FLAC, OGG or M4A), and hear it on the PC first.
- **Put it on your Orba and use it**: one press and one question. The app sends every file, reads each one back to check it, then loads it as your Bass sound.
- Then choose **Keep** it, or **Put back** the sound you had before.
- Sounds you made in Artiphon Connect are listed too, and you can use them.
- **Remove** your own sounds from the Orba when you no longer need them.

## Before you use My sounds

1. **Make a backup of your Orba first, once.** Close Orba 2 Studio and plug in the Orba. Then double-click **Back up my Orba** in the app folder, next to Orba 2 Studio.exe. It only reads the Orba and takes about a minute. My sounds sends nothing until a backup is on your PC.
2. The first time, My sounds asks you to press **List what is on my Orba…**. It only reads the Orba and takes about 20 seconds.
3. Charge the Orba. It must be at least half charged.
4. Plug the USB cable straight into the PC, with no hub. Disconnect any phone or tablet from the Orba's Bluetooth. Do not restart the PC or touch the cable while a sound is sent.
5. Close Artiphon Connect while you use Orba 2 Studio.

**Use it at your own risk.** Broken sound files have made some Orbas restart again and again, and no fix is known for that. This app only sends Bass sounds that it made itself, in Artiphon Connect's format, or that you made in Artiphon Connect on this PC. It reads every file back after sending it. It was tested on one Orba 2 on firmware 1.1.17. Sending sounds has not been tried on any other firmware, older or newer.

### What the app never does

- It never changes the Orba's firmware or uses its update drives.
- It never touches the Orba's wireless chip.
- It never removes factory sounds.
- It never removes the Bass sound you are using now.
- It never removes a sound that one of your songs uses.
- My sounds never sends, loads or removes a sound until you press a button and say yes.

## Firmware

The app was made and tested on Orba 2 firmware 1.1.17. The last Orba 2 firmware is 1.3.1, from July 2024. A tester on newer firmware reports that the app finds the Orba, changes its settings and loads sounds that are on it.

Not tried yet on firmware newer than 1.1.17:

- Sending and removing sounds in My sounds. If the Orba answers in a way the app does not expect, the transfer stops and the app goes read-only.
- Key and scale. Firmware 1.3 added its own scale setting for each part (Chromatic, Diatonic or Pentatonic), so the pads may not follow the key and scale the app sets. The app sets scales the way the open [orba-protocol](https://github.com/holofermes/orba-protocol) notes describe: it writes the key and scale and the notes of each part's pads. No one has published how firmware 1.3's own scale setting is changed, so the app does not change it.

The app does not read the Orba's firmware version, and it never changes the firmware.

## Your data

Orba 2 Studio does not use the internet. Your settings, your sounds, the Orba backup and the logs all stay on your PC, in `%APPDATA%\orba2-studio`. Saved takes and the Sounds to add folder are in `Documents\Orba 2 Studio`. The Back up my Orba log is `%TEMP%\orba2-studio-backup.txt`. **Save a problem report** (in My sounds) puts the details of a problem into a folder on your PC. Nothing is uploaded.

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
