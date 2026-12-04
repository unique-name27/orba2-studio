// The Sounds page's two modes (SPEC 3.1, E4): 'all' shows the grid of every sound (views/sounds.js), 'mine'
// shows My sounds, the one-step frame (views/mysounds.js). The mode lives in the store (store.ui.soundsMode,
// memory only), so a remount of the Sounds view, or leaving it and coming back, keeps it. Pure: no DOM, so
// the tests run it in node.

export const SOUNDS_MODES = Object.freeze(['all', 'mine']);
/** The mode in a store state ('all' unless it says 'mine'). */
export const soundsModeOf = s => (s?.ui?.soundsMode === 'mine' ? 'mine' : 'all');
/** The one child the Sounds view mounts for a mode: the frame ('mine') or the grid ('all'). */
export const childFor = mode => (mode === 'mine' ? 'frame' : 'grid');
/** The view ids that mean My sounds: --view=mysounds, and the old Add sound screen's id. */
const MINE_VIEWS = new Set(['mysounds', 'addsound']);
/**
 * The store's ui at app start: { view, soundsMode }. The mode is 'all', except when --view=mysounds or
 * --view=addsound was given, or the saved lastView is 'addsound' (the screen before My sounds moved to the
 * Sounds page), or migrateUi (SPEC 7 item 1) turned that lastView into 'sounds' with startMode 'mine': then the
 * view is 'sounds' in mode 'mine'. viewFlag wins over lastView and startMode, as before.
 */
export function startUi(viewFlag, lastView, startMode = null) {
  const v = viewFlag || lastView || 'now';
  if (MINE_VIEWS.has(v) || (!viewFlag && v === 'sounds' && startMode === 'mine')) return { view: 'sounds', soundsMode: 'mine' };
  return { view: v, soundsMode: 'all' };
}
/** ctx.showSounds(mode): the ui after it (the view id stays the caller's to set through showView). */
export const withSoundsMode = (ui, mode) => ({ ...(ui || {}), soundsMode: mode === 'mine' ? 'mine' : 'all' });

/**
 * The Sounds view's one child: exactly one of the grid and the frame is mounted at a time, as a direct child
 * of the view's element, and the one not in use is not in the DOM at all (E4: the frame's page rules then
 * never touch the grid). children: { grid: { mount(), unmount() }, frame: { mount(), unmount() } }; empty():
 * takes every node out of the view's element. sync(mode) mounts the child of that mode when another one (or
 * none) is up; stop() unmounts it. -> { sync, stop, get child }.
 */
export function soundsSwitch({ children, empty = () => {} }) {
  let child = null;
  const down = () => {
    if (!child) return;
    const was = child;
    child = null;
    try { children[was].unmount(); } catch (e) { console.error(e); }
  };
  return {
    sync(mode) {
      const want = childFor(mode);
      if (want === child) return false;
      down();
      empty();
      child = want;
      children[want].mount();
      return true;
    },
    stop() { down(); },
    get child() { return child; },
  };
}
