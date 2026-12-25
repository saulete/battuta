import './web-dom.ts';
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES, failure, later } from './web-dom.ts';
import { until } from './until.ts';
import type { ProjectView, RoutineView } from '../src/shared/api.ts';

/**
 * The Ajustes tab of a routine (2b): what it does, when and how it runs, each field saved by itself
 * with «Deshacer», the change with AI half done as a banner over it, and the old Vista and Editar
 * addresses landing there. Made-up data only.
 */

const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': { delivered: [], suggested: [], projects: [] },
  'GET /api/recipes': { recipes: [], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } },
  'GET /api/library': { layers: [], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } },
  'GET /api/projects/p1/placement': { busyBy: null, existing: [], git: true },
});
const { appState, t, routeQuery, route, routeId, leaveGuard } = await import('../web/src/store.ts');
const { projects, sessions } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { toast } = await import('../web/src/toast.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { RoutineSettings } = await import('../web/src/screens/routines/settings/index.ts');
const { LocalDetail } = await import('../web/src/screens/routines/local-detail.tsx');

const tr = (k: Parameters<typeof t.value>[0], v?: Parameters<typeof t.value>[1]) => t.value(k, v);
const box = document.createElement('div');
document.body.append(box);
const draw = async (vnode: Parameters<typeof render>[0]) => {
  await act(async () => { render(vnode, box); });
  await act(() => settle(6));
};
const flush = async () => { await act(async () => { await settle(8); }); };
const project = (): ProjectView => ({ id: 'p1', path: '/w/informes', name: 'informes', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 });
const routine = (over: Partial<RoutineView> = {}): RoutineView => ({
  id: 'r1', name: 'informe-ventas', projectPath: '/w/informes', kind: 'ai', prompt: 'Lee las ventas del día anterior y escribe un informe.',
  schedule: '0 9 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1, next: Date.now() + 86_400_000,
  runs: [], model: 'claude/opus', effort: 'high', permissionMode: 'auto', where: 'main', assistant: 'claude-code', rev: 3, ...over,
});
const type = async (selector: string, value: string) => {
  const el = box.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  await act(async () => { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await flush();
};
const blur = async (selector: string) => {
  const el = box.querySelector<HTMLElement>(selector)!;
  await act(async () => { el.dispatchEvent(new Event('blur')); });
  await flush();
};
const choose = async (selector: string, value: string) => {
  const el = box.querySelector<HTMLSelectElement>(selector)!;
  await act(async () => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); });
  await flush();
};

/**
 * The server's rule for a save by hand (src/server/routes/routines.ts): one more version at every
 * change; a text that names the value it was written over (`over`) is checked on that field, the
 * rest on the version. `slow` holds a selector's answer after its change is written.
 */
const serverAsReal = (start: RoutineView, slow?: Promise<void>) => {
  const state = { ...start } as RoutineView & Record<string, unknown> & { rev: number };
  const sent: Record<string, unknown>[] = [];
  server.routes['POST /api/routines/r1'] = async (c: { body: unknown }) => {
    sent.push(c.body as Record<string, unknown>);
    const { rev, over, ...change } = c.body as Record<string, unknown> & { rev?: number; over?: Record<string, unknown> };
    if (state.editing) return failure(409, 'editing');
    const byValue = over !== undefined && Object.keys(change).every((k) => k in over);
    const clash = byValue ? Object.entries(over).some(([k, v]) => state[k] !== v) : rev !== undefined && rev !== state.rev;
    if (clash) return failure(409, 'changed', { routine: { ...state } });
    Object.assign(state, change);
    state.rev += 1;
    const left = state.rev;
    if ('notify' in change && slow) await slow;
    return { rev: left };
  };
  server.routes['GET /api/routines'] = () => ({ routines: [{ ...state }], scheduled: [], proposals: [], attention: [] });
  return { state, sent };
};
/** Whether closing the tab now asks first (the browser's own question, after `beforeunload`). */
const leaving = (): boolean => {
  const e = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};
/** Whether moving elsewhere in Battuta asks first; `answer` is the person's yes or no. */
const askedToLeave = (answer: boolean): boolean => {
  if (!leaveGuard.current) return false;
  const real = window.confirm;
  let asked = false;
  window.confirm = () => { asked = true; return answer; };
  try { leaveGuard.current(); } finally { window.confirm = real; }
  return asked;
};

beforeEach(async () => {
  await act(async () => { render(null, box); });
  appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: ['routines', 'recipes', 'deliverables', 'worktrees'], ask: false } });
  projects.value = [project()];
  sessions.value = [];
  route.value = 'routines';
  routeId.value = 'r-r1';
  routeQuery.value = new URLSearchParams('tab=settings');
  location.hash = '#/routines/r-r1?tab=settings';
  routinesView.value = { routines: [routine()], scheduled: [], proposals: [], attention: [] };
  toast.value = null;
  confirmState.value = null;
  server.calls.length = 0;
  server.routes['POST /api/routines/r1'] = { rev: 4 };
  server.routes['GET /api/routines'] = routinesView.value;
});

describe('saving a field by itself', () => {
  it('the instruction, when the field loses the focus, with the version it read', async () => {
    let sent: Record<string, unknown> | null = null;
    server.routes['POST /api/routines/r1'] = (c: { body: unknown }) => { sent = c.body as Record<string, unknown>; return { rev: 4 }; };
    await draw(h(RoutineSettings, { r: routine() }));
    await type('#rt-prompt', 'Nueva orden');
    await blur('#rt-prompt');
    assert.equal((sent as Record<string, unknown> | null)?.prompt, 'Nueva orden');
    assert.equal((sent as Record<string, unknown> | null)?.rev, 3, 'the version it read');
    assert.equal('name' in ((sent as Record<string, unknown> | null) ?? {}), false, 'only the field changed');
    assert.equal(toast.value?.text, tr('routines.editForm.saved'));
  });

  it('the instruction, after the typing stops, without leaving the field', async () => {
    let sent: Record<string, unknown> | null = null;
    server.routes['POST /api/routines/r1'] = (c: { body: unknown }) => { sent = c.body as Record<string, unknown>; return { rev: 4 }; };
    await draw(h(RoutineSettings, { r: routine() }));
    await type('#rt-prompt', 'Otra orden');
    await until(() => server.to('POST /api/routines/r1').length === 1, 'the save after the pause', 3_000);
    assert.equal((sent as Record<string, unknown> | null)?.prompt, 'Otra orden');
  });

  it('a selector saves at once, and «Deshacer» puts the old value back with the new version', async () => {
    const sent: Record<string, unknown>[] = [];
    server.routes['POST /api/routines/r1'] = (c: { body: unknown }) => { sent.push(c.body as Record<string, unknown>); return { rev: 3 + sent.length }; };
    await draw(h(RoutineSettings, { r: routine() }));
    await choose('#rt-notify', 'problems');
    assert.equal(sent[0]?.notify, 'problems');
    assert.equal(sent[0]?.rev, 3);
    const undo = toast.value?.undo;
    assert.ok(undo, 'the toast offers Deshacer');
    await act(async () => { await undo!(); });
    await flush();
    assert.equal(sent[1]?.notify, 'files', 'the old value');
    assert.equal(sent[1]?.rev, 4, 'the version the first save left');
    assert.equal(toast.value?.text, tr('routines.settings.undone'));
  });

  it('a failed save puts the field back and says it', async () => {
    server.routes['POST /api/routines/r1'] = failure(500, 'boom');
    await draw(h(RoutineSettings, { r: routine() }));
    await type('#rt-name', 'Otro nombre');
    await blur('#rt-name');
    assert.equal((box.querySelector('#rt-name') as HTMLInputElement).value, 'informe-ventas', 'the name as the server has it');
    assert.match(toast.value?.text ?? '', new RegExp(tr('routines.editForm.failed', { detail: 'boom' })));
    assert.ok(box.querySelector('#rt-name-help'), 'the field says it too');
  });

  it('an empty instruction is never saved; the field says what is missing', async () => {
    await draw(h(RoutineSettings, { r: routine() }));
    await type('#rt-prompt', '   ');
    await blur('#rt-prompt');
    assert.equal(server.to('POST /api/routines/r1').length, 0);
    assert.match(text(box.querySelector('#rt-prompt-help') ?? box), new RegExp(tr('automate.edit.errPrompt')));
  });

  it('the name and «si está apagado» save by themselves', async () => {
    const sent: Record<string, unknown>[] = [];
    server.routes['POST /api/routines/r1'] = (c: { body: unknown }) => { sent.push(c.body as Record<string, unknown>); return { rev: 3 + sent.length }; };
    await draw(h(RoutineSettings, { r: routine() }));
    await type('#rt-name', 'Informe del mes');
    await blur('#rt-name');
    assert.equal(sent[0]?.name, 'Informe del mes');
    await choose('#rt-missed', 'skip');
    assert.equal(sent[1]?.missed, 'skip');
  });

  it('the project: another of the person\'s moves the same routine, with «Deshacer»; a refusal says why and puts it back', async () => {
    projects.value = [project(), { ...project(), id: 'p2', path: '/w/datos', name: 'datos' }, { ...project(), id: 'p3', path: '/w/oculto', name: 'oculto', hidden: true }];
    const sent: Record<string, unknown>[] = [];
    server.routes['POST /api/routines/r1'] = (c: { body: unknown }) => { sent.push(c.body as Record<string, unknown>); return { rev: 3 + sent.length }; };
    await draw(h(RoutineSettings, { r: routine() }));
    const field = box.querySelector<HTMLSelectElement>('#rt-project')!;
    assert.equal(box.querySelector('label[for="rt-project"]')?.textContent?.trim(), tr('routines.settings.project'), 'a field with its name');
    assert.deepEqual([...field.options].map((o) => o.value), ['/w/informes', '/w/datos'], 'the projects the form offers, never a hidden one');
    await choose('#rt-project', '/w/datos');
    assert.deepEqual([sent[0]?.projectPath, sent[0]?.rev], ['/w/datos', 3]);
    await act(async () => { await toast.value!.undo!(); });
    await flush();
    assert.equal(sent[1]?.projectPath, '/w/informes', '«Deshacer» takes it back');
    // Refused (a worktree routine, and the project has no git): said, and the field as the server has it.
    server.routes['POST /api/routines/r1'] = failure(400, 'not-a-repo');
    await draw(null);
    await draw(h(RoutineSettings, { r: routine() }));
    await choose('#rt-project', '/w/datos');
    assert.equal((box.querySelector('#rt-project') as HTMLSelectElement).value, '/w/informes', 'refused: where the server has it');
    assert.match(toast.value?.text ?? '', new RegExp(tr('routines.proposal.notRepo').slice(0, 20)));
  });

  it('a routine with steps shows no project to change', async () => {
    await draw(h(RoutineSettings, { r: routine({ kind: 'flow', prompt: undefined, flow: { name: 'facturas', version: 'a'.repeat(64) } } as Partial<RoutineView>) }));
    assert.equal(box.querySelector('#rt-project'), null);
  });

  it('the schedule saves the cron the picker writes', async () => {
    let sent: Record<string, unknown> | null = null;
    server.routes['POST /api/routines/r1'] = (c: { body: unknown }) => { sent = c.body as Record<string, unknown>; return { rev: 4 }; };
    await draw(h(RoutineSettings, { r: routine() }));
    await choose('#rt-sched-mode', 'weekdays');
    assert.equal((sent as Record<string, unknown> | null)?.schedule, '0 9 * * 1-5');
  });

  it('the permissions and the assistant save at once', async () => {
    appState.value = { ...appState.value!, opencode: { on: true, ready: true, freeModels: false }, claudeCode: { on: true, chosen: true, forced: false } } as typeof appState.value;
    const sent: Record<string, unknown>[] = [];
    server.routes['POST /api/routines/r1'] = (c: { body: unknown }) => { sent.push(c.body as Record<string, unknown>); return { rev: 3 + sent.length }; };
    await draw(h(RoutineSettings, { r: routine() }));
    const mode = box.querySelector<HTMLButtonElement>('button.pill[aria-label^="Permisos:"]')!;
    await act(async () => { mode.click(); });
    const other = [...box.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((b) => b.getAttribute('aria-checked') !== 'true')!;
    await act(async () => { other.click(); });
    await flush();
    assert.equal(typeof sent[0]?.permissionMode, 'string', 'the permissions');
    const assistant = [...box.querySelectorAll<HTMLButtonElement>('button.pill')].find((b) => text(b) === 'Claude Code')!;
    await act(async () => { assistant.click(); });
    const opencode = [...box.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((b) => text(b) === 'OpenCode')!;
    await act(async () => { opencode.click(); });
    await flush();
    assert.equal(sent[1]?.assistant, 'opencode');
    assert.equal(sent[1]?.model, null);
    assert.equal(sent[1]?.effort, null);
  });

  it('where each run works saves at once', async () => {
    let sent: Record<string, unknown> | null = null;
    server.routes['POST /api/routines/r1'] = (c: { body: unknown }) => { sent = c.body as Record<string, unknown>; return { rev: 4 }; };
    await draw(h(RoutineSettings, { r: routine() }));
    const where = [...box.querySelectorAll<HTMLButtonElement>('button.pill')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith('Dónde:'))!;
    await act(async () => { where.click(); });
    await flush();
    const worktree = [...box.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((b) => text(b).startsWith(tr('routines.whereWorktree')))!;
    await act(async () => { worktree.click(); });
    await flush();
    assert.equal((sent as Record<string, unknown> | null)?.where, 'worktree');
  });

  it('another tab: the version goes with the change; a 409 keeps what was typed and does not save it over the other tab', async () => {
    const sent: Record<string, unknown>[] = [];
    server.routes['POST /api/routines/r1'] = (c: { body: unknown }) => { sent.push(c.body as Record<string, unknown>); return failure(409, 'changed', { routine: routine({ rev: 4, name: 'La otra pestaña' }) }); };
    await draw(h(RoutineSettings, { r: routine() }));
    await type('#rt-name', 'Lo que escribí');
    await blur('#rt-name');
    assert.equal(sent[0]?.rev, 3, 'the version it read');
    assert.equal((box.querySelector('#rt-name') as HTMLInputElement).value, 'Lo que escribí', 'what was typed stays in the field');
    assert.match(text(box.querySelector('#rt-name-help') ?? box), new RegExp(tr('routines.settings.changedKept').slice(0, 20)));
    // The live event brings the other tab's routine: the typed text is not rewritten under the person…
    await draw(h(RoutineSettings, { r: routine({ rev: 4, name: 'La otra pestaña' }) }));
    assert.equal((box.querySelector('#rt-name') as HTMLInputElement).value, 'Lo que escribí');
    // …and leaving the field again does not write it over the other tab's change by itself.
    await blur('#rt-name');
    await act(async () => { await new Promise((r) => setTimeout(r, 800)); });
    await flush();
    assert.equal(sent.length, 1, 'no second save until the person types again');
    // Typing again is the person's choice: it saves over the version the 409 brought.
    server.routes['POST /api/routines/r1'] = (c: { body: unknown }) => { sent.push(c.body as Record<string, unknown>); return { rev: 5 }; };
    await type('#rt-name', 'Lo que escribí, sí');
    await blur('#rt-name');
    assert.equal(sent[1]?.name, 'Lo que escribí, sí');
    assert.equal(sent[1]?.rev, 4, 'over the version the other tab left');
  });

  it('a change with AI opened while typing: the refusal keeps what was typed, and says why', async () => {
    const sent: Record<string, unknown>[] = [];
    server.routes['POST /api/routines/r1'] = (c: { body: unknown }) => { sent.push(c.body as Record<string, unknown>); return failure(409, 'editing'); };
    await draw(h(RoutineSettings, { r: routine() }));
    await type('#rt-prompt', 'Lo que escribía');
    await blur('#rt-prompt');
    assert.equal(sent.length, 1);
    assert.equal((box.querySelector('#rt-prompt') as HTMLTextAreaElement).value, 'Lo que escribía', 'what was typed stays in the field');
    assert.match(text(box.querySelector('#rt-prompt-help') ?? box), new RegExp(tr('routines.settings.lockedKept').slice(0, 20)));
    // The live event says the change is open: the field waits, with the text still there.
    sessions.value = [summaryOf({ id: 's-edit', name: 'Cambio' })];
    await draw(h(RoutineSettings, { r: routine({ editing: { sessionId: 's-edit' } }) }));
    assert.equal((box.querySelector('#rt-prompt') as HTMLTextAreaElement).value, 'Lo que escribía');
    // Discarded: what was typed is saved by itself, over the text it was written over.
    server.routes['POST /api/routines/r1'] = (c: { body: unknown }) => { sent.push(c.body as Record<string, unknown>); return { rev: 4 }; };
    await draw(h(RoutineSettings, { r: routine() }));
    await until(() => sent.length === 2, 'sent once the change with AI is gone', 1_000);
    assert.equal(sent[1]?.prompt, 'Lo que escribía');
    assert.deepEqual(sent[1]?.over, { prompt: routine().prompt });
  });

  it('closed while a selector\'s save still waits for its answer: the text is saved, not refused for the older version', async () => {
    const slow = later<void>();
    const { state, sent } = serverAsReal(routine(), slow.promise);
    await draw(h(RoutineSettings, { r: routine() }));
    await choose('#rt-notify', 'always');
    await type('#rt-prompt', 'Orden escrita antes de cerrar');
    assert.equal(sent.length, 1, 'the selector\'s save went; its answer has not come');
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    await until(() => sent.length === 2, 'the text sent as the page goes away', 500);
    await act(async () => { await settle(8); });
    assert.equal(state.prompt, 'Orden escrita antes de cerrar', 'what was typed is kept');
    assert.equal(state.notify, 'always', 'and the selector too');
    slow.resolve();
    await flush();
  });

  it('a change with AI discarded: what was typed while it was open is saved by itself; closing before asks first', async () => {
    const { state, sent } = serverAsReal(routine());
    state.editing = { sessionId: 's-edit' };
    await draw(h(RoutineSettings, { r: routine() }));
    await type('#rt-prompt', 'Lo que escribía');
    await blur('#rt-prompt');
    assert.equal(sent.length, 1, 'refused: the change with AI is open');
    sessions.value = [summaryOf({ id: 's-edit', name: 'Cambio' })];
    await draw(h(RoutineSettings, { r: routine({ editing: { sessionId: 's-edit' } }) }));
    // Nothing can save it while the change is open: closing the tab or leaving the routine asks.
    assert.equal(leaving(), true, 'closing the tab asks first');
    assert.equal(askedToLeave(false), true, 'moving elsewhere in Battuta asks first');
    delete state.editing;
    await draw(h(RoutineSettings, { r: routine() }));
    await until(() => state.prompt === 'Lo que escribía', 'saved by itself once the change is gone', 1_000);
    assert.equal(state.name, 'informe-ventas');
    await flush();
    assert.equal(text(box.querySelector('#rt-prompt-help') ?? document.createElement('p')), '', 'nothing left to say under the field');
    assert.equal(leaving(), false, 'nothing kept: closing does not ask');
    assert.equal(askedToLeave(false), false);
  });

  it('a change with AI opened elsewhere before the pause: what was typed waits, leaving asks, and it is saved once the change closes', async () => {
    const { state, sent } = serverAsReal(routine());
    await draw(h(RoutineSettings, { r: routine() }));
    await type('#rt-prompt', 'Lo que escribía antes de la pausa');
    // Another tab or session opens the change with AI before the pause: the live event locks the field.
    state.editing = { sessionId: 's-edit' };
    sessions.value = [summaryOf({ id: 's-edit', name: 'Cambio' })];
    await draw(h(RoutineSettings, { r: routine({ editing: { sessionId: 's-edit' } }) }));
    await act(async () => { await new Promise((r) => setTimeout(r, 800)); });
    await flush();
    assert.equal(sent.length, 0, 'nothing sent while the change is open');
    assert.equal(leaving(), true, 'closing the tab asks first');
    // Discarded: the text that waited goes by itself, over the text it was written over.
    delete state.editing;
    await draw(h(RoutineSettings, { r: routine() }));
    await until(() => state.prompt === 'Lo que escribía antes de la pausa', 'saved by itself once the change is gone', 1_000);
    assert.deepEqual(sent[0]?.over, { prompt: routine().prompt });
    await flush();
    assert.equal(leaving(), false);
  });

  it('a change with AI accepted that rewrote the text: what was typed stays unsaved, never written over it, and leaving asks', async () => {
    const { state, sent } = serverAsReal(routine());
    state.editing = { sessionId: 's-edit' };
    await draw(h(RoutineSettings, { r: routine() }));
    await type('#rt-prompt', 'Lo que escribía');
    await blur('#rt-prompt');
    assert.equal(sent.length, 1);
    sessions.value = [summaryOf({ id: 's-edit', name: 'Cambio' })];
    await draw(h(RoutineSettings, { r: routine({ editing: { sessionId: 's-edit' } }) }));
    // Accepted: the change with AI wrote another text, and the live event brings it.
    delete state.editing;
    Object.assign(state, { prompt: 'El texto de la IA', rev: 4 });
    await draw(h(RoutineSettings, { r: routine({ prompt: 'El texto de la IA', rev: 4 }) }));
    await until(() => sent.length === 2, 'tried once the change is gone', 1_000);
    await flush();
    assert.equal(state.prompt, 'El texto de la IA', 'the other change is not written over');
    assert.equal((box.querySelector('#rt-prompt') as HTMLTextAreaElement).value, 'Lo que escribía', 'what was typed stays in the field');
    assert.match(text(box.querySelector('#rt-prompt-help') ?? box), new RegExp(tr('routines.settings.changedKept').slice(0, 20)));
    assert.equal(leaving(), true, 'closing the tab asks first');
    assert.equal(askedToLeave(true), true, 'yes: the person leaves');
    // Typing again is the person's choice: it saves over the text the change left.
    await type('#rt-prompt', 'Lo que escribía, sí');
    await blur('#rt-prompt');
    assert.equal(state.prompt, 'Lo que escribía, sí');
    assert.equal(leaving(), false);
  });

  it('reloaded or closed with two fields waiting: one request with both, with keepalive', async () => {
    const sent: Record<string, unknown>[] = [];
    server.routes['POST /api/routines/r1'] = (c: { body: unknown }) => { sent.push(c.body as Record<string, unknown>); return { rev: 3 + sent.length }; };
    const real = globalThis.fetch;
    const keepalive: (boolean | undefined)[] = [];
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/api/routines/r1')) keepalive.push(init?.keepalive);
      return real(input, init);
    }) as typeof fetch;
    try {
      await draw(h(RoutineSettings, { r: routine() }));
      await type('#rt-prompt', 'Orden antes de cerrar');
      await type('#rt-name', 'Nombre antes de cerrar');
      assert.equal(sent.length, 0, 'the pause has not come');
      // The page stops after pagehide: a second request that waited for the first's answer would never go.
      await act(async () => { window.dispatchEvent(new Event('pagehide')); });
      await until(() => sent.length >= 1, 'sent as the page goes away, before the pause', 500);
      await act(async () => { await new Promise((r) => setTimeout(r, 800)); });
      assert.equal(sent.length, 1, 'one request');
      assert.deepEqual(keepalive, [true]);
      assert.equal(sent[0]?.prompt, 'Orden antes de cerrar');
      assert.equal(sent[0]?.name, 'Nombre antes de cerrar');
      assert.equal(sent[0]?.rev, 3, 'the version it read');
    } finally {
      globalThis.fetch = real;
    }
  });

  it('closed with more than the browser keeps alive (64 KB): sent anyway, without keepalive, rather than refused', async () => {
    const sent: Record<string, unknown>[] = [];
    server.routes['POST /api/routines/r1'] = (c: { body: unknown }) => { sent.push(c.body as Record<string, unknown>); return { rev: 4 }; };
    const real = globalThis.fetch;
    const keepalive: (boolean | undefined)[] = [];
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/api/routines/r1')) keepalive.push(init?.keepalive);
      return real(input, init);
    }) as typeof fetch;
    try {
      await draw(h(RoutineSettings, { r: routine() }));
      const long = 'ñ'.repeat(40_000);
      await type('#rt-prompt', long);
      await act(async () => { window.dispatchEvent(new Event('pagehide')); });
      await until(() => sent.length === 1, 'the long text sent', 3_000);
      assert.deepEqual(keepalive, [false], 'over 64 KB in bytes: the browser would refuse keepalive');
      assert.equal(sent[0]?.prompt, long);
    } finally {
      globalThis.fetch = real;
    }
  });

  it('typed and gone before the pause (another routine, another tab): what was typed is saved, not dropped', async () => {
    const sent: Record<string, unknown>[] = [];
    server.routes['POST /api/routines/r1'] = (c: { body: unknown }) => { sent.push(c.body as Record<string, unknown>); return { rev: 3 + sent.length }; };
    await draw(h(RoutineSettings, { r: routine() }));
    await type('#rt-prompt', 'Orden escrita deprisa');
    await type('#rt-name', 'Nombre escrito deprisa');
    assert.equal(sent.length, 0, 'nothing saved yet: the pause has not come');
    await act(async () => { render(null, box); });
    await until(() => sent.length === 2, 'both fields saved as the tab goes away', 3_000);
    assert.deepEqual(sent.map((x) => x.prompt ?? x.name).sort(), ['Nombre escrito deprisa', 'Orden escrita deprisa']);
  });

  it('reloaded or closed before the pause: what was typed goes with keepalive, not lost', async () => {
    const sent: Record<string, unknown>[] = [];
    server.routes['POST /api/routines/r1'] = (c: { body: unknown }) => { sent.push(c.body as Record<string, unknown>); return { rev: 4 }; };
    // The browser keeps a request alive past the page only if it says so: what the save asked for.
    const real = globalThis.fetch;
    const keepalive: (boolean | undefined)[] = [];
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/api/routines/r1')) keepalive.push(init?.keepalive);
      return real(input, init);
    }) as typeof fetch;
    try {
      await draw(h(RoutineSettings, { r: routine() }));
      await type('#rt-prompt', 'Orden antes de recargar');
      assert.equal(sent.length, 0, 'the pause has not come');
      await act(async () => { window.dispatchEvent(new Event('pagehide')); });
      // Sent as the page goes away, not when the pause would have come: by then the page is gone.
      await until(() => sent.length >= 1, 'the text saved as the page goes away, before the pause', 500);
      assert.equal(sent.length, 1, 'the text saved as the page goes away');
      assert.deepEqual(keepalive, [true], 'with keepalive, so it outlives the page');
      assert.equal(sent[0]?.prompt, 'Orden antes de recargar');
      assert.equal(sent[0]?.rev, 3, 'the version it read');
    } finally {
      globalThis.fetch = real;
    }
  });

  it('«Ejecutar ahora» goes after the text that still waits to be saved', async () => {
    const order: string[] = [];
    server.routes['POST /api/routines/r1'] = () => { order.push('save'); return { rev: 4 }; };
    server.routes['POST /api/routines/r1/run'] = () => { order.push('run'); return { id: 'run1', routineId: 'r1', at: Date.now(), status: 'running', recovered: false, seen: false, files: [] }; };
    await draw(h(LocalDetail, { r: routine() }));
    await type('#rt-prompt', 'Orden nueva');
    const run = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('routines.runNow'))!;
    await act(async () => { run.click(); });
    await until(() => order.length === 2, 'the save and then the run', 3_000);
    assert.deepEqual(order, ['save', 'run'], 'the run reads the order just typed');
  });

  it('an empty instruction left behind is not saved on the way out either', async () => {
    await draw(h(RoutineSettings, { r: routine() }));
    await type('#rt-prompt', '  ');
    await act(async () => { render(null, box); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    assert.equal(server.to('POST /api/routines/r1').length, 0);
  });
});

describe('what only a session changes', () => {
  it('a script is read, with no order field, and its door is «Cambiarlo con IA»', async () => {
    await draw(h(RoutineSettings, { r: routine({ kind: 'script', prompt: undefined, command: ['node', 'scripts/informe.ts'], model: undefined, effort: undefined, permissionMode: undefined }) }));
    assert.equal(box.querySelector('#rt-prompt'), null, 'no instruction field');
    assert.match(text(box.querySelector('.rt-settings-command')), /node scripts\/informe\.ts/);
    assert.ok([...box.querySelectorAll('button')].some((b) => text(b) === tr('routines.settings.change')), '«Cambiarlo con IA»');
    assert.equal([...box.querySelectorAll('button')].some((b) => text(b) === tr('routines.settings.improve')), false);
  });

  it('a recipe is read with its values, and no order field', async () => {
    await draw(h(RoutineSettings, { r: routine({ recipe: { name: 'informe', values: { mes: 'Octubre' }, indications: 'Solo la tienda de Valencia.' } }) }));
    assert.equal(box.querySelector('#rt-prompt'), null);
    assert.match(text(box), /Octubre/);
    assert.match(text(box), /Solo la tienda de Valencia/);
    assert.match(text(box), /informe/);
    assert.ok([...box.querySelectorAll('button')].some((b) => text(b) === tr('routines.settings.change')));
  });
});

describe('the change with AI half done', () => {
  const editing = () => {
    sessions.value = [summaryOf({ id: 's-edit', name: 'Cambio de informe' })];
    return routine({ editing: { sessionId: 's-edit' } });
  };

  it('is a banner over Ajustes and the fields it can change wait', async () => {
    await draw(h(RoutineSettings, { r: editing() }));
    const banner = box.querySelector('.rt-settings-banner')!;
    assert.ok(banner, 'the banner');
    assert.match(text(banner), new RegExp(tr('routines.settings.pendingTitle')));
    assert.match(text(banner), /Cambio de informe/);
    assert.equal((box.querySelector('#rt-prompt') as HTMLTextAreaElement).disabled, true);
    assert.equal((box.querySelector('#rt-notify') as HTMLSelectElement).disabled, true);
    assert.equal((box.querySelector('#rt-name') as HTMLInputElement).disabled, true);
    assert.ok(box.querySelector('#rt-sched-mode')!.closest('fieldset[disabled]'), 'the schedule picker waits');
    assert.equal((box.querySelector('button.pill[aria-label^="Permisos:"]') as HTMLButtonElement).disabled, true);
    assert.ok([...banner.querySelectorAll('button')].some((b) => text(b) === tr('routines.settings.pendingOpen')), '«Seguir con él»');
    assert.equal([...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('routines.settings.improve'))?.disabled, false, 'the ✦ door stays open');
  });

  it('«Seguir con él» opens the session that has it', async () => {
    await draw(h(RoutineSettings, { r: editing() }));
    const open = [...box.querySelectorAll<HTMLButtonElement>('.rt-settings-banner button')].find((b) => text(b) === tr('routines.settings.pendingOpen'))!;
    await act(async () => { open.click(); });
    assert.equal(location.hash, '#/session/s-edit?from=routines%3Ar-r1');
  });

  it('«Descartarlo» names the routine and sends what it discards', async () => {
    server.routes['POST /api/sessions/s-edit/automation/discard'] = { ok: true };
    await draw(h(RoutineSettings, { r: editing() }));
    const discard = [...box.querySelectorAll<HTMLButtonElement>('.rt-settings-banner button')].find((b) => text(b) === tr('routines.settings.pendingDiscard'))!;
    await act(async () => { discard.click(); });
    const ask = confirmState.value!;
    assert.match(ask.body, /informe-ventas/, 'what is discarded');
    await act(async () => { await ask.onYes(); });
    await flush();
    assert.deepEqual(server.to('POST /api/sessions/s-edit/automation/discard')[0]!.body, { expected: { kind: 'routine', id: 'r1' } });
    assert.equal(toast.value?.text, tr('automate.edit.discarded'));
  });
});

describe('the old addresses and the tabs', () => {
  it('?tab=vista and ?tab=edit open Ajustes', async () => {
    for (const old of ['vista', 'edit']) {
      routeQuery.value = new URLSearchParams(`tab=${old}`);
      location.hash = `#/routines/r-r1?tab=${old}`;
      await draw(h(LocalDetail, { r: routine() }));
      assert.ok(box.querySelector('.rt-settings'), `Ajustes for ?tab=${old}`);
      assert.equal(box.querySelector('#ac-tab-settings')?.getAttribute('aria-selected'), 'true', `the Ajustes tab for ?tab=${old}`);
      assert.equal(box.querySelector('form.ac-edit'), null, 'never the old Editar');
      await act(async () => { render(null, box); });
    }
  });

  it('the routine has two tabs, the runs first', async () => {
    routeQuery.value = new URLSearchParams();
    location.hash = '#/routines/r-r1';
    await draw(h(LocalDetail, { r: routine() }));
    assert.deepEqual([...box.querySelectorAll<HTMLElement>('.ds-canvas-bar [role="tab"]')].map((x) => text(x)), [tr('automate.canvas.runs'), tr('automate.canvas.settings')]);
    assert.equal(box.querySelector('#ac-tab-runs')?.getAttribute('aria-selected'), 'true', 'the runs, by default');
  });
});
