// Which permissions the app's own pages get (docs/ARCHITECTURE.md safety rule 1). A pure function, so the rule
// can be tested without Electron: main.js passes it the permission, the request's details and every URL it knows
// for the page (the requesting URL, the origin, the page's current URL).
// - Web MIDI (midi, midiSysex): the app's own pages only.
// - media: AUDIO capture only (a microphone or a line in, for the Note history sound recorder; user OK 2026-12-08).
//   A request counts only when every type it asks for is 'audio' (never 'video', never an empty list); a check
//   counts only when its media type is 'audio' (not 'video', not 'unknown').
// - Everything else is refused, and so is all of it for a --mock run: a simulated run never reaches the real Orba
//   or a real microphone, even through a bug.
'use strict';

const MIDI_PERMISSIONS = new Set(['midi', 'midiSysex']);
const isAppUrl = u => typeof u === 'string' && u.startsWith('file://');

/** True when the page is the app's own: at least one URL is known and every known URL is a file:// URL. */
function onlyAppUrls(urls) {
  const known = (Array.isArray(urls) ? urls : []).filter(u => typeof u === 'string' && u && u !== 'null');
  return known.length > 0 && known.every(isAppUrl);
}

/** A media request or check that is for audio capture only. kind: 'request' (details.mediaTypes) or 'check' (details.mediaType). */
function audioOnly(kind, details) {
  if (kind === 'request') {
    const types = details?.mediaTypes;
    return Array.isArray(types) && types.length > 0 && types.every(t => t === 'audio');
  }
  if (kind === 'check') return details?.mediaType === 'audio';
  return false;
}

/**
 * @param perm    the Electron permission name
 * @param opts.mock    a --mock run (gets nothing)
 * @param opts.kind    'request' (setPermissionRequestHandler) or 'check' (setPermissionCheckHandler)
 * @param opts.details the handler's details object
 * @param opts.urls    every URL known for the page
 */
function permissionAllowed(perm, { mock = false, kind = 'request', details = null, urls = [] } = {}) {
  if (mock) return false;
  if (!onlyAppUrls(urls)) return false;
  if (MIDI_PERMISSIONS.has(perm)) return true;
  if (perm === 'media') return audioOnly(kind, details);
  return false;
}

module.exports = { permissionAllowed, audioOnly, onlyAppUrls, isAppUrl, MIDI_PERMISSIONS };
