import nowView from './now.js';
import soundsView from './sounds.js';
import mixView from './mix.js';
import looperView from './looper.js';
import captureView from './capture.js';
import scenesView from './scenes.js';
import liveView from './live.js';
import settingsView from './settings.js';
import diagnosticsView from './diagnostics.js';

// Order = nav order = Alt+1..9. My sounds is not a screen of its own: it is the Sounds screen in mode 'mine'
// (views/sounds.js mounts views/mysounds.js), opened with key A (sounds.mine).
export const VIEWS = [nowView, soundsView, mixView, looperView, captureView, scenesView, liveView, settingsView, diagnosticsView];

// --- pads ---
// The Pads screen (the Orba's Drum pads play sounds on this PC): after the others, so Alt+1..9 stay as they were.
import padsView from './pads.js';
VIEWS.push(padsView);
// --- end pads ---

