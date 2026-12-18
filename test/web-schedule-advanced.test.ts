import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * The schedule's «Avanzado» (a cron expression) is a developer's tool: it is offered only with the
 * development tools on (`technicalOn()`, the modules, never the profile's name). Without them the
 * plain modes cover everything; a routine already saved with a cron no plain mode can say still
 * reads «Horario «…»», keeps its mode and is handed back untouched, so it goes on running.
 */
fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/routines/preview': { valid: true, next: [] } });
const { appState } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SchedulePicker } = await import('../web/src/components/SchedulePicker.tsx');
const box = document.createElement('div');
document.body.append(box);

const WITH_TOOLS = ['routines', 'terminal', 'vcs', 'worktrees'];
const WITHOUT = ['routines'];
const modules = (on: string[]) => stateOf({ lang: 'es', modules: { profile: on.length > 1 ? 'development' : 'office', start: 'development', on, ask: false } as never });
const modes = () => [...box.querySelectorAll('.sp-modes [role="radio"]')].map(text);
const compactModes = () => [...box.querySelectorAll<HTMLOptionElement>('.sp-mode-select option')].map((o) => o.value).filter(Boolean);
const draw = async (value: string, compact = false) => {
  let got: string | null | undefined;
  await act(async () => { render(h(SchedulePicker, { value, compact, onChange: (c: string | null) => { got = c; } }), box); });
  await settle();
  return () => got;
};

test('with the development tools on, «Avanzado» is one of the modes, in the form and in the narrow column', async () => {
  appState.value = modules(WITH_TOOLS);
  await draw('0 9 * * *');
  assert.ok(modes().includes('Avanzado'), modes().join(' | '));
  await draw('', true);
  assert.ok(compactModes().includes('advanced'));
  await act(async () => { render(null, box); });
});

test('with them off (the same with any profile), only the schedules in words', async () => {
  appState.value = modules(WITHOUT);
  await draw('0 9 * * *');
  assert.deepEqual(modes(), ['Cada día', 'De lunes a viernes', 'Algunos días', 'Cada mes', 'Cada X horas']);
  // A new routine starts with no schedule (the session's «Automatizar» draft): a fresh picker, not «Avanzado».
  await act(async () => { render(null, box); });
  await draw('');
  assert.equal(modes().includes('Avanzado'), false, modes().join(' | '));
  await act(async () => { render(null, box); });
  await draw('', true);
  assert.equal(compactModes().includes('advanced'), false);
  await act(async () => { render(null, box); });
});

test('a routine saved with a cron no plain mode can say: «Horario «…»», its mode kept, and handed back as it is', async () => {
  appState.value = modules(WITHOUT);
  const odd = '*/7 9-17 * * 1-5';
  const got = await draw(odd);
  assert.equal(text(box.querySelector('.sp-say')), `Horario «${odd}»`);
  const chosen = box.querySelector('.sp-modes [role="radio"][aria-checked="true"]');
  assert.equal(text(chosen), 'Avanzado', 'its own mode, so it is seen as it is');
  assert.equal(got(), odd, 'untouched, the same cron goes back: it keeps running');
  await act(async () => { render(null, box); });
});
