import earconsEngine from './earcons.js';
import notesEngine from './notes.js';
import libraryEngine from './library.js';
import mixEngine from './mix.js';
import looperEngine from './looper.js';
import captureEngine from './capture.js';
import scenesEngine from './scenes.js';
import addsoundEngine from './addsound.js';
import bridgeEngine from './bridge.js';

// Engines: non-UI features. Each default-exports { id, install(ctx) } and may define actions.
// install() returns the engine's public API, available as ctx.engines[id]. Installed in this order.
export const ENGINES = [earconsEngine, notesEngine, libraryEngine, mixEngine, looperEngine, captureEngine, scenesEngine, addsoundEngine, bridgeEngine];

// --- pads ---
// The PC pad player: before the bridge, so the Looper Remote, the pipe and the CLI can run its actions.
import padsEngine from './pads.js';
ENGINES.splice(ENGINES.indexOf(bridgeEngine), 0, padsEngine);
// --- end pads ---

