// "?" buttons: a small square button beside a heading or a control. Pressing it opens a short, flat note that says
// what the thing is, in plain words; pressing it again, Esc, a press anywhere else, Tab away or another screen
// closes it. One note is open at a time. Settings > Appearance can hide every "?" (showHelp).
// The words live here, in one place, keyed by id: views call ui.help('<id>'), and test/help.test.mjs checks that
// every id a screen uses has words here and every entry here is used.

/**
 * id -> { label, text }. label: what the thing is called on screen (the button says "What is <label>?").
 * text: one to three short sentences, or a list of them (one paragraph each). Plain words, no jargon the screen
 * does not show; say what it is and what it is for, then (if useful) one tip.
 * web (optional): the words on the web version (docs/WEB.md) where text names a desktop-only button or step.
 */
export const HELP = Object.freeze({
  'app.window': { label: 'this window', text: [
    'The bar at the top shows whether the Orba is connected, its battery, the last thing that happened, and its tempo and key.',
    'The list on the left opens each screen; the key beside each name opens it from the keyboard. Under the list, "Orba Control Enabled" means the app can change the Orba; "Orba Control Disabled" means it only watches, and says why.',
    'The bar at the bottom picks a part and runs the looper on every screen. Stop all sound (left) silences every note at once.',
  ] },
  // ---- Play ----
  'play.screen': { label: 'the Play screen', text: [
    'The Play screen holds the controls you use while you play the Orba: the parts, the key and scale, the tempo and metronome, quantize and the looper.',
    'Many controls show a key on them. Press that key to use the control from the keyboard.',
  ] },
  'play.parts': { label: 'a part', text: [
    'The Orba has four parts: Drum, Bass, Chord and Lead. Each part has its own sound and its own loop.',
    'Press a tile to make that part the active part, the one the Orba’s pads play now. The tile with the coloured frame is the active part.',
    'Each tile shows the part’s sound and its quantize. Its small light flashes when the app sees that part play a note.',
  ] },
  'play.key': { label: 'Key and scale', text: [
    'The key is the note the scale starts on. The scale picks which notes the pads play. Pick a key and a scale, and the app sends them to the Orba.',
    'Under them, pick the notes for each part: Pentatonic (5 notes of the scale), Diatonic (every note) or Chromatic (every note from the key note up). The table below shows what each pad plays.',
    'K and Shift+K change the key. L and Shift+L change the scale.',
  ] },
  'play.tempo': { label: 'Tempo and metronome', text: [
    'Tempo is the speed of the beat, in beats per minute (BPM), from 50 to 200. Press − or + to change it by 1.',
    'Tap tempo sets the speed from your taps. Press it 3 or more times in time with the music.',
    'The metronome is the Orba’s click. Choose Off, While recording or Always.',
  ] },
  'play.quantize': { label: 'Quantize', text: [
    'Quantize sets how the looper lines up the notes you record. Each part has its own setting.',
    'As played keeps your own timing. Grid lines your notes up evenly with the beat. Swing lines them up with a swing feel.',
  ] },
  'play.looper': { label: 'the looper', text: [
    'The looper records what you play on the Orba and plays it back again and again. Each part has its own loop.',
    'Record / overdub records a new loop, or adds more on top of a loop that is already there. Play and Pause start and stop the looper.',
    'Erase part deletes the active part’s loop. Erase song deletes the loops of all four parts. Both ask first and cannot be undone.',
  ] },
  // ---- Mix ----
  'mix.screen': { label: 'the Mix screen', text: [
    'The Mix screen sets the volume, reverb and delay of each part, from 0 to 100%. Reverb makes a part sound like it is in a bigger room. Delay adds echoes.',
    'Each part has its own box. Press − or + to move a level in steps of 5%, or press 0%, 25%, 50%, 75% or 100% to jump there.',
    'Solo off, at the top, brings back the parts that a solo muted. U undoes the last change.',
  ] },
  'mix.part': { label: 'this part’s mix', text: [
    'This box is the mix for one part. The line under the sound name says if the part is muted, on solo or has Mix Lock on.',
    'Mute sets the volume to 0 and remembers the level. Unmute puts it back. Solo mutes the other three parts.',
    'Lock mix keeps these levels when you change the part’s sound. Reset goes back to the levels the Orba had when this app first connected to it.',
  ] },
  'mix.master': { label: 'Master volume', text: [
    'Master volume is the Orba’s main volume for all parts. The app shows it but never changes it.',
    'Change it with the Orba’s own volume buttons, then press Read again to see the new number.',
  ] },
  // ---- Looper ----
  'looper.screen': { label: 'the Looper screen', text: [
    'This screen records loops on the Orba for you. Press Start timed record and play: the loop closes by itself after the bars you chose.',
    'Overdub one pass adds what you play on top of the loop, for one time round. Cancel or Esc stops a take early.',
    'When the looper is ready, the big box on the right shows the key that starts a take.',
  ] },
  'looper.state': { label: 'the looper state', text: [
    'This box shows what the looper is doing now: Ready, Count-in, Recording, Closing the loop or Overdub pass. The strip fills up as the take goes on.',
    'The big number counts the beats of the count-in, then the bars of the take. The line under the strip shows what the Orba reports: its looper state, loop flag, tempo and metronome.',
    'When a take cannot start, the last line says why.',
  ] },
  'looper.options': { label: 'Timed record options', text: [
    'These choices set up the next Start timed record: which part, how many bars, the count-in, and snapping to the grid. The app keeps them for next time.',
    'Active part means the part the Orba is on when you press Start. The line above the options says what Start will do, and how many seconds the take lasts.',
  ] },
  'looper.countIn': { label: 'Count-in', text: [
    'The count-in is 1 or 2 bars of clicks before recording starts, so you can come in on time. The clicks come from this computer, and beat 1 is the loudest.',
    'With None, recording starts the moment you press Start.',
  ] },
  'looper.snap': { label: 'snap to the grid', text: [
    'When this is On, the app sets the part’s quantize to Grid for the take, so the Orba lines up the notes you play with the beat. Afterwards it puts the old setting back.',
    'With Off, the part’s quantize stays as it is.',
  ] },
  'looper.buttons': { label: 'the Orba’s looper buttons', text: [
    'Record / overdub, Play and Pause each send one press to the Orba’s looper. A key shown on a button does the same from the keyboard.',
    'Erase part deletes the loop of the active part. Erase song deletes the loops of all four parts. Both ask first, and work only from this window.',
  ] },
  'looper.ending': { label: 'the ending of a timed take', text: [
    'When a timed take is over, the app sends presses to the Orba to close the loop. This choice sets which presses it sends. The default is 2 presses: close, then stop overdub.',
    'Change it only if your takes end the wrong way. The table shows what the Orba reported after each looper command, newest first.',
  ] },
  // ---- Note history ----
  'history.screen': { label: 'the Note history screen', text: [
    'The app keeps the notes you play on the Orba for 15 minutes, so you can save a good idea after you played it. It keeps notes only, not sound.',
    'The three big buttons save the last 30 seconds, 2 minutes or 5 minutes as a MIDI file. Save one loop pass saves the notes of one time round the loop. The line under it says how long that is.',
    'A MIDI file holds the notes, not the sound, so you can open it in music software.',
  ] },
  'history.keeping': { label: 'the note history box', text: [
    'This box shows that the app is keeping your notes. The dot lights up each time the Orba sends a note.',
    'The line and the bar show how much of the 15 minutes is filled, and how many notes and takes there are.',
    'A safety copy is saved every second. If the app closes by surprise, this screen offers to recover your notes the next time the app starts.',
  ] },
  'history.takes': { label: 'a take', text: [
    'A take is one phrase you played. A new take starts after a pause with no notes. The newest take is at the top.',
    'Save keeps a take as a MIDI file. Save as… lets you choose the name. Replay plays it through the Orba’s own sounds, and Stop ends it.',
    'Press a take’s name, such as Take 1, to see its notes.',
  ], web: [
    'A take is one phrase you played. A new take starts after a pause with no notes. The newest take is at the top.',
    'Save and Save as… download the take as a MIDI file to your Downloads folder. Replay plays it through the Orba’s own sounds, and Stop ends it.',
    'Press a take’s name, such as Take 1, to see its notes.',
  ] },
  'history.gap': { label: 'the pause that starts a new take', text: [
    'When you stop playing for this many seconds, your next note starts a new take. Pick a longer pause if one idea gets split into many takes.',
    'Start a new take now ends the take you are playing, so your next note starts a new one.',
  ] },
  'history.roll': { label: 'See a take’s notes', text: [
    'This screen shows the notes of one take. Each part has its own row and colour. Time goes from left to right, with bar numbers along the top.',
    'Cut beats off the start or the end with Earlier and Later. Then Save as MIDI, or Replay as cut to hear it on the Orba. Esc goes back to the takes.',
  ] },
  'history.cutStart': { label: 'Start', text: [
    'Start is where the take begins when you save or replay it. Later cuts one beat off the start. Earlier puts one beat back.',
    'In the notes above, the dimmed part is what is cut. The small line under Start says where it begins now.',
  ] },
  'history.cutEnd': { label: 'End', text: [
    'End is where the take stops when you save or replay it. Earlier cuts one beat off the end. Later puts one beat back.',
    'At least one beat always stays.',
  ] },
  'history.record': { label: 'Record the sound', text: [
    'This screen records the sound from an input of this PC as a WAV file. If you play notes meanwhile, they are saved as a MIDI file with the same name.',
    'Nothing is recorded until you press Record. Press Stop and save to end it. A recording stops by itself after 10 minutes.',
  ] },
  'history.input': { label: 'the sound input', text: [
    'The sound input is where the sound comes into this PC, such as the line in or a microphone. Pick the one the Orba is plugged into.',
    'Look again searches for inputs again, for example after you plug in a cable. The input cannot change during a recording.',
  ] },
  // ---- Sounds (All sounds) ----
  'sounds.screen': { label: 'the Sounds screen', text: [
    'The Sounds screen shows the sounds for one part as covers, 12 to a page. The tabs Drum, Bass, Chord and Lead pick the part.',
    'Press a cover to choose it. Then press Load, for example Load into Bass, to make that part of your Orba use it. When Load is hidden, the line under the page number says why.',
    'The My sounds button is where you add or remove your own sounds.',
  ], web: [
    'The Sounds screen shows the sounds for one part as covers, 12 to a page. The tabs Drum, Bass, Chord and Lead pick the part.',
    'Press a cover to choose it. Then press Load, for example Load into Bass, to make that part of your Orba use it. When Load is hidden, the line under the page number says why.',
    'Adding and removing your own sounds is in the desktop app.',
  ] },
  'sounds.filters': { label: 'a filter', text: [
    'On my Orba and Favorites are filters: they hide some sounds. On my Orba shows only the sounds the app knows are on your Orba, the ones Load can use. Turn it off to see every sound the app knows.',
    'Favorites shows only the sounds you marked with a star, on a cover or with the Favorite button. The tags next to them filter too: pick one to see only the sounds with that tag. All tags turns that off.',
  ], web: [
    'On my Orba and Favorites are filters: they hide some sounds.',
    'Favorites shows only the sounds you marked with a star, on a cover or with the Favorite button.',
  ] },
  'sounds.badge': { label: 'this label', text: [
    'This label says where the chosen sound is, and each cover shows one too. Loaded: that part of your Orba uses it now. On your Orba: Load can use it.',
    'Not checked: it may be on your Orba, but the app has not checked. Press List what is on my Orba… at the top to check.',
    'Library only: it is not on your Orba, so it cannot be loaded here. In My sounds: My sounds lists it, and Open in My sounds takes you there.',
  ], web: [
    'This label says where the chosen sound is, and each cover shows one too. Loaded: that part of your Orba uses it now. On your Orba: Load can use it.',
    'Library only: it is not on your Orba, so it cannot be loaded here.',
  ] },
  'sounds.gestures': { label: 'the How to play it list', text: [
    'How to play it lists the gestures this sound uses, such as Tap, Tilt or Shake, and how to do each one on your Orba.',
    'The app reads them from the sound file on this PC. The format is only partly known, so treat the list as a guide.',
  ], web: [
    'How to play it lists the gestures a sound uses, such as Tap, Tilt or Shake, and how to do each one.',
    'This page cannot read the sound files, so the list stays empty here. The desktop app shows it.',
  ] },
  'sounds.preview': { label: 'Preview after loading', text: [
    'When Preview after loading is On, your Orba plays a short 2-second phrase after you load a sound, so you hear it. The Orba plays it, not this PC.',
    'The Preview button plays the phrase again on the chosen sound\'s part, with the sound loaded there now. It shows only while this is On. Playing your Orba stops the phrase.',
  ] },
  // ---- My sounds ----
  'mysounds.screen': { label: 'My sounds', text: [
    'My sounds holds the Bass, Lead and Chord sounds you make here, and Bass sounds made in Artiphon Connect. Press a sound to open it. Add a sound, the big button at the bottom right, starts a new one.',
    'The tiles on the left are your sounds, or the files or parts to pick from. While you add a sound, the line under My sounds shows the step, for example New sound 1 of 4.',
    'Press Where am I? at the top right. It says where you are and what to press next.',
  ] },
  // ---- Scenes ----
  'scenes.screen': { label: 'the Scenes screen', text: [
    'A scene is a setup for your Orba: all four sounds, the tempo, the key and scale, and quantize. Pick a card to see what it changes, then press Apply scene to set it all with one press.',
    'Scenes never load a song, so they do not load or erase loops.',
    'Apply next and Apply previous go one scene forward or back and apply it. They go through My scenes, then the factory scenes marked Ready.',
  ], web: [
    'A scene is a setup for your Orba: all four sounds, the tempo, the key and scale, and quantize. Pick a card to see what it changes, then press Apply scene to set it all with one press.',
    'Scenes never load a song, so they do not load or erase loops.',
    'Apply next and Apply previous go one scene forward or back through My scenes and apply it.',
  ] },
  'scenes.mine': { label: 'My scenes', text: [
    'My scenes are setups you saved on this computer. Each one keeps what your Orba had when you saved it: the four sounds, the tempo, the key and scale, quantize, and each part’s volume, reverb and delay.',
    'Set up your Orba the way you like it, type a name, then press Save current as a scene. Your Orba must be connected.',
    'Pick a card to rename or delete it. Deleting a scene does not change your Orba.',
  ] },
  'scenes.factory': { label: 'Factory scenes', text: [
    'Factory scenes are made from the Artiphon songs in the song library on this PC. Each one sets that song’s sounds, tempo, key and scale, and quantize.',
    'Ready means the app knows all four of its sounds are on your Orba, so you can apply it. A scene that is not Ready can only be looked at.',
    'Ready on my Orba and All factory scenes choose which ones you see. A button that starts with # shows only the scenes with that tag.',
  ], web: [
    'Factory scenes are made from the Artiphon song files on a computer. This page cannot read them, so none show here: the desktop app has them.',
    'Your own scenes, under My scenes, work here.',
  ] },
  'scenes.preview': { label: 'the scene preview', text: [
    'This panel shows the scene you picked and what Apply scene will change on your Orba. Picking a card sends nothing.',
    'When you press Apply scene, the app first keeps a copy of your setup. Then it sends each change, reads it back to check it, and shows each step here.',
    'Undo recall uses that copy to put back what you had before the scene.',
  ] },
  'scenes.setlist': { label: 'the set list', text: [
    'The set list is your scenes in show order, for a show or a practice. It is saved on this computer.',
    'Next in set list applies the next scene and passes over any that are Not ready. Start again goes back to the start and sends nothing to your Orba.',
    'Change the set list lets you move a scene up or down or take it out. To add one, pick it in All scenes, then press Add to the set list.',
  ] },
  'scenes.gestures': { label: 'Hands-free gestures', text: [
    'A gesture can press one button for you while your hands stay on the Orba. Bump is a firm knock on the Orba. Shake is a shake while you hold pad 8 on the Drum part.',
    'Pick what each one does: Next in set list, Next scene, Start timed record or Play / Pause. Off means it does nothing.',
    'If a gesture runs by itself while you play, set it to Off.',
  ] },
  // ---- Live view ----
  'live.screen': { label: 'the Live view screen', text: [
    'The Live view screen shows what your Orba plays right now: the pads, the gestures and the notes you hold. It only listens, so it never changes your Orba.',
    'Last note is the newest note you played. Chord names the chord in the notes you hold, once there are 3 or more (drums do not count). Notes held counts the notes you hold now, on all parts.',
  ] },
  'live.drawing': { label: 'the Orba drawing', text: [
    'This is a drawing of your Orba seen from above. A pad lights up in its part’s color when it plays, and the outer ring flashes on a bump.',
    'The middle shows the active part and the last note. The row under the drawing lights up for each part that plays, and for Bump.',
    'Pads follow the key this app last set, or C major. A note outside it lights the nearest pad, and the line below says so. Firmware 1.3’s own scale setting can do this.',
  ] },
  'live.gestures': { label: 'the Gestures box', text: [
    'Each bar shows the value one gesture sends as you play, such as Tilt or Press. A longer bar is a bigger value, and the number is on the right. Vibrato goes left or right from the middle line.',
    'The small text under each name, such as CC1, is the MIDI message it comes from. Each sound picks which gestures it sends, so some bars can stay empty. A bar goes dim when it has not changed for 3 seconds.',
  ] },
  'live.midimode': { label: 'MIDI mode', text: [
    'MIDI mode is an Orba setting for how it sends its notes. In Per-part mode, each part has its own channel, so this screen can tell the parts apart. In MPE or Single-channel mode, every note is shown on the active part.',
    'This app expects Per-part mode, which Settings calls Channel per part. You can change it on the Settings screen, under Orba device settings (Advanced).',
  ] },
  // ---- Settings ----
  'settings.screen': { label: 'the Settings screen', text: [
    'The Settings screen is where you set up this app: how it looks, its sounds and speech, and your keys.',
    'It also holds the few settings saved on the Orba itself, and a way back to the Orba’s original settings. Changes save right away; the ones saved on the Orba ask first.',
  ] },
  'settings.appearance': { label: 'Appearance', text: [
    'Appearance changes how this app looks on your screen: the size of everything, the contrast, the animations, and these "?" buttons.',
    'It changes nothing on the Orba. If buttons are hard to read or hit, try a bigger screen size.',
  ] },
  'settings.feedback': { label: 'Feedback', text: [
    'Feedback is how the app tells you what happened, besides the words in the bar at the top. It can play short sounds and read messages out loud.',
    'Press a Hear button to learn what each sound means. When "Speak warnings and errors" is on, the notes from these "?" buttons are read out loud too.',
  ] },
  'settings.input': { label: 'Input', text: [
    'Input is about how your presses and keys reach the app. The Repeat-press guard stops one control from running twice when a second press comes too fast.',
    'If a quick second press you meant is ignored, make the guard shorter. The keyboard map below sets the key for each action.',
  ] },
  'settings.keymap': { label: 'the keyboard map', text: [
    'The keyboard map lists the actions the app can do, in groups, with the key for each one. Buttons on other screens show these keys.',
    'Change gives an action a new key, Clear removes its key, and Reset all keys puts every key back. Actions marked Click only cannot have a key.',
  ] },
  'settings.device': { label: 'Orba device settings', text: [
    'These are the Orba’s own settings: MIDI mode, Pitch-bend range and Haptics. They are saved inside the Orba, not in this app, so they also change how it works with other apps.',
    'This app expects the MIDI mode "Channel per part". You can change these only while the Orba is connected and Orba Control is enabled. Each change asks first.',
  ] },
  'settings.safety': { label: 'Safety', text: [
    'Safety shows the Original Baseline: a copy of every setting your Orba had before this app changed anything. The app saves it the first time the Orba connects and never overwrites it.',
    'The table shows what is different now. "Restore the Orba’s original settings" puts back tempo, key, scale, quantize, metronome and each part’s volume, reverb and delay. It asks first, and U undoes its changes one at a time.',
  ] },
  'settings.library': { label: 'the sound library', text: [
    'The sound library is the Orba sound files in the Artiphon folders on this PC: the factory sounds and your own. This part shows each folder, whether it was found, and how many sounds and songs it holds.',
    'The buttons make a checked safe copy of those files, open the safe copies folder, and open the captures folder, where Note history saves its files.',
  ] },
  'settings.outside': { label: 'Outside control', text: [
    'Outside control lets you run the looper and other actions while this window is not in front, for example from an auto-run tool.',
    'The buttons open the Looper Remote (a small window with big buttons that stays on top), make desktop shortcuts, and turn global hotkeys on or off. Anything that could erase, or that changes an Orba device setting, works only from this window.',
  ] },
  'settings.command': { label: 'the command for auto-run tools', text: [
    'This is a command line for a tool that runs commands, such as an auto-run tool. Each time the line runs, it sends one action to this app. The app must be open.',
    'As shown, it runs Record / overdub. To run another action, put its grey name from the keyboard map in place of looper.recordToggle.',
  ] },
  // ---- Diagnostics ----
  'checks.screen': { label: 'the Diagnostics screen', text: [
    'The Diagnostics screen shows what the app sees: the connection to the Orba, the messages the Orba sends, and the changes the app made.',
    'Use it when something does not work. Copy diagnostics makes a plain-text report you can paste into a message when you ask for help.',
  ] },
  'checks.connection': { label: 'Connection', text: [
    'Connection shows how the app talks to the Orba: whether it is connected, whether Orba Control is enabled, and which MIDI ports it uses.',
    'The four counters count the control messages the app sent and the Orba’s replies. Timeouts are replies that never came; CRC errors are messages from the Orba that arrived damaged. Those two turn red above zero.',
  ] },
  'checks.portMap': { label: 'the port map check', text: [
    'The port map check makes sure the notes the app plays reach the right part. It plays one quiet middle C for each part in turn, and you press the part you heard.',
    'On an Orba with four outputs, the app fixes a wrong order and remembers it. Nothing on the Orba is changed. Turn the Orba’s volume up a little first.',
  ] },
  'checks.monitor': { label: 'the MIDI monitor', text: [
    'The MIDI monitor lists the messages the Orba sends as you play, newest first: notes, gestures and other MIDI. It keeps the last 200.',
    'Pause holds the list still so you can read it. Notes only hides the fast stream of pressure, bend and gesture messages.',
  ] },
  'checks.journal': { label: 'the change journal', text: [
    'The change journal lists what this app changed on the Orba since it was opened, newest first, with the value before and after.',
    '"Undo the newest change" puts back the newest one, one at a time; U does the same. Orba device settings are changed back on the Settings screen instead.',
  ] },
  // ---- Pads ----
  'pads.screen': { label: 'the Pads screen', text: [
    'On the Pads screen, the Orba’s 8 Drum pads play sounds on this PC when PC pads are on. The sounds stay on this PC: nothing is put on the Orba.',
    'Press PC pads: off to turn them on. Change a pad lets you pick the sound of one pad.',
    'Tip: click a pad to hear it, or press its Num key with Num Lock on.',
  ] },
  'pads.row': { label: 'this row of buttons', text: [
    'Mute Orba drums (when it shows) turns the volume of the Orba’s own Drum part to 0, so you hear only this PC. It asks first. Unmute Orba drums puts the old level back.',
    'Next set changes to your next pad set. Save last 2 min (WAV) saves the Orba’s drum hits from the last 2 minutes as a WAV file, played with these pad sounds.',
    'More… has the PC pads volume, the pad feel, sending to a music program, and learning the pads.',
  ] },
  'pads.choose': { label: 'Change a pad', text: [
    'Tap the pad on your Orba, or click the drawn pad here. Then you pick the sound it plays on this PC.',
    'If your tap sends a note that no pad has yet, the screen asks you to click the drawn pad it should play.',
    'Press Done when you have changed all the pads you want.',
  ] },
  'pads.list': { label: 'the sound list', text: [
    'The buttons above the list pick where the sounds come from, such as Built-in (made by this app), My sounds or a folder on this PC.',
    'Press a sound, press Hear to try it, then press Use this sound. The sound plays only on this PC.',
    'Tip: double-click a sound to hear it.',
  ], web: [
    'The buttons above the list pick where the sounds come from: Built-in (made by this app) or Dropped here (sound files you drag onto this page).',
    'Press a sound, press Hear to try it, then press Use this sound. The sound plays only on this computer.',
    'Tip: double-click a sound to hear it.',
  ] },
  'pads.sets': { label: 'a pad set', text: [
    'A pad set is a named group of 8 pad sounds. Press a set to use it.',
    'New set (a copy) starts a new set from the one in use, so you can change it and still keep the old one.',
    'Tip: Next set, on the first step, goes through your sets with one press.',
  ] },
  'pads.more': { label: 'More PC pad settings', text: [
    'These settings are for the PC pads only. Nothing here changes the Orba.',
    'Pad feel from the Orba lets pressing and sliding on a pad change the sound. Music program… is for sending your notes to a music program. Learn the pads… is for an Orba that sends other notes.',
  ] },
  'pads.daw': { label: 'Send to a music program', text: [
    'A music program on this PC can get the notes you play on the Orba, so it can record them or play its own sounds with them.',
    'On Windows it needs a virtual MIDI port, such as one made in loopMIDI. Add a port there, then press it here.',
    'Stop sending turns it off.',
  ] },
  'pads.learn': { label: 'Learn the pads', text: [
    'The app learns which note and channel each pad on your Orba sends, so the PC pads answer to the right pad.',
    'Tap the pad the title names. The app then asks for the next pad by itself. Skip this pad leaves that pad as it is.',
    'You need this only if your Orba sends other notes, for example in another MIDI mode.',
  ] },
  // ---- Songs ----
  'songs.screen': { label: 'the Songs screen', text: [
    'The Songs screen plays Orba songs and MIDI files on your Orba.',
    'The list shows the Orba songs found on this PC, with the songs saved from your Orba first. Press a song to see its sounds and loops.',
    'Play a MIDI file lets you pick a MIDI file to play. Save my Orba’s song, when it shows, keeps a copy of your Orba’s song on this PC.',
  ], web: [
    'The Songs screen plays MIDI files on your Orba.',
    'Drag a MIDI file (.mid) from your computer onto this page, then press Play a MIDI file.',
  ] },
  'songs.song': { label: 'an Orba song', text: [
    'An Orba song has a tempo, a key, a sound for each of the four parts, and their loops. Each box shows a part’s sound, whether it is on your Orba, and its loop.',
    'Play it on my Orba sets your Orba’s sounds, tempo and key to the song’s, then plays the loops until you press Stop. A sound the app cannot find on your Orba is not changed.',
    'A song with no loops shows Set it up on my Orba. Save as MIDI file saves the notes of the loops as a MIDI file.',
  ] },
  'songs.save': { label: 'Save my Orba’s song', text: [
    'This reads the song your Orba keeps now and keeps a dated copy on this PC. It only reads: nothing on the Orba changes.',
    'The copy comes first in the song list, under Saved from my Orba.',
  ] },
  'songs.midi': { label: 'Play a MIDI file', text: [
    'A MIDI file (.mid) holds notes, not sounds. The app plays its notes on your Orba’s sounds.',
    'Press a folder to list its MIDI files, then press a file to open it.',
  ], web: [
    'A MIDI file (.mid) holds notes, not sounds. The app plays its notes on your Orba’s sounds.',
    'Drag a MIDI file (.mid) from your computer onto this page, then press Dropped on this page and press the file.',
  ] },
  'songs.routes': { label: 'the track list', text: [
    'Each row is one track of the MIDI file. Its buttons pick the Orba part that plays it: Drums, Bass, Chords or Lead. Off leaves it out.',
    'Tempo picks the file’s own tempo or the Orba’s. Play on, when it shows, picks the Orba or the PC pad sounds.',
    'Then press Play it. Stop or Esc ends it.',
  ] },
  // ---- Practice ----
  'practice.screen': { label: 'the Practice screen', text: [
    'The Practice screen has five ways to practice with your Orba: Speed trainer, Ear game, Play from the PC, Arpeggiator and Simple beats.',
    'Press one to open it. Its big button is at the bottom right, and ← Back brings you here.',
    'If something still runs, the big button here is Stop everything here.',
  ] },
  'practice.speed': { label: 'the Speed trainer', text: [
    'The speed trainer sets the Orba’s tempo and raises it a little at a time while you play, so you build up speed.',
    'Set Start at, Go up to, Step and how often it goes up, then press the big Start button. Stop puts your old tempo back.',
    'It needs the Orba connected with Orba Control enabled, because it changes the tempo.',
  ] },
  'practice.speedWhen': { label: 'When it goes up', text: [
    'Every few loops raises the tempo after a number of loops. A loop here is as long as the Looper screen’s loop.',
    'Every few minutes raises it after a number of minutes. How often sets that number.',
  ] },
  'practice.ear': { label: 'the Ear game', text: [
    'The PC plays a note or a chord. You find it on the Orba’s pads and play it, and the app says if you were right.',
    'What to find picks a note or a chord. Which pads picks Lead or Bass pads for a note. A chord is on the Chord pads.',
    'Tip: Hear it again plays it once more.',
  ] },
  'practice.pads': { label: 'Play from the PC', text: [
    'These 8 buttons play the Orba’s pads from this PC. They play the active part, with the Orba’s own sounds.',
    'Click a pad or press the key shown on it. Play all 8 plays them one after another.',
  ] },
  'practice.arp': { label: 'the Arpeggiator', text: [
    'An arpeggiator plays the notes of a chord one at a time. Press Start, then hold a chord on the Orba’s Chord pads. The app plays its notes on Lead, one octave up.',
    'Order picks Up, Down or Up and down. Speed picks 1/8 or 1/16 notes, at the Orba’s tempo.',
  ] },
  'practice.beats': { label: 'Simple beats', text: [
    'Simple beats has four ready drum beats. The app plays them on the Orba’s Drum part, at the Orba’s tempo, so you can play along.',
    'The grid shows which pads play on each of the 8 steps. The sounds depend on your Orba’s drum kit.',
  ] },
  // ---- My drum kit ----
  'drumkit.screen': { label: 'the My drum kit screen', text: [
    'Here you make your own drum kit: a sound for each of the Orba’s 8 drum pads. Then you put the kit on your Orba as its Drum sound.',
    'Click a pad, or tap it on your Orba while Drum is the active part, to pick its sound. Pads you do not change keep the Orba 2 Drum sound.',
    'Your picks are kept on this PC. Use my PC pads’ sounds, when it shows, takes the 8 sounds from the Pads screen.',
  ] },
  'drumkit.pick': { label: 'the sound list', text: [
    'The buttons above the list pick where the sounds come from, such as Orba drums, Built-in, My sounds or a folder on this PC.',
    'Press a sound, press Hear to try it on this PC, then press Use this sound. The Keep button (it names the pad’s sound now) leaves the pad as it is. Both go on to the next pad.',
    'A pad sound is cut to at most 4 seconds.',
  ] },
  'drumkit.kit': { label: 'your kit', text: [
    'This shows the sound each of the 8 pads will play. Click a pad to change it again.',
    'Put my kit on my Orba asks you first, then sends the sounds and the kit to your Orba and makes it your Drum sound. Each new kit gets its own name, so it does not replace another kit.',
    'Clear all pads puts all 8 pads back to the Orba 2 Drum sound. Nothing on your Orba changes.',
  ] },
  'drumkit.busy': { label: 'this step', text: [
    'The app is working on your Orba: it is putting your kit on it, or putting your old Drum sound back.',
    'Wait until it is done, and do not unplug the Orba. Stop all sound still works.',
  ] },
  'drumkit.done': { label: 'this last step', text: [
    'Your kit is now the Orba’s Drum sound. Tap the Orba’s pads to hear it.',
    'Keep my kit keeps it and goes back to the first step. If your Drum sound before was a stock kit, a Put back button with its name brings it back. Your kit stays on the Orba either way.',
  ] },
});

const ids = new WeakMap();
let seq = 0;

/** The paragraphs a note shows: the web words on the web version when the entry has them. */
export const helpParagraphs = (entry, web = false) => [].concat(web && entry.web ? entry.web : entry.text);

/**
 * The "?" button maker. deps: { h, pushEscape, announce(text), speak(text), hush(), doc, web } (doc defaults to
 * document; hush() stops the note being read out when it closes; web: the web version, which shows an entry's web
 * words when it has them). Returns { button(id, opts), close(), openId() }.
 * Screens that rebuild themselves (Pads, Songs, My drum kit) make a new "?" with the same id on each repaint: an
 * open note then moves to the new one (and its Esc stays the newest), and closes when no "?" of its id is left. The
 * "?" has data-k="help:<id>", so those screens put the focus back on it as they do for their other buttons.
 */
export function createHelp({ h, pushEscape, announce = () => {}, speak = () => {}, hush = () => {}, doc = globalThis.document, web = false } = {}) {
  let open = null;   // { id, btn, pop, removeEsc }
  let checking = false;

  const close = () => {
    if (!open) return;
    const o = open;
    open = null;
    o.removeEsc?.();
    o.pop.remove();
    o.btn.setAttribute('aria-expanded', 'false');
    doc.removeEventListener('pointerdown', onPointer, true);
    doc.removeEventListener('focusin', onFocusIn, true);
    doc.defaultView?.removeEventListener?.('resize', close);
    doc.removeEventListener('scroll', onScroll, true);
    hush();
  };
  // A press or the focus anywhere but the open "?" or its note closes the note (the press still does its job).
  const inside = t => !!open && (open.btn === t || open.btn.contains?.(t) || open.pop.contains?.(t));
  function onPointer(e) { if (!inside(e.target)) close(); }
  function onFocusIn(e) { if (!inside(e.target)) close(); }
  // The page scrolling moves the "?" away from its note; scrolling inside a long note (a large Screen size) does not.
  function onScroll(e) { if (!open?.pop.contains?.(e.target)) close(); }

  // After a repaint: the open note follows a new "?" of its id, or closes when its "?" is gone.
  const follow = () => {
    checking = false;
    if (!open || open.btn.isConnected) return;
    const twin = [...(doc.querySelectorAll?.('.help-q') || [])].find(b => b.dataset?.help === open.id && b.isConnected);
    if (!twin) { close(); return; }
    open.btn = twin;
    twin.setAttribute('aria-expanded', 'true');
    twin.setAttribute('aria-controls', open.pop.getAttribute('id'));
    // The repaint may have pushed the screen's own Esc (a step's Back) after the note's: the note is on top again.
    open.removeEsc?.();
    open.removeEsc = pushEscape ? pushEscape(close) : null;
  };
  const soon = () => { if (!open || checking) return; checking = true; queueMicrotask(follow); };

  // Under the button, kept inside the window (above it when there is no room below).
  const place = (btn, pop) => {
    const win = doc.defaultView;
    const r = btn.getBoundingClientRect?.();
    if (!r || !win) return;
    const W = win.innerWidth, H = win.innerHeight, m = 8;
    const pw = pop.offsetWidth || 360, ph = pop.offsetHeight || 120;
    const left = Math.max(m, Math.min(r.left, W - pw - m));
    const below = r.bottom + 6, above = r.top - 6 - ph;
    const top = below + ph <= H - m || above < m ? Math.min(below, Math.max(m, H - ph - m)) : above;
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  };

  const show = (id, btn) => {
    const entry = HELP[id];
    if (!entry) return;
    close();
    const paras = helpParagraphs(entry, web);
    const pid = ids.get(btn);
    const pop = h('div', { class: 'help-pop', id: pid, role: 'note', 'aria-label': `About ${entry.label}` },
      h('b', { class: 'help-title' }, capital(entry.label)), ...paras.map(p => h('p', {}, p)),
      h('p', { class: 'help-close' }, 'Esc or a press anywhere else closes this.'));
    doc.body.append(pop);
    place(btn, pop);
    btn.setAttribute('aria-expanded', 'true');
    open = { id, btn, pop, removeEsc: pushEscape ? pushEscape(close) : null };
    doc.addEventListener('pointerdown', onPointer, true);
    doc.addEventListener('focusin', onFocusIn, true);
    doc.defaultView?.addEventListener?.('resize', close);
    doc.addEventListener('scroll', onScroll, true);
    const said = `${capital(entry.label)}. ${paras.join(' ')}`;
    announce(said);
    speak(said);
  };

  /** The "?" button for HELP[id]. Unknown ids throw (a test also checks every id used). opts.cls adds classes. */
  const button = (id, { cls = '' } = {}) => {
    const entry = HELP[id];
    if (!entry) throw new Error(`no help text for "${id}"`);
    const btn = h('button', { class: `help-q ${cls}`.trim(), type: 'button', 'data-help': id, 'data-k': `help:${id}`,
      'aria-label': `What is ${entry.label}?`, title: `What is ${entry.label}?`, 'aria-expanded': 'false' });
    ids.set(btn, `help-pop-${++seq}`);
    btn.setAttribute('aria-controls', ids.get(btn));
    btn.addEventListener('click', e => {
      e.stopPropagation?.();   // a "?" inside a clickable row or tile opens its note, not the row
      if (open && (open.btn === btn || (open.id === id && !open.btn.isConnected))) close(); else show(id, btn);
    });
    soon();   // a screen is repainting: once it is done, an open note follows its new "?" or closes
    return btn;
  };

  return { button, close, openId: () => open?.id ?? null };
}

const capital = s => (s ? s[0].toUpperCase() + s.slice(1) : s);
