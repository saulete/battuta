import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { stateOf, text } from './web-dom.ts';

/** A recipe's or skill's trial whose model declined to answer: failed, in its own words, never a bare «falló». */
mock.timers.enable({ apis: ['setInterval'] });
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { TrialCard } = await import('../web/src/builder/TrialCard.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

test('a refused trial says the model declined to answer; a plain failure still says «falló»', async () => {
  const base = { id: 'tr1', kind: 'ai' as const, startedAt: 1, endedAt: 2, cwd: '/w/demo', durationMs: 1 };
  for (const compact of [false, true]) {
    await act(async () => { render(h(TrialCard, { trial: { ...base, status: 'failed', error: 'refused' }, onCancel: () => {}, compact }), box); });
    assert.ok(text(box).includes(tr('builder.trial.refused')), text(box));
    assert.ok(!text(box).includes(tr('builder.trial.failed')));
    await act(async () => { render(h(TrialCard, { trial: { ...base, status: 'failed' }, onCancel: () => {}, compact }), box); });
    assert.ok(text(box).includes(tr('builder.trial.failed')));
  }
  assert.equal(tr('builder.trial.refused'), 'el modelo no quiso responder');
  await act(async () => { render(null, box); });
});
