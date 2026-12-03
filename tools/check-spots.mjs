#!/usr/bin/env node
// Add sound screenshots: the same button must be in the same place on every screen.
//
//   node tools/check-spots.mjs <folder with the shot logs> [more folders or log files]
//
// Reads the "[shot-hook] spots …" line of every shot log (*.log, *.txt) in the folders, groups the
// shots by window size (the viewport and --u from the "#main scroll" line), and compares each of the
// 10 spot rectangles across the shots of one size. Exits 1 when a spot's rectangle differs between two
// shots of the same size, when a log has a "spot drift" line other than "none", or when a log has no
// spots line at all; else 0. It only reads.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SPOT_NAMES = Object.freeze(['stop', 'ans0', 'ans1', 'alt', 'main', 'back', 'sounds', 'help', 'report', 'where']);
const SPOT_RE = new RegExp(`(?:^|\\s)(${SPOT_NAMES.join('|')})=(-?\\d+(?:\\.\\d+)?),(-?\\d+(?:\\.\\d+)?),(-?\\d+(?:\\.\\d+)?),(-?\\d+(?:\\.\\d+)?)\\|`, 'g');

/** One shot log's text -> { size, spots: { name: 'x,y,w,h' }, drift: 'none' | text | null, screen }. */
export function readShotLog(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const spotsLine = lines.filter(l => l.includes('[shot-hook] spots ')).at(-1) || null;
  const spots = {};
  if (spotsLine) {
    for (const m of spotsLine.matchAll(SPOT_RE)) spots[m[1]] = `${m[2]},${m[3]},${m[4]},${m[5]}`;
  }
  const sizeLine = lines.filter(l => l.includes('[shot-hook] #main scroll:')).at(-1) || '';
  const vp = /viewport (\d+x\d+)/.exec(sizeLine)?.[1] || null;
  const u = /--u (\d+(?:\.\d+)?)px/.exec(sizeLine)?.[1] || null;
  const driftLine = lines.filter(l => l.includes('[shot-hook] spot drift:')).at(-1) || null;
  const screenLine = lines.filter(l => /\[shot-hook\] screen=/.test(l)).at(-1) || '';
  return {
    size: vp ? `${vp}${u ? ` (--u ${u}px)` : ''}` : null,
    spots: spotsLine ? spots : null,
    drift: driftLine ? driftLine.slice(driftLine.indexOf('spot drift:') + 'spot drift:'.length).trim() : null,
    screen: screenLine.replace(/^.*\[shot-hook\] /, '').trim(),
  };
}

/**
 * logs: [{ name, text }] -> { ok, groups: { size: [shot names] }, problems: [text] }.
 * A spot that is hidden keeps its rectangle (visibility:hidden), so every shot has all 10.
 */
export function checkSpots(logs) {
  const problems = [];
  const groups = {};
  const first = {};   // size -> spot -> { rect, shot }
  for (const { name, text } of logs) {
    const r = readShotLog(text);
    if (!r.spots) { problems.push(`${name}: no spots line (the hook did not report)`); continue; }
    const size = r.size || 'unknown size';
    (groups[size] ||= []).push(name);
    const missing = SPOT_NAMES.filter(n => !r.spots[n]);
    if (missing.length) problems.push(`${name}: spots missing from the line: ${missing.join(', ')}`);
    if (r.drift && r.drift !== 'none') problems.push(`${name}: spot drift ${r.drift}`);
    const seen = first[size] ||= {};
    for (const n of SPOT_NAMES) {
      const rect = r.spots[n];
      if (!rect) continue;
      if (!seen[n]) seen[n] = { rect, shot: name };
      else if (seen[n].rect !== rect) problems.push(`${size}: ${n} is ${seen[n].rect} in ${seen[n].shot} but ${rect} in ${name}`);
    }
  }
  if (!logs.length) problems.push('no shot logs found');
  return { ok: problems.length === 0, groups, problems };
}

function logsIn(paths) {
  const out = [];
  for (const p of paths) {
    let st;
    try { st = statSync(p); } catch { console.error(`not found: ${p}`); continue; }
    const files = st.isDirectory() ? readdirSync(p).filter(f => /\.(log|txt)$/i.test(f)).map(f => join(p, f)) : [p];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      if (text.includes('[shot-hook]')) out.push({ name: basename(f), text });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (!args.length) { console.error('usage: node tools/check-spots.mjs <folder with the shot logs> [more folders or files]'); process.exit(2); }
  const logs = logsIn(args);
  const res = checkSpots(logs);
  for (const [size, shots] of Object.entries(res.groups)) console.log(`${size}: ${shots.length} shots: ${shots.join(', ')}`);
  for (const { name, text } of logs) console.log(`  ${name}: ${readShotLog(text).screen || '(no screen line)'}`);
  if (res.ok) console.log(`check-spots: ok. Every spot has one rectangle per size (${logs.length} logs).`);
  else { for (const p of res.problems) console.log(`check-spots: ${p}`); console.log(`check-spots: FAILED (${res.problems.length} problems in ${logs.length} logs).`); }
  process.exit(res.ok ? 0 : 1);
}
