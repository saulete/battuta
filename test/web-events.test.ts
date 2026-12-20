import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_STATE_ROUTES, fakeServer, failure, later, settle, sseStream, stateOf, summaryOf } from './web-dom.ts';
import type { AppState, SessionSummary } from '../src/shared/api.ts';
import { backoffSeconds } from '../src/shared/backoff.ts';
import { DRAFT_DELAY_MS } from '../web/src/draft-saver.ts';

/**
 * The page's event stream (web/src/events.ts), against a fake server: the first state,
 * catch-up after a reconnect, a restarted server, a reset, the order of what arrives during a load,
 * and the chat each event builds. The module keeps its place in the stream between tests (as a
 * tab does), so the tests run in order, each from where the last one left it: one run alone (with
 * --test-name-pattern) fails, since it starts from where no test left the stream.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { connect, retryNow } = await import('../web/src/events.ts');
const { appState, connection, pageUpdated, receiveState, t } = await import('../web/src/store.ts');
const { sessions, chats, loadChat, showChat } = await import('../web/src/sessions.ts');
const { toast } = await import('../web/src/toast.ts');
const { saveDraftLater } = await import('../web/src/catalog.ts');
const { selfUpdate } = await import('../web/src/self-update.ts');

/** Each GET /api/events opens a new stream the test writes into. */
const streams: ReturnType<typeof sseStream>[] = [];
server.routes['GET /api/events'] = () => { const s = sseStream(); streams.push(s); return s.response; };
const stream = () => streams.at(-1)!;
const eventsAsked = () => server.to('GET /api/events').map((c) => c.query.toString());
const stateLoads = () => server.to('GET /api/state').length;
const names = () => sessions.value.map((s) => `${s.id}:${s.name}`).sort();

let state: AppState = stateOf({ boot: 'boot-1', seq: 5 });
server.routes['GET /api/state'] = () => state;

test('the first hello loads the whole state; what arrives meanwhile is applied after it, in order, only if newer than the state', async () => {
  const slow = later<AppState>();
  server.routes['GET /api/state'] = () => slow.promise;
  server.routes['GET /api/sessions'] = [summaryOf({ id: 'a', name: 'from the state' }), summaryOf({ id: 'x', name: 'goes' }), summaryOf({ id: 'y', name: 'from the state' })];
  void connect();
  await settle();
  assert.deepEqual(eventsAsked(), [''], 'a new tab asks from nowhere');
  assert.deepEqual(connection.value, { kind: 'open' });
  stream().send('hello', { seq: 5, boot: 'boot-1' });
  await settle();
  assert.equal(stateLoads(), 1);
  // While the state is on its way: one already in it, two newer.
  stream().send('session', summaryOf({ id: 'y', name: 'older than the state', updatedAt: 2 }), 4);
  stream().send('session', summaryOf({ id: 'a', name: 'newer', updatedAt: 3 }), 6);
  stream().send('session-removed', { id: 'x' }, 7);
  await settle();
  assert.equal(appState.value, null, 'nothing applied before the state is there');
  // The lists are asked after the state, so they already have what came before (as a server's do).
  server.routes['GET /api/sessions'] = [summaryOf({ id: 'a', name: 'newer', updatedAt: 3 }), summaryOf({ id: 'y', name: 'from the state' })];
  slow.resolve(state);
  await settle();
  assert.equal(appState.peek()?.boot, 'boot-1');
  assert.deepEqual(names(), ['a:newer', 'y:from the state'], 'the state, then 6 and 7 over it; 4 was already in it');
  // Live from now on.
  stream().send('session', summaryOf({ id: 'b', name: 'live', updatedAt: 4 }), 8);
  await settle();
  assert.deepEqual(names(), ['a:newer', 'b:live', 'y:from the state']);
  server.routes['GET /api/state'] = () => state;
});

test('a lost stream says when it retries; back, it catches up from the last event and loads the state once, not again for the same boot', async () => {
  stream().end();
  await settle();
  assert.deepEqual(connection.value, { kind: 'lost', retryIn: 1 });
  state = stateOf({ boot: 'boot-1', seq: 8 });
  server.routes['GET /api/sessions'] = [summaryOf({ id: 'a', name: 'newer', updatedAt: 3 }), summaryOf({ id: 'b', name: 'live', updatedAt: 4 })];
  // (y is gone on the server meanwhile.)
  retryNow();
  await settle();
  assert.equal(eventsAsked().at(-1), 'boot=boot-1&last=8', 'from the last event seen');
  assert.deepEqual(connection.value, { kind: 'open' });
  assert.equal(stateLoads(), 2, 'after a loss the state is read again once');
  stream().send('hello', { seq: 8, boot: 'boot-1' });
  await settle();
  assert.equal(stateLoads(), 2, 'the same server: the hello alone loads nothing');
  // The catch-up the server replays applies as live events.
  stream().send('session', summaryOf({ id: 'b', name: 'caught up', updatedAt: 5 }), 9);
  await settle();
  assert.deepEqual(names(), ['a:newer', 'b:caught up']);
});

test('a hello from a restarted server loads the whole state, and the next reconnect asks from that server', async () => {
  state = stateOf({ boot: 'boot-2', seq: 2 });
  server.routes['GET /api/sessions'] = [summaryOf({ id: 'c', name: 'after the restart' })];
  stream().send('hello', { seq: 2, boot: 'boot-2' });
  await settle();
  assert.equal(stateLoads(), 3);
  assert.deepEqual(names(), ['c:after the restart']);
  stream().end();
  await settle();
  assert.equal(connection.value.kind, 'lost');
  retryNow();
  await settle();
  assert.equal(eventsAsked().at(-1), 'boot=boot-2&last=2');
});

test('a reset reloads the state and only the chat on screen; the others stay as they are, one gone is dropped', async () => {
  const items = (id: string, text: string, seq: number) => ({ summary: summaryOf({ id, updatedAt: 10 }), items: [{ kind: 'user', id: `${id}-1`, text, origin: { kind: 'human' }, pending: false }], seq });
  server.routes['GET /api/sessions/*'] = (c: { path: string }) => items(c.path.split('/').pop()!, 'first', 2);
  await loadChat('a');
  await loadChat('b');
  // The session screen says its chat is on screen (test/web-layout.test.ts).
  const hideB = showChat('b');
  const loads = (id: string) => server.to(`GET /api/sessions/${id}`).length;
  server.routes['GET /api/sessions/*'] = (c: { path: string }) => items(c.path.split('/').pop()!, 'again', 3);
  const before = stateLoads();
  stream().send('reset');
  await settle();
  assert.equal(stateLoads(), before + 1);
  assert.deepEqual([loads('a'), loads('b')], [1, 2], 'only the one on screen');
  assert.equal(chats.value.b?.[0]?.kind === 'user' && chats.value.b[0].text, 'again');
  assert.equal(chats.value.a?.[0]?.kind === 'user' && chats.value.a[0].text, 'first', 'kept until it is opened');
  // The one on screen cannot be fetched any more: it goes.
  server.routes['GET /api/sessions/b'] = () => failure(404, 'not-found');
  stream().send('reset');
  await settle();
  assert.equal(chats.value.b, undefined);
  assert.ok(chats.value.a);
  delete server.routes['GET /api/sessions/b'];
  hideB();
});

const delta = (sessionId: string, text: string) => ({ sessionId, event: { type: 'text-delta', messageId: 'm1', text } });
const full = (sessionId: string, text: string) => ({ sessionId, event: { type: 'assistant', messageId: 'm1', blocks: [{ kind: 'text', text }], parentToolUseId: null } });
const answers = (id: string) => (chats.value[id] ?? []).filter((x) => x.kind === 'assistant').map((x) => `${x.text}${x.kind === 'assistant' && x.streaming ? '…' : ''}`);

test('a chat grows letter by letter and the full message takes the streamed text\'s place; a chat not loaded is left alone', async () => {
  stream().send('chat', delta('a', 'Hola'), 10);
  stream().send('chat', delta('a', ' mundo'), 11);
  await settle();
  assert.deepEqual(answers('a'), ['Hola mundo…']);
  stream().send('chat', full('a', 'Hola mundo.'), 12);
  await settle();
  assert.deepEqual(answers('a'), ['Hola mundo.']);
  stream().send('chat', delta('z', 'nobody has it open'), 13);
  await settle();
  assert.equal(chats.value.z, undefined, 'fetched whole when opened');
});

test('events that arrive while a chat loads are applied over its snapshot when newer; older ones are already in it', async () => {
  const slow = later<unknown>();
  server.routes['GET /api/sessions/d'] = () => slow.promise;
  const loading = loadChat('d');
  await settle();
  stream().send('chat', delta('d', 'in the snapshot'), 14);
  stream().send('chat', delta('d', 'after it'), 16);
  await settle();
  assert.equal(chats.value.d, undefined, 'nothing shown before its snapshot');
  slow.resolve({ summary: summaryOf({ id: 'd' }), items: [], seq: 15 });
  await loading;
  assert.deepEqual(answers('d'), ['after it…']);
  // A replay of what the snapshot had is not applied twice.
  stream().send('chat', delta('d', ' x'), 15);
  await settle();
  assert.deepEqual(answers('d'), ['after it…']);
  stream().send('chat', delta('d', ' y'), 17);
  await settle();
  assert.deepEqual(answers('d'), ['after it y…']);
  delete server.routes['GET /api/sessions/d'];
});

test('a message cut between two reads of the stream is applied once whole', async () => {
  const msg = `id: 18\nevent: session\ndata: ${JSON.stringify(summaryOf({ id: 'e', name: 'whole', updatedAt: 20 }))}\n\n`;
  stream().raw(msg.slice(0, 25));
  await settle();
  assert.ok(!sessions.value.some((s) => s.id === 'e'));
  stream().raw(msg.slice(25));
  await settle();
  assert.ok(sessions.value.some((s) => s.id === 'e' && s.name === 'whole'));
});

test('state events: settings and Ajustes merge into the state, a removed session takes its draft, a rebuilt page offers to reload', async () => {
  server.routes['POST /api/drafts/*'] = () => undefined;
  saveDraftLater('e', 'half written');
  stream().send('settings', { lang: 'en' }, 19);
  stream().send('ui', { sidebar: { collapsed: true, width: 200 }, context: { width: 360 } }, 20);
  stream().send('checks', [{ id: 'git', ok: false, required: true, version: null, detail: null }], 21);
  stream().send('self-update', { enabled: true, phase: 'idle', target: { sha: 'abc', behind: 1 }, last: null }, 22);
  stream().send('session-removed', { id: 'e' }, 23);
  await settle();
  assert.equal(appState.value?.lang, 'en');
  assert.equal(appState.value?.boot, 'boot-2', 'the rest of the state stays');
  assert.equal(appState.value?.ui.sidebar.collapsed, true);
  assert.equal(appState.value?.ui.context.width, 360, 'the panel\'s width comes whole, not dropped');
  assert.equal(appState.value?.checks[0]?.id, 'git');
  assert.equal(selfUpdate.value?.enabled, true);
  assert.ok(!sessions.value.some((s) => s.id === 'e'));
  // Past the moment the pending save would have gone out (the saver's debounce, plus some slack).
  await new Promise((r) => setTimeout(r, DRAFT_DELAY_MS + 200));
  assert.deepEqual(server.to('POST /api/drafts/e'), [], 'a save still pending must not bring its draft back');
  assert.equal(pageUpdated.value, false);
  stream().send('page', { page: 'page-1' }, 24);
  await settle();
  assert.equal(pageUpdated.value, false, 'the page this tab runs');
  stream().send('page', { page: 'page-2' }, 25);
  await settle();
  assert.equal(pageUpdated.value, true);
  // Whatever brings another page says the same; it never goes back by itself.
  receiveState({ ...appState.value!, page: 'page-1' });
  assert.equal(pageUpdated.value, true);
});

test('a worktree the server put in the trash waits behind the user\'s Deshacer, and its own Deshacer takes it back', async () => {
  const { showToast } = await import('../web/src/toast.ts');
  let undone = false;
  server.routes['POST /api/worktrees/untrash'] = () => undefined;
  showToast('Hecho', () => { undone = true; });
  stream().send('worktree-trashed', { repo: '/w/demo', path: '/w/demo-wt' }, 26);
  await settle();
  assert.equal(toast.value?.text, 'Hecho', 'the Deshacer the user may press stays');
  toast.value = null;
  await settle();
  assert.equal(undone, false);
  const trashed = toast.value as { text: string; undo?: () => Promise<void> } | null;
  assert.match(trashed?.text ?? '', /papelera|trash/i);
  await trashed!.undo!();
  assert.deepEqual(server.to('POST /api/worktrees/untrash').map((c) => c.body), [{ repo: '/w/demo', path: '/w/demo-wt' }]);
  toast.value = null;
});

test('a browser notice for a wait: never for the session on screen, only while the wait holds, and a click opens it', async () => {
  const shown: { title: string; tag?: string; onclick?: () => void; close(): void }[] = [];
  class FakeNotification {
    static permission = 'granted';
    onclick?: () => void;
    title: string; tag?: string;
    constructor(title: string, o: { tag?: string }) { this.title = title; this.tag = o.tag; shown.push(this); }
    close() {}
  }
  Object.assign(window, { Notification: FakeNotification });
  Object.assign(globalThis, { Notification: FakeNotification });
  window.focus = () => {};
  appState.value = { ...appState.value!, notifications: 'on' };
  const ask = { id: 'p1', ask: 'permission', toolName: 'Bash', input: {}, rule: null, createdAt: 1 };
  stream().send('session', summaryOf({ id: 'f', updatedAt: 30, asks: [ask as SessionSummary['asks'][number]] }), 27);
  location.hash = '#/session/f';
  await settle();
  stream().send('notify', { sessionId: 'f', askId: 'p1', title: 'f', body: 'Bash' }, 28);
  await settle();
  assert.equal(shown.length, 0, 'the session in front');
  location.hash = '#/your-turn';
  await settle();
  stream().send('notify', { sessionId: 'f', askId: 'gone', title: 'f', body: 'Bash' }, 29);
  await settle();
  assert.equal(shown.length, 0, 'replayed after it was answered');
  stream().send('notify', { sessionId: 'f', askId: 'p1', title: 'f', body: 'Bash' }, 30);
  await settle();
  assert.deepEqual(shown.map((n) => [n.title, n.tag]), [['f', 'p1']]);
  shown[0]!.onclick!();
  await settle();
  assert.equal(location.hash, '#/session/f');
  appState.value = { ...appState.value!, notifications: 'off' };
});

test('a reset on a live stream: each pending wait no tab notified gets its notice once; one told, in front or told by another tab, none', async (t0) => {
  const shown: { title: string; tag?: string; body?: string }[] = [];
  class FakeNotification {
    static permission = 'granted';
    onclick?: () => void;
    title: string; tag?: string; body?: string;
    constructor(title: string, o: { tag?: string; body?: string }) { this.title = title; this.tag = o.tag; this.body = o.body; shown.push(this); }
    close() {}
  }
  Object.assign(window, { Notification: FakeNotification });
  Object.assign(globalThis, { Notification: FakeNotification });
  appState.value = { ...appState.value!, notifications: 'on' };
  const ask = (id: string, kind: 'permission' | 'question' = 'permission') => ({ id, ask: kind, toolName: 'Bash', input: {}, rule: null, acceptEdits: false, createdAt: 1 }) as SessionSummary['asks'][number];
  // This connection's hello (the server sends it first; the tests before did not need it).
  stream().send('hello', { seq: 30, boot: 'boot-2' });
  localStorage.setItem('battuta.notified', '[]');
  // Its notice went out (and was shown): told.
  stream().send('session', summaryOf({ id: 'g', name: 'Told', updatedAt: 40, asks: [ask('g1')] }), 31);
  stream().send('notify', { sessionId: 'g', askId: 'g1', title: 'Told', body: 'Bash' }, 32);
  // Its session event went out, its notice was the one dropped: still notified.
  stream().send('session', summaryOf({ id: 'l', name: 'Notice lost', updatedAt: 40, asks: [ask('l1')] }), 33);
  await settle();
  assert.deepEqual(shown.map((n) => n.tag), ['g1']);
  // Another tab of this browser already had the notice of k1.
  localStorage.setItem('battuta.notified', JSON.stringify([...JSON.parse(localStorage.getItem('battuta.notified')!), 'k1']));
  location.hash = '#/session/h';
  await settle();
  const missed = [
    summaryOf({ id: 'g', name: 'Told', updatedAt: 41, asks: [ask('g1')] }),
    summaryOf({ id: 'l', name: 'Notice lost', updatedAt: 41, asks: [ask('l1')] }),
    summaryOf({ id: 'm', name: 'Missed', updatedAt: 41, asks: [ask('m1'), ask('m2', 'question')] }),
    summaryOf({ id: 'h', name: 'In front', updatedAt: 41, asks: [ask('h1')] }),
    summaryOf({ id: 'k', name: 'Other tab', updatedAt: 41, asks: [ask('k1')] }),
  ];
  server.routes['GET /api/sessions'] = missed;
  state = stateOf({ boot: 'boot-2', seq: 40, notifications: 'on' });
  stream().send('reset');
  await settle();
  assert.deepEqual(shown.slice(1).map((n) => [n.title, n.tag]), [['Notice lost', 'l1'], ['Missed', 'm1'], ['Missed', 'm2']]);
  assert.deepEqual(shown.slice(2).map((n) => n.body), [t.value('notify.permission', { tool: 'Bash' }), t.value('notify.question')]);
  // Another reset: nothing again, in this tab or (through localStorage) in another.
  stream().send('reset');
  await settle();
  assert.equal(shown.length, 4);
  assert.ok(['l1', 'm1', 'm2', 'h1'].every((id) => (JSON.parse(localStorage.getItem('battuta.notified')!) as string[]).includes(id)));
  // A reset on reconnecting (before the hello) repeats nothing: while no tab listened, the server
  // showed its own; and a later reset does not tell those again either.
  server.routes['GET /api/sessions'] = [...missed, summaryOf({ id: 'n', name: 'While away', updatedAt: 41, asks: [ask('n1')] })];
  stream().end();
  await settle();
  retryNow();
  await settle();
  stream().send('reset');
  stream().send('hello', { seq: 40, boot: 'boot-2' });
  await settle();
  assert.equal(shown.length, 4);
  assert.ok(sessions.value.some((x) => x.id === 'n'), 'the state was read again');
  stream().send('reset');
  await settle();
  assert.equal(shown.length, 4, 'n1 was told by the server');
  // Without localStorage (a private mode): what the tab knew before the reset counts as told.
  const storage = Object.getPrototypeOf(localStorage) as Storage;
  t0.mock.method(storage, 'setItem', () => { throw new Error('private mode'); });
  t0.mock.method(storage, 'getItem', () => null);
  server.routes['GET /api/sessions'] = [...missed, summaryOf({ id: 'n', name: 'While away', updatedAt: 41, asks: [ask('n1')] }), summaryOf({ id: 'p', name: 'Private', updatedAt: 41, asks: [ask('p9')] })];
  stream().send('reset');
  await settle();
  assert.deepEqual(shown.slice(4).map((n) => n.tag), ['p9'], 'only the one it did not know (h1 is in front)');
  t0.mock.restoreAll();
  appState.value = { ...appState.value!, notifications: 'off' };
  location.hash = '#/your-turn';
  await settle();
});

test('a file shown while its chat is on screen is seen in the chat only as it comes: never when replayed after a reconnect', async () => {
  const { userActed } = await import('../web/src/user-acted.ts');
  server.routes['POST /api/deliverables/state'] = { before: [] };
  const glimpses = () => server.to('POST /api/deliverables/state').map((c) => c.body);
  location.hash = '#/session/s1';
  await settle();
  userActed.value = true;
  const from = glimpses().length;
  stream().end();
  await settle();
  retryNow();
  await settle();
  // What the server replays comes before its hello.
  stream().send('deliverables', { id: 'old', sessionId: 's1' }, 41);
  stream().send('hello', { seq: 41, boot: appState.value!.boot });
  await settle();
  await settle();
  assert.deepEqual(glimpses().slice(from), [], 'a replay is not a chat watched');
  const reads = server.to('GET /api/deliverables').length;
  stream().send('deliverables', { id: 'new', sessionId: 's1' }, 42);
  await settle();
  assert.deepEqual(glimpses().slice(from), [{ ids: ['new'], action: 'glimpsed' }]);
  assert.ok(server.to('GET /api/deliverables').length > reads, 'and what Te toca shows is read again');
  assert.equal(server.to('GET /api/deliverables').at(-1)!.query.get('pending'), '1');
  location.hash = '#/your-turn';
  await settle();
});

test('two loads of one chat at once are one load: one request, and what arrives meanwhile is kept (BUG-10)', async () => {
  const slow = later<unknown>();
  server.routes['GET /api/sessions/h'] = () => slow.promise;
  const asked = server.to('GET /api/sessions/h').length;
  const one = loadChat('h');
  const two = loadChat('h');
  await settle();
  assert.equal(server.to('GET /api/sessions/h').length - asked, 1, 'one request in flight');
  stream().send('chat', delta('h', 'while loading'), 50);
  await settle();
  slow.resolve({ summary: summaryOf({ id: 'h' }), items: [], seq: 49 });
  await Promise.all([one, two]);
  assert.deepEqual(answers('h'), ['while loading…'], 'the event that came meanwhile is not lost');
  delete server.routes['GET /api/sessions/h'];
});

test('a refresh never puts an event older than the lists over them; one that comes while they load still applies (BUG-20)', async () => {
  const slowState = later<AppState>();
  const slowList = later<SessionSummary[]>();
  server.routes['GET /api/state'] = () => slowState.promise;
  server.routes['GET /api/sessions'] = () => slowList.promise;
  stream().send('reset', {});
  await settle();
  // While the state is asked: a summary the lists will have newer.
  stream().send('session', summaryOf({ id: 'k', name: 'old', updatedAt: 51 }), 51);
  await settle();
  slowState.resolve({ ...state, seq: 50 });
  await settle();
  // While the lists load: a summary newer than them.
  stream().send('session', summaryOf({ id: 'm', name: 'newest', updatedAt: 53 }), 53);
  await settle();
  slowList.resolve([summaryOf({ id: 'k', name: 'from the list', updatedAt: 52 }), summaryOf({ id: 'm', name: 'from the list', updatedAt: 52 })]);
  await settle();
  await settle();
  assert.equal(sessions.value.find((s) => s.id === 'k')?.name, 'from the list', 'the older event does not win');
  assert.equal(sessions.value.find((s) => s.id === 'm')?.name, 'newest', 'the newer one does');
  server.routes['GET /api/state'] = () => state;
});

test('a live event that cannot be read or applied is left out: the next ones apply, the state is asked again, and the stream stays open', async () => {
  server.routes['GET /api/sessions'] = [];
  const error = mock.method(console, 'error', () => {});
  try {
    const opened = server.to('GET /api/events').length;
    // Not JSON: it cannot be read.
    let loads = stateLoads();
    stream().raw('id: 60\nevent: session\ndata: {not json\n\n');
    await settle();
    stream().send('session', summaryOf({ id: 'n', name: 'after the bad one', updatedAt: 61 }), 61);
    await settle();
    await settle();
    assert.equal(sessions.value.find((s) => s.id === 'n')?.name, 'after the bad one', 'the next event applies');
    assert.equal(stateLoads() - loads, 1, 'the whole state is asked again, once');
    // Read, but applying it throws (a summary that is not one).
    loads = stateLoads();
    stream().send('session', null, 62);
    await settle();
    stream().send('session', summaryOf({ id: 'p', name: 'after the second', updatedAt: 63 }), 63);
    await settle();
    await settle();
    assert.equal(sessions.value.find((s) => s.id === 'p')?.name, 'after the second');
    assert.equal(stateLoads() - loads, 1);
    assert.equal(server.to('GET /api/events').length, opened, 'never a reconnect, so never the same event again');
    assert.deepEqual(connection.value, { kind: 'open' });
    assert.ok(error.mock.callCount() >= 2, 'each one is said in the console');
  } finally { error.mock.restore(); }
});

test('a routines event keeps this page\'s editing and reads the list again', async () => {
  const { routinesView } = await import('../web/src/routines.ts');
  routinesView.value = { routines: [{ id: 'r1', name: 'antes', editing: { sessionId: 's1' } }], scheduled: [], proposals: [], attention: [] } as never;
  server.routes['GET /api/routines'] = { routines: [{ id: 'r1', name: 'después', editing: { sessionId: 's1' } }], scheduled: [], proposals: [], attention: [] };
  const before = server.to('GET /api/routines').length;
  stream().send('routines', { routines: [{ id: 'r1', name: 'después', editing: null }], scheduled: [], proposals: [], attention: [] }, 20_000);
  await settle();
  assert.equal(routinesView.value.routines[0]!.name, 'después', 'the event, applied');
  assert.deepEqual(routinesView.value.routines[0]!.editing, { sessionId: 's1' }, 'its editing, kept: another tab learns nothing of it');
  assert.ok(server.to('GET /api/routines').length > before, 'and the list is read again, for the draft that opened or closed');
});

test('a mail-draft event bumps the drafts tick, and nothing else', async () => {
  const { mailDraftsTick } = await import('../web/src/mail.ts');
  const before = mailDraftsTick.value;
  stream().send('mail-draft', { id: 'd1' }, 20_001);
  await settle();
  assert.equal(mailDraftsTick.value, before + 1);
  assert.equal(server.to('GET /api/mail/inbox').length, 0, 'the unread count is not what changed');
});

test('a mail-move-failed event says the server refused and refreshes the mail', async () => {
  const { mailLive } = await import('../web/src/mail.ts');
  appState.value = { ...appState.value!, person: 'p1' };
  const before = mailLive.value;
  toast.value = null;
  stream().send('mail-move-failed', { person: 'p1', account: 'a1', label: 'spam', moved: 0, failed: 1, error: 'unsupported' }, 20_002);
  await settle();
  const shown = toast.value as { text: string } | null;
  assert.equal(shown?.text, 'No se pudo mover el correo en el buzón; sigue con su etiqueta en Battuta.');
  assert.equal(mailLive.value, before + 1);
  toast.value = null;
});

test('a mail-move-failed notice reaches only its person, says how many moved, and is not repeated on a reconnect', async () => {
  appState.value = { ...appState.value!, person: 'p1' };
  toast.value = null;
  stream().send('mail-move-failed', { person: 'p2', account: 'a1', label: 'spam', moved: 1, failed: 1, error: 'imap' }, 20_100);
  await settle();
  assert.equal(toast.value, null, 'another person\'s move says nothing here');

  stream().send('mail-move-failed', { person: 'p1', account: 'a1', label: 'spam', moved: 2, failed: 1, error: 'imap' }, 20_101);
  await settle();
  const shown = toast.value as { text: string } | null;
  assert.equal(shown?.text, 'Se movió una parte: 2 mensajes; 1 no se pudieron mover y siguen con su etiqueta en Battuta.');
  toast.value = null;

  // The stream drops with the event unseen; the replay before the hello must not tell it again.
  state = { ...state, person: 'p1' };
  stream().end();
  await settle();
  retryNow();
  await settle();
  toast.value = null;
  stream().send('mail-move-failed', { person: 'p1', account: 'a1', label: 'spam', moved: 2, failed: 1, error: 'imap' }, 20_102);
  await settle();
  assert.equal(toast.value, null, 'a replayed event is not a new notice');
  stream().send('hello', { seq: 20_103, boot: 'boot-2' });
  await settle();
});

const said = (id: string, text: string) => ({ kind: 'user', id, text, origin: { kind: 'human' }, pending: false });
const userTexts = (id: string) => (chats.value[id] ?? []).flatMap((x) => (x.kind === 'user' ? [x.text] : []));
/** A lost stream, back: the tab reconnects and reads the whole state again. */
async function reconnect(): Promise<void> {
  stream().end();
  await settle();
  retryNow();
  await settle();
}

test('a chat on screen in a project page gets back the message it missed during a reconnect, not only one under #/session', async () => {
  server.routes['GET /api/sessions'] = [summaryOf({ id: 'pa', updatedAt: 100 })];
  server.routes['GET /api/sessions/pa'] = { summary: summaryOf({ id: 'pa', updatedAt: 100 }), items: [], seq: 20_010 };
  location.hash = '#/project/p1/sessions?session=pa';
  await settle();
  const hide = showChat('pa');
  await loadChat('pa');
  // While the tab was away the person's message went out; the server's state already has it.
  state = stateOf({ boot: 'boot-2', seq: 20_020 });
  server.routes['GET /api/sessions/pa'] = { summary: summaryOf({ id: 'pa', updatedAt: 101 }), items: [said('pa-1', 'sent while away')], seq: 20_020 };
  await reconnect();
  stream().send('hello', { seq: 20_020, boot: 'boot-2' });
  await settle();
  await settle();
  assert.deepEqual(userTexts('pa'), ['sent while away']);
  hide();
});

test('after a restart the chats loaded take the new server\'s events, whose numbers start again from 0', async () => {
  // One loaded and on screen, one loaded and left in the background.
  const hide = showChat('pa');
  server.routes['GET /api/sessions/pb'] = { summary: summaryOf({ id: 'pb', updatedAt: 100 }), items: [], seq: 20_030 };
  await loadChat('pb');
  state = stateOf({ boot: 'boot-3', seq: 3 });
  server.routes['GET /api/sessions'] = [summaryOf({ id: 'pa', updatedAt: 102 }), summaryOf({ id: 'pb', updatedAt: 102 })];
  server.routes['GET /api/sessions/pa'] = { summary: summaryOf({ id: 'pa', updatedAt: 102 }), items: [said('pa-1', 'sent while away')], seq: 3 };
  await reconnect();
  stream().send('hello', { seq: 3, boot: 'boot-3' });
  await settle();
  await settle();
  stream().send('chat', delta('pa', 'on screen'), 4);
  stream().send('chat', delta('pb', 'in the background'), 5);
  await settle();
  assert.deepEqual(answers('pa'), ['on screen…']);
  assert.deepEqual(answers('pb'), ['in the background…'], 'not taken for one already seen by the old server');
  hide();
});

test('a list that fails to load during a refresh loses neither the events that wait nor the chat on screen', async () => {
  const hide = showChat('pa');
  const slowList = later<SessionSummary[]>();
  server.routes['GET /api/sessions'] = () => slowList.promise;
  server.routes['GET /api/routines'] = () => failure(500, 'broken');
  server.routes['GET /api/sessions/pa'] = { summary: summaryOf({ id: 'pa', updatedAt: 103 }), items: [said('pa-2', 'after the reset')], seq: 10 };
  state = stateOf({ boot: 'boot-3', seq: 8 });
  stream().send('reset');
  await settle();
  // While the lists load: an answer begins.
  stream().send('chat', delta('pa', 'while the lists load'), 11);
  await settle();
  slowList.resolve([summaryOf({ id: 'pa', updatedAt: 103 })]);
  await settle();
  await settle();
  assert.deepEqual(userTexts('pa'), ['after the reset'], 'the chat on screen is fetched again');
  assert.deepEqual(answers('pa'), ['while the lists load…'], 'and the event that waited is applied over it');
  stream().send('chat', delta('pa', ', live'), 12);
  await settle();
  assert.deepEqual(answers('pa'), ['while the lists load, live…'], 'the stream goes on');
  delete server.routes['GET /api/routines'];
  hide();
});

test('a chat on screen that fails to load again keeps what it shows and is fetched again with its next event', async () => {
  const hide = showChat('pa');
  server.routes['GET /api/sessions'] = [summaryOf({ id: 'pa', updatedAt: 104 })];
  server.routes['GET /api/sessions/pa'] = () => failure(503, 'restarting');
  state = stateOf({ boot: 'boot-3', seq: 20 });
  stream().send('reset');
  await settle();
  await settle();
  assert.deepEqual(userTexts('pa'), ['after the reset'], 'kept, not dropped');
  server.routes['GET /api/sessions/pa'] = { summary: summaryOf({ id: 'pa', updatedAt: 105 }), items: [said('pa-2', 'after the reset'), said('pa-3', 'missed')], seq: 21 };
  stream().send('chat', delta('pa', 'next'), 22);
  await settle();
  await settle();
  assert.deepEqual(userTexts('pa'), ['after the reset', 'missed'], 'what it missed comes back');
  assert.deepEqual(answers('pa'), ['next…'], 'with the event that brought it');
  stream().send('chat', delta('pa', ' one'), 23);
  await settle();
  assert.deepEqual(answers('pa'), ['next one…']);
  hide();
});

test('a mail notice says the sender and the subject, never the body; the mail screen in front gets none; its click opens the thread', async () => {
  const shown: Array<{ title: string; body?: string; tag?: string; onclick?: () => void }> = [];
  class FakeNotification {
    static permission = 'granted';
    onclick?: () => void;
    title: string; body?: string; tag?: string;
    constructor(title: string, o: { body?: string; tag?: string }) { this.title = title; this.body = o.body; this.tag = o.tag; shown.push(this); }
    close() {}
  }
  Object.assign(window, { Notification: FakeNotification });
  Object.assign(globalThis, { Notification: FakeNotification });
  window.focus = () => {};
  appState.value = { ...appState.value!, notifications: 'on' };
  const notice = { account: 'a1', kind: 'important', count: 2, from: 'Bea <bea@example.com>', subject: 'Factura de noviembre', message: 'm-mail', at: 1 };
  location.hash = '#/mail';
  await settle();
  stream().send('mail-notices', notice, 900);
  await settle();
  assert.equal(shown.length, 0, 'the mail screen is already in front');
  location.hash = '#/your-turn';
  await settle();
  stream().send('mail-notices', notice, 901);
  await settle();
  assert.deepEqual(shown.map((n) => [n.title, n.body]), [['2 correos importantes', 'Bea <bea@example.com> — Factura de noviembre']]);
  assert.equal(shown[0]!.tag, 'mail-a1');
  assert.equal(JSON.stringify(shown[0]).includes('Line '), false, 'no line of the body ever travels');
  shown[0]!.onclick!();
  await settle();
  assert.equal(location.hash, '#/mail/m-mail');
  // One message: the sender is the title and the subject the body.
  location.hash = '#/your-turn';
  await settle();
  stream().send('mail-notices', { ...notice, count: 1, subject: 'Una factura' }, 902);
  await settle();
  assert.deepEqual(shown[1] && [shown[1]!.title, shown[1]!.body], ['Bea <bea@example.com>', 'Una factura']);
  appState.value = { ...appState.value!, notifications: 'off' };
});

test('a scheduled run that failed: one notice per run, whatever tabs or replays bring it again; the routine in front gets none; its click opens the run', async () => {
  const shown: Array<{ title: string; body?: string; tag?: string; onclick?: () => void }> = [];
  class FakeNotification {
    static permission = 'granted';
    onclick?: () => void;
    title: string; body?: string; tag?: string;
    constructor(title: string, o: { body?: string; tag?: string }) { this.title = title; this.body = o.body; this.tag = o.tag; shown.push(this); }
    close() {}
  }
  Object.assign(window, { Notification: FakeNotification });
  Object.assign(globalThis, { Notification: FakeNotification });
  window.focus = () => {};
  appState.value = { ...appState.value!, notifications: 'on' };
  const failed = { sessionId: '', askId: 'routine-run-1', title: 'Informe', body: 'Ha fallado', routineId: 'r1', runId: 'run-1' };
  // Its routine's runs on screen: nothing covers it, and it counts as told.
  location.hash = '#/routines/r-r1?tab=runs';
  await settle();
  stream().send('notify', failed, 950);
  await settle();
  assert.equal(shown.length, 0, 'the routine is in front');
  location.hash = '#/your-turn';
  await settle();
  stream().send('notify', failed, 951);
  await settle();
  assert.equal(shown.length, 0, 'told once already: a replay or another tab does not repeat it');
  const other = { ...failed, askId: 'routine-run-2', runId: 'run-2', body: 'Espera tu permiso para su código' };
  stream().send('notify', other, 952);
  stream().send('notify', other, 953);
  await settle();
  assert.deepEqual(shown.map((n) => [n.title, n.body, n.tag]), [['Informe', 'Espera tu permiso para su código', 'routine-run-2']], 'one notice for the run');
  shown[0]!.onclick!();
  await settle();
  assert.equal(location.hash, '#/routines/r-r1?tab=runs&run=run-2', 'its click opens the run on the routine\'s runs');
  // Turned off: nothing.
  appState.value = { ...appState.value!, notifications: 'off' };
  stream().send('notify', { ...failed, askId: 'routine-run-3', runId: 'run-3' }, 954);
  await settle();
  assert.equal(shown.length, 1);
});

test('signed out on the stream: no retry loop, the locked view takes over', async () => {
  server.routes['GET /api/events'] = () => failure(401, 'signed-out');
  stream().end();
  await settle();
  assert.equal(connection.value.kind, 'lost');
  retryNow();
  await settle();
  assert.equal(connection.value.kind, 'lost', 'left as it was: nothing counts down again');
  const asked = eventsAsked().length;
  const lost = connection.value;
  // Past one tick of the back-off countdown (1 s, also its shortest wait): a countdown running would
  // have replaced the connection state with a new «retry in», or tried again.
  await new Promise((r) => setTimeout(r, backoffSeconds(0) * 1000 + 100));
  assert.equal(eventsAsked().length, asked, 'no new attempt');
  assert.equal(connection.value, lost, 'no countdown either');
});
