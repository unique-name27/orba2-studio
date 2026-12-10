// Keyboard layer: single keys, remappable, auto-repeat ignored.
// Defaults avoid F6–F12, Home, End and PageDown, which the user's automation tools use.
import { runEscape, hasModal } from './escape.js';

export const RESERVED = new Set(['F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'Home', 'End', 'PageDown']);

export const DEFAULT_KEYS = {
  'view.now': 'F1', 'view.sounds': 'F2', 'view.mix': 'F3', 'view.looper': 'F4', 'view.capture': 'F5',
  'part.drum': 'Digit1', 'part.bass': 'Digit2', 'part.chord': 'Digit3', 'part.lead': 'Digit4',
  'looper.recordToggle': 'Space', 'transport.playPause': 'KeyP', 'looper.timedRecord': 'KeyR',
  'tempo.tap': 'KeyT', 'tempo.up': ['Equal', 'NumpadAdd'], 'tempo.down': ['Minus', 'NumpadSubtract'],
  'key.up': 'KeyK', 'key.down': 'Shift+KeyK', 'scale.next': 'KeyL', 'scale.prev': 'Shift+KeyL',
  'sound.prev': 'Comma', 'sound.next': 'Period', 'quantize.cycle': 'KeyQ', 'metronome.cycle': 'KeyM',
  'capture.saveLast2': 'KeyN', 'undo': 'KeyU', 'panic': 'KeyX',
  // My sounds (the Sounds screen in mode 'mine', SPEC 3.1).
  'sounds.mine': 'KeyA',
  // --- feature screens (merged 2026-12-08) --- the screens without an F key or an Alt+number of their own
  'view.songs': 'KeyG',     // --- songs ---
  'view.practice': 'KeyE',  // --- practice --- (E for exercise; P, R and T are taken)
  'view.drumkit': 'KeyD',   // --- drumkit ---
  // --- end feature screens ---
};

export function chordOf(e) {
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  return [...mods, e.code].join('+');
}

export function prettyKey(chord) {
  if (Array.isArray(chord)) chord = chord[0];
  if (!chord) return '';
  return chord.split('+').map(p => p.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad/, 'Num ')
    .replace('Equal', '+').replace('Minus', '−').replace('Comma', ',').replace('Period', '.').replace('Space', 'Space')
    .replace('BracketLeft', '[').replace('BracketRight', ']')).join('+');   // --- history --- the beat-cut keys
}

export function createInput({ actions, getKeymap, isTyping = () => false, onCapture = null }) {
  let capture = null;   // when remapping: fn(chord)
  const handler = (e) => {
    if (e.repeat) { e.preventDefault(); return; }
    const chord = chordOf(e);
    if (capture) {
      if (['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight'].includes(e.code)) return;
      e.preventDefault();
      const fn = capture; capture = null;
      fn(chord);
      return;
    }
    // Esc cancels one thing: the newest handler on the escape stack (ui.pushEscape). Only when
    // nothing is on the stack does the legacy 'orba:escape' event go out.
    if (e.code === 'Escape') {
      if (!runEscape()) document.dispatchEvent(new CustomEvent('orba:escape'));
      return;
    }
    // A confirm dialog is open: keys belong to its buttons (Tab, Enter, Space work natively), so no
    // shortcut can change the Orba or the active part under it. Panic still works (safety rule 8).
    if (hasModal()) {
      if ([].concat(getKeymap().panic ?? []).includes(chord)) { e.preventDefault(); actions.run('panic', {}, { source: 'key' }); }
      return;
    }
    if (isTyping(e)) return;
    // --- pads --- With Num Lock off the Num digit keys are Home, End, Page Down and the arrows: keys the user's
    // automation tools take (input.js RESERVED). Then a Num digit key never runs an action here.
    if (/^Numpad[0-9]$/.test(e.code) && !/^[0-9]$/.test(e.key || '')) return;
    // Alt+1..9 jump to the first nine screens, Alt+0 to the tenth (merged 2026-12-08)
    if (e.altKey && /^Digit[0-9]$/.test(e.code)) {
      e.preventDefault();
      document.dispatchEvent(new CustomEvent('orba:view-index', { detail: (Number(e.code.slice(5)) + 9) % 10 }));
      return;
    }
    const map = getKeymap();
    const id = Object.keys(map).find(k => [].concat(map[k]).includes(chord));
    if (!id) return;
    e.preventDefault();   // also stops Space/Enter from clicking the focused button twice
    actions.run(id, {}, { source: 'key' });
  };
  window.addEventListener('keydown', handler, true);
  return {
    /** Next key press is returned instead of running an action (used for remapping). */
    captureNext(fn) { capture = fn; },
    dispose() { window.removeEventListener('keydown', handler, true); },
  };
}
