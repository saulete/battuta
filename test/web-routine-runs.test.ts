import './web-dom.ts';
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { RoutineView, RunView } from '../src/shared/api.ts';

/**
 * The runs of a routine as cards (2a): one rule for every class of run — state, hour and duration,
 * the cost only when it cost something, what it said (the reason in red when it failed), the
 * documents it left and the worktree, with «Arreglarla» and «Qué hizo» at the right. «Qué hizo» unfolds
 * inside the card: the last steps of a session or the last lines of a script's log.
 */

const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': { delivered: [], suggested: [], projects: [] },
  'GET /api/routines': { routines: [], scheduled: [], proposals: [], attention: [] },
  'GET /api/runs/*': { text: 'uno\ndos\nhecho', truncated: false },
});

const { appState, t } = await import('../web/src/store.ts');
const { sessions, sessionsLoaded } = await import('../web/src/sessions.ts');
const { roomTails } = await import('../web/src/room-tails.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { LocalRuns, runDayLabel } = await import('../web/src/screens/routines/index.ts');

const tr = (k: Parameters<typeof t.value>[0], v?: Parameters<typeof t.value>[1]) => t.value(k, v);
const box = document.createElement('div');
document.body.append(box);
const draw = async (vnode: Parameters<typeof render>[0]) => {
  await act(async () => { render(vnode, box); });
  await act(() => settle(6));
};
const flush = async () => { await act(() => settle(8)); };

beforeEach(async () => {
  await act(async () => { render(null, box); });
  appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: ['routines', 'recipes', 'library', 'deliverables'], ask: false } });
  sessions.value = [];
  sessionsLoaded.value = true;
  location.hash = '#/routines/r-r1';
  server.calls.length = 0;
  server.routes['GET /api/session-tails'] = { seq: 0, tails: {} };
  server.routes['GET /api/runs/*'] = { text: 'uno\ndos\nhecho', truncated: false };
});

const routine = (over: Partial<RoutineView> = {}): RoutineView => ({
  id: 'r1', name: 'informe-ventas', projectPath: '/w/informes', kind: 'ai', prompt: 'Escribe un informe.',
  schedule: '0 9 * * 1-5', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [],
  model: 'claude/opus', effort: 'high', permissionMode: 'auto', where: 'main', ...over,
});
const run = (over: Partial<RunView> = {}): RunView => ({ id: 'run1', routineId: 'r1', at: Date.now(), status: 'ok', recovered: false, seen: true, files: [], ...over });

const card = () => box.querySelector<HTMLElement>('.rc-run')!;
const whatButton = () => [...card().querySelectorAll<HTMLButtonElement>('.rc-run-actions button')].find((b) => text(b) === tr('automate.canvas.whatDid'))!;
const expand = async () => {
  whatButton().focus();
  await act(async () => { whatButton().click(); });
  await flush();
};

describe('a run card for every class of run', () => {
  it('with AI: state, hour and duration, the cost, the documents, «Pedir un cambio» and «Qué hizo»', async () => {
    sessions.value = [summaryOf({ id: 's1', name: 'Sesión', cwd: '/w/informes', projectPath: '/w/informes', totalCostUsd: 0.42 })];
    const r = routine({ runs: [run({ sessionId: 's1', durationMs: 301_000, said: 'He dejado el informe.', files: [{ path: 'informe.md', at: 1 }] })] });
    await draw(h(LocalRuns, { r }));
    const c = card();
    assert.match(text(c.querySelector('.rc-run-state')), new RegExp(tr('routines.run.ok')));
    assert.match(text(c.querySelector('.rc-run-when')), /\d/);
    assert.match(text(c.querySelector('.rc-run-when')), /5 min/);
    assert.match(text(c.querySelector('.rc-run-cost')), /0,42/);
    assert.match(text(c.querySelector('.rc-run-said-text')), /He dejado el informe/);
    assert.ok(c.querySelector('.rc-run-docs .run-left-file'), 'its document');
    assert.ok(c.querySelector('.rc-run-actions .run-fix'), '«Pedir un cambio», where «Arreglarla» is');
    assert.equal(text(c.querySelector('.rc-run-actions .run-fix button')), tr('routines.fix.ask'));
    assert.ok(whatButton(), '«Qué hizo»');
  });

  it('a script: no cost, its log line, and «Qué hizo» with the last 40 lines', async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `línea ${i + 1}`);
    server.routes['GET /api/runs/*'] = { text: lines.join('\n'), truncated: false };
    const r = routine({ kind: 'script', command: ['node', 'x.ts'], runs: [run({ logPath: '/runs/run1.log', said: 'Hecho.' })] });
    await draw(h(LocalRuns, { r }));
    assert.equal(card().querySelector('.rc-run-cost'), null, 'a script has no cost');
    await expand();
    const log = text(card().querySelector('.rc-log'));
    assert.doesNotMatch(log, /línea 20/, 'only the last 40 lines');
    assert.match(log, /línea 21/);
    assert.match(log, /línea 60/);
    assert.ok(text(card().querySelector('.rc-run-what-end')), 'the whole log is offered');
    assert.ok(text(card().querySelector('.rc-run-what-end')).includes(tr('automate.canvas.openLog')));
  });

  it('a short script log is whole: no «Ver el registro entero»', async () => {
    const r = routine({ kind: 'script', command: ['node', 'x.ts'], runs: [run({ logPath: '/runs/run1.log' })] });
    await draw(h(LocalRuns, { r }));
    await expand();
    assert.match(text(card().querySelector('.rc-log')), /hecho/);
    assert.equal(card().querySelector('.rc-run-what-end'), null);
  });

  it('a failed one: a soft red border and its reason in a soft red box', async () => {
    const r = routine({ runs: [run({ status: 'failed', error: 'interrupted', exitCode: 2, said: 'Iba por la mitad.' })] });
    await draw(h(LocalRuns, { r }));
    const c = card();
    assert.ok(c.classList.contains('rc-run--failed'), 'the border says it failed');
    const reason = c.querySelector('.rc-run-reason')!;
    assert.equal(text(reason), tr('routines.errInterrupted'));
    assert.match(text(c.querySelector('.rc-run-said-text')), /Iba por la mitad/, 'and what it said, still there');
  });

  it('a script that failed says its reason in a sentence, not a bare code', async () => {
    const r = routine({ kind: 'script', command: ['true'], runs: [run({ status: 'failed', exitCode: 1 })] });
    await draw(h(LocalRuns, { r }));
    assert.equal(text(card().querySelector('.rc-run-reason')), tr('routines.exitError', { code: 1 }));
  });

  it('what a script said does not repeat a document its card already names', async () => {
    const r = routine({ kind: 'script', command: ['true'], runs: [run({
      said: '3 pedidos nuevos\ninformes/informe-2026-11-04.md\nEscrito informes/informe-2026-11-04.md',
      files: [{ path: 'informes/informe-2026-11-04.md', at: 1 }],
    })] });
    await draw(h(LocalRuns, { r }));
    const said = text(card().querySelector('.rc-run-said-text')!);
    assert.match(said, /3 pedidos nuevos/);
    assert.equal(said.split('informes/informe-2026-11-04.md').length - 1, 1, 'once, inside the line that says more');
    assert.match(said, /Escrito informes\/informe-2026-11-04\.md/, 'a line with more than the name stays');
  });

  it('a skipped one is a thin line, never a card, and goes to the run that held it', async () => {
    const r = routine({ runs: [run({ status: 'skipped', skipped: 2, lastSkipAt: Date.now(), skippedSession: 's9' })] });
    await draw(h(LocalRuns, { r }));
    assert.equal(box.querySelector('.rc-run'), null);
    const line = box.querySelector('.rc-skip')!;
    assert.match(text(line), new RegExp(tr('routines.skippedMany', { n: 2 })));
    const see = [...line.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('routines.skippedSee'))!;
    await act(async () => { see.click(); });
    assert.equal(location.hash, '#/session/s9?from=routines%3Ar-r1');
  });

  it('one that did not start: the whole reason and what it lacked, under «Qué hizo»', async () => {
    const r = routine({ runs: [run({ status: 'failed', error: 'recipe-missing', missing: ['Cliente', 'Tipo de contrato'] })] });
    await draw(h(LocalRuns, { r }));
    await expand();
    const what = card().querySelector('.rc-run-what')!;
    assert.match(text(what), new RegExp(tr('recipes.run.missingShort')));
    assert.match(text(what), /Cliente, Tipo de contrato/);
  });

  it('one that is running: said so, with its latest steps and the whole conversation', async () => {
    sessions.value = [summaryOf({ id: 's1', name: 'Sesión', cwd: '/w/informes', projectPath: '/w/informes' })];
    server.routes['GET /api/session-tails'] = (c: { query: URLSearchParams }) => ({
      seq: 0,
      tails: { [c.query.get('ids') ?? '']: [{ kind: 'assistant', id: 'a1', text: 'Leyendo el informe.' }] },
    });
    const r = routine({ runs: [run({ status: 'running', sessionId: 's1' })] });
    await draw(h(LocalRuns, { r }));
    assert.match(text(card().querySelector('.rc-run-state')), new RegExp(tr('routines.run.running')));
    await expand();
    assert.match(text(card().querySelector('.rc-steps')), /Leyendo el informe/);
    assert.ok(roomTails.value.s1, 'its live tail is followed while it is open');
    await act(async () => { whatButton().click(); });
    await flush();
    assert.equal(roomTails.value.s1, undefined, 'folded, its live tail is let go');
    await expand();
    const open = [...card().querySelectorAll<HTMLButtonElement>('.rc-run-what button')].find((b) => text(b).includes(tr('automate.canvas.openConversation')))!;
    await act(async () => { open.click(); });
    assert.match(location.hash, /^#\/session\/s1\?from=routines%3Ar-r1/);
  });
});

describe('«Qué hizo» for a run with AI', () => {
  it('one whose session is gone says so, instead of opening an empty conversation', async () => {
    const r = routine({ runs: [run({ id: 'gone1', sessionId: 'gone' })] });
    await draw(h(LocalRuns, { r }));
    await expand();
    const end = card().querySelector('.rc-run-what-end')!;
    assert.equal([...end.querySelectorAll('button')].some((b) => text(b).includes(tr('automate.canvas.openConversation'))), false, 'no link to a session that is not there');
    assert.match(text(end), new RegExp(tr('automate.canvas.conversationGone')));
  });

  it('before the list of sessions has loaded, it does not say the conversation is gone', async () => {
    sessionsLoaded.value = false;
    const r = routine({ runs: [run({ id: 'early1', sessionId: 'early' })] });
    await draw(h(LocalRuns, { r }));
    await expand();
    const end = card().querySelector('.rc-run-what-end')!;
    assert.doesNotMatch(text(end), new RegExp(tr('automate.canvas.conversationGone')), 'not said before it is known');
    // The list arrives with its session: the link to it.
    sessions.value = [summaryOf({ id: 'early', name: 'Ejecución' })];
    await act(async () => { sessionsLoaded.value = true; });
    assert.ok([...card().querySelectorAll('.rc-run-what-end button')].some((b) => text(b).includes(tr('automate.canvas.openConversation'))));
  });

  it('shows the last steps of its session and opens the whole conversation', async () => {
    sessions.value = [summaryOf({ id: 's1', name: 'Sesión', cwd: '/w/informes', projectPath: '/w/informes' })];
    server.routes['GET /api/session-tails'] = {
      seq: 0,
      tails: {
        s1: [
          { kind: 'assistant', id: 'a1', text: 'Primero leo el informe.' },
          { kind: 'assistant', id: 'a2', text: 'Luego escribo el resumen.' },
          { kind: 'turn', id: 'turn-1', ok: true, subtype: 'success', costUsd: null, durationMs: 1000 },
        ],
      },
    };
    const r = routine({ runs: [run({ sessionId: 's1' })] });
    await draw(h(LocalRuns, { r }));
    assert.equal(card().querySelector('.rc-run-what'), null, 'closed by itself');
    assert.equal(server.to('GET /api/session-tails').length, 0, 'no steps are read while it is closed');
    await expand();
    assert.equal(server.to('GET /api/session-tails').length, 1, 'they are read once it unfolds');
    assert.equal(whatButton().getAttribute('aria-expanded'), 'true');
    assert.equal(document.activeElement === whatButton(), true, 'the focus stays on the button');
    const steps = [...card().querySelectorAll('.rc-step')];
    assert.equal(steps.length, 2);
    assert.match(text(steps[0]), /Primero leo el informe/);
    assert.match(text(steps[1]), /Luego escribo el resumen/);
    assert.doesNotMatch(text(card().querySelector('.rc-steps')), new RegExp(tr('sessions.room.line.done')), 'no bare «Acabó»: the card already says it ended');
    const open = [...card().querySelectorAll<HTMLButtonElement>('.rc-run-what button')].find((b) => text(b).includes(tr('automate.canvas.openConversation')))!;
    await act(async () => { open.click(); });
    assert.match(location.hash, /^#\/session\/s1\?from=routines%3Ar-r1/);
  });

  it('a turn that failed stays among the steps', async () => {
    sessions.value = [summaryOf({ id: 's1', name: 'Sesión', cwd: '/w/informes', projectPath: '/w/informes' })];
    server.routes['GET /api/session-tails'] = {
      seq: 0,
      tails: { s1: [{ kind: 'assistant', id: 'a1', text: 'Lo intento.' }, { kind: 'turn', id: 'turn-1', ok: false, subtype: 'error_during_execution', costUsd: null, durationMs: 1000 }] },
    };
    await draw(h(LocalRuns, { r: routine({ runs: [run({ status: 'failed', sessionId: 's1' })] }) }));
    await expand();
    const steps = [...card().querySelectorAll('.rc-step')];
    assert.equal(steps.length, 2);
    assert.equal(text(steps[1]), tr('sessions.room.line.failed'));
    assert.ok(steps[1]!.classList.contains('is-error'));
  });

  it('one card at a time unfolds', async () => {
    sessions.value = [summaryOf({ id: 's1', name: 'Sesión', cwd: '/w/informes', projectPath: '/w/informes' })];
    const r = routine({ runs: [run({ id: 'a', at: 2_000, sessionId: 's1' }), run({ id: 'b', at: 1_000, sessionId: 's1' })] });
    await draw(h(LocalRuns, { r }));
    const buttons = () => [...box.querySelectorAll<HTMLButtonElement>('.rc-run-actions button')].filter((b) => text(b) === tr('automate.canvas.whatDid'));
    await act(async () => { buttons()[0]!.click(); });
    await flush();
    assert.equal(box.querySelectorAll('.rc-run-what').length, 1);
    await act(async () => { buttons()[1]!.click(); });
    await flush();
    assert.equal(box.querySelectorAll('.rc-run-what').length, 1, 'the first closes when the second opens');
  });
});

describe('the cards by day', () => {
  it('group by Hoy, Ayer and the date after, and a long said text offers «más»', async () => {
    const now = Date.now();
    const r = routine({ runs: [
      run({ id: 'today', at: now, said: 'a'.repeat(300) }),
      run({ id: 'yesterday', at: now - 86_400_000 }),
      run({ id: 'older', at: now - 30 * 86_400_000 }),
    ] });
    await draw(h(LocalRuns, { r }));
    const days = [...box.querySelectorAll('.rc-day')].map((x) => text(x));
    assert.equal(days[0], 'Hoy');
    assert.equal(days[1], 'Ayer');
    assert.match(days[2]!, /\d/);
    const more = [...box.querySelectorAll<HTMLButtonElement>('.rc-run-more')].find((b) => text(b) === tr('automate.canvas.more'))!;
    assert.ok(more, '«más» for a long text');
    assert.equal(more.getAttribute('aria-expanded'), 'false');
    await act(async () => { more.click(); });
    assert.ok(card().querySelector('.rc-run-said-text')!.classList.contains('is-open'));
    assert.equal([...box.querySelectorAll<HTMLButtonElement>('.rc-run-more')].find((b) => text(b) === tr('automate.canvas.less'))!.getAttribute('aria-expanded'), 'true');
  });

  it('the day label is the weekday within a week and the date after, in the page language', () => {
    const now = new Date(2026, 11, 9, 12).getTime();
    // Against the fixed day, never the clock: on another day the same moment is «Ayer» or a weekday.
    assert.equal(runDayLabel('es', now, now), 'Hoy');
    assert.equal(runDayLabel('es', now - 86_400_000, now), 'Ayer');
    assert.match(runDayLabel('es', now - 3 * 86_400_000, now), /^(Lunes|Martes|Miércoles|Jueves|Viernes|Sábado|Domingo)$/);
    assert.match(runDayLabel('es', now - 30 * 86_400_000, now), /^\d+ \w+/);
    assert.equal(runDayLabel('en', now, now), 'Today');
  });
});
