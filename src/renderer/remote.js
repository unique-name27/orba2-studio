// Looper Remote: giant buttons that send action ids to the main window (via the main process)
// and a status band painted from the main window's pushes. No device access here.
const remote = window.orbaRemote;

const BUTTONS = [
  { id: 'looper.recordToggle', icon: '●', label: 'Record', sub: 'or overdub', cls: 'rec' },
  { id: 'transport.play', icon: '▶', label: 'Play' },
  { id: 'transport.pause', icon: '❚❚', label: 'Pause' },
  { id: 'looper.timedRecord', icon: '⏱', label: 'Timed record', sub: 'count-in, stops by itself' },
  { id: 'tempo.tap', icon: '♩', label: 'Tap tempo', sub: 'tap 3 or more times' },
  { id: 'panic', icon: '■', label: 'Stop all sound', sub: 'notes off', cls: 'panic' },
  // --- scenes --- a full-width row at the bottom, shown only while the set list has scenes (scenes.css); Record stays top left
  { id: 'scenes.setlistNext', icon: '▶▶', label: 'Next in set list', sub: ' ', cls: 'setlist' },
  // --- end scenes ---
];

const $ = id => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  for (const c of kids) if (c != null) n.append(c);
  return n;
};

const flash = b => { b.classList.add('sent'); clearTimeout(b._t); b._t = setTimeout(() => b.classList.remove('sent'), 180); };
const send = (id, b) => { flash(b); remote?.run(id); };

const btns = {};
for (const d of BUTTONS) {
  const b = el('button', { class: `btn rbtn ${d.cls || ''}`, type: 'button', 'aria-label': d.sub ? `${d.label} ${d.sub}` : d.label, 'data-action': d.id },
    el('span', { class: 'ic', 'aria-hidden': 'true' }, d.icon),
    el('span', {}, d.label, d.sub ? el('small', {}, d.sub) : null));
  b.addEventListener('click', () => send(d.id, b));
  btns[d.id] = b;
  $('pad').append(b);
}
$('hide').addEventListener('click', e => send('remote.close', e.currentTarget));
btns['scenes.setlistNext'].hidden = true;   // --- scenes --- until a status says the set list has scenes

function paint(s) {
  if (!s || typeof s !== 'object') return;
  document.documentElement.dataset.contrast = s.contrast || 'normal';
  document.documentElement.dataset.motion = s.motion || 'normal';
  const ok = s.connected;
  $('dot').className = `dot ${ok ? (s.mode === 'control' ? 'ok' : 'warn') : s.deviceStatus === 'error' ? 'bad' : ''}`;
  $('conn').textContent = ok
    ? `${s.simulated ? 'Simulated Orba' : 'Orba 2 connected'}${s.mode === 'control' ? '' : ' · read-only'}`
    : s.deviceStatus === 'connecting' ? 'Connecting to the Orba…' : s.deviceStatus === 'error' ? 'Connection problem' : 'Orba not connected';
  const bits = [`Part ${ok && s.partName ? s.partName : '—'}`, `Looper ${ok && s.transportName ? s.transportName : '—'}`];
  if (ok && s.loopPresent) bits.push('loop saved');
  if (ok && s.tempo) bits.push(`${s.tempo} BPM`);
  $('loop').textContent = bits.join(' · ');
  const msg = $('msg');
  msg.textContent = s.statusText || '';
  msg.title = s.statusText || '';
  msg.className = `msg ${s.statusLevel === 'warn' ? 'warn' : s.statusLevel === 'error' ? 'bad' : ''}`;
  for (const [id, b] of Object.entries(btns)) b.setAttribute('aria-disabled', String(!(s.enabled && s.enabled[id])));
  btns['looper.recordToggle'].classList.toggle('on', !!(ok && s.recording));
  btns['transport.play'].classList.toggle('on', !!(ok && s.playing));
  btns['transport.pause'].classList.toggle('on', !!(ok && s.transport === 0));
  // --- scenes --- Next in set list: "2 of 5: Verse" under its name; hidden (and the grid as before) with no set list
  const sl = s.setlist || {}, sb = btns['scenes.setlistNext'];
  const has = Number(sl.n) > 0;
  sb.hidden = !has;
  $('pad').classList.toggle('has-set', has);
  if (has) {
    const sub = sl.ready === false ? `${sl.n} in the list, none ready now`
      : `${sl.next} of ${sl.n}: ${String(sl.nextName || '').slice(0, 60)}${sl.wraps ? ' (starts again)' : ''}`;
    const small = sb.querySelector('small');
    if (small && small.textContent !== sub) small.textContent = sub;
    sb.setAttribute('aria-label', `Next in set list: ${sub}`);
  }
  // --- end scenes ---
}

if (remote) {
  remote.onStatus(paint);
  remote.hello();
} else {
  $('conn').textContent = 'Open the Remote from Orba 2 Studio.';
}
