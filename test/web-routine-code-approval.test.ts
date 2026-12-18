import './web-dom.ts';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { RoutineView, RunView } from '../src/shared/api.ts';

/**
 * A script routine whose code changed since the person approved it (spec 6, «Rutinas»): its failed
 * run in Te toca says why, shows what runs and its program, with the limit of what is watched, and
 * «Permitir» sends back the print it read. Changed again meanwhile, it says so and reads it again.
 */
const server = fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState, t } = await import('../web/src/store.ts');
const { routinesView, errorText } = await import('../web/src/routines.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ScriptRunDetail } = await import('../web/src/inbox/ScriptRunDetail.tsx');
const { toast } = await import('../web/src/toast.ts');

const box = document.createElement('div');
document.body.append(box);
const routine: RoutineView = {
  id: 'r1', name: 'Informe', projectPath: '/w/espacio', kind: 'script', command: ['python3', 'scripts/informe.py'], schedule: '0 9 * * 1-5', missed: 'once',
  notify: 'problems', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [],
};
const failed = (error: string): RunView => ({ id: 'run1', routineId: 'r1', at: Date.now(), status: 'failed', recovered: false, seen: false, error });
let print = 'p1';
server.routes['GET /api/routines/r1/code'] = () => ({ print, files: ['scripts/informe.py'], code: { file: 'scripts/informe.py', text: 'import ayuda\nprint(1)' }, changed: ['scripts/ayuda.py'] });
const draw = async (lang: 'es' | 'en', error: string) => {
  appState.value = stateOf({ lang });
  routinesView.value = { routines: [routine], scheduled: [], proposals: [], attention: [] };
  await act(async () => { render(h(ScriptRunDetail, { run: failed(error) }), box); });
  await act(() => settle(4));
  return text(box);
};
const approvals = () => server.calls.filter((c) => c.method === 'POST' && c.path === '/api/routines/r1/code').map((c) => c.body);
afterEach(async () => { await act(async () => { render(null, box); }); });

it('a changed code: why, what runs with the limit, its program, and «Permitir» with the print it read', async () => {
  const shown = await draw('es', 'code-changed');
  assert.ok(shown.includes(t.value('routines.errCodeChanged')), shown);
  assert.ok(shown.includes(t.value('routines.code.lead')));
  assert.match(shown, /esta orden, tal cual: python3 scripts\/informe\.py/);
  assert.match(shown, /no se vigila/, 'the limit');
  assert.match(shown, /import ayuda/);
  assert.ok(shown.includes('Ha cambiado: scripts/ayuda.py'), 'the file that changed is named');
  server.routes['POST /api/routines/r1/code'] = () => undefined;
  const allow = [...box.querySelectorAll('button')].find((b) => text(b) === t.value('ask.sources.allow'))!;
  await act(async () => { allow.click(); });
  await act(() => settle(4));
  assert.deepEqual(approvals(), [{ print: 'p1' }]);
  assert.equal(toast.value?.text, t.value('routines.code.allowed', { name: 'Informe' }));
});

it('changed again while the card was open: it says so and reads the code again', async () => {
  await draw('en', 'code-unapproved');
  assert.ok(text(box).includes(t.value('routines.code.leadNew')));
  server.routes['POST /api/routines/r1/code'] = () => failure(409, 'changed');
  print = 'p2';
  const reads = server.calls.filter((c) => c.path === '/api/routines/r1/code' && c.method === 'GET').length;
  const allow = [...box.querySelectorAll('button')].find((b) => text(b) === t.value('ask.sources.allow'))!;
  await act(async () => { allow.click(); });
  await act(() => settle(4));
  assert.ok(server.calls.filter((c) => c.path === '/api/routines/r1/code' && c.method === 'GET').length > reads, 'read again');
  assert.equal(toast.value?.text, t.value('routines.code.changedAgain'));
});

it('each reason a script cannot be watched has its own words', () => {
  for (const [error, key] of [['too-big', 'routines.errCodeTooBig'], ['forbidden', 'routines.errCodeForbidden'], ['outside-code', 'routines.errCodeOutside'], ['too-much-code', 'routines.errTooMuchCode']] as const) {
    assert.equal(errorText(error), t.value(key), error);
  }
});
