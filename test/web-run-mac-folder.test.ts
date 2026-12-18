import './web-dom.ts';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { RoutineView, RunView } from '../src/shared/api.ts';

/**
 * A routine or flow that failed because macOS did not let Battuta into a folder (EPERM, «operation
 * not permitted»): Te toca says what to allow in Ajustes del Sistema, as Estado does, besides
 * «Arreglarla». Only on macOS, and only for that error.
 */
fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState, t } = await import('../web/src/store.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ScriptRunDetail } = await import('../web/src/inbox/ScriptRunDetail.tsx');

const box = document.createElement('div');
document.body.append(box);
const routine: RoutineView = {
  id: 'r1', name: 'Captación de agencias', projectPath: '/w/espacio', kind: 'flow', schedule: '0 9 * * 1-5', missed: 'once',
  notify: 'problems', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [],
};
const EPERM = "EPERM: operation not permitted, scandir '/Users/u/Downloads/captacion'";
const failed = (error: string): RunView => ({ id: 'run1', routineId: 'r1', at: Date.now(), status: 'failed', recovered: false, seen: false, error });
const draw = async (platform: string, error: string) => {
  appState.value = stateOf({ lang: 'es', capabilities: { openLocal: true, platform } });
  routinesView.value = { routines: [routine], scheduled: [], proposals: [], attention: [] };
  await act(async () => { render(h(ScriptRunDetail, { run: failed(error) }), box); });
  await act(() => settle(4));
  return text(box);
};
afterEach(async () => { await act(async () => { render(null, box); }); });

it('on macOS, a run macOS kept out of a folder says what to allow, and «Arreglarla» stays', async () => {
  const shown = await draw('darwin', EPERM);
  assert.ok(shown.includes(t.value('routines.card.macFolder')), shown);
  assert.match(t.value('routines.card.macFolder'), /Ajustes del Sistema › Privacidad y seguridad/);
  assert.ok(shown.includes(t.value('routines.fix.action')));
});

it('another error, or another system, says nothing of it', async () => {
  assert.ok(!(await draw('darwin', 'interrupted')).includes(t.value('routines.card.macFolder')));
  assert.ok(!(await draw('linux', EPERM)).includes(t.value('routines.card.macFolder')));
});
