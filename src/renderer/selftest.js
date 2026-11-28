// Hardware self-tests, run with `npm run selftest -- --selftest=<name>`.
// Every test here is READ-ONLY unless its name says otherwise, and restores what it changes.
import { OrbaDevice } from '../core/device.js';

const out = document.getElementById('out');
const log = (...a) => { const s = a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' '); out.textContent += '\n' + s; console.log(s); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitReady(dev, ms = 8000) {
  const t0 = performance.now();
  while (dev.status !== 'ready') {
    if (dev.status === 'error') throw new Error('device error: ' + dev.lastError);
    if (performance.now() - t0 > ms) throw new Error('timeout waiting for device (status ' + dev.status + ')');
    await sleep(50);
  }
}

const TESTS = {
  // List every MIDI port Chromium sees (names differ between WinMM, WinRT and MIDI Services).
  async ports() {
    const access = await navigator.requestMIDIAccess({ sysex: true });
    return {
      inputs: [...access.inputs.values()].map(p => ({ id: p.id, name: p.name, manufacturer: p.manufacturer, state: p.state })),
      outputs: [...access.outputs.values()].map(p => ({ id: p.id, name: p.name, manufacturer: p.manufacturer, state: p.state })),
    };
  },

  // Connect and read every register in the allowlist.
  async read() {
    const dev = new OrbaDevice();
    const t0 = performance.now();
    await dev.init();
    await waitReady(dev);
    const ms = Math.round(performance.now() - t0);
    return { connectAndReadMs: ms, ports: { input: dev.t.ports.input.name, control: dev.t.ports.control.name, parts: Object.fromEntries(Object.entries(dev.t.ports.parts).map(([k, p]) => [k, p.name])) }, state: dev.state, stats: dev.t.stats };
  },

  async library() {
    const lib = await window.host.scanLibrary();
    const byPart = {};
    for (const p of lib.presets) byPart[p.part] = (byPart[p.part] || 0) + 1;
    return { roots: lib.roots, presets: lib.presets.length, byPart, songs: lib.songs.length, sample: lib.presets.slice(0, 2), songSample: lib.songs[0] };
  },
};

(async () => {
  const flags = await window.host.flags();
  const names = String(flags.selftest === true ? 'read' : flags.selftest).split(',');
  const results = {};
  let ok = true;
  for (const n of names) {
    const fn = TESTS[n];
    if (!fn) { results[n] = { error: 'unknown test' }; ok = false; continue; }
    try { results[n] = await fn(); log(n, 'ok'); }
    catch (e) { results[n] = { error: e.message }; ok = false; log(n, 'FAILED', e.message); }
  }
  window.host.selftestDone({ ok, results });
})();
