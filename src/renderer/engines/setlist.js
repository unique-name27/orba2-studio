// Set list engine: saved scenes (My scenes and Ready factory scenes) in show order, stepped through with one
// button. Next and Previous apply a scene through the scenes engine's own recall, so every step keeps its
// pre-recall snapshot and Undo recall works as for any other scene. Start again only moves the place in the
// list: it sends nothing to the Orba. The list and the place are saved in userData/scenes/setlist.json.
//
// The Scenes screen shows the set list as one step at a time (store.setlist.view): 'browse' (All scenes, the
// normal screen), 'play' (the big Next in set list button) or 'arrange' (move a scene or take it out).
// Safety: this file never talks to the device. A scene is applied only by ctx.engines.scenes.recall(id).

export const SETLIST_MAX = 100;
export const PLAY_ROWS = 6;          // rows the play step shows around the scene that is on now
export const ARRANGE_PAGE = 4;       // rows per page in the arrange step (64 px buttons)
export const SETLIST_VIEWS = Object.freeze(['browse', 'play', 'arrange']);
const AREA = 'scenes';
const FILE = 'setlist.json';
const ID_RE = /^[^\u0000-\u001f\\/]{1,160}$/;   // a My scene id (my-…) or a song file name
/** A My scene id ("my-<time>-<random>"); factory scene ids are song file names ("Name_<hex>.artisong"). */
export const isMineId = id => typeof id === 'string' && /^my-[\w-]+$/.test(id);
const EMPTY = 'The set list is empty. Open All scenes, pick a scene, then press Add to the set list.';
const BUSY = 'A scene is still being applied. Wait for it to finish.';
const listWords = a => (a.length <= 1 ? (a[0] || '') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);

/** The saved file (or anything else) as { ids, nowId }: unique ids in order, at most `max`; nowId one of them or null. */
export function cleanSetlist(raw, { max = SETLIST_MAX } = {}) {
  const src = Array.isArray(raw) ? raw : Array.isArray(raw?.ids) ? raw.ids : [];
  const ids = [];
  for (const x of src) {
    if (ids.length >= max) break;
    if (typeof x === 'string' && ID_RE.test(x) && !ids.includes(x)) ids.push(x);
  }
  const nowId = typeof raw?.nowId === 'string' && ids.includes(raw.nowId) ? raw.nowId : null;
  return { ids, nowId };
}

/** Where the set list is: n scenes, now (index on now, -1 = not started), next (index Next goes to), wraps (Next starts again). */
export function placeOf(ids, nowId) {
  const n = ids.length;
  if (!n) return { n: 0, now: -1, next: -1, wraps: false };
  const now = nowId ? ids.indexOf(nowId) : -1;
  return { n, now, next: now < 0 ? 0 : (now + 1) % n, wraps: now >= 0 && now === n - 1 };
}

/**
 * The scene Next (dir 1) or Previous (dir -1) applies: the first one from the place on, in that direction,
 * that usable(id) says can be applied. Next goes past the end back to 1 (wrapped); Previous stops at 1
 * (atStart). -> { i (-1 = none), skipped: [indexes passed over], wrapped, atStart }.
 */
export function pickTarget(ids, nowId, dir, usable = () => true) {
  const n = ids.length;
  const skipped = [];
  if (!n) return { i: -1, skipped, wrapped: false, atStart: false };
  const cur = nowId ? ids.indexOf(nowId) : -1;
  if (dir > 0) {
    let i = cur < 0 ? 0 : cur + 1, wrapped = false;
    for (let k = 0; k < n; k++, i++) {
      if (i >= n) { i = 0; wrapped = true; }
      if (usable(ids[i])) return { i, skipped, wrapped, atStart: false };
      skipped.push(i);
    }
    return { i: -1, skipped, wrapped, atStart: false };
  }
  if (cur <= 0) return { i: -1, skipped, wrapped: false, atStart: true };
  for (let i = cur - 1; i >= 0; i--) {
    if (usable(ids[i])) return { i, skipped, wrapped: false, atStart: false };
    skipped.push(i);
  }
  return { i: -1, skipped, wrapped: false, atStart: true };
}

/** ids with `id` moved one place up (dir -1) or down (dir 1); null when it cannot move. */
export function moveId(ids, id, dir) {
  const i = ids.indexOf(id), j = i + (dir < 0 ? -1 : 1);
  if (i < 0 || j < 0 || j >= ids.length) return null;
  const out = [...ids];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** The play step's rows: at most `rows` scenes, starting one before the scene on now (all of them when they fit). */
export function playWindow(n, now, rows = PLAY_ROWS) {
  if (n <= rows) return { from: 0, to: n };
  const from = Math.max(0, Math.min(n - rows, (now < 0 ? 0 : now) - 1));
  return { from, to: from + rows };
}

const fileTitle = f => String(f || '').replace(/_[0-9a-f]{32}\.\w+$/i, '').replace(/\.artisong$/i, '');

export default {
  id: 'setlist',
  async install(ctx) {
    const { store, actions, host, ui } = ctx;
    const scenes = () => ctx.engines?.scenes || null;

    let raw = null;
    try { const t = await host?.data?.read(AREA, FILE); raw = t ? JSON.parse(t) : null; } catch { raw = null; }
    let { ids, nowId } = cleanSetlist(raw);

    // ---- store slice + saving ------------------------------------------------------------
    const S = () => store.get().setlist || {};
    const setS = patch => store.set({ setlist: { ...S(), ...patch } });
    store.set({ setlist: { ids, nowId, view: 'browse', pick: null, page: 0 } });
    let chain = Promise.resolve();
    const save = () => {
      const body = JSON.stringify({ version: 1, ids, nowId }, null, 2);
      chain = chain.then(() => host?.data?.write(AREA, FILE, body)).catch(e => ui.status(`Could not save the set list: ${e?.message || e}`, 'error'));
      return chain;
    };
    const commit = (patch = {}) => { setS({ ids, nowId, ...patch }); return save(); };

    // My scenes that were deleted leave the set list (factory scenes stay: the library may not be read yet).
    const prune = () => {
      const eng = scenes();
      if (!eng?.mine) return false;
      const mine = new Set(eng.mine().map(s => s.id));
      const keep = ids.filter(id => !isMineId(id) || mine.has(id));
      if (keep.length === ids.length) return false;
      const gone = ids.indexOf(nowId) >= 0 && !keep.includes(nowId);
      if (gone) {   // the scene on now was deleted: the one before it is "now", so Next applies the one after it
        const at = ids.indexOf(nowId);
        nowId = ids.slice(0, at).reverse().find(id => keep.includes(id)) || null;
      }
      ids = keep;
      if (!ids.includes(S().pick)) setS({ pick: ids[0] ?? null });
      return true;
    };
    if (prune()) commit();
    let lastMine = store.get().scenes?.mine;
    store.subscribe(s => {
      if (s.scenes?.mine === lastMine) return;
      lastMine = s.scenes?.mine;
      if (prune()) commit();
    }, ['scenes']);

    // ---- one row of the list -------------------------------------------------------------
    /** { id, i, pos, name, kind, usable, why } for a set list id. */
    function entry(id, i = ids.indexOf(id)) {
      const sc = scenes()?.get?.(id) || null;
      const mine = isMineId(id);
      const loaded = !!store.get().library?.loaded;
      let why = '';
      if (!sc) why = mine ? 'This saved scene was deleted.' : loaded ? 'Not in the song library on this PC.' : 'Reading the song library…';
      else if (sc.kind === 'factory' && !sc.ready) why = 'Needs sounds that are not on your Orba.';
      return {
        id, i, pos: i + 1, name: String(sc?.name || (mine ? 'Saved scene' : fileTitle(id))).slice(0, 60),
        kind: mine ? 'mine' : 'factory', usable: !why, why,
      };
    }
    const nameOf = id => `“${entry(id).name}”`;

    // ---- stepping ------------------------------------------------------------------------
    async function go(dir) {
      const eng = scenes();
      if (!eng?.recall) throw new Error('The scenes feature did not start. See Diagnostics.');
      if (eng.isBusy?.()) { ui.status(BUSY, 'warn'); return false; }
      if (!ids.length) throw new Error(EMPTY);
      const t = pickTarget(ids, nowId, dir, id => entry(id).usable);
      const n = ids.length;
      if (t.i < 0) {
        if (dir < 0 && !t.skipped.length) {
          ui.status(nowId ? `This is 1 of ${n}, the first scene in the set list. Next in set list goes on from here.` : `The set list has not started yet. Next in set list applies 1 of ${n}.`, 'warn');
          return false;
        }
        throw new Error(dir < 0 ? 'None of the scenes before this one can be applied now. Open the set list to see why.' : 'None of the scenes in the set list can be applied now. Open the set list to see why.');
      }
      const id = ids[t.i];
      ui.status(`Set list ${t.i + 1} of ${n}: applying ${nameOf(id)}…`);
      const before = store.get().status;
      const ok = await eng.recall(id);
      if (!ok) return false;   // recall said why: still busy, or it stopped at a step (Undo recall puts back what you had)
      if (ids.includes(id)) { nowId = id; commit(); }
      const said = store.get().status !== before ? (store.get().status?.text || '') : `${nameOf(id)} applied.`;
      const skip = t.skipped.length ? ` Skipped ${listWords(t.skipped.map(i => `${i + 1}`))}: not ready.` : '';
      const wrap = t.wrapped && dir > 0 ? ' The set list started again from 1.' : '';
      ui.status(`Set list ${t.i + 1} of ${n}: ${said}${skip}${wrap}`);
      return true;
    }

    function restart() {
      if (!ids.length) throw new Error(EMPTY);
      nowId = null;
      commit();
      ui.status(`Back to the start of the set list. Next in set list applies 1 of ${ids.length}: ${nameOf(ids[0])}. Nothing was sent to your Orba.`);
      return true;
    }

    // ---- changing the list ---------------------------------------------------------------
    function add(id) {
      const sc = id ? scenes()?.get?.(id) : null;
      if (!sc) throw new Error('Pick a scene first.');
      if (sc.kind === 'factory' && !sc.ready) throw new Error(`“${sc.name}” needs sounds that are not on your Orba, so it cannot go in the set list.`);
      if (ids.includes(sc.id)) { ui.status(`“${sc.name}” is already in the set list, as ${ids.indexOf(sc.id) + 1} of ${ids.length}.`); return true; }
      if (ids.length >= SETLIST_MAX) throw new Error(`The set list is full (${SETLIST_MAX} scenes). Take one out first.`);
      ids = [...ids, sc.id];
      commit({ pick: S().pick ?? sc.id });
      ui.status(`Added “${sc.name}” to the set list, as ${ids.length} of ${ids.length}.`);
      return true;
    }
    function remove(id) {
      const i = ids.indexOf(id);
      if (i < 0) throw new Error('That scene is not in the set list.');
      const name = nameOf(id);
      ids = ids.filter(x => x !== id);
      if (nowId === id) nowId = i > 0 ? ids[i - 1] : null;   // Next then applies the scene that came after it
      const pick = ids[i] ?? ids[i - 1] ?? null;
      commit({ pick, page: pick ? Math.floor(ids.indexOf(pick) / ARRANGE_PAGE) : 0 });
      ui.status(`Took ${name} out of the set list. ${ids.length ? `${ids.length} left.` : 'The set list is empty now.'} Your Orba was not changed.`);
      return true;
    }
    function move(id, dir) {
      const next = moveId(ids, id, dir);
      if (!next) throw new Error(dir < 0 ? 'It is already the first scene in the set list.' : 'It is already the last scene in the set list.');
      ids = next;
      const i = ids.indexOf(id);
      commit({ pick: id, page: Math.floor(i / ARRANGE_PAGE) });
      ui.status(`${nameOf(id)} is now ${i + 1} of ${ids.length}.`);
      return true;
    }
    function pick(id) {
      const i = ids.indexOf(id);
      if (i < 0) throw new Error('That scene is not in the set list.');
      setS({ pick: id, page: Math.floor(i / ARRANGE_PAGE) });
      ui.status(`Picked ${i + 1} of ${ids.length}: ${nameOf(id)}. Move it up or down, or take it out.`);
      return true;
    }
    const pages = () => Math.max(1, Math.ceil(ids.length / ARRANGE_PAGE));
    const page = () => Math.min(S().page || 0, pages() - 1);
    function turn(dir) {
      const p = Math.max(0, Math.min(pages() - 1, page() + dir));
      setS({ page: p });
      ui.status(`Set list: page ${p + 1} of ${pages()}.`);
    }
    function show(view) {
      const v = SETLIST_VIEWS.includes(view) ? view : 'browse';
      const patch = { view: v };
      if (v === 'arrange' && !ids.includes(S().pick)) {
        const p = ids.includes(nowId) ? nowId : (ids[0] ?? null);
        patch.pick = p;
        patch.page = p ? Math.floor(ids.indexOf(p) / ARRANGE_PAGE) : 0;
      }
      setS(patch);
      if (store.get().ui?.view !== 'scenes') ctx.showView?.('scenes');
    }
    const selectedId = () => store.get().scenes?.selected || null;
    const pickedId = () => (ids.includes(S().pick) ? S().pick : null);

    // ---- actions -------------------------------------------------------------------------
    const control = s => s.device?.status === 'ready' && s.device.mode === 'control';
    const idle = s => !s.scenes?.busy;
    const has = s => (s.setlist?.ids?.length || 0) > 0;
    const whyNot = s => {
      if (!has(s)) return EMPTY;
      if (s.device?.status !== 'ready') return 'Connect your Orba 2 to apply scenes.';
      if (s.device.mode !== 'control') return `Orba Control disabled: ${s.device.modeReason || 'control is paused'}.`;
      if (!idle(s)) return BUSY;
      return null;
    };
    const def = d => actions.define({ group: 'Set list', ...d });
    def({ id: 'scenes.setlistNext', label: 'Next in set list (applies it)', keys: ['KeyS'], enabled: s => control(s) && idle(s) && has(s), whyNot, run: () => go(1) });
    def({ id: 'scenes.setlistPrev', label: 'Previous in set list (applies it)', keys: ['Shift+KeyS'], enabled: s => control(s) && idle(s) && has(s), whyNot, run: () => go(-1) });
    def({ id: 'scenes.setlistRestart', label: 'Set list: back to the start (sends nothing)', enabled: s => has(s) && idle(s), whyNot: s => (has(s) ? BUSY : EMPTY), run: () => restart() });
    def({ id: 'scenes.setlistShow', label: 'Show the set list', burstMs: 150, run: () => show('play') });
    def({ id: 'scenes.setlistArrange', label: 'Change the set list', burstMs: 150, run: () => show('arrange') });
    def({ id: 'scenes.setlistBrowse', label: 'Show all scenes', burstMs: 150, run: () => show('browse') });
    def({ id: 'scenes.setlistAdd', label: 'Add the scene to the set list', noKey: true, run: ({ id } = {}) => add(id ?? selectedId()) });
    def({ id: 'scenes.setlistRemove', label: 'Take the scene out of the set list', noKey: true, run: ({ id } = {}) => remove(id ?? pickedId() ?? selectedId()) });
    def({ id: 'scenes.setlistUp', label: 'Set list: move the picked scene up', noKey: true, burstMs: 150, run: ({ id } = {}) => move(id ?? pickedId(), -1) });
    def({ id: 'scenes.setlistDown', label: 'Set list: move the picked scene down', noKey: true, burstMs: 150, run: ({ id } = {}) => move(id ?? pickedId(), 1) });
    def({ id: 'scenes.setlistPick', label: 'Set list: pick a scene', noKey: true, burstMs: 100, run: ({ id } = {}) => pick(id) });
    def({ id: 'scenes.setlistPage.next', label: 'Set list: next page', burstMs: 150, enabled: () => page() < pages() - 1, run: () => turn(1) });
    def({ id: 'scenes.setlistPage.prev', label: 'Set list: previous page', burstMs: 150, enabled: () => page() > 0, run: () => turn(-1) });

    const api = {
      ids: () => [...ids], nowId: () => nowId, entry, place: () => placeOf(ids, nowId),
      /** What Next in set list applies: pickTarget from the place on, passing over scenes that are not ready. */
      nextTarget: () => pickTarget(ids, nowId, 1, id => entry(id).usable),
      pages, page, ARRANGE_PAGE, PLAY_ROWS,
      /** What the Looper Remote shows (bridge snapshot): n = 0 hides its Next in set list button. */
      remoteInfo() {
        const p = placeOf(ids, nowId);
        if (!p.n) return { n: 0 };
        const t = pickTarget(ids, nowId, 1, id => entry(id).usable);
        const ni = t.i >= 0 ? t.i : p.next;
        return { n: p.n, now: p.now + 1, nowName: p.now >= 0 ? entry(ids[p.now], p.now).name : null,
          next: ni + 1, nextName: entry(ids[ni], ni).name, wraps: t.i >= 0 ? t.wrapped : p.wraps, ready: t.i >= 0 };
      },
      go, restart, add, remove, move, pick, show,
    };

    // ---- test hook for --screenshot runs only (simulated Orba): a set list of five scenes --
    const shot = ctx.flags?.mock ? String(ctx.flags.screenshot || '') : '';
    if (/scenes-(setlist|arrange|browse)|remote-setlist/.test(shot)) shotSeed(ctx, api, shot);
    return api;
  },
};

/** Simulated runs only: two saved scenes and three ready factory scenes, then Next once (1 of 5 on now). */
function shotSeed(ctx, api, shot) {
  const { store, actions } = ctx;
  let started = false;
  const click = (id, args = {}) => actions.run(id, args, { source: 'click' });
  const tryStart = async () => {
    const s = store.get();
    if (started || s.device?.status !== 'ready' || s.device.mode !== 'control' || !s.library?.loaded) return;
    started = true;
    try {
      const zoom = /zoom(\d{3})/.exec(shot);   // e.g. scenes-setlist-zoom250: the narrowest content area
      if (zoom) await click('settings.uiScale.set', { percent: Number(zoom[1]) });
      await ctx.engines.scenes.saveCurrent('Warm up');
      await ctx.engines.scenes.saveCurrent('Slow one');
      for (const sc of ctx.engines.scenes.mine()) api.add(sc.id);
      for (const sc of ctx.engines.scenes.factory().filter(x => x.ready).slice(0, 3)) api.add(sc.id);
      if (!/browse/.test(shot)) await click('scenes.setlistNext');
      if (/browse/.test(shot)) click('scene.select', { id: ctx.engines.scenes.factory().find(x => x.ready && !api.ids().includes(x.id))?.id });
      api.show(/arrange/.test(shot) ? 'arrange' : /browse/.test(shot) ? 'browse' : 'play');
      if (/arrange/.test(shot)) api.pick(api.ids()[1]);
      console.log('[shot-hook] set list', JSON.stringify(api.remoteInfo()));
    } catch (e) { console.log('[shot-hook] set list failed', e?.message || e); }
  };
  store.subscribe(() => { tryStart(); }, ['device', 'library']);
  tryStart();
}
