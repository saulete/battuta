import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardBlock, runBlock, seeEntries, setAsideOnLeave, turnModel, type Shown, type TurnInput } from '../web/src/turn-blocks.ts';
import type { Card } from '../web/src/sessions.ts';
import type { AskView, RepoTrustPendingView, RunView, SessionProposalView, SessionSummary } from '../src/shared/api.ts';
import type { TaskView } from '../src/shared/tasks.ts';

/**
 * Te toca's three blocks (spec 6): «Te esperan» is what only the person unblocks, «Para ver» what is
 * ready to look at, «Para luego» what the person set aside. Pure rules, no page.
 */
const ses = (id: string, over: Partial<SessionSummary> = {}) => ({ id, name: id, lastTurnOk: true, ...over }) as SessionSummary;
const ask = (id: string, at: number): Card => ({ kind: 'ask', id, session: ses(`s-${id}`), ask: { id, ask: 'permission', toolName: 'Bash', input: {}, createdAt: at } as unknown as AskView, at });
const stopped = (id: string, at: number, over: Partial<SessionSummary> = {}): Extract<Card, { kind: 'stopped' }> => ({ kind: 'stopped', id: `stopped-${id}`, session: ses(id, over), at });
const cut = (id: string, at: number): Card => ({ kind: 'cut', id: `cut-${id}`, session: ses(id), at });
const run = (id: string, at: number, over: Partial<RunView> = {}) => ({ id, routineId: 'r1', at, status: 'ok', recovered: false, seen: false, ...over }) as RunView;

test('what waits for the person, what is to see, what was set aside', () => {
  assert.equal(cardBlock(ask('a', 1), false), 'waiting', 'a permission stops its session');
  assert.equal(cardBlock(cut('c', 1), false), 'waiting', 'a turn cut by a restart');
  assert.equal(cardBlock(stopped('f', 1, { lastTurnOk: false }), false), 'waiting', 'a turn that failed');
  assert.equal(cardBlock(stopped('x', 1), true), 'waiting', 'an answer its coordinator did not collect');
  assert.equal(cardBlock(stopped('ok', 1), false), 'see', 'a turn that ended well is a result ready');
  assert.equal(cardBlock(stopped('r', 1, { origin: 'routine' }), false), 'see', 'and so is a routine’s run that ended well');
  assert.equal(runBlock(run('ok', 1)), 'see', 'a script that went fine');
  assert.equal(runBlock(run('f', 1, { status: 'failed' })), 'waiting');
  assert.equal(runBlock(run('s', 1, { status: 'skipped' })), 'waiting');
  assert.equal(runBlock(run('a', 1, { status: 'asked' })), 'waiting');
  assert.equal(runBlock(run('l', 1, { later: true })), 'later', 'set aside from «Para ver»');
});

test('«Para ver», newest first: one entry per session, what it showed inside its card; the rest on their own', () => {
  type Doc = Shown & { name: string };
  const docs: Doc[] = [
    { key: 'd1', sessionId: 'ok', at: 30, name: 'informe.md' },
    { key: 'd2', sessionId: 'gone', at: 40, name: 'notas.md' },
    { key: 'd4', sessionId: 'gone', at: 35, name: 'tabla.csv' },
    { key: 'd3', sessionId: null, at: 5, name: 'de-un-script.csv' },
  ];
  const got = seeEntries([stopped('ok', 20), stopped('otra', 10)], [run('run1', 25)], docs);
  assert.deepEqual(got.map((e) => e.key), ['shown-gone', 'stopped-ok', 'run-run1', 'stopped-otra', 'shown-d3']);
  const ok = got.find((e) => e.key === 'stopped-ok')!;
  assert.deepEqual(ok.shown.map((d) => d.name), ['informe.md'], 'the file inside the card of the session that showed it');
  assert.equal(ok.at, 30, 'the entry is as new as the newest thing in it');
  assert.deepEqual(got.find((e) => e.key === 'shown-gone')!.shown.map((d) => d.name), ['notas.md', 'tabla.csv'], 'without a turn card: one card per session');
  // Without anything shown (today), the cards and the runs only.
  assert.deepEqual(seeEntries([stopped('ok', 20)], [run('run1', 25)]).map((e) => e.key), ['run-run1', 'stopped-ok']);
});

const none: TurnInput = { cards: [], expired: new Set(), scriptRuns: [], recipeRuns: [], sessionProposals: [], turnProposals: [], caps: [], scheduled: [], repoTrust: [], ide: [], flowCards: [], tasks: [], taskProposals: [], shown: [] };

test('a flow routine is one row and counts one, whatever invoices wait in it', () => {
  const flow = { routine: 'r-flow', name: 'Auditoría de facturas', projectPath: '/p', noun: { one: 'factura', many: 'facturas' }, count: 4, at: 3, cards: [] };
  const m = turnModel({ ...none, flowCards: [flow] });
  assert.deepEqual(m.count, { waiting: 1, see: 0, readOnly: 0 });
  assert.equal(m.waiting[0]!.kind, 'flow-cards');
  assert.equal(m.waiting[0]!.key, 'flow-r-flow');
});

test('the number counts what asks the person to act; «Para ver» has its own; «Para luego» never counts', () => {
  const cards = [ask('a', 1), stopped('ok', 2), stopped('x', 3)];
  const scriptRuns = [run('ok', 4), run('f', 5, { status: 'failed' }), run('l', 6, { later: true })];
  const m = turnModel({ ...none, cards, expired: new Set(['x']), scriptRuns });
  assert.deepEqual(m.count, { waiting: 3, see: 2, readOnly: 0 });
  assert.deepEqual(m.waiting.map((w) => w.key), ['a', 'stopped-x', 'run-f'], 'what waits, in rows');
  assert.deepEqual(turnModel({ ...none, cards: [stopped('ok', 2)] }).count, { waiting: 0, see: 1, readOnly: 0 });
  // New deliverables: inside their session's card they add nothing; alone, one per session.
  const shown: Shown[] = [{ key: 'd1', sessionId: 'ok', at: 3 }, { key: 'd2', sessionId: 'gone', at: 4 }, { key: 'd3', sessionId: 'gone', at: 5 }];
  assert.deepEqual(turnModel({ ...none, cards: [stopped('ok', 2)], shown }).count, { waiting: 0, see: 2, readOnly: 0 });
  // A turn that waits is no host: what that session showed is a card of «Para ver» of its own.
  assert.deepEqual(turnModel({ ...none, cards: [stopped('x', 2)], expired: new Set(['x']), shown: [{ key: 'd', sessionId: 'x', at: 3 }] }).count, { waiting: 1, see: 1, readOnly: 0 });
});

test('«Te esperan» goes by what the person does: answer, fix, decide, read only; the oldest first within each', () => {
  const s = ses('cap');
  const m = turnModel({
    ...none,
    // A failed turn and a routine that failed yesterday are older than the permission that stops a session now.
    cards: [stopped('f', 1, { lastTurnOk: false }), ask('a', 50), cut('c', 40)],
    scriptRuns: [run('old', 0, { status: 'failed' })],
    sessionProposals: [{ id: 'p1', sessionId: 's', projectPath: '/w', draft: {}, createdAt: 2 } as unknown as SessionProposalView],
    caps: [{ s: { ...s, lastTurnAt: 45 } as SessionSummary, held: 1, sent: 3, max: 3 }],
    scheduled: [{ id: 'm1', sessionId: 's', text: 'hola', at: 3, createdAt: 1, attempts: 3 }],
    repoTrust: [{ projectPath: '/w', routines: [] } as unknown as RepoTrustPendingView],
    ide: [{ id: 'ide1', pid: 1, status: 'waiting', cwd: '/w', name: 'ide', entrypoint: 'x', pending: null }],
  });
  assert.deepEqual(
    m.waiting.map((w) => [w.action, w.key]),
    [
      ['answer', 'cut-c'], ['answer', 'cap-cap'], ['answer', 'a'],
      ['fix', 'run-old'], ['fix', 'stopped-f'], ['fix', 'sched-m1'],
      ['decide', 'repo-trust-/w'], ['decide', 'proposal-p1'],
      ['readOnly', 'ide-ide1'],
    ],
  );
  assert.equal(turnModel({ ...none, cards: [stopped('x', 1)], expired: new Set(['x']) }).waiting[0]!.action, 'fix', 'an answer its coordinator did not collect is to fix');
  assert.equal(turnModel({ ...none, recipeRuns: [run('r', 1, { status: 'failed', error: 'recipe-off' })] }).waiting[0]!.action, 'fix');
  assert.equal(turnModel({ ...none, turnProposals: [{ kind: 'routine', id: 'k', sessionId: 's', name: 'n', createdAt: 1, projectPath: null }] }).waiting[0]!.action, 'decide');
  const proposed = turnModel({ ...none, taskProposals: [{ id: 'tp', sessionId: 's', projectPath: '/p', assistant: 'claude-code', mode: 'create', draft: { text: 'Una tarea', brief: null, criteria: null, why: null }, parentId: null, parentText: null, parentProject: null, createdAt: 1 }] }).waiting[0]!;
  assert.equal(proposed.kind, 'task-proposal');
  assert.equal(proposed.action, 'decide');
});

test('a routine is one row however often it ran: its newest run, the older ones inside; counted once', () => {
  const hourly = (id: string, at: number, over: Partial<RunView> = {}) => run(id, at, { routineId: 'hourly', ...over });
  const m = turnModel({
    ...none,
    scriptRuns: [hourly('h1', 10), hourly('h2', 30), hourly('h3', 20), run('daily', 5), hourly('f1', 1, { status: 'failed' }), hourly('f2', 2, { status: 'failed' })],
  });
  const see = m.see.find((e) => e.run?.routineId === 'hourly')!;
  assert.equal(see.run!.id, 'h2', 'the newest run is the row');
  assert.deepEqual(see.others!.map((r) => r.id), ['h3', 'h1']);
  assert.deepEqual(m.see.map((e) => e.key), ['run-h2', 'run-daily'], 'one row per routine');
  assert.deepEqual(m.waiting.map((w) => w.key), ['run-f2'], 'the failures of one routine, one row too');
  assert.deepEqual(m.count, { waiting: 1, see: 2, readOnly: 0 });
});

test('every row of «Te esperan» is counted once, except the IDE’s, which is read here and answered there', () => {
  const s = ses('cap');
  const m = turnModel({
    ...none,
    cards: [ask('a', 10), cut('c', 5)],
    scriptRuns: [run('f', 3, { status: 'failed' })],
    recipeRuns: [run('rc', 4, { status: 'failed', error: 'recipe-missing' })],
    sessionProposals: [{ id: 'p1', sessionId: 's', projectPath: '/w', draft: {}, createdAt: 2 } as unknown as SessionProposalView],
    turnProposals: [{ kind: 'skill', id: 'k1', sessionId: 's', name: 'skill', createdAt: 1, projectPath: '/w' }],
    caps: [{ s, held: 1, sent: 3, max: 3 }],
    scheduled: [{ id: 'm1', sessionId: 's', text: 'hola', at: 1, createdAt: 1, attempts: 3 }],
    repoTrust: [{ projectPath: '/w', routines: [{ id: 'r', name: 'r' }] } as unknown as RepoTrustPendingView],
    ide: [{ id: 'ide1', pid: 1, status: 'waiting', cwd: '/w', name: 'ide', entrypoint: 'x', pending: null }],
  });
  assert.equal(m.waiting.length, 10, 'every row');
  assert.deepEqual(m.count, { waiting: 9, see: 0, readOnly: 1 }, 'trusting a repository counts; the IDE is read only');
  assert.equal(new Set(m.waiting.map((w) => w.key)).size, m.waiting.length, 'no row twice');
  assert.deepEqual(m.waiting.filter((w) => !w.counted).map((w) => w.kind), ['ide']);
});

test('only a turn of «Para ver» goes to «Para luego» when opened and left without an answer', () => {
  const base = { status: 'open', unseen: true, asks: [], interrupted: null, lastTurnOk: true } as unknown as SessionSummary;
  assert.equal(setAsideOnLeave(base, false), true, 'a turn that ended well');
  assert.equal(setAsideOnLeave({ ...base, lastTurnOk: false }, false), false, 'a failed turn waits');
  assert.equal(setAsideOnLeave(base, true), false, 'an answer its coordinator did not collect waits');
  assert.equal(setAsideOnLeave({ ...base, interrupted: '' }, false), false, 'a cut turn waits');
  assert.equal(setAsideOnLeave({ ...base, asks: [{} as AskView] }, false), false, 'a question waits');
  assert.equal(setAsideOnLeave({ ...base, unseen: false }, false), false, 'already seen: not from Te toca');
});


test('a task in review hides only its session’s stopped card: its question and its cut turn stay, one key each', () => {
  const task = {
    id: 't1', text: 'Prepara el informe', sessionId: 'ok', stage: 'review', placedAt: 4,
    delivery: { summary: 'Listo', files: [], at: 5 },
  } as unknown as TaskView;
  const question: Card = { kind: 'ask', id: 'ask-ok', session: ses('ok'), ask: { id: 'ask-ok', ask: 'question', input: {}, createdAt: 6 } as unknown as AskView, at: 6 };
  const cutTurn: Card = { kind: 'cut', id: 'cut-ok', session: ses('ok'), at: 7 };
  const m = turnModel({ ...none, cards: [question, stopped('ok', 8), cutTurn], tasks: [task] });
  const keys = m.waiting.map((w) => w.key);
  assert.ok(keys.includes('task-t1'), 'the task card');
  assert.ok(keys.includes('ask-ok'), 'its question is not hidden');
  assert.ok(keys.includes('cut-ok'), 'its cut turn is not hidden');
  assert.ok(!keys.includes('stopped-ok'), 'the finished turn is the task card, not two');
  assert.equal(m.count.waiting, 3, 'one card per key');
});


test('a running task with a delivery adds no card and hides its session’s stopped card', () => {
  const session = { id: 's-delivered', state: 'idle' as const, status: 'open' as const, lastTurnOk: true, cwd: '/p', projectPath: '/p', assistant: 'claude-code', asks: 0, startError: null };
  const task = {
    id: 't-delivered', text: 'Prepara el informe', sessionId: 's-delivered', stage: 'running', placedAt: 4,
    delivery: { summary: 'Listo', files: [], at: 5 }, session,
  } as unknown as TaskView;
  const m = turnModel({ ...none, cards: [stopped('s-delivered', 8)], tasks: [task] });
  assert.deepEqual(m.waiting.map((w) => w.key), [], 'no task card and no stopped card');
  assert.deepEqual(m.count, { waiting: 0, see: 0, readOnly: 0 });
});


test('a routine’s email left as a draft is one row of «Te esperan» each, to decide, and it counts', () => {
  const asked = (id: string, at: number) => ({ id, routine: 'r1', routineName: 'Acuses', project: '/p', account: 'a1', draft: `d-${id}`, recipients: ['bea@example.com'], subject: 'Recibido', reason: 'no-permission' as const, at });
  const m = turnModel({ ...none, mailSends: [asked('m1', 3), asked('m2', 1)] });
  assert.deepEqual(m.waiting.map((w) => w.key), ['mail-send-m2', 'mail-send-m1'], 'the oldest first');
  assert.ok(m.waiting.every((w) => w.action === 'decide' && w.counted));
  assert.equal(m.count.waiting, 2);
});

test('a task whose turn failed keeps one card, with the action to fix it and the failure said', () => {
  const session = { id: 's-fail', state: 'idle' as const, status: 'open' as const, lastTurnOk: false, cwd: '/p', projectPath: '/p', assistant: 'claude-code', asks: 0, startError: null };
  const task = {
    id: 't-fail', text: 'Prepara el informe', sessionId: 's-fail', stage: 'running', placedAt: 4,
    delivery: null, session,
  } as unknown as TaskView;
  const m = turnModel({ ...none, cards: [stopped('s-fail', 8, { lastTurnOk: false })], tasks: [task] });
  assert.deepEqual(m.waiting.map((w) => w.key), ['task-t-fail'], 'one card, the task one');
  assert.equal((m.waiting[0] as { action: string }).action, 'fix', 'it says what the person does: fix');
  assert.equal(m.count.waiting, 1);
});
