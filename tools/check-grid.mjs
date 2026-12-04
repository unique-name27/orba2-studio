#!/usr/bin/env node
// SPEC 8.4: compare the Sounds grid's named rectangles between two sets of grid shot logs.
//   node tools/check-grid.mjs <before dir> <after dir> [--moved=name,name] [--audits]
// Each dir holds the stdout logs of the grid shots (grid-<shot>-<W>x<H>.txt, from --view=sounds
// --screenshot=…/grid-<shot>.png). Shots are matched by name and window size; every rectangle of the
// "[grid-hook] rects" line must be the same in both, unless its name is in --moved. A shot of the before set
// that is missing after fails too. --audits: every after log must also say load-vs-spots: none, greyed: none,
// cut: none and pager: h=64 with line 1 on one line (from the "grid fixes" step on); from the P3 fixes on (W), line 2
// may take two lines and the log must say pageinfo fit: none (every text the page info can show fits its cell at that
// size); from the P3 fixes 2 on (L3), head fit: none too (the header's match count is never cut). Exit code 0 when
// everything passes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LINE = '[grid-hook]';
/** One log's text -> { shot, viewport, rects: { name: 'x,y,w,h' | '-' }, audits: { loadVsSpots, greyed, cut, pager, fit, head } }. */
export function parseGridLog(text) {
  const out = { shot: null, viewport: null, rects: null, audits: {} };
  for (const raw of String(text).split(/\r?\n/)) {
    const i = raw.indexOf(LINE);
    if (i < 0) continue;
    const l = raw.slice(i + LINE.length).trim();
    let m;
    if ((m = /^shot (\S+)/.exec(l))) out.shot = m[1];
    else if ((m = /^viewport (\d+x\d+)/.exec(l))) out.viewport = m[1];
    else if (l.startsWith('rects ')) out.rects = Object.fromEntries(l.slice(6).trim().split(/\s+/).map(p => p.split('=')).filter(p => p.length === 2));
    else if ((m = /^load-vs-spots: ([^|]*)/.exec(l))) out.audits.loadVsSpots = m[1].trim();
    else if ((m = /^greyed: (.*)$/.exec(l))) out.audits.greyed = m[1].trim();
    else if ((m = /^cut: (.*)$/.exec(l))) out.audits.cut = m[1].trim();
    else if ((m = /^pager: (.*)$/.exec(l))) out.audits.pager = m[1].trim();
    else if ((m = /^pageinfo fit: ([^|]*)/.exec(l))) out.audits.fit = m[1].trim();
    else if ((m = /^head fit: ([^|]*)/.exec(l))) out.audits.head = m[1].trim();
  }
  return out;
}
/** Every grid log of a dir, by "<shot>@<viewport>". */
export function readGridDir(dir) {
  const by = new Map();
  for (const f of fs.readdirSync(dir).filter(n => /^grid-.*\.txt$/i.test(n)).sort()) {
    const g = parseGridLog(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (!g.shot || !g.viewport || !g.rects) continue;
    by.set(`${g.shot}@${g.viewport}`, { ...g, file: f });
  }
  return by;
}
/**
 * The audit lines a log must have from the "grid fixes" step on (SPEC 8.4), with the P3 fixes' page info (W): the
 * pager 64 px tall, line 1 on one line, line 2 on one or two, and every text the cell can show fitting it; with the
 * P3 fixes 2 (L3) the header's match count read in full (head fit). -> the problems, [] when none.
 */
export function auditProblems(g) {
  const a = g.audits || {};
  const bad = [];
  if (a.loadVsSpots !== 'none') bad.push(`load-vs-spots: ${a.loadVsSpots ?? 'missing'}`);
  if (a.greyed !== 'none') bad.push(`greyed: ${a.greyed ?? 'missing'}`);
  if (a.cut !== 'none') bad.push(`cut: ${a.cut ?? 'missing'}`);
  const pm = /^h=(\d+), lines=(\d+),(\d+)$/.exec(a.pager || '');
  if (!pm || pm[1] !== '64' || pm[2] !== '1' || !['1', '2'].includes(pm[3])) bad.push(`pager: ${a.pager ?? 'missing'}`);
  if (a.fit !== 'none') bad.push(`pageinfo fit: ${a.fit ?? 'missing'}`);
  if (a.head !== 'none') bad.push(`head fit: ${a.head ?? 'missing'}`);
  return bad;
}
/** Compare two sets: -> { lines, failures, moved: [...] }. */
export function compareGrid(before, after, { moved = [], audits = false } = {}) {
  const allowed = new Set(moved);
  const lines = [];
  let failures = 0;
  const movedSeen = new Set();
  for (const [key, b] of before) {
    const a = after.get(key);
    if (!a) { lines.push(`FAIL ${key}: no log after (${b.file})`); failures++; continue; }
    const names = [...new Set([...Object.keys(b.rects), ...Object.keys(a.rects)])];
    // A rectangle that is new (none before, e.g. My sounds in the "My sounds button" step) is added, not moved.
    const none = v => v == null || v === '-';
    const added = names.filter(n => none(b.rects[n]) && !none(a.rects[n]));
    const changed = names.filter(n => b.rects[n] !== a.rects[n] && !added.includes(n));
    if (added.length) lines.push(`add  ${key}: ${added.map(n => `${n} ${a.rects[n]}`).join('; ')}`);
    const bad = changed.filter(n => !allowed.has(n));
    changed.filter(n => allowed.has(n)).forEach(n => movedSeen.add(n));
    const desc = n => `${n} ${b.rects[n] ?? '-'} -> ${a.rects[n] ?? '-'}`;
    if (bad.length) { failures++; lines.push(`FAIL ${key}: ${bad.map(desc).join('; ')}`); }
    const ok = changed.filter(n => allowed.has(n));
    if (!bad.length) lines.push(`ok   ${key}: ${ok.length ? `moved as listed: ${ok.map(desc).join('; ')}` : 'no rectangle changed'}`);
    if (audits) {
      const p = auditProblems(a);
      if (p.length) { failures++; lines.push(`FAIL ${key} audits: ${p.join(' | ')}`); }
    }
  }
  for (const key of after.keys()) if (!before.has(key)) lines.push(`note ${key}: no log before (not compared)`);
  return { lines, failures, moved: [...movedSeen] };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dirs = args.filter(a => !a.startsWith('--'));
  const moved = (args.find(a => a.startsWith('--moved='))?.slice(8) || '').split(',').map(s => s.trim()).filter(Boolean);
  const audits = args.includes('--audits');
  if (dirs.length !== 2) { console.error('usage: node tools/check-grid.mjs <before dir> <after dir> [--moved=name,…] [--audits]'); process.exit(2); }
  const before = readGridDir(dirs[0]), after = readGridDir(dirs[1]);
  if (!before.size) { console.error(`no grid logs in ${dirs[0]}`); process.exit(2); }
  const r = compareGrid(before, after, { moved, audits });
  console.log(r.lines.join('\n'));
  console.log(`${before.size} shot(s) compared, ${r.failures} failure(s)${moved.length ? `; allowed to move: ${moved.join(', ')}` : ''}${audits ? '; audits required' : ''}`);
  process.exit(r.failures ? 1 : 0);
}
