import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { createApp, type App } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Pty } from '../src/system/pty.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A Battuta core belongs to one person. Behind a multi-user extension, whoever else
 * reaches it gets nothing of that person's — not the event stream nor its replay, not a read nor an
 * action of any signed-in core route, not a terminal — while the page, signing in, the master token
 * and the extension's own routes answer as before.
 */

/**
 * The core of `p1`; its sign-in says who asks (`globalThis.battutaWho`): `nobody` is a request it does
 * not know, `throws` a sign-in that fails, `bycode` knows the person by the session `battuta open`'s
 * code gave. It brings a route of its own, for anyone, and keeps what the core told it on load.
 */
const EXTENSION = `
export async function createExtension(ctx) {
  globalThis.battutaIsolates = ctx.isolatesPeople;
  const me = { id: 'p1', name: 'Ana' };
  return {
    tenancy: {
      identity: { current: () => me },
      data: { forPrincipal: () => ctx.env.EXT_HOME },
      launcher: { launch: async () => ({ code: 0 }) },
      audit: { record: async () => {} },
    },
    auth: {
      people: async (req) => {
        const who = globalThis.battutaWho ?? 'p1';
        if (who === 'nobody') return null;
        if (who === 'throws') throw new Error('sign-in down');
        // Signed in with battuta open's code: this sign-in knows the core's own session as its person.
        if (who === 'bycode') return req.headers['x-battuta-session'] ? me : null;
        return { id: who, name: 'Quien entra' };
      },
      onePersonSignIn: true,
      // The core's own person administers it (contract 7).
      administers: async (p) => p.id === 'p1',
    },
    routes: [{ method: 'GET', path: '/api/ext/hello', access: 'session', handler: ({ res }) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"hello":true}'); } }],
  };
}
`;

const g = globalThis as { battutaWho?: string; battutaIsolates?: unknown };
const as = (who: string) => { g.battutaWho = who; };

/** A shell recorded instead of started, with the environment it was given. */
function fakeShells() {
  const made: { cwd: string; env: Record<string, string | undefined> }[] = [];
  const spawn = async (cwd: string, env: Record<string, string | undefined>): Promise<Pty> => {
    made.push({ cwd, env });
    return { write: () => {}, resize: () => {}, pause: () => {}, resume: () => {}, onData: () => {}, kill: () => {}, onExit: () => {}, process: () => '' };
  };
  return { made, spawn };
}

/** An open event stream: what arrived, by type, and the status it answered. */
interface Stream { status: number; types: string[]; text: string; close(): void }

async function world() {
  const { dir, cleanup } = await tempDir();
  const ext = join(dir, 'extension.mjs');
  await writeFile(ext, EXTENSION);
  const work = join(dir, 'work');
  await mkdir(work, { recursive: true });
  await mkdir(join(dir, 'user'), { recursive: true });
  const shells = fakeShells();
  as('p1');
  const env = { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, HOME: join(dir, 'user'), SHELL: '/bin/sh', BATTUTA_CONTAINER: '1', BATTUTA_EXTENSION: ext, EXT_HOME: join(dir, 'people', 'p1'), SSH_AUTH_SOCK: join(dir, 'agent'), GH_CONFIG_DIR: join(dir, 'admin-gh'), GH_TOKEN: 'admin-gh-token', GITHUB_TOKEN: 'admin-github-token' };
  const app = await createApp({ env, port: 0, webRoot: dir, engine: new FakeEngine(), terminal: { spawn: shells.spawn }, onRestart: () => {} });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  /** Opens `/api/events` as whoever `battutaWho` says now, and keeps reading it. */
  const stream = async (query = ''): Promise<Stream> => {
    const ac = new AbortController();
    const res = await fetch(`${base}/api/events${query}`, { headers: h, signal: ac.signal });
    const s: Stream = { status: res.status, types: [], text: '', close: () => ac.abort() };
    if (res.status !== 200 || !res.body) { s.text = await res.text(); return s; }
    void (async () => {
      const dec = new TextDecoder();
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          s.text += dec.decode(chunk, { stream: true });
          s.types = [...s.text.matchAll(/^event: (.+)$/gm)].map((m) => m[1]!);
        }
      } catch { /* aborted */ }
    })();
    return s;
  };
  /** A terminal as the page opens it; resolves when it is ready or closed. */
  const term = async (path: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${app.port}${path}`, { headers: { origin: base } } as never);
    const t = { texts: [] as string[], closed: false, failed: false };
    ws.addEventListener('open', () => ws.send(JSON.stringify({ session, cols: 80, rows: 24 })));
    ws.addEventListener('message', (e) => { if (typeof e.data === 'string') t.texts.push(e.data); });
    ws.addEventListener('close', () => { t.closed = true; });
    ws.addEventListener('error', () => { t.failed = true; });
    await until(() => t.texts.some((x) => x.includes('"ready"')) || t.closed || t.failed);
    const ready = t.texts.some((x) => x.includes('"ready"'));
    ws.close();
    return ready;
  };
  /** The answer to the terminal's upgrade itself. */
  const upgrade = (path: string, origin = base) => new Promise<number>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: app.port, path, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', host: `127.0.0.1:${app.port}`, origin } });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve(res.statusCode ?? 101); });
    req.on('error', reject);
    req.end();
  });
  /** A session of `p1` that proposed one, with its proposal waiting. */
  const p1Session = async () => {
    as('p1');
    const r = await post('/api/sessions', { cwd: work, text: 'proposesession', permissionMode: 'default', name: 'Coordina' });
    assert.equal(r.status, 201);
    const { id } = (await r.json()) as { id: string };
    await until(async () => ((await (await get('/api/session-proposals')).json()) as unknown[]).length === 1, 'the proposal');
    return id;
  };
  return {
    app, base, work, shells, session, get, post, stream, term, upgrade, p1Session,
    close: async () => { delete g.battutaWho; await app.close(); await cleanup(); },
  };
}

test('another person opens no event stream, live or replayed, while its owner gets every event', async () => {
  const w = await world();
  const streams: Stream[] = [];
  try {
    as('p1');
    const mine = await w.stream();
    streams.push(mine);
    assert.equal(mine.status, 200);
    as('p2');
    const theirs = await w.stream();
    streams.push(theirs);
    assert.equal(theirs.status, 404, 'another person: no stream');
    assert.doesNotMatch(theirs.text, /event:/, 'not even its hello');
    const id = await w.p1Session();
    await until(() => ['session', 'chat', 'session-proposals'].every((t) => mine.types.includes(t)), 'the owner sees it all');
    assert.match(mine.text, /proposesession/, 'with the text of the message');
    // The replay after a reconnection is the same stream, behind the same door.
    as('p2');
    const replay = await w.stream(`?boot=${w.app.hub.bootId}&last=0`);
    streams.push(replay);
    assert.equal(replay.status, 404);
    assert.doesNotMatch(replay.text, new RegExp(id));
    // Nor a request whose sign-in says nobody, or fails.
    for (const who of ['nobody', 'throws']) {
      as(who);
      const s = await w.stream();
      streams.push(s);
      assert.equal(s.status, 404, who);
    }
  } finally { for (const s of streams) s.close(); await w.close(); }
});

test('another person reads nothing of the owner’s: sessions, chat, proposals, routines, Library, deliverables, drafts, projects, state, restart', async () => {
  const w = await world();
  try {
    const id = await w.p1Session();
    as('p1');
    // Its routine and skill proposals live in their sessions' own drafts («Automatizar»).
    const proposer = await w.post('/api/sessions', { cwd: w.work, text: 'proposeskill', permissionMode: 'default' });
    assert.equal(proposer.status, 201);
    const { id: proposerId } = (await proposer.json()) as { id: string };
    await until(async () => !!((await (await w.get(`/api/sessions/${proposerId}/automation`)).json()) as { draft?: { pieceProposal?: unknown } | null }).draft?.pieceProposal, 'a skill proposal');
    const reads = ['/api/state', '/api/sessions', `/api/sessions/${id}`, `/api/sessions/${id}/activity`, '/api/session-proposals', '/api/routines', '/api/library', '/api/deliverables', '/api/drafts', '/api/projects', '/api/restart'];
    for (const path of reads) {
      as('p1');
      assert.equal((await w.get(path)).status, 200, `the owner reads ${path}`);
      for (const who of ['p2', 'nobody', 'throws']) {
        as(who);
        const r = await w.get(path);
        assert.equal(r.status, 404, `${who} on ${path}`);
        assert.doesNotMatch(await r.text(), /proposesession|Coordina/, `${who} on ${path}: no text of the owner's`);
      }
    }
  } finally { await w.close(); }
});

test('every signed-in core route, read or action, answers 404 to another person before doing anything', async () => {
  const w = await world();
  try {
    const id = await w.p1Session();
    as('p1');
    const before = ((await (await w.get('/api/sessions')).json()) as unknown[]).length;
    const routes = w.app.routes().filter((r) => r.access === 'session' || r.access === 'session-or-master');
    assert.ok(routes.length > 200, `the core's signed-in routes: ${routes.length}`);
    assert.ok(!routes.some((r) => r.path === '/api/ext/hello'), 'the extension’s own routes are not the core’s');
    const pathOf = (r: (typeof routes)[number]) => r.path.replace(':id', id).replace(/:[a-z]+/gi, 'x') + (r.prefix ? 'x' : '');
    // How each method is asked: a download or another kind of request is one more line here.
    const ask: Record<string, (path: string) => Promise<Response>> = { GET: (p) => w.get(p), POST: (p) => w.post(p, {}) };
    assert.deepEqual([...new Set(routes.map((r) => r.method))].filter((m) => !(m in ask)), [], 'every method the core has is asked');
    // The same reads, as the owner: most of them answer, so a 404 below is the door, not the handler.
    const reads = routes.filter((r) => r.method === 'GET' && r.path !== '/api/events');
    let answered = 0;
    for (const r of reads) if ((await w.get(pathOf(r))).status !== 404) answered++;
    assert.ok(answered > reads.length / 2, `the owner gets an answer from ${answered} of ${reads.length} reads`);
    as('p2');
    for (const r of routes) assert.equal((await ask[r.method]!(pathOf(r))).status, 404, `${r.method} ${r.path}`);
    // Nothing of it ran: the owner's sessions and its proposal are as they were, and Battuta still runs.
    as('p1');
    assert.equal(((await (await w.get('/api/sessions')).json()) as unknown[]).length, before);
    assert.equal(((await (await w.get('/api/session-proposals')).json()) as unknown[]).length, 1);
  } finally { await w.close(); }
});

test('another person opens no terminal: the upgrade is refused and no shell starts', async () => {
  const w = await world();
  try {
    as('p2');
    assert.equal(await w.upgrade('/api/terminal/home/me/1'), 404);
    assert.equal(await w.term('/api/terminal/home/me/1'), false);
    assert.equal(w.shells.made.length, 0, 'no shell for another person');
    for (const who of ['nobody', 'throws']) {
      as(who);
      assert.equal(await w.term('/api/terminal/home/me/1'), false, who);
      assert.equal(w.shells.made.length, 0, who);
    }
    as('p1');
    assert.equal(await w.term('/api/terminal/home/me/1'), true, 'its owner opens it');
    assert.equal(w.shells.made.length, 1);
    // Several people: the terminal never gets the administrator's credential helper or signing.
    const env = w.shells.made[0]!.env;
    const count = Number(env.GIT_CONFIG_COUNT);
    const entries = Array.from({ length: count }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`], env[`GIT_CONFIG_VALUE_${i}`]]);
    assert.deepEqual(entries.slice(0, 3), [['credential.helper', ''], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false']]);
    assert.ok(entries.some(([k, v]) => k === 'core.sshCommand' && /IdentitiesOnly=yes/.test(v ?? '')), 'ssh uses its own identities only');
    assert.equal(env.SSH_AUTH_SOCK, undefined, 'the administrator ssh agent is not the person\'s');
    assert.equal(env.GH_CONFIG_DIR, join(w.work, '..', 'people', 'p1', 'gh'), 'gh uses the person\'s config');
    for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) assert.equal(env[k], undefined, `no administrator ${k}`);
  } finally { await w.close(); }
});

test('what is not the core’s signed-in API answers as before: the page, the public routes, the master token, the extension’s routes', async () => {
  const w = await world();
  try {
    as('p2');
    assert.equal((await fetch(`${w.base}/`)).status, 200, 'the page');
    assert.equal((await fetch(`${w.base}/api/whoami?nonce=${'n'.repeat(16)}`)).status, 200, 'a public route');
    assert.equal((await w.get('/api/ext/hello')).status, 200, 'the extension decides on its own routes');
    const code = await fetch(`${w.base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': w.app.token, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(code.status, 200, 'the master token is the server, not a person');
    as('p1');
    assert.equal((await w.get('/api/state')).status, 200, 'the owner, as always');
  } finally { await w.close(); }
});

/**
 * What answers without the core's person, each with why. A new one makes the test fail until it is
 * added here, with its reason: it is a door that does not ask who you are.
 */
const OPEN: Record<string, string> = {
  'GET / page': 'the page shell: no data, only the language and theme it is drawn in',
  'GET /assets/* public': 'the page’s code and styles',
  'GET /manifest.webmanifest public': 'installing as an app: no data, only its language',
  'GET /icon-192.png public': 'an icon',
  'GET /icon-512.png public': 'an icon',
  'GET /icon-maskable-512.png public': 'an icon',
  'GET /apple-touch-icon.png public': 'an icon',
  'GET /favicon-32.png public': 'an icon',
  'GET /page-frame public': 'the closed box a page is drawn in: the engine and its styles, the same for everyone and with nobody’s data',
  'GET /api/whoami public': 'the CLI and a closed page prove the listener is this Battuta; only proofs',
  'POST /api/login public': 'signing in with battuta open’s code (off when the extension does not allow it)',
  'POST /api/login/password public': 'signing in with the installation’s password (off when an extension signs people in)',
  'GET /api/local-sign-in public': 'whether the lock screen offers signing in on this computer',
  'POST /api/local-sign-in public': 'signing in on this computer, same machine and same user only',
  'POST /api/local-sign-in/wait public': 'the same, waiting for the answer',
  'GET /api/passkeys/available public': 'whether the lock screen offers passkeys',
  'GET /api/password/available public': 'whether the lock screen offers the installation’s password',
  'POST /api/passkeys/login/options public': 'signing in with a passkey',
  'POST /api/passkeys/login/verify public': 'signing in with a passkey',
  // Public by design: a calendar app sends no session. Its own secret token is in the path, only its
  // hash is kept, a wrong one is a 404, and it shows only routine names and schedules.
  'GET /api/routines/calendar/ics* public': 'the routines’ calendar feed, behind its own token',
  'POST /api/open-code master': 'the master token: the server, not a person',
  'GET /api/connectors/callback callback': 'an account’s return: one-use state in memory, no session, a fixed page',
  'GET /api/mail/body/:id public': 'a mail body’s own frame, behind a short signed ticket tied to the person and the message',
  'GET /api/server/work master': 'the master token: the server, not a person',
  'POST /api/server/hold master': 'the master token: the server, not a person',
  'POST /api/rotate-token master': 'the master token: the server, not a person',
  'POST /api/pages/refresh-named master': 'the master token: `battuta page-refresh <panel>` on this core’s own pages',
};
const open = (app: App) => app.routes().filter((r) => r.access !== 'session' && r.access !== 'session-or-master').map((r) => `${r.method} ${r.path}${r.prefix ? '*' : ''} ${r.access}`);

test('the routes that do not ask for the core’s person are a fixed, reviewed list', async () => {
  const w = await world();
  try {
    assert.deepEqual(open(w.app).filter((k) => !(k in OPEN)), [], 'a new open route: add it to OPEN with its reason, or put it behind a session');
    assert.deepEqual(open(w.app).sort(), [
      'GET / page', 'GET /api/local-sign-in public', 'GET /api/passkeys/available public', 'GET /api/password/available public', 'GET /api/routines/calendar/ics* public', 'GET /api/server/work master',
      'GET /api/whoami public', 'GET /apple-touch-icon.png public', 'GET /assets/* public', 'GET /favicon-32.png public', 'GET /icon-192.png public',
      'GET /icon-512.png public', 'GET /icon-maskable-512.png public', 'GET /manifest.webmanifest public', 'POST /api/login public', 'POST /api/login/password public', 'POST /api/open-code master',
      'POST /api/passkeys/login/options public', 'POST /api/passkeys/login/verify public', 'POST /api/rotate-token master', 'POST /api/server/hold master',
      'GET /api/connectors/callback callback', 'GET /api/mail/body/:id public', 'GET /page-frame public', 'POST /api/pages/refresh-named master',
    ].sort(), 'with a multi-user extension, exactly these');
  } finally { await w.close(); }
  // One person on a computer: no other open route either.
  const { dir, cleanup } = await tempDir();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  try { assert.deepEqual(open(app).filter((k) => !(k in OPEN)), []); } finally { await app.close(); await cleanup(); }
});

test('the core tells the extension on load that it answers only its person', async () => {
  const w = await world();
  try { assert.equal(g.battutaIsolates, true); } finally { await w.close(); }
});

test('a sign-in that knows nobody gets a 404; one that knows the person by battuta open’s code gets in', async () => {
  const w = await world();
  try {
    as('nobody');
    assert.equal((await w.get('/api/state')).status, 404);
    as('bycode');
    assert.equal((await w.get('/api/state')).status, 200);
    const s = await w.stream();
    try { assert.equal(s.status, 200); } finally { s.close(); }
  } finally { await w.close(); }
});

test('no WebSocket but the terminal: any other upgrade is refused, also to the owner', async () => {
  const w = await world();
  try {
    as('p1');
    for (const path of ['/api/events', '/api/sessions', '/api/terminal/other/x/1', '/', '/api/ext/hello']) assert.equal(await w.upgrade(path), 404, path);
    assert.deepEqual(w.shells.made, []);
  } finally { await w.close(); }
});

test('a stream already open is not asked again: its request is the same one (a sign-out in the extension has to close it)', async () => {
  const w = await world();
  as('p1');
  const s = await w.stream();
  try {
    assert.equal(s.status, 200);
    await until(() => s.types.includes('hello'));
    // The extension now says someone else: the open stream was let in for its request, and keeps going.
    as('p2');
    w.app.hub.publish('notice', { kind: 'test-295' });
    await until(() => s.text.includes('test-295'), 'still delivered');
    // A new one asks again.
    const t = await w.stream();
    assert.equal(t.status, 404);
  } finally { s.close(); await w.close(); }
});

test('a terminal request from another site is refused before anything else: whether the terminal is on says nothing', async () => {
  const w = await world();
  try {
    as('p2');
    assert.equal(await w.upgrade('/api/terminal/home/me/1', 'https://elsewhere.example'), 403, 'terminal on');
    as('p1');
    assert.equal((await w.post('/api/modules', { id: 'terminal', on: false })).status, 200);
    as('p2');
    assert.equal(await w.upgrade('/api/terminal/home/me/1', 'https://elsewhere.example'), 403, 'terminal off: the same answer');
    assert.equal(await w.upgrade('/api/terminal/home/me/1'), 404, 'and from the page, the door');
    assert.deepEqual(w.shells.made, []);
  } finally { await w.close(); }
});

test('the tab\'s kept form is the person\'s: another one gets 404 on a session that exists, and nothing lands', async () => {
  const w = await world();
  try {
    as('p1');
    assert.ok((await w.post('/api/projects', { path: w.work })).status < 300);
    const r = await w.post('/api/sessions', { cwd: w.work, text: 'hola', permissionMode: 'default' });
    assert.equal(r.status, 201);
    const { id } = (await r.json()) as { id: string };
    await until(async () => ((await (await w.get('/api/sessions')).json()) as { id: string; state: string }[]).find((s) => s.id === id)?.state === 'idle', 'idle');
    assert.equal((await w.post(`/api/sessions/${id}/automation/draft`)).status, 200);
    const draft = ((await (await w.get(`/api/sessions/${id}/automation`)).json()) as { draft: { id: string; savedAt: number | null } }).draft;
    const body = { draft: { id: draft.id, savedAt: draft.savedAt }, pageAt: null, form: { projectPath: w.work, name: 'de otra', kind: 'text', prompt: 'x', schedule: '0 9 * * *', notify: 'files', missed: 'once' } };
    as('p2');
    assert.equal((await w.post(`/api/sessions/${id}/automation/form`, body)).status, 404);
    as('p1');
    const view = (await (await w.get(`/api/sessions/${id}/automation`)).json()) as { draft: { page?: unknown } };
    assert.equal(view.draft.page, undefined, 'nothing of the other person landed');
  } finally { await w.close(); }
});
