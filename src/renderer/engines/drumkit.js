// The user's own drum kit on the Orba (docs/SOUND-TRANSFER-SPEC.md §3.5, rungs D1-D3). The screen is
// views/drumkit.js; this engine holds the state (store.drumKit), the actions and the runs. Every run goes through
// the one sound transfer of this window (ctx.engines.addsound.transfer: its latch, confirmations, Connect check,
// hold and markers), so a kit run and a Bass run can never overlap.
// The ladder, one step at a time, each with its own question:
//   D1  read only: the factory drum sounds Connect's SUBS13 kit plays are on this Orba (refused naming any missing);
//   D2  send SUBS13 unchanged (read only from the Artiphon user folder), then load it as the Drum sound
//       (03@0026 + commit 03@0022 only), Play pad 2, then Keep (D2 passed, a durable mark) or Put back;
//   D3  only after D2 passed: the kit maker (tap a pad, pick a sound of yours, Use this sound; 1-8 pads), send the
//       kit, then load it with its own question.
// Notes go to the Orba only through device.sendToPart, and Stop all sound (panicNow in app.js) ends them.
import { PAD_COUNT, CONNECT_KIT, padNote, padOfNote, padNameFrom, nextKitName, buildDrumKit, padWavFromMono, mockConnectKit, mockFactoryDrums, DRUM_PRESETS, isUserKitFile } from '../../core/drumkit.js';
import { parseSampleRefs } from '../../core/install.js';
import { MOCK_LISTING, mockBytes } from '../../core/starters.js';
import { mockFactoryList, MOCK_FACTORY_LIST_FILE } from '../../core/mock.js';
import { decodeToMono48k } from '../audio.js';
import stock from '../../core/vendor/stock-library.json' with { type: 'json' };
import { screenOf, FOLDERS, FILES_PER_PAGE, KIT_NOT_TRIED_SHORT } from '../drumkitscreen.js';
export { screenOf } from '../drumkitscreen.js';

const NOTE_MS = 450, VELOCITY = 100;
const latin1 = b => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; };
const toU8 = b => (b instanceof Uint8Array ? b : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : Uint8Array.from(b ?? []));
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i + 8192)); return btoa(s); };
const unb64 = t => Uint8Array.from(atob(t), c => c.charCodeAt(0));
const norm = s => String(s ?? '').replace(/\s+/g, '').toLowerCase();

/**
 * Simulated Orba only (a MockFs): the stand-in factory drum sounds the kit template plays, with the factory flag,
 * and the simulated factory list rewritten to name them too (same line count). -> false when there is no fs.
 */
export function seedMockDrums(fs) {
  if (!fs?.addFile) return false;
  const drums = mockFactoryDrums();
  for (const f of drums) fs.addFile(f.dir, f.name, f.bytes, { factory: true });
  const listNode = fs.get(MOCK_FACTORY_LIST_FILE.dir, MOCK_FACTORY_LIST_FILE.name);
  if (listNode) {
    const own = latin1(listNode.data).split('\r\n').filter(l => l && !/\\MockFactory\\Fill\\/.test(l)).map(l => l.replace(/^\.\\Root/, '').replace(/\\/g, '/'));
    fs.addFile(MOCK_FACTORY_LIST_FILE.dir, MOCK_FACTORY_LIST_FILE.name, mockFactoryList([...own.filter(p => p !== '/.factorySamplesLoaded'), ...drums.map(f => `${f.dir}/${f.name}`)]), { factory: true });
  }
  return true;
}

export default {
  id: 'drumkit',
  async install(ctx) {
    const { store, device, actions, ui, host } = ctx;
    const flags = ctx.flags || {};
    const mock = !!flags.mock;
    const realOrba = !mock || !!flags.mockGates;
    const persist = !mock && !!ctx.settings;
    const ae = () => ctx.engines.addsound;
    const log = m => console.log('[drumkit]', m);
    let memMarks = {};
    const marks = () => (persist ? { ...(ctx.settings.get()?.drumKit || {}) } : { ...memMarks });
    const mark = patch => {
      const next = { ...marks(), ...patch };
      if (persist) ctx.settings.save({ drumKit: next }); else memMarks = next;
      setD({ marks: next });
    };
    const D = () => store.get().drumKit || {};
    const setD = patch => store.set({ drumKit: { ...D(), ...patch } });
    store.set({ drumKit: { phase: 'idle', marks: marks(), last: null, pads: {}, picking: null, folder: null, files: [], page: 0, chosen: null, kit: null, note: '', missing: [] } });

    // ---- the Orba's own pads: a tap on the Drum part picks that pad (real Orba only: the simulated one plays a demo) ----
    if (!mock) {
      device.on?.('midi', d => {
        if (!d || (d[0] & 0xf0) !== 0x90 || (d[0] & 0x0f) !== 9 || !d[2]) return;   // note-on, channel 10 (the Drum part)
        if (screenOf(D()) !== 'pads' || store.get().ui?.view !== 'drumkit') return;
        const pad = padOfNote(d[1]);
        if (pad) choosePad(pad);
      });
    }

    // ---- notes (Play pad n) -----------------------------------------------------------------------------
    const sounding = new Map();   // note -> timer
    // A note-off the Orba cannot take now (a file transfer holds it): ask for all notes off, which a hold keeps for its end.
    const noteOff = n => { let ok = false; try { ok = device.sendToPart('drum', [0x80, n, 0]) !== false; } catch { /* port gone */ } if (!ok) { try { device.panic?.(); } catch { /* no ports */ } } };
    function stopNotes() {
      for (const [n, t] of sounding) { clearTimeout(t); noteOff(n); }
      sounding.clear();
    }
    function playPad(pad) {
      const note = padNote(pad);
      if (!note) throw new Error('There are 8 pads.');
      if (sounding.has(note)) { clearTimeout(sounding.get(note)); sounding.delete(note); noteOff(note); }
      const sent = device.sendToPart('drum', [0x90, note, VELOCITY]);
      if (!sent) throw new Error('The Orba is busy or not connected, so nothing was played.');
      sounding.set(note, setTimeout(() => { sounding.delete(note); noteOff(note); }, NOTE_MS));
      ui.status(`Played pad ${pad}.`);
    }

    // ---- what blocks a run ------------------------------------------------------------------------------
    const transfer = () => ae()?.transfer || null;
    const expectedVersion = () => { try { return ae()?.orba?.()?.expectedVersion ?? null; } catch { return null; } };
    function blocker(kind) {
      const s = store.get(), t = transfer();
      if (!t) return 'The sound transfer is not ready yet.';
      if (s.device?.status !== 'ready') return 'Plug in your Orba 2 and turn it on.';
      if (t.stopped) return `${t.stopped} Press Check the Orba in My sounds first.`;
      if (t.busy || (D().phase && D().phase !== 'idle')) return 'Another sound transfer is running. Wait for it to end.';
      const p = s.addSound?.job?.phase;
      if (p && p !== 'idle') return 'My sounds is busy with a sound. Wait for it to end.';
      if (s.device?.mode !== 'control') return `The Orba is read-only now: ${s.device?.modeReason || 'control is paused'}.`;
      const side = ae()?.sideBusy?.();
      if (side) return side;
      if (realOrba && kind) { try { const w = ae()?.preflight?.()?.whyNot?.(kind); if (w) return w; } catch (e) { return e.message; } }
      return null;
    }

    // ---- the kits ---------------------------------------------------------------------------------------
    /** Connect's SUBS13 (read only from the Artiphon user folder; a stand-in on the simulated Orba). */
    async function connectKit() {
      if (mock) return { ...mockConnectKit(), stand: true };
      const pr = await host.readLibraryBytes('drum', CONNECT_KIT.presetName);
      if (!pr?.bytes || pr.root !== 'user') throw new Error(`${CONNECT_KIT.title} is not in your Artiphon user folder on this PC.`);
      const presetBytes = Uint8Array.from(toU8(pr.bytes));
      const samples = new Map();
      for (const ref of parseSampleRefs(latin1(presetBytes)).filter(r => r.pool === 'User')) {
        const sb = await host.readUserSampleBytes(ref.subdirectory, ref.fileName);
        if (!sb?.bytes) throw new Error(`The sound file of ${CONNECT_KIT.title} is missing on this PC.`);
        samples.set(ref.fileName, Uint8Array.from(toU8(sb.bytes)));
      }
      return { title: CONNECT_KIT.title, presetName: CONNECT_KIT.presetName, presetBytes, samples, expected: CONNECT_KIT.expected };
    }
    let connectCache = null;
    const getConnect = async () => (connectCache ||= await connectKit());
    // The kit built by the maker (one at a time): memory, and on a real run also userData/drumkits/current.json.
    const KIT_FILE = 'current.json';
    const saveKit = async kit => {
      if (mock || !host.data?.write) return;
      const json = { presetName: kit.presetName, title: kit.title, presetBytes: b64(kit.presetBytes), samples: Object.fromEntries([...kit.samples].map(([n, b]) => [n, b64(b)])), pads: kit.pads.map(p => ({ index: p.index, name: p.name })), sentAt: kit.sentAt ?? null };
      try { await host.data.write('drumkits', KIT_FILE, JSON.stringify(json)); } catch (e) { log(`kit not saved: ${e.message}`); }
    };
    const clearSavedKit = () => { if (!mock && host.data?.write) host.data.write('drumkits', KIT_FILE, '').catch(e => log(`kit not cleared: ${e.message}`)); };
    let kitMem = null;   // the full kit (bytes); the store holds only its summary
    const summary = k => (k ? { title: k.title, presetName: k.presetName, pads: k.pads.map(p => ({ index: p.index, pad: p.index + 1, name: p.name })), totalBytes: k.totalBytes, sentAt: k.sentAt ?? null } : null);
    if (!mock && host.data?.read) {
      try {
        const t = await host.data.read('drumkits', KIT_FILE);
        if (t) {
          const j = JSON.parse(t);
          const samples = new Map(Object.entries(j.samples || {}).map(([n, v]) => [n, unb64(v)]));
          kitMem = { title: j.title, presetName: j.presetName, presetBytes: unb64(j.presetBytes), samples, sentAt: j.sentAt ?? null, pads: (j.pads || []).map(p => ({ ...p, pad: p.index + 1 })) };
          kitMem.totalBytes = kitMem.presetBytes.length + [...samples.values()].reduce((n, b) => n + b.length, 0);
          setD({ kit: summary(kitMem) });
        }
      } catch (e) { log(`kit not read: ${e.message}`); }
    }

    // ---- the runs ---------------------------------------------------------------------------------------
    const stepText = p => (p?.label ? String(p.label) : '');
    // As every Add sound run: main knows a transfer runs (the close question names it, reload keys wait) and the PC stays awake.
    const setBusy = text => { try { host.setBusy?.(text)?.catch?.(() => {}); } catch { /* best effort */ } };
    const keepAwake = on => { try { host.keepAwake?.(on)?.catch?.(() => {}); } catch { /* best effort */ } };
    // My sounds is told each kit run (its kind and kit), and syncs the stop latch when it ends: a kit step that
    // stopped early shows there at once, with Check the Orba, as a Bass run's stop does (not only after a replug).
    const KIND_OF = { checking: 'verify', sending: 'install', loading: 'load' };
    const tellMySounds = (fnName, arg) => { try { ae()?.[fnName]?.(arg); } catch (e) { log(`${fnName}: ${e?.message || e}`); } };
    async function run(phase, words, busyText, fn, title = null) {
      stopNotes();   // a Play pad note ends before the hold (nothing is sent during it)
      setD({ phase, note: words, missing: [] });
      ui.status(words);
      setBusy(busyText);
      keepAwake(true);
      tellMySounds('kitRunStarted', { kind: KIND_OF[phase] ?? null, title });
      try { return await fn(info => setD({ note: stepText(info) || words })); }
      finally { setBusy(null); keepAwake(false); setD({ phase: 'idle' }); tellMySounds('kitRunEnded'); }
    }
    const said = (e, fallback) => String(e?.message || fallback).replace(/^refused: /, '').replace(/^./, c => c.toUpperCase());

    async function checkFactory() {
      stopNotes();   // this screen's own Play pad note is not a reason to wait (sideBusy counts it)
      const why = blocker('verify');
      if (why) throw new Error(why);
      const kit = await getConnect();
      await run('checking', 'Checking the drum sounds on your Orba. Nothing is written.', 'Checking the drum sounds on the Orba', async onStep => {
        try {
          const res = await transfer().checkKitFactory(kit, { consent: { kind: 'verify', presetName: kit.presetName, at: Date.now() }, expectedVersion: expectedVersion(), onStep });
          mark({ d1At: new Date().toISOString(), d1Checked: res.checked });
          ui.status(`All ${res.checked} factory drum sounds of the kit are on your Orba.`);
        } catch (e) {
          const missing = e?.details?.missing || [];
          setD({ missing: missing.map(p => p.slice(p.lastIndexOf('/') + 1)) });
          throw new Error(missing.length ? `${missing.length} factory drum sound${missing.length === 1 ? ' is' : 's are'} not on your Orba, so no kit is sent: ${missing.map(p => p.slice(p.lastIndexOf('/') + 1)).join(', ')}.` : said(e, 'The check did not work.'));
        }
      }, kit.title);
    }

    async function sendConnect() {
      stopNotes();
      const why = blocker('send');
      if (why) throw new Error(why);
      const kit = await getConnect();
      const plan = transfer().planKit(kit);
      const kb = Math.round(plan.totalBytes / 1024);
      const yes = await ui.confirm({ title: `Send ${kit.title} to your Orba?`,
        body: `The app writes ${plan.wavs.length + 1} new files to your Orba: the kit ${kit.title} that Artiphon Connect made, unchanged, and its sound (${kb} KB). Nothing on your Orba is changed or removed. It is not loaded yet. ${KIT_NOT_TRIED_SHORT}`,
        confirmLabel: `Send ${kit.title}` });
      if (!yes) { ui.status('Nothing was sent.'); return; }
      await run('sending', `Sending ${kit.title}. Do not unplug the Orba.`, `Sending ${kit.title} to the Orba`, async onStep => {
        try {
          await transfer().installKit(kit, { consent: { kind: 'install', presetName: plan.preset.name, totalBytes: plan.totalBytes, at: Date.now() }, resume: true, expectedVersion: expectedVersion(), onStep });
          mark({ d2SentAt: new Date().toISOString() });
          ui.status(`${kit.title} is on your Orba. It is not loaded yet.`);
        } catch (e) { throw new Error(said(e, 'The send did not work.')); }
      }, kit.title);
    }

    const drumNow = () => store.get().device?.state?.drumName || '';
    /** The stock kit file whose name the Orba showed (the way back), or null. */
    function stockFileFor(name) {
      const want = norm(name);
      if (!want) return null;
      for (const p of stock.presets.drum || []) if (norm(p.name) === want || norm(String(p.filename).replace(/_[0-9a-f]{32}\.artipreset$/i, '')) === want) return p.filename;
      return null;
    }

    async function loadKitRun(kit, kind) {
      stopNotes();
      const why = blocker('load');
      if (why) throw new Error(why);
      const before = drumNow();
      const first = kind === 'connect' || !marks().firstKitLoadAt;
      // The way back, in plain words: only a stock kit can be put back from this screen.
      const back = stockFileFor(before) ? `Your Drum sound now is ${before}; after the test you can put it back.` : `Your Drum sound now is ${before || 'not known'}. It cannot be put back from here after: pick a Drum sound on the Sounds screen then.`;
      const title = kind === 'connect' ? `Load ${kit.title} as your Drum sound?` : `Load your kit ${kit.title}?`;
      const body = kind === 'connect'
        ? `This is the first time a kit of this kind is loaded on your Orba. Artiphon Connect made it, but no kit like it was ever loaded on an Orba 2 before. If the Orba does not like it, it may restart, or keep restarting, and no fix for that is known. ${back} Keep the Orba plugged in and charged.`
        : first
          ? `This is the first kit made by this app that goes on your Orba as the Drum sound. It has the same shape as ${CONNECT_KIT.title}, which played, but with ${kit.pads.length} sound${kit.pads.length === 1 ? '' : 's'} of yours. If the Orba does not like it, it may restart, or keep restarting, and no fix for that is known. ${back}`
          : `${back} Keep the Orba plugged in.`;
      const yes = await ui.confirm({ title, body, confirmLabel: kind === 'connect' ? `Yes, load ${kit.title}` : `Load ${kit.title}` });
      if (!yes) { ui.status('Nothing was loaded.'); return; }
      await doLoad(kit, kind, before);
    }
    async function doLoad(kit, kind, before) {
      const beforeFile = stockFileFor(before);
      await run('loading', `Loading ${kit.title}. First every file on the Orba is checked. Do not unplug it.`, `Loading ${kit.title} on the Orba`, async onStep => {
        let noted = false;
        const note = () => { if (noted) return; noted = true; try { device.noteDrumLoaded?.({ presetName: kit.presetName, before: beforeFile }); } catch (e) { log(`noteDrumLoaded: ${e.message}`); } };
        try {
          await transfer().loadKit(kit, { consent: { kind: 'load', presetName: kit.presetName, at: Date.now() }, expectedVersion: expectedVersion(), onStep, onAssignSent: note });
          note();
          const pad = kind === 'connect' ? CONNECT_KIT.pad : (kit.pads?.[0]?.index ?? 0) + 1;
          setD({ last: { kind, title: kit.title, presetName: kit.presetName, before, beforeFile, pad, decision: null, played: false } });
          if (kind === 'connect') mark({ d2LoadedAt: new Date().toISOString() }); else mark({ firstKitLoadAt: marks().firstKitLoadAt || new Date().toISOString() });
          ui.status(`${kit.title} is your Drum sound now. Press Play pad ${pad}.`);
        } catch (e) {
          if (e?.details?.assignSent) note();
          throw new Error(said(e, 'The load did not work.'));
        }
      }, kit.title);
    }

    function keep() {
      const l = D().last;
      if (!l || l.decision) throw new Error('There is no kit to keep.');
      if (!l.played) throw new Error(`Play pad ${l.pad} first, so you hear the kit before you keep it.`);
      setD({ last: { ...l, decision: 'keep' } });
      if (l.kind === 'connect') { mark({ d2PassedAt: new Date().toISOString() }); ui.status(`${l.title} played on your Orba. Now you can make your own kit.`); }
      else {
        setD({ kit: null, pads: {} }); kitMem = null;
        clearSavedKit();   // the next kit starts empty
        ui.status(`${l.title} stays your Drum sound.`);
      }
    }
    async function putBack() {
      const l = D().last;
      if (!l || l.decision) throw new Error('There is nothing to put back.');
      if (!l.beforeFile) throw new Error(`${l.before || 'The Drum sound before'} is not a stock kit, so it cannot be put back here. Pick a Drum sound on the Sounds screen.`);
      stopNotes();
      const why = blocker(null);
      if (why) throw new Error(why);
      await device.selectPreset('drum', l.beforeFile, { before: null });
      setD({ last: { ...l, decision: 'putBack' } });
      ui.status(`${l.before} is your Drum sound again.`);
    }

    // ---- the kit maker ---------------------------------------------------------------------------------
    function choosePad(pad) {
      if (!marks().d2PassedAt) throw new Error(`First ${CONNECT_KIT.title} must play on your Orba (steps 1 to 4).`);
      if (!(pad >= 1 && pad <= PAD_COUNT)) throw new Error('There are 8 pads.');
      if (D().kit) throw new Error('Your kit is made already. Send it, or start a new one.');
      setD({ picking: pad - 1, chosen: null });
      ui.status(`Pad ${pad}: pick a sound of yours.`);
    }
    async function listFolder(key) {
      const f = FOLDERS.find(x => x.key === key);
      if (!f) throw new Error('There is no such folder.');
      setD({ folder: key, files: [], page: 0, chosen: null, note: `Looking in ${f.label}…` });
      let res;
      if (mock) res = MOCK_LISTING[key] || { files: [] };
      else { try { res = await host.listAudio(key); } catch { res = { files: [], error: 'This folder could not be read.' } } }
      const files = (Array.isArray(res?.files) ? res.files : []).map(x => ({ token: x.token, name: x.name, ext: x.ext, where: x.where || '', seconds: x.seconds ?? null }));
      setD({ files, note: res?.error || (files.length ? `${files.length} sound file${files.length === 1 ? '' : 's'} in ${f.label}.` : `No sound files in ${f.label}.`) });
    }
    const pageFiles = dir => { const d = D(), pages = Math.max(1, Math.ceil(d.files.length / FILES_PER_PAGE)); setD({ page: Math.max(0, Math.min(pages - 1, d.page + dir)) }); };
    function chooseFile(token) {
      const f = D().files.find(x => x.token === token);
      if (!f) throw new Error('This file is no longer in the list. Press its folder again.');
      setD({ chosen: token });
      ui.status(`${f.name}: press Use this sound.`);
    }
    async function useSound() {
      const d = D(), f = d.files.find(x => x.token === d.chosen);
      if (d.picking == null) throw new Error('Tap a pad first.');
      if (!f) throw new Error('Pick a sound in the list first.');
      const pad = d.picking + 1;
      setD({ note: `Reading ${f.name}…` });
      let bytes;
      if (mock) bytes = mockBytes(f.token);
      else {
        const r = await host.openListedAudio(f.token);
        if (r?.refused) throw new Error(r.refused.text || 'This file could not be opened.');
        if (!r?.bytes) throw new Error('This file could not be opened.');
        bytes = toU8(r.bytes);
      }
      const { mono } = await decodeToMono48k(bytes);
      const wav = padWavFromMono(mono);
      const name = padNameFrom(f.name, pad);
      setD({ pads: { ...D().pads, [d.picking]: { name, file: `${f.name}.${f.ext}`, seconds: (wav.length - 44) / 96000, wav } }, picking: null, chosen: null, note: '' });
      ui.status(`Pad ${pad} plays ${f.name} now.`);
    }
    function clearPad(pad) {
      const p = { ...D().pads };
      delete p[pad - 1];
      setD({ pads: p });
      ui.status(`Pad ${pad} plays its Orba sound again.`);
    }
    async function makeKit() {
      const pads = Object.entries(D().pads).map(([k, v]) => ({ index: Number(k), name: v.name, wav: v.wav }));
      if (!pads.length) throw new Error('Give at least one pad a sound of yours first.');
      // Taken: SUBS13, the Drum kits the last List what is on my Orba saw, and every kit name this app started to
      // send (marks.kitNames), so a second kit gets MyKit2 even when the Orba was not listed again in between.
      const taken = [CONNECT_KIT.title, ...(store.get().addSound?.orbaFiles?.parts?.drum || []).map(f => String(f).replace(/_[0-9a-f]{32}\.artipreset$/i, '')), ...(marks().kitNames || [])];
      const kit = buildDrumKit({ name: nextKitName(taken), pads });
      kitMem = kit;
      setD({ kit: summary(kit), pads: {}, picking: null });
      await saveKit(kit);
      ui.status(`${kit.title} is ready, with ${kit.pads.length} sound${kit.pads.length === 1 ? '' : 's'} of yours. Send it to your Orba next.`);
    }
    async function sendKit() {
      if (!marks().d2PassedAt) throw new Error(`First ${CONNECT_KIT.title} must play on your Orba.`);
      if (!kitMem) throw new Error('Make a kit first.');
      stopNotes();
      const why = blocker('send');
      if (why) throw new Error(why);
      const plan = transfer().planKit(kitMem);
      // A send of this kit began before and did not finish (its name is in kitNames, which no new kit ever reuses):
      // Send again finishes it. A resume never overwrites: files already there are read back and compared.
      const names = marks().kitNames || [];
      const started = !kitMem.sentAt && names.some(n => norm(n) === norm(kitMem.title));
      const kb = Math.round(plan.totalBytes / 1024);
      const what = started
        ? `Part of ${kitMem.title} may be on your Orba from the send that stopped. The app checks those files and writes the rest (${kb} KB at most).`
        : `The app writes ${plan.wavs.length + 1} new files to your Orba (${kb} KB): your kit and its ${plan.wavs.length} sound${plan.wavs.length === 1 ? '' : 's'}.`;
      const yes = await ui.confirm({ title: `Send ${kitMem.title} to your Orba?`,
        body: `${what} Nothing on your Orba is changed or removed. It is not loaded yet. ${KIT_NOT_TRIED_SHORT}`,
        confirmLabel: `Send ${kitMem.title}` });
      if (!yes) { ui.status('Nothing was sent.'); return; }
      // From here the name may be on the Orba (a send that stops part way leaves files): the next kit skips it.
      if (!names.some(n => norm(n) === norm(kitMem.title))) mark({ kitNames: [...names, kitMem.title].slice(-200) });
      await run('sending', `Sending ${kitMem.title}. Do not unplug the Orba.`, `Sending ${kitMem.title} to the Orba`, async onStep => {
        try {
          await transfer().installKit(kitMem, { consent: { kind: 'install', presetName: plan.preset.name, totalBytes: plan.totalBytes, at: Date.now() }, resume: !!kitMem.sentAt || started, expectedVersion: expectedVersion(), onStep });
          kitMem.sentAt = new Date().toISOString();
          setD({ kit: summary(kitMem) });
          await saveKit(kitMem);
          ui.status(`${kitMem.title} is on your Orba. It is not loaded yet.`);
        } catch (e) { throw new Error(said(e, 'The send did not work.')); }
      }, kitMem.title);
    }
    // Start a new kit forgets the old one on this PC too, so it does not come back after a restart of the app.
    function newKit() { kitMem = null; clearSavedKit(); setD({ kit: null, pads: {}, picking: null }); ui.status('A new kit: tap a pad.'); }

    // ---- actions ----------------------------------------------------------------------------------------
    const def = d => actions.define({ group: 'Drum kit', ...d });
    const bg = fn => args => fn(args).catch(e => { ui.status(e.message, 'warn'); });
    def({ id: 'drumkit.check', label: 'Check the drum sounds on the Orba', external: false, noKey: true, run: bg(checkFactory) });
    def({ id: 'drumkit.sendConnect', label: `Send ${CONNECT_KIT.title} to the Orba`, external: false, noKey: true, run: bg(sendConnect) });
    def({ id: 'drumkit.loadConnect', label: `Load ${CONNECT_KIT.title} as the Drum sound`, external: false, noKey: true, run: bg(async () => loadKitRun(await getConnect(), 'connect')) });
    def({ id: 'drumkit.playPad', label: 'Play a pad', noKey: true, burstMs: 80, run: ({ pad } = {}) => { const p = Number(pad) || D().last?.pad || 1; playPad(p); setD({ last: D().last ? { ...D().last, played: true } : null }); } });
    def({ id: 'drumkit.keep', label: 'Keep the kit as the Drum sound', external: false, noKey: true, run: () => keep() });
    def({ id: 'drumkit.putBack', label: 'Put the Drum sound before back', external: false, noKey: true, run: bg(putBack) });
    def({ id: 'drumkit.pad', label: 'Choose a pad for a sound', noKey: true, run: ({ pad } = {}) => choosePad(Number(pad)) });
    def({ id: 'drumkit.clearPad', label: 'Give a pad its Orba sound again', noKey: true, run: ({ pad } = {}) => clearPad(Number(pad)) });
    def({ id: 'drumkit.folder', label: 'Look in a folder', noKey: true, run: bg(({ key } = {}) => listFolder(key)) });
    def({ id: 'drumkit.page', label: 'Next or previous files', noKey: true, run: ({ dir } = {}) => pageFiles(Number(dir) || 1) });
    def({ id: 'drumkit.file', label: 'Pick a sound file', noKey: true, run: ({ token } = {}) => chooseFile(token) });
    def({ id: 'drumkit.use', label: 'Use this sound', noKey: true, run: bg(useSound) });
    def({ id: 'drumkit.backToPads', label: 'Back to the pads', noKey: true, run: () => { setD({ picking: null, chosen: null }); ui.status('Tap a pad.'); } });
    def({ id: 'drumkit.make', label: 'Make the kit', noKey: true, run: bg(makeKit) });
    def({ id: 'drumkit.sendKit', label: 'Send my kit to the Orba', external: false, noKey: true, run: bg(sendKit) });
    def({ id: 'drumkit.loadKit', label: 'Load my kit as the Drum sound', external: false, noKey: true, run: bg(async () => {
      if (!marks().d2PassedAt) throw new Error(`First ${CONNECT_KIT.title} must play on your Orba.`);
      if (!kitMem?.sentAt) throw new Error('Send the kit first.');
      await loadKitRun(kitMem, 'mine');
    }) });
    def({ id: 'drumkit.newKit', label: 'Start a new kit', noKey: true, run: () => newKit() });

    // ---- simulated Orba only: its factory drum sounds, and the screenshot recipes (--view=drumkit-<step>) ----
    if (mock) {
      try { if (!seedMockDrums(device?.t?.fs)) log('the simulated Orba has no files'); } catch (e) { log(`seed: ${e.message}`); }
      const recipe = /^drumkit-([a-z]+)$/.exec(String(flags.view || ''))?.[1] || null;
      if (recipe && flags.screenshot) {
        store.set({ ui: { ...store.get().ui, view: 'drumkit' } });
        runRecipe(recipe).catch(e => log(`recipe ${recipe}: ${e.message}`));
      }
    }
    async function ready() {
      for (let i = 0; i < 200; i++) {
        const s = store.get();
        if (s.device?.status === 'ready' && s.device?.mode === 'control' && transfer() && !transfer().busy) return;
        await new Promise(r => setTimeout(r, 25));
      }
      throw new Error('the simulated Orba did not get ready');
    }
    // A recipe runs the real steps against the simulated Orba; the questions are answered as the user would.
    async function runRecipe(r) {
      await ready();
      const kit = await getConnect();
      const ok = { kind: 'verify', presetName: kit.presetName };
      const at = () => Date.now();
      if (r === 'check') return;
      await transfer().checkKitFactory(kit, { consent: { ...ok, at: at() }, expectedVersion: expectedVersion() }); mark({ d1At: new Date().toISOString() });
      if (r === 'send') return;
      const plan = transfer().planKit(kit);
      await transfer().installKit(kit, { consent: { kind: 'install', presetName: plan.preset.name, totalBytes: plan.totalBytes, at: at() }, resume: true, expectedVersion: expectedVersion() });
      mark({ d2SentAt: new Date().toISOString() });
      await ready();
      if (r === 'question') { actions.run('drumkit.loadConnect', {}, { source: 'click' }); return; }
      await doLoad(kit, 'connect', drumNow());
      if (r === 'play') return;
      if (r === 'putback') { await ready(); await putBack(); return; }
      await ready();
      setD({ last: { ...D().last, played: true } });   // as after Play pad (Keep comes only then)
      keep();
      if (r === 'pads') { setD({ pads: { 0: { name: 'Kick', file: 'Kick.wav', seconds: 0.4, wav: null }, 3: { name: 'Clap', file: 'Clap.wav', seconds: 0.3, wav: null } } }); return; }
      choosePad(3);
      await listFolder('toadd');
      if (D().files[0]) chooseFile(D().files[0].token);
      if (r === 'pick') return;
      await useSound();
      await makeKit();
      if (r === 'kit') return;
      if (r === 'kitquestion') {
        await transfer().installKit(kitMem, { consent: { kind: 'install', presetName: kitMem.presetName, totalBytes: kitMem.totalBytes, at: at() }, expectedVersion: expectedVersion() });
        kitMem.sentAt = new Date().toISOString(); setD({ kit: summary(kitMem) });
        await ready();
        actions.run('drumkit.loadKit', {}, { source: 'click' });
      }
    }

    return {
      /** Stop all sound: the notes Play pad started (app.js panicNow). */
      stopNotes,
      /** A Play pad note may still sound on the Orba (a file transfer waits for it). */
      isSounding: () => sounding.size > 0,
      screen: () => screenOf(D()),
      blocker,
      /** The full kit of the maker (bytes), for the view's sizes; null when none. */
      kit: () => kitMem,
      isUserKitFile: (file, opts) => isUserKitFile(file, opts),
      DRUM_PRESETS,
    };
  },
};
