import nowView from './now.js';
import soundsView from './sounds.js';
import mixView from './mix.js';
import looperView from './looper.js';
import captureView from './capture.js';
import scenesView from './scenes.js';
import liveView from './live.js';
import settingsView from './settings.js';
import diagnosticsView from './diagnostics.js';
// --- practice ---
import practiceView from './practice.js';
// --- end practice ---

// Order = nav order = Alt+1..9. My sounds is not a screen of its own: it is the Sounds screen in mode 'mine'
// (views/sounds.js mounts views/mysounds.js), opened with key A (sounds.mine).
export const VIEWS = [nowView, soundsView, mixView, looperView, captureView, scenesView, liveView, settingsView, diagnosticsView];
// --- practice --- appended as the 10th screen (no Alt+number; its default key is Alt+0 in input.js)
VIEWS.push(practiceView);
// --- end practice ---

