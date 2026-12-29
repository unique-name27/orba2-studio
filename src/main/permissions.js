// Which permissions the app's own pages get (docs/ARCHITECTURE.md safety rule 1). A pure function, so the rule
// can be tested without Electron: main.js passes it the permission, the request's details and every URL it knows
// for the page (the requesting URL, the origin, the page's current URL).
// - Web MIDI (midi, midiSysex): the app's own pages only.
// - media: AUDIO capture only (a microphone or a line in, for the Note history sound recorder; user OK 2026-12-08).
//   A request counts only when every type it asks for is 'audio' (never 'video', never an empty list); a check
//   counts only when its media type is 'audio' (not 'video', not 'unknown').
// - serial: only so the app can open the first Orba's control link (docs/ORBA1.md). The permission alone opens
//   nothing: the port chooser (pickOrba1Port) and the device check (deviceAllowed) accept one device only, the
//   Orba 1's USB serial interface (USB ids 0000:5740). The Orba 2's serial port and every other port stay refused.
// - Everything else is refused, and so is all of it for a --mock run: a simulated run never reaches the real Orba
//   or a real microphone, even through a bug.
'use strict';

const MIDI_PERMISSIONS = new Set(['midi', 'midiSysex']);
const ORBA1_USB = Object.freeze({ vendorId: 0x0000, productId: 0x5740 });   // src/core/orba1.js ORBA1_USB

/** True for the Orba 1's serial port (Electron's SerialPort: ids as numbers or as decimal strings). */
function isOrba1SerialPort(port) {
  if (!port || port.productId == null || port.productId === '') return false;
  return Number(port.productId) === ORBA1_USB.productId && Number(port.vendorId || 0) === ORBA1_USB.vendorId;
}
/** The chooser's answer (select-serial-port): the Orba 1's port id, or '' (nothing is opened). */
function pickOrba1Port(portList, { mock = false } = {}) {
  if (mock) return '';
  const port = (Array.isArray(portList) ? portList : []).find(isOrba1SerialPort);
  return port?.portId ? String(port.portId) : '';
}
/** setDevicePermissionHandler: the Orba 1's serial port for the app's own pages; no HID, no USB, nothing else. */
function deviceAllowed(details, { mock = false } = {}) {
  if (mock || details?.deviceType !== 'serial') return false;
  return onlyAppUrls([details.origin]) && isOrba1SerialPort(details.device);
}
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
  if (perm === 'serial') return true;   // which port: pickOrba1Port and deviceAllowed (the Orba 1 only)
  if (perm === 'media') return audioOnly(kind, details);
  return false;
}

module.exports = { isOrba1SerialPort, pickOrba1Port, deviceAllowed, ORBA1_USB, permissionAllowed, audioOnly, onlyAppUrls, isAppUrl, MIDI_PERMISSIONS };
