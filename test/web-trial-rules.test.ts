import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, text, button, buttons, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { BuilderTrialView } from '../src/shared/api.ts';

/**
 * On the screen: a trial that ended offers the orders it let through once, one by one, with
 * «Guardar como regla» and, when the rule allows it, «Con otros argumentos». Nothing is saved
 * without the click, the saved one is not offered, and the toast's «Deshacer» removes the rule.
 */

const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'POST /api/sessions/s1/automation/trials/t1/rules': (c: { body: unknown }) => ({ ruleId: `r-${(c.body as { ruleId: string }).ruleId}` }),
  'POST /api/permissions/*': () => ({}),
});

const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { TrialCard } = await import('../web/src/builder/TrialCard.tsx');
const { t, appState } = await import('../web/src/store.ts');
const { technicalOn } = await import('../web/src/modules.ts');
const { rulePlain } = await import('../web/src/screens/SettingsModels.tsx');
const { toast } = await import('../web/src/toast.ts');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

const rounds = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await settle(); }); };
const trial = (over: Partial<BuilderTrialView> = {}): BuilderTrialView => ({
  id: 't1', sessionId: 's1', kind: 'ai', startedAt: 1_000, endedAt: 2_000, cwd: '/w/proyecto', status: 'ok',
  rules: [
    { id: 'a', rule: 'Bash(npm test)', at: 1_100 },
    { id: 'b', rule: 'Bash(ls -la)', at: 1_200, saved: 'exact' },
    { id: 'c', rule: 'WebFetch(domain:example.com)', at: 1_300 },
  ],
  ...over,
});

async function show(value = trial()): Promise<void> {
  await act(async () => { render(h(TrialCard, { trial: value, onCancel: async () => ({}) }), box); });
  await rounds();
}

afterEach(async () => {
  await act(async () => { render(null, box); });
  appState.value = null;
  server.calls.length = 0;
  toast.value = null;
});

test('a trial that ended offers its once-allowed orders, and saves one only when asked', async () => {
  await show();
  const all = text(box);
  assert.ok(all.includes(tr('builder.trial.rulesTitle')), all);
  assert.ok(all.includes(tr('builder.trial.rulesLead')));
  assert.ok(all.includes('Bash(npm test)'));
  // The one already saved is said, not offered again.
  const saved = [...box.querySelectorAll('li')].find((li) => text(li).includes('Bash(ls -la)'))!;
  assert.ok(text(saved).includes(tr('builder.trial.ruleAlready')));
  assert.equal(buttons(saved).length, 0);
  // «Con otros argumentos» only where a variant exists: `npm test` yes, a domain no.
  const npm = [...box.querySelectorAll('li')].find((li) => text(li).includes('Bash(npm test)'))!;
  assert.ok(buttons(npm).some((b) => text(b) === tr('builder.trial.saveRuleArgs')));
  const domain = [...box.querySelectorAll('li')].find((li) => text(li).includes('WebFetch(domain:example.com)'))!;
  assert.equal(buttons(domain).some((b) => text(b) === tr('builder.trial.saveRuleArgs')), false);

  await act(async () => { button(npm, tr('builder.trial.saveRule')).click(); });
  await rounds();
  const call = server.to('POST /api/sessions/s1/automation/trials/t1/rules').at(-1)!;
  assert.deepEqual(call.body, { ruleId: 'a', kind: 'exact' });
  assert.equal(toast.value?.text, tr('builder.trial.ruleSaved'));
  // Its «Deshacer» removes the rule it just made.
  await act(async () => { await toast.value!.undo!(); });
  await rounds();
  assert.equal(server.to('POST /api/permissions/r-a/remove').length, 1);

  // The variant, for the same order, is its own rule.
  await act(async () => { button(npm, tr('builder.trial.saveRuleArgs')).click(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/sessions/s1/automation/trials/t1/rules').at(-1)!.body, { ruleId: 'a', kind: 'args' });
});

test('a trial that let nothing through once says nothing about rules', async () => {
  await show(trial({ rules: undefined }));
  assert.equal(text(box).includes(tr('builder.trial.rulesTitle')), false);
  await show(trial({ rules: [{ id: 'a', rule: 'Bash(npm test)', at: 1, saved: 'exact' }] }));
  assert.equal(text(box).includes(tr('builder.trial.rulesTitle')), false, 'all saved: nothing left to offer');
});

test('each «Guardar como regla» names its order, and without the development tools the rule is said in plain words', async () => {
  // With the development tools: the rule as its syntax says it, and each button's accessible name names it.
  await show();
  const npm = [...box.querySelectorAll('li')].find((li) => text(li).includes('Bash(npm test)'))!;
  assert.equal(button(npm, tr('builder.trial.saveRule')).getAttribute('aria-label'), tr('builder.trial.saveRuleLabel', { rule: 'Bash(npm test)' }));
  assert.equal(button(npm, tr('builder.trial.saveRuleArgs')).getAttribute('aria-label'), tr('builder.trial.saveRuleArgsLabel', { rule: 'Bash(npm test)' }));
  // The office profile: no tool syntax on screen, the rule in words as in Settings › Permissions.
  appState.value = stateOf({ lang: 'es', modules: { profile: 'office', start: 'office', on: ['routines', 'recipes', 'library'], ask: false } });
  assert.equal(technicalOn(), false);
  await show();
  const plain = rulePlain('Bash(npm test)');
  assert.ok(text(box).includes(plain), text(box));
  assert.equal(text(box).includes('Bash(npm test)'), false, 'no tool syntax in the office profile');
  const rowPlain = [...box.querySelectorAll('li')].find((li) => text(li).includes(plain))!;
  assert.equal(button(rowPlain, tr('builder.trial.saveRule')).getAttribute('aria-label'), tr('builder.trial.saveRuleLabel', { rule: plain }));
});
