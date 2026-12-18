import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES, LEVELS_VIEW } from './web-dom.ts';

/** Ajustes › Niveles: the four levels per assistant, and the type table saving through the API. */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { defaults } = await import('../web/src/models.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { LevelsSection } = await import('../web/src/screens/SettingsLevels.tsx');
const box = document.createElement('div');
document.body.append(box);

test('the four levels, a choice per assistant, and the type table saves the new level', async () => {
  appState.value = stateOf({ lang: 'es', ready: ['claude-code', 'opencode'] });
  defaults.value = { ...defaults.value, levels: LEVELS_VIEW };
  await act(async () => { render(h(LevelsSection, {}), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const seen = text(box);
  for (const name of ['Rápido', 'Normal', 'Avanzado', 'Superior']) assert.ok(seen.includes(name), name);
  assert.ok(box.querySelector('[role="radio"][aria-checked="true"]'));

  // OpenCode's tab shows its own variants.
  const opencode = [...box.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => text(b).includes('OpenCode'))!;
  await act(async () => { opencode.click(); });
  assert.equal(opencode.getAttribute('aria-checked'), 'true');

  // The routine's type changes to Avanzado: one save, with the whole table.
  server.routes['POST /api/levels'] = LEVELS_VIEW;
  const routine = [...box.querySelectorAll<HTMLLabelElement>('.level-type-row')].find((r) => text(r).includes(t.value('levels.type.routine')))!.querySelector('select')!;
  routine.value = 'advanced';
  await act(async () => { routine.dispatchEvent(new Event('change', { bubbles: true })); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const calls = server.to('POST /api/levels');
  assert.equal(calls.length, 1);
  assert.deepEqual((calls[0]!.body as { types: Record<string, string> }).types.routine, 'advanced');

  // The person's own name for a level: it saves alone and the identifier does not change.
  server.routes['POST /api/levels'] = LEVELS_VIEW;
  const name = box.querySelector<HTMLInputElement>('#level-name-advanced')!;
  name.value = 'Máximo';
  await act(async () => { name.focus(); name.value = 'Máximo'; name.dispatchEvent(new Event('input', { bubbles: true })); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  await act(async () => { box.querySelector<HTMLInputElement>('#level-name-advanced')!.blur(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const named = server.to('POST /api/levels').at(-1)!.body as { level: string; label: { name: string } };
  assert.equal(named.level, 'advanced');
  assert.equal(named.label.name, 'Máximo');

  // A suggestion is only a suggestion: it saves when clicked, and a reserve is added from the same level.
  server.routes['POST /api/levels'] = LEVELS_VIEW;
  const claudeTab = [...box.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => text(b).includes('Claude Code'))!;
  await act(async () => { claudeTab.click(); });
  const suggestion = [...box.querySelectorAll<HTMLButtonElement>('.level-suggestions .ds-btn--link')].find((b) => text(b).includes('Opus'))!;
  await act(async () => { suggestion.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const picked = server.to('POST /api/levels').at(-1)!.body as { level: string; variant: { model: string } };
  assert.equal(picked.level, 'advanced');
  assert.equal(picked.variant.model, 'claude/opus-4-1');
  const fill = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === t.value('levels.fillReserves'));
  assert.ok(fill, 'the button to fill reserves');
  await act(async () => { fill!.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const filled = server.to('POST /api/levels').at(-1)!.body as { variant: { reservations: { model: string }[] } };
  assert.ok(filled.variant.reservations.some((r) => r.model === 'openai/gpt-sol'), 'another provider, same level');
});

test('a level that sets its own permission mode shows it: its «Reservas y permisos» starts open', async () => {
  appState.value = stateOf({ lang: 'es', ready: ['claude-code'] });
  const levels = LEVELS_VIEW.levels.map((l) => (l.id === 'normal' ? { ...l, variants: { ...l.variants, 'claude-code': { ...l.variants['claude-code']!, permissionMode: 'plan' as const } } } : l));
  defaults.value = { ...defaults.value, levels: { ...LEVELS_VIEW, levels } };
  render(null, box);
  await act(async () => { render(h(LevelsSection, {}), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const folds = [...box.querySelectorAll<HTMLButtonElement>('.level-advanced .ds-sheet-fold')].map((b) => b.getAttribute('aria-expanded'));
  assert.deepEqual(folds, ['false', 'true', 'false', 'false'], 'only Normal, which sets «Solo planifica», is open');
  const mode = box.querySelectorAll('.level-advanced')[1]!.querySelector<HTMLSelectElement>(`select[aria-label="${t.value('levels.permissions')}"]`)!;
  assert.equal(mode.value, 'plan');
  assert.equal(mode.closest('[hidden]'), null, 'the mode is in sight');
  render(null, box);
});
