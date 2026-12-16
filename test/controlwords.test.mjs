// Plain words for Control (feedback 2026-12-16): a press refused only because Control is off says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActions } from '../src/renderer/actions.js';
import { controlRefusal, controlOffReason } from '../src/renderer/controlwords.js';
import { REPLIES_FAILED } from '../src/core/device.js';

const setup = device => {
  const said = [];
  const state = { device };
  const actions = createActions({ onStatus: (t, l) => said.push([t, l]), burstMs: () => 0, controlWhy: (d, s) => controlRefusal(d.label, s.device) });
  actions.setContext({ store: { get: () => state } });
  const control = s => s.device.status === 'ready' && s.device.mode === 'control';
  actions.define({ id: 'part.chord', label: 'Chord part', enabled: control, run: () => {} });
  actions.define({ id: 'other', label: 'Other', enabled: s => control(s) && false, run: () => {} });
  return { actions, said };
};

test('a part press with Control off says why in plain words, not "not available right now"', async () => {
  const { actions, said } = setup({ status: 'ready', mode: 'observe', modeReason: REPLIES_FAILED });
  assert.equal(await actions.run('part.chord'), false);
  assert.equal(said.at(-1)[0], `Chord part can’t change your Orba right now: Orba Control is disabled, so the app can only watch it. ${REPLIES_FAILED}`);
  // An action that would stay off with Control on keeps the plain line.
  await actions.run('other');
  assert.equal(said.at(-1)[0], 'Other is not available right now.');
});

test('not connected, and the baseline wait, in plain words', async () => {
  const a = setup({ status: 'searching', mode: 'observe', modeReason: 'Waiting for the safety baseline' });
  await a.actions.run('part.chord');
  assert.equal(a.said.at(-1)[0], 'Chord part: connect your Orba first.');
  assert.match(controlOffReason({ status: 'ready', mode: 'observe', modeReason: 'Waiting for the safety baseline' }), /Reading your Orba’s settings first/);
  assert.equal(controlOffReason({ status: 'ready', mode: 'control' }), '');
});
