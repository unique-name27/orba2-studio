# Orba 2 Studio in a browser (the web version)

The same app as the desktop version, run as a web page in Chrome or Edge on a computer. It **plays and controls** the
Orba 2 over USB (Web MIDI). It **never reads or changes the files on the Orba**: adding or removing your own sounds
(My sounds), Drum kit, backups and "Save my Orba's song" stay in the desktop app.

It is published at **https://unique-name27.github.io/orba2-studio/** (`?demo` for the simulated Orba).

## Running it

```
npm run serve:web          # builds dist/web/ and serves it at http://localhost:8845/
npm run build:web          # only builds dist/web/
npm run publish:web        # builds and pushes it to GitHub Pages; --dry-run pushes nothing
```

- `http://localhost:8845/` opens the start screen: **Connect my Orba** (the real Orba) or **Try it without an Orba**
  (the simulated Orba).
- `http://localhost:8845/?demo` opens the simulated Orba at once. `?view=<screen id>` opens a screen first.
- The page must be on `https://` or `localhost`, or the browser does not offer Web MIDI.
- Only one program can use the Orba at a time: close the desktop app and Artiphon Connect first.
- Only one tab at a time can use the Orba (a Web Lock, `orba2-studio-orba`). The lock, the settings and the stored
  baseline belong to one address: a tab on `localhost:8845` and a tab on the published page do not see each other.

The real Orba is reached only after the user presses **Connect my Orba**: the browser asks for MIDI permission inside
that click. The address alone never opens it. The demo never asks for MIDI or a microphone.

## Where it is published

GitHub Pages serves the `gh-pages` branch of this repository (one commit per publish, holding exactly `dist/web/`).

What sharing the `unique-name27.github.io` address means: Chrome gives the MIDI and SysEx permission to a whole
address (scheme and host), not to a folder. Once someone allows MIDI on this page, every other GitHub Pages site of
the same account has that permission too, and a page there could reach the Orba without the guards below. Those
sites are the same owner's, and none of them uses MIDI, so this matters only if one of them ran bad code (for example
a script it loads from another site) while an Orba is plugged in. To rule it out completely, publish the page on an
address of its own (a GitHub organization's `<name>.github.io`, or a custom domain). Never load scripts from other
sites into this page.

## What keeps the Orba's files safe

Three separate guards, each enough on its own:

1. **The device** (`src/core/device.js`): with `noFiles` (always set by the web version, fixed for the device's life),
   `holdForFiles` refuses at its first line. Every file session (send, load, check, list, remove, song read) needs
   a hold.
2. **The wire** (`src/core/webguard.js`): every SysEx request is checked before it is sent. Allowed: GET of the
   documented registers and of the firmware version (01@0001), SET of the writable ones (these include the firmware
   1.3 per-part scale, 03@0038-003A, taken from a study of Artiphon Connect, not from orba-protocol; the wire guard does
   not check the firmware, device.js `minFirmware` does), the looper transport, the pad tables and their commit, the sound
   select and its commit. Everything else (the file group 09, the bulk registers, any unknown address) is refused
   without being sent. The list is built only from `src/core/registers.js`.
3. **The host** (`web/web-host.js`): it has no `transferState` and no `connectCheck`, so a sound transfer refuses
   before it starts (`soundtransfer.js` begin), and no backup, vault, remote, outside control or folder members.

The My sounds and Drum kit engines and the Drum kit screen are not installed. Their keys (A, D) and the other
desktop-only actions only say where the feature is (`app.js` `WEB_DESKTOP_ONLY`); their buttons are hidden
(`web/web.css`).

## What is different from the desktop app

| Desktop | Web |
| --- | --- |
| Settings in `settings.json` | In this browser (localStorage); the demo keeps them in memory only |
| App data (captures, scenes, pad sets) in the app folder | In this browser (IndexedDB); the demo keeps it in memory only |
| The safety baseline in `baseline.json` | In this browser, taken at the first connect in this browser, never replaced |
| Files saved to Documents › Orba 2 Studio | Downloads |
| Screen size setting | The browser's zoom (Ctrl and + or −) |
| Songs from the Artiphon library and Save my Orba's song | Only MIDI files dropped on the page |
| Pads: factory drums, My sounds, folders | Built-in sounds and sound files dropped on the page |
| Sound library covers, tags and gestures | The stock sounds by name only |
| Looper Remote, global hotkeys, shortcuts, outside control | Not in the web version |

Songs and Practice keep time in a hidden tab (their timers run in a worker, `web/web-timers.js`).

## Files

- `web/web-host.js`: `window.host` for the browser, the start screen and the page wiring (keys, dropped files, the
  back/forward cache).
- `web/web-timers.js`, `web/web.css`, `web/index.html` and `web/go.js` (the front door: it opens `app/`).
- `src/core/webguard.js`: the wire guard.
- `tools/build-web.mjs`: `src/renderer` → `dist/web/app/`, `src/core` → `dist/web/core/` (side by side, as the
  imports need), without the self-test and Looper Remote pages. It refuses to finish if any copied module imports a
  file that is not in the build.
- `tools/serve-web.mjs`: a small local server for `dist/web/`.
- `tools/publish-web.mjs`: builds and pushes the `gh-pages` commit (needs a clean checkout).
- `test/web.test.mjs`: the guards, the host, the start screen and the build.

## Not checked yet

- On a real Orba: whether Chrome can open the Orba while another program holds it, and how the page behaves when
  the Orba is unplugged and plugged in again. The demo and the tests cover the rest.
