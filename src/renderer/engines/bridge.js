// Engine "bridge": runs commands that come from outside the main window — the Looper Remote,
// "--do <actionId>" (CLI / desktop shortcuts), the named pipe and opt-in global hotkeys — through
// the same action registry as keys and clicks, and pushes status to the Remote.
// Safety: the registry refuses danger / external:false actions for every source except key and
// click, so erasing loops can never be triggered from here. This file never talks to the device.
import { PART_KEYS, PART_NAMES, TRANSPORT_STATE_NAMES, isRecordingState } from '../../core/registers.js';

const EXTERNAL = new Set(['remote', 'pipe', 'cli', 'hotkey']);
const SOURCE_NAMES = { remote: 'the Looper Remote', pipe: 'the command pipe', cli: 'a shortcut', hotkey: 'a global hotkey' };
const REMOTE_BUTTONS = ['looper.recordToggle', 'transport.play', 'transport.pause', 'looper.timedRecord', 'tempo.tap', 'panic', 'remote.close',
  'scenes.setlistNext'];   // --- scenes --- (the Remote shows it only while the set list has scenes)
const BOOT_WAIT_MS = 15000;    // start-up commands wait at most this long for the Orba
const PUSH_MIN_MS = 100;       // status pushes to the Remote: at most 10 per second
const CORNER_NAMES = { topLeft: 'top-left', topRight: 'top-right', bottomLeft: 'bottom-left', bottomRight: 'bottom-right' };

let offs = [];   // unsubscribe functions (the engine lives as long as the window)

// 'C:\Users\me\Documents\Orba 2 Studio\Library Vault\x' -> 'Documents › Orba 2 Studio › Library Vault › x' (fits the status line).
const nicePath = p => { const s = String(p || ''); const i = s.search(/[\\/]Orba 2 Studio[\\/]/); return i >= 0 ? `Documents › ${s.slice(i + 1).split(/[\\/]+/).join(' › ')}` : s; };
const fmtBytes = n => n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} bytes`;

export default {
  id: 'bridge',
  async install(ctx) {
    const { host, actions, store, ui, flags } = ctx;
    if (!host?.onAction) return { available: false };

    const setAuto = patch => store.set({ automation: { ...(store.get().automation || {}), ...patch } });
    setAuto({ remoteOpen: false, vault: { running: false, phase: null, done: 0, total: 0, last: null }, hotkeys: null, pipe: null, shortcuts: null });
    const def = d => actions.define({ group: 'Automation', ...d });
    const labelOf = id => actions.get(id)?.label || id;

    // ---- Looper Remote ------------------------------------------------------------------------
    def({ id: 'remote.open', label: 'Open the Looper Remote', group: 'Looper Remote', run: async () => {
      await host.remote.open(); setAuto({ remoteOpen: true });
      ui.status('Looper Remote is open. It stays on top and never takes the keyboard focus.');
    } });
    def({ id: 'remote.close', label: 'Close the Looper Remote', group: 'Looper Remote', run: async () => {
      await host.remote.close(); setAuto({ remoteOpen: false });
      ui.status('Looper Remote closed.');
    } });
    def({ id: 'remote.toggle', label: 'Looper Remote on / off', group: 'Looper Remote', run: async () => {
      await actions.get((await host.remote.isOpen()) ? 'remote.close' : 'remote.open').run({}, ctx);
    } });
    for (const [corner, name] of Object.entries(CORNER_NAMES)) {
      def({ id: `remote.place${corner[0].toUpperCase()}${corner.slice(1)}`, label: `Move the Looper Remote to the ${name} corner`, group: 'Looper Remote', run: async () => {
        await host.remote.place(corner); setAuto({ remoteOpen: true });
        ui.status(`Looper Remote moved to the ${name} corner of the screen.`);
      } });
    }
    offs.push(host.remote.onState(s => { setAuto({ remoteOpen: !!s?.open }); schedulePush(); }));

    // ---- desktop shortcuts -----------------------------------------------------------------------
    def({ id: 'shortcuts.create', label: 'Make desktop shortcuts', run: async () => {
      const r = await host.shortcuts.create();
      setAuto({ shortcuts: r });
      if (!r.made.length) throw new Error('Could not make the shortcuts. Windows refused to write them.');
      ui.status(`Made ${r.made.length} shortcuts in ${nicePath(r.dir)}${r.failed.length ? ` (${r.failed.length} failed)` : ''}. Pin them to Start or copy them to the desktop. Each one passes its command to the running app.`, r.failed.length ? 'warn' : 'info');
    } });

    // ---- Library Vault ---------------------------------------------------------------------------
    let lastVaultStatus = 0;
    offs.push(host.vault.onProgress(p => {
      setAuto({ vault: { ...store.get().automation.vault, running: true, phase: p.phase, done: p.done, total: p.total } });
      const now = performance.now();
      if (now - lastVaultStatus < 500 && p.done !== p.total) return;   // keep the status line (and screen readers) calm
      lastVaultStatus = now;
      ui.status(p.phase === 'verify' ? `Library Vault: checking copy ${p.done} of ${p.total}…`
        : p.phase === 'retry' ? `Library Vault: ${p.total} file(s) are online-only in OneDrive; giving OneDrive a moment, then trying again (${p.done} of ${p.total})…`
        : `Library Vault: copying file ${p.done} of ${p.total}…`);
    }));
    def({ id: 'vault.create', label: 'Back up the sound library (Library Vault)', run: async () => {
      if (store.get().automation?.vault?.running) throw new Error('A Library Vault copy is already running.');
      setAuto({ vault: { running: true, phase: 'scan', done: 0, total: 0, last: store.get().automation?.vault?.last || null } });
      ui.status('Library Vault: looking for the Artiphon library…');
      let r;
      try { r = await host.vault.create(); } finally { setAuto({ vault: { ...store.get().automation.vault, running: false, phase: null } }); }
      setAuto({ vault: { ...store.get().automation.vault, last: r } });
      if (!r.dir) throw new Error(`Library Vault: ${r.errors?.[0] || 'nothing was copied.'}`);
      if (r.verified) { ui.status(`Library Vault saved and checked: ${r.files} files (${fmtBytes(r.bytes)}) in ${nicePath(r.dir)}`); return; }
      const otherProblems = (r.errorCount || 0) - (r.notCopied || 0);   // copy mismatches, unreadable folders
      const head = otherProblems > 0
        ? `Library Vault saved ${r.files} of ${r.total} files in ${nicePath(r.dir)}, but ${r.errorCount} problem(s) were found: ${r.errors?.[0] || 'see README.txt there'}.`
        : `Library Vault saved and checked ${r.files} of ${r.total} files in ${nicePath(r.dir)}.`;
      const online = r.onlineOnly
        ? ` ${r.onlineOnly} file(s) are online-only in OneDrive and were not copied: in File Explorer, right-click the Artiphon folder, choose “Always keep on this device”, then back up again.`
        : (r.notCopied ? ` ${r.notCopied} file(s) could not be read and were not copied (listed in manifest.json).` : '');
      ui.status(head + online, 'warn');
    } });
    def({ id: 'vault.open', label: 'Open the Library Vault folder', run: async () => {
      const r = await host.vault.open();
      if (r.error) throw new Error(`Could not open ${nicePath(r.dir)}: ${r.error}`);
      ui.status(`Opened ${nicePath(r.dir)}`);
    } });

    // ---- global hotkeys (opt-in) ----------------------------------------------------------------
    const describeKeys = info => Object.entries(info.map).map(([k, id]) => `${k} ${labelOf(id)}`).join(', ');
    const reportHotkeys = info => {
      setAuto({ hotkeys: info });
      if (!info.enabled) { ui.status('Global hotkeys are off.'); return; }
      if (!info.active) { ui.status('Global hotkeys are saved as on. Test runs do not register them.', 'warn'); return; }
      if (info.failed.length) { ui.status(`Global hotkeys on, but ${info.failed.join(', ')} ${info.failed.length === 1 ? 'is' : 'are'} taken by another program. Working: ${info.registered.join(', ') || 'none'}.`, 'warn'); return; }
      ui.status(`Global hotkeys on (they work while other programs are in front): ${describeKeys(info)}.`);
    };
    // Turning hotkeys ON is a persistent, system-wide keyboard grab: only from the app window.
    // Turning them off stays available from outside.
    def({ id: 'hotkeys.enable', label: 'Turn global hotkeys on', external: false, run: async () => reportHotkeys(await host.hotkeys.set({ enabled: true })) });
    def({ id: 'hotkeys.disable', label: 'Turn global hotkeys off', run: async () => reportHotkeys(await host.hotkeys.set({ enabled: false })) });
    host.hotkeys.get().then(info => setAuto({ hotkeys: info })).catch(() => {});
    host.automationInfo().then(info => setAuto({ pipe: info.pipe, pipeName: info.pipeName, shortcutsDir: info.shortcutsDir })).catch(() => {});

    // ---- status pushes to the Remote (and the pipe's "status") --------------------------------
    const snapshot = () => {
      const s = store.get(), d = s.device || {}, ds = d.state || {};
      const pk = PART_KEYS[ds.activePart];
      const ts = ds.transportState;
      return {
        connected: d.status === 'ready', deviceStatus: d.status, mode: d.mode, simulated: !!flags.mock,
        part: pk || null, partName: pk ? PART_NAMES[pk] : null,
        // Shared names (core/registers.js): 0 stopped, 2 recording on this unit; others "State N".
        // 'playing' stays false until the playing value has been seen on hardware.
        transport: ts ?? null, transportName: ts == null ? null : (TRANSPORT_STATE_NAMES[ts] ?? `State ${ts}`),
        recording: ts != null && isRecordingState(ts), playing: false, loopPresent: !!ds.loopPresent,
        tempo: ds.tempo ? Math.round(ds.tempo / 100) : null,
        statusText: s.status?.text || '', statusLevel: s.status?.level || 'info',
        enabled: Object.fromEntries(REMOTE_BUTTONS.map(id => [id, actions.isEnabled(id)])),
        contrast: s.settings?.contrast || 'normal', motion: s.settings?.motion || 'normal',
        setlist: ctx.engines?.setlist?.remoteInfo?.() || { n: 0 },   // --- scenes ---
        at: Date.now(),
      };
    };
    let pushTimer = null, lastPush = 0;
    const push = () => { pushTimer = null; lastPush = performance.now(); try { host.bridgeStatus(snapshot()); } catch (e) { console.error('bridge status', e); } };
    function schedulePush() {
      if (pushTimer) return;
      pushTimer = setTimeout(push, Math.max(0, PUSH_MIN_MS - (performance.now() - lastPush)));
    }
    offs.push(store.subscribe(schedulePush, ['device', 'status', 'settings']));
    offs.push(store.subscribe(schedulePush, ['setlist', 'scenes', 'library']));   // --- scenes ---

    // ---- running external commands -------------------------------------------------------------
    const bootUntil = performance.now() + BOOT_WAIT_MS;
    // Settled = connected and past the start-up safety baseline (control on, or read-only for a
    // stated reason). Until that first happens, start-up commands wait for it. The baseline is
    // still pending during the first wait and while device.js retries a changing double read
    // ("… Trying again in N s …"); its final give-up reason counts as settled.
    const baselinePending = d => d.mode === 'observe' &&
      (d.modeReason === 'Waiting for the safety baseline' || /Trying again in \d+ s\b/.test(d.modeReason || ''));
    const settled = () => {
      const d = store.get().device || {};
      return d.status === 'ready' && !baselinePending(d);
    };
    let everReady = settled();
    offs.push(store.subscribe(() => { if (settled()) everReady = true; }, ['device']));
    // At start-up ("--do" launched the app) wait for the Orba, at most 15 s. Later, never wait:
    // a click on the Remote while the Orba is unplugged must not fire minutes afterwards.
    const waitForDevice = id => new Promise(resolve => {
      if (everReady || performance.now() >= bootUntil || actions.isEnabled(id) || settled()) { resolve(); return; }
      let off = null;
      const done = () => { clearTimeout(t); off?.(); resolve(); };
      const t = setTimeout(done, Math.max(0, bootUntil - performance.now()));
      off = store.subscribe(() => { if (actions.isEnabled(id) || settled()) done(); }, ['device']);
    });

    async function runExternal(msg) {
      const id = String(msg?.id || '');
      const source = EXTERNAL.has(msg?.source) ? msg.source : 'pipe';
      const rid = msg?.rid;
      const reply = (ok, text) => { if (rid != null) host.bridgeResult(rid, ok, text); };
      const d = actions.get(id);
      if (!d) {
        ui.status(`Unknown command "${id}" from ${SOURCE_NAMES[source]}.`, 'warn');
        reply(false, `unknown action "${id}" (send "list" for the ones you can use)`);
        return;
      }
      if (!d.danger && d.external !== false) await waitForDevice(id);   // refused below anyway
      const before = store.get().status;
      const ok = await actions.run(id, {}, { source });   // the registry refuses danger actions here
      const after = store.get().status;
      if (ok) {
        if (after === before) ui.status(`${d.label} (from ${SOURCE_NAMES[source]}).`);
        reply(true, '');
      } else {
        reply(false, after !== before && after?.text ? after.text : `"${d.label}" was ignored (it was triggered again too quickly)`);
      }
    }

    function answerQuery(q) {
      if (!q || q.rid == null) return;
      if (q.what === 'list') {
        // Only what an outside command can really run: no danger, no app-window-only, and no
        // argument-only actions (the pipe and CLI cannot pass arguments).
        const ids = actions.list().filter(a => !a.danger && a.external !== false && !a.noKey).map(a => a.id).sort();
        host.bridgeResult(q.rid, true, JSON.stringify(ids));
      } else if (q.what === 'status') {
        host.bridgeResult(q.rid, true, JSON.stringify(snapshot()));
      } else host.bridgeResult(q.rid, false, `unknown query ${q.what}`);
    }

    offs.push(host.onAction(msg => { runExternal(msg).catch(e => host.bridgeResult(msg?.rid, false, e?.message || String(e))); }));
    offs.push(host.onBridgeQuery(answerQuery));
    // Commands that arrived before this window was ready (e.g. the --do that started the app).
    // Deferred one tick so app.js finishes defining views and paints before they run.
    setTimeout(async () => {
      try {
        const queued = await host.bridgeReady();
        for (const m of queued || []) runExternal(m).catch(() => {});
      } catch (e) { console.error('bridge ready', e); }
      push();
    }, 0);

    return {
      available: true,
      /** Latest status object (same as what the Remote shows). */
      status: snapshot,
      /** Pipe path, shortcuts folder, hotkey settings, Remote state. */
      info: () => host.automationInfo(),
      hotkeys: { get: () => host.hotkeys.get(), set: patch => host.hotkeys.set(patch).then(info => { setAuto({ hotkeys: info }); return info; }) },
      vaults: () => host.vault.list(),
      remoteButtons: [...REMOTE_BUTTONS],
    };
  },
};

