import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { toolItem } from './claude-tool.ts';
import type { ChatItem } from '../src/shared/chat.ts';

/**
 * A tile's lines in Sesiones' control room (issue 189): the last things its session did, from
 * Battuta's own chat items — the same for Claude Code and OpenCode, a call named by the neutral view
 * the chat draws by — and how the page keeps them: one request when the room opens, then the live
 * chat events every tab already gets, in order, only for the tiles' sessions, dropped when the room
 * leaves the screen. Outside sessions are read again from their transcripts every few seconds.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState } = await import('../web/src/store.ts');
const { linesOf } = await import('../web/src/room-lines.ts');
const { roomTails, watchRoom, unwatchRoom, roomChatEvent, OUTSIDE_EVERY_MS } = await import('../web/src/room-tails.ts');
appState.value = stateOf({ lang: 'es' });

const cwd = '/w/tienda';
beforeEach(() => { unwatchRoom(); server.calls.length = 0; });

test('Claude Code\'s calls: what each works on, a failure in its own words, a message, the end; the newest last', () => {
  const items: ChatItem[] = [
    toolItem('r1', 'Read', { file_path: '/w/tienda/src/a.ts' }),
    toolItem('b1', 'Bash', { command: 'node scripts/test.ts --only win', description: 'Run the win tests' }, { text: 'EPERM rename\nmore', isError: true }),
    { kind: 'user', id: 'u1', text: 'revisa el caso nuevo', origin: 'peer', fromName: 'Coordinadora', pending: false },
    { kind: 'assistant', id: 'a1', text: 'Hecho el primer bloque.\nAhora el segundo.', streaming: false },
    { kind: 'turn', id: 't1', ok: true, subtype: 'success', costUsd: 0.1, durationMs: 1 },
  ];
  const lines = linesOf(items, cwd);
  assert.deepEqual(lines.map((l) => l.text), ['src/a.ts', 'EPERM rename', 'revisa el caso nuevo', 'Hecho el primer bloque.', '']);
  assert.equal(lines[1]!.tone, 'error');
  assert.equal(lines[2]!.tag, '← Coordinadora');
  assert.equal(lines[2]!.tone, 'peer');
  assert.equal(lines[4]!.tag, 'Acabó');
});

test('OpenCode\'s calls read the same, by the neutral view, not by the tool\'s own name', () => {
  const items: ChatItem[] = [
    { kind: 'tool', id: 'o1', name: 'read', input: { filePath: '/w/tienda/src/b.ts' }, toolCall: { kind: 'read', title: 'read', locations: [{ path: '/w/tienda/src/b.ts' }] }, running: false, result: { text: 'ok', isError: false } },
    { kind: 'tool', id: 'o2', name: 'bash', input: { command: 'npm test' }, toolCall: { kind: 'execute', title: 'bash', detail: { command: 'npm test' } }, running: true },
  ];
  assert.deepEqual(linesOf(items, cwd).map((l) => l.text), ['src/b.ts', 'npm test']);
});

test('six at most; a subagent\'s own calls stay out', () => {
  const items: ChatItem[] = [
    ...Array.from({ length: 9 }, (_, i) => toolItem(`r${i}`, 'Read', { file_path: `/w/tienda/f${i}.ts` })),
    { ...toolItem('in', 'Read', { file_path: '/w/tienda/dentro.ts' }), parentToolUseId: 'ag' },
  ];
  const lines = linesOf(items, cwd);
  assert.equal(lines.length, 6);
  assert.equal(lines.at(-1)!.text, 'f8.ts');
});

test('the tails start from one request, then follow the live events in order; others\' events and letter-by-letter text are ignored', async () => {
  let release!: () => void;
  const answered = new Promise<void>((r) => { release = r; });
  server.routes['GET /api/session-tails'] = async () => { await answered; return { seq: 10, tails: { s1: [toolItem('r0', 'Read', { file_path: '/w/tienda/x.ts' })] } }; };
  watchRoom(['s1'], []);
  // Arrive while the tail is on its way: one older than it (already in it), one newer.
  roomChatEvent('s1', { type: 'assistant', messageId: 'old', parentToolUseId: null, blocks: [{ kind: 'text', text: 'viejo' }] } as never, 9);
  roomChatEvent('s1', { type: 'assistant', messageId: 'new', parentToolUseId: null, blocks: [{ kind: 'text', text: 'nuevo' }] } as never, 11);
  release();
  await settle();
  const texts = () => linesOf(roomTails.value.s1 ?? [], cwd).map((l) => l.text);
  assert.deepEqual(texts(), ['x.ts', 'nuevo']);
  assert.equal(server.to('GET /api/session-tails')[0]!.query.get('ids'), 's1');
  roomChatEvent('s1', { type: 'text-delta', messageId: 'd', text: 'letra' } as never, 12);
  roomChatEvent('otra', { type: 'assistant', messageId: 'z', parentToolUseId: null, blocks: [{ kind: 'text', text: 'ajeno' }] } as never, 13);
  assert.deepEqual(texts(), ['x.ts', 'nuevo'], 'neither letter by letter nor another session\'s');
  assert.equal(roomTails.value.otra, undefined);
  unwatchRoom();
  assert.deepEqual(roomTails.value, {}, 'the room left: nothing kept');
});

test('outside sessions: read again every few seconds while the room is open, and no more once it leaves', async () => {
  server.routes['GET /api/external-tails'] = { tails: { x1: [toolItem('e1', 'Edit', { file_path: '/w/tienda/y.ts', old_string: 'a', new_string: 'b' })] } };
  server.routes['GET /api/session-tails'] = { seq: 0, tails: {} };
  watchRoom([], ['x1']);
  await settle();
  assert.equal(server.to('GET /api/external-tails').length, 1);
  assert.deepEqual(linesOf(roomTails.value.x1 ?? [], cwd).map((l) => l.text), ['y.ts']);
  mock.timers.tick(OUTSIDE_EVERY_MS);
  await settle();
  assert.equal(server.to('GET /api/external-tails').length, 2);
  unwatchRoom();
  mock.timers.tick(OUTSIDE_EVERY_MS * 3);
  await settle();
  assert.equal(server.to('GET /api/external-tails').length, 2, 'not read once the room left');
});

test('two items with one id in a cut tail (a turn named by counting turns) still draw as distinct lines', () => {
  const turn = { kind: 'turn', id: 'turn-21', ok: true, subtype: 'success', costUsd: 0, durationMs: 1 } as const;
  const keys = linesOf([turn, { kind: 'assistant', id: 'a1', text: 'otra', streaming: false }, turn, turn], cwd).map((l) => l.key);
  assert.equal(new Set(keys).size, keys.length, `unique keys: ${keys.join(', ')}`);
});

test('an event already in the tail never goes in twice: its seq is at or below the one the tail was taken at, per session', async () => {
  server.routes['GET /api/session-tails'] = { seq: 30, seqs: { s1: 20 }, tails: { s1: [toolItem('r0', 'Read', { file_path: '/w/tienda/x.ts' })] } };
  watchRoom(['s1'], []);
  await settle();
  const texts = () => linesOf(roomTails.value.s1 ?? [], cwd).map((l) => l.text);
  // Replayed after a refresh, or taken with the tail: dropped. Newer than its own seq: applied.
  roomChatEvent('s1', { type: 'assistant', messageId: 'dup', parentToolUseId: null, blocks: [{ kind: 'text', text: 'repetido' }] } as never, 20);
  roomChatEvent('s1', { type: 'assistant', messageId: 'n', parentToolUseId: null, blocks: [{ kind: 'text', text: 'nuevo' }] } as never, 21);
  assert.deepEqual(texts(), ['x.ts', 'nuevo'], 'the per-session seq counts, not the request\'s');
});

test('after the page asks for its whole state again, the tails are asked again; a late older answer is dropped', async () => {
  const { reseedRoom } = await import('../web/src/room-tails.ts');
  let n = 0;
  const releases: (() => void)[] = [];
  server.routes['GET /api/session-tails'] = async () => {
    const mine = ++n;
    await new Promise<void>((r) => releases.push(r));
    return { seq: mine * 10, tails: { s1: [toolItem(`r${mine}`, 'Read', { file_path: `/w/tienda/v${mine}.ts` })] } };
  };
  watchRoom(['s1'], []);
  await settle();
  reseedRoom();
  await settle();
  assert.equal(server.to('GET /api/session-tails').length, 2, 'asked again');
  releases[1]!();
  await settle();
  releases[0]!();
  await settle();
  assert.deepEqual(linesOf(roomTails.value.s1 ?? [], cwd).map((l) => l.text), ['v2.ts'], 'the newer answer stays');
});
