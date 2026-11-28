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

  // WRITE test: change benign settings one at a time, verify read-back, restore, verify restore.
  async 'write-restore'() {
    const dev = new OrbaDevice();
    await dev.init();
    await waitReady(dev);
    while (dev.mode !== 'control') { await sleep(50); }
    const orig = { ...dev.state };
    const steps = [];
    const timeIt = async (label, fn) => { const t0 = performance.now(); try { const r = await fn(); steps.push({ label, ms: Math.round(performance.now() - t0), ok: true, r }); } catch (e) { steps.push({ label, ok: false, error: e.message }); } };
    const flip = async (id, v) => { await timeIt(`${id} -> ${v}`, () => dev.set(id, v)); await timeIt(`${id} restore ${orig[id]}`, () => dev.set(id, orig[id])); };
    await flip('tempo', orig.tempo === 12100 ? 12000 : 12100);
    await flip('quantize.lead', (orig['quantize.lead'] + 1) % 3);
    await flip('metronome', orig.metronome === 0 ? 1 : 0);
    await flip('fx.chord.reverb', orig['fx.chord.reverb'] >= 128 ? orig['fx.chord.reverb'] - 20 : orig['fx.chord.reverb'] + 20);
    await flip('key', orig.key - (orig.key % 12) + ((orig.key % 12) + 2) % 12);
    // Pad tables: re-write the CURRENT key/scale (C Major -> identical tables), so nothing audible changes.
    await timeIt('pad tables (same key/scale)', () => dev.setKeyScale(orig.key % 12, orig.scale, { journal: false }));
    await sleep(200);
    const after = await dev.readAll();
    const VOL = new Set(['battery', 'transportState', 'loopPresent']);
    const diffs = Object.keys(orig).filter(k => !VOL.has(k) && orig[k] !== after[k]).map(k => ({ k, before: orig[k], after: after[k] }));
    dev._stopPolling();
    return { steps, diffs, ok: diffs.length === 0 && steps.every(s => s.ok), stats: dev.t.stats };
  },

  // Raw look at one SET reply (tempo +1 BPM, then restored).
  async 'write-raw'() {
    const dev = new OrbaDevice();
    await dev.init();
    await waitReady(dev);
    dev._stopPolling();
    const hex = a => Array.from(a, b => b.toString(16).padStart(2, '0')).join(' ');
    const t0 = await dev.read('tempo');
    const v = t0 + 100;
    const r1 = await dev.t.request([0x03, 0x07, 0x00, 0x07, (v >> 8) & 0xff, v & 0xff]);
    const t1 = await dev.read('tempo');
    const r2 = await dev.t.request([0x03, 0x07, 0x00, 0x07, (t0 >> 8) & 0xff, t0 & 0xff]);
    const t2 = await dev.read('tempo');
    return { before: t0, setReply: hex(r1), afterSet: t1, restoreReply: hex(r2), afterRestore: t2 };
  },

  // Learn transport-state values. Runs ONLY when the looper is empty; cleans up with erase.
  async 'looper-learn'() {
    const dev = new OrbaDevice();
    await dev.init();
    await waitReady(dev);
    while (dev.mode !== 'control') await sleep(50);
    dev._stopPolling();
    const present = await dev.read('loopPresent');
    if (present !== 0) return { skipped: 'looper not empty — not touching it', present };
    const obs = [];
    const look = async (label) => { await sleep(350); obs.push({ label, state: await dev.read('transportState'), loop: await dev.read('loopPresent'), t: Math.round(performance.now()) }); };
    await look('idle');
    await dev.transport('play'); await look('after play (05)');
    await dev.transport('pause'); await look('after pause (06)');
    await dev.transport('recordOverdub'); await look('after record #1 (01)');
    await sleep(2500); await look('recording +2.5s');
    await dev.transport('recordOverdub'); await look('after record #2 (01)');
    await sleep(1500); await look('+1.5s');
    await dev.transport('recordOverdub'); await look('after record #3 (01)');
    await sleep(1000); await look('+1s');
    await dev.transport('pause'); await look('after pause (06)');
    if ((await dev.read('loopPresent')) !== 0) { await dev.transport('eraseSong'); await look('after erase song (03) cleanup'); }
    await dev.transport('pause'); await look('final pause');
    return { obs, tempo: dev.state.tempo, metronome: dev.state.metronome };
  },

  // Load a stock Lead sound, verify by name read-back, then restore the original sound + FX.
  async 'preset-swap'() {
    const dev = new OrbaDevice();
    await dev.init();
    await waitReady(dev);
    while (dev.mode !== 'control') await sleep(50);
    dev._stopPolling();
    const ORIGINAL = 'LeadPiano_b4fd5439e6104b59986e8d00f8295113.artipreset';   // "Orba 2 Lead"
    const TRY = '1981_7f571b780e7a4ff582d92f457d15ff0c.artipreset';
    const before = { name: dev.state.leadName, fx: ['volume', 'pan', 'reverb', 'delay'].map(k => dev.state[`fx.lead.${k}`]) };
    if (before.name !== 'Orba 2 Lead') return { skipped: `lead is "${before.name}", not the default — not swapping` };
    const t0 = performance.now();
    const n1 = await dev.selectPreset('lead', TRY, { journal: false });
    const swapMs = Math.round(performance.now() - t0);
    const mid = { name: n1, fx: ['volume', 'pan', 'reverb', 'delay'].map(k => dev.state[`fx.lead.${k}`]) };
    const n2 = await dev.selectPreset('lead', ORIGINAL, { journal: false });
    const restoredFx = ['volume', 'pan', 'reverb', 'delay'].map(k => dev.state[`fx.lead.${k}`]);
    for (const [i, k] of ['volume', 'reverb', 'delay'].entries()) {
      const want = before.fx[['volume', 'pan', 'reverb', 'delay'].indexOf(k)];
      if (dev.state[`fx.lead.${k}`] !== want) await dev.set(`fx.lead.${k}`, want, { journal: false });
    }
    const final = { name: dev.state.leadName, fx: ['volume', 'pan', 'reverb', 'delay'].map(k => dev.state[`fx.lead.${k}`]) };
    return { before, mid, swapMs, restoredName: n2, fxRightAfterRestore: restoredFx, final, ok: final.name === before.name && JSON.stringify(final.fx) === JSON.stringify(before.fx) };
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
