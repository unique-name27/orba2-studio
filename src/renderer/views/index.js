import nowView from './now.js';
import soundsView from './sounds.js';
import mixView from './mix.js';
import looperView from './looper.js';
import captureView from './capture.js';
import scenesView from './scenes.js';
import liveView from './live.js';
import settingsView from './settings.js';
import diagnosticsView from './diagnostics.js';
// --- feature screens (merged 2026-12-08) ---
import padsView from './pads.js';           // --- pads --- the Orba's Drum pads play sounds on this PC
import songsView from './songs.js';         // --- songs ---
import practiceView from './practice.js';   // --- practice ---
import drumkitView from './drumkit.js';     // --- drumkit --- My drum kit: the user's own drum kit (key D)
// --- end feature screens ---

// Order = nav order = Alt+1..9, then Alt+0 for the 10th (input.js); later screens have no Alt key. The first nine
// keep the order (and so the Alt+number) they had before the feature screens came (v0.10); those are appended:
// Pads (Alt+0), Songs (G), Practice (E) and My drum kit (D). F1-F5 stay on Play, Sounds, Mix, Looper and Note history.
// My sounds is not a screen of its own: it is the Sounds screen in mode 'mine' (views/sounds.js mounts
// views/mysounds.js), opened with key A (sounds.mine).
export const VIEWS = [nowView, soundsView, mixView, looperView, captureView, scenesView, liveView, settingsView, diagnosticsView,
  padsView, songsView, practiceView, drumkitView];
