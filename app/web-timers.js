// Worker timers for the web version (web-host.js workerTimers): a browser does not slow a worker's timers in a hidden
// tab, so a song or the arpeggiator keeps time while the page is behind another window. The callbacks run on the page.
const live = new Map();
onmessage = ({ data: m }) => {
  if (!m || typeof m.id !== 'number') return;
  if (m.op === 'set') {
    const fire = () => { postMessage(m.id); if (!m.every) live.delete(m.id); };
    live.set(m.id, { h: m.every ? setInterval(fire, m.ms) : setTimeout(fire, m.ms), every: !!m.every });
  } else if (m.op === 'clear') {
    const t = live.get(m.id);
    if (t) { (t.every ? clearInterval : clearTimeout)(t.h); live.delete(m.id); }
  }
};
