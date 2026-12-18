import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { parseSse, type SseMessage } from '../web/src/sse.ts';
import type { DeliverablesView, SessionSummary } from '../src/shared/api.ts';
import { fakeDisk } from './fake-disk.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * The whole journey of a session over the server's public door: start Battuta, launch a session as
 * the page does, see and answer the permission it asks through the page's live events, find its
 * deliverable, close it, and stop Battuta.
 *
 * It is the safety net for ARC-03, the split of src/wiring.ts into lifecycle phases: it has to keep
 * passing unchanged while that file is rearranged, so it goes only through HTTP routes, the event
 * stream and the shared types, never through wiring's own parts. No browser: its engine is the fake
 * one, and every wait is for the real condition (test/until.ts), never a fixed time.
 */

const TURN = 'write the report and show it to me';
const DOCUMENT = '# Report\n\nEverything is in order.\n';

test('the journey of a session: launch, answer a permission, deliver a file, close it, and stop Battuta', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'proyecto');
  await mkdir(work, { recursive: true });
  const home = join(dir, 'home');
  const engine = new FakeEngine({
    turns: {
      [TURN]: [
        { permission: { toolName: 'Bash', input: { command: 'wc -l informe.md' } } },
        { files: { 'informe.md': Buffer.from(DOCUMENT).toString('base64') } },
        { show: { path: 'informe.md', caption: 'The report' } },
        { text: 'Here it is.' },
      ],
    },
  }, fakeDisk);
  let shutdowns = 0;
  let app: Awaited<ReturnType<typeof createApp>> | null = null;
  let stopStream: (() => Promise<void>) | null = null;
  let closed = false;
  try {
    app = await createApp({
      // The language fixed, and every folder its own: nothing of this run touches the person's data.
      env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8', BATTUTA_SECRETS: 'env' },
      port: 0, webRoot: dir, engine, onShutdown: () => { shutdowns++; },
    });
    const base = `http://127.0.0.1:${app.port}`;
    const token = app.token;
    // As the page signs in: a one-time code from the CLI, then its session for every request.
    const master = (path: string) => fetch(`${base}${path}`, { method: 'POST', headers: { 'x-battuta-token': token, 'content-type': 'application/json' }, body: '{}' });
    const { code } = (await (await master('/api/open-code')).json()) as { code: string };
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    assert.equal(login.status, 200);
    const { session } = (await login.json()) as { session: string };
    const headers = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const get = (path: string) => fetch(`${base}${path}`, { headers });

    // The page's live stream, read with the page's own parser: session summaries come as `session`
    // events, and the ask card is one of their `asks`.
    const ac = new AbortController();
    const messages: SseMessage[] = [];
    const summaries = new Map<string, SessionSummary>();
    const stream = await fetch(`${base}/api/events`, { headers: { 'x-battuta-session': session }, signal: ac.signal });
    assert.equal(stream.headers.get('content-type'), 'text/event-stream');
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let rest = '';
    const pump = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          const parsed = parseSse(rest + decoder.decode(value, { stream: true }));
          rest = parsed.rest;
          messages.push(...parsed.messages);
          for (const m of parsed.messages) if (m.event === 'session') {
            const summary = JSON.parse(m.data) as SessionSummary;
            summaries.set(summary.id, summary);
          }
        }
      } catch { /* the test aborted the stream */ }
    })();
    stopStream = async () => { ac.abort(); await pump; };
    await until(() => messages.some((m) => m.event === 'hello'), 'the page’s event stream to open');

    // Launch from a project, as the page does.
    assert.equal((await post('/api/projects', { path: work })).status, 201);
    const made = await post('/api/sessions', { cwd: work, text: TURN, permissionMode: 'default' });
    assert.equal(made.status, 201);
    const { id } = (await made.json()) as { id: string };

    // The permission reaches the page as a live summary, and its snapshot carries the same card.
    await until(() => summaries.get(id)?.asks.length === 1, 'the permission request on the page stream');
    const asking = summaries.get(id)!;
    assert.equal(asking.state, 'requires_action');
    const ask = asking.asks[0]!;
    assert.deepEqual([ask.ask, ask.toolName], ['permission', 'Bash']);
    assert.equal(ask.input.command, 'wc -l informe.md');
    const snapshot = (await (await get(`/api/sessions/${id}`)).json()) as { summary: SessionSummary };
    assert.equal(snapshot.summary.asks[0]?.id, ask.id, 'the page’s snapshot has the request its stream announced');

    // The page answers it; the fake engine gets the decision and its turn goes on.
    const answered = await post(`/api/sessions/${id}/asks/${ask.id}`, { kind: 'permission', decision: 'allow' });
    assert.equal(answered.status, 200);

    // The file the session showed is a delivered row of Entregables, with its kept copy.
    const tray = async () => (await (await get('/api/deliverables')).json()) as DeliverablesView;
    const rowOf = async () => (await tray()).delivered.find((r) => r.sessionId === id && r.path === join(work, 'informe.md'));
    await until(async () => (await rowOf()) !== undefined, 'the deliverable in Entregables');
    const row = (await rowOf())!;
    assert.equal(row.rel, 'informe.md');
    assert.equal(row.caption, 'The report');
    assert.equal(row.marked, true);
    assert.equal(row.exists, true);
    assert.equal(row.kept, true);
    assert.equal(row.open?.kind, 'deliverable');
    // The answered turn ended, with no card left in the page's view.
    await until(() => summaries.get(id)?.state === 'idle' && summaries.get(id)?.asks.length === 0, 'the answered turn to end');

    // Closing it: the page's card says closed, and sessions.json keeps it that way.
    assert.equal((await post(`/api/sessions/${id}/close`)).status, 204);
    await until(() => summaries.get(id)?.status === 'closed', 'the closed session on the page stream');
    const savedView = (await (await get(`/api/sessions/${id}`)).json()) as { summary: SessionSummary };
    assert.deepEqual([savedView.summary.status, savedView.summary.state], ['closed', 'closed']);
    await until(async () => {
      const saved = JSON.parse(await readFile(join(home, 'sessions.json'), 'utf8')) as { sessions: { id: string; status: string; closedAt?: number }[] };
      const one = saved.sessions.find((s) => s.id === id);
      return one?.status === 'closed' && typeof one.closedAt === 'number';
    }, 'the closed session in sessions.json');

    // Stopping Battuta: the local stop route, and the orderly close that wiring runs for it.
    assert.equal((await post('/api/shutdown')).status, 202);
    await until(() => shutdowns === 1, 'Battuta to stop');
    await stopStream();
    stopStream = null;
    await app.close();
    closed = true;
  } finally {
    await stopStream?.().catch(() => {});
    if (!closed) await app?.close().catch(() => {});
    await cleanup();
  }
});
