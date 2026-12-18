import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { request } from 'node:http';
import { createApp } from '../src/wiring.ts';
import { tempDir } from './helpers.ts';

async function startApp(uiFile?: unknown) {
  const { dir, cleanup } = await tempDir();
  const webRoot = join(dir, 'dist');
  await mkdir(webRoot);
  if (uiFile !== undefined) {
    await mkdir(join(dir, 'home'), { recursive: true });
    await writeFile(join(dir, 'home', 'ui.json'), JSON.stringify(uiFile));
  }
  await writeFile(join(webRoot, 'app.js'), 'console.log(1)');
  let shutdowns = 0;
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot, onShutdown: () => { shutdowns++; } });
  const base = `http://127.0.0.1:${app.port}`;
  const master = (path: string) => fetch(`${base}${path}`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' });
  const signIn = async () => {
    const { code } = (await (await master('/api/open-code')).json()) as { code: string };
    const res = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    return { res, code, session: res.ok ? ((await res.json()) as { session: string }).session : '' };
  };
  return { app, base, dir, master, signIn, shutdowns: () => shutdowns, async close() { await app.close(); await cleanup(); } };
}

/** Reads an event stream until `until` shows up; fails instead of spinning if the stream ends. */
async function readEvents(url: string, headers: Record<string, string>, until: string, before?: () => void): Promise<string> {
  const ac = new AbortController();
  const res = await fetch(url, { headers, signal: ac.signal });
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const reader = res.body!.getReader();
  before?.();
  let text = '';
  const timer = setTimeout(() => ac.abort(), 3000);
  try {
    while (!text.includes(until)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
  } finally { clearTimeout(timer); ac.abort(); }
  assert.ok(text.includes(until), `stream ended without ${until}: ${text}`);
  return text;
}

test('the page shell holds no secret; sign-in needs a one-time code from the CLI', async () => {
  const s = await startApp();
  try {
    const page = await fetch(`${s.base}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /\/assets\/app\.js/);
    assert.doesNotMatch(html, new RegExp(s.app.token));
    assert.match(page.headers.get('content-security-policy') ?? '', /script-src 'self';/);

    assert.equal((await fetch(`${s.base}/api/state`)).status, 401);
    assert.equal((await fetch(`${s.base}/api/open-code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
    const bad = await fetch(`${s.base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'guess' }) });
    assert.equal(bad.status, 401);

    const { res, code, session } = await s.signIn();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('set-cookie'), null, 'no cookies');
    assert.ok(session.length > 40 && !session.includes(s.app.token));
    const again = await fetch(`${s.base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    assert.equal(again.status, 401, 'codes are single use');
  } finally { await s.close(); }
});

/** A request with exactly these headers: fetch() replaces Sec-Fetch-Mode with its own. */
function rawRequest(base: string, method: string, path: string, headers: Record<string, string>, body?: string): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(`${base}${path}`, { method, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('a link opened from another app loads the page, which cannot be framed; nothing else comes in cross-site', async () => {
  const s = await startApp();
  try {
    const nav = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    // The site that opened the tab gets no handle on it, so it cannot change its address or reach
    // into it (spec 4): every response says so, the refusals too.
    const isolated = (r: { headers: Record<string, string | string[] | undefined> }, what: string) => assert.equal(r.headers['cross-origin-opener-policy'], 'same-origin', what);
    const page = await rawRequest(s.base, 'GET', '/', nav);
    assert.equal(page.status, 200);
    isolated(page, 'the page');
    assert.match(String(page.headers['content-security-policy']), /frame-ancestors 'none'/);
    assert.equal(page.headers['x-frame-options'], 'DENY');
    assert.match(page.text, /\/assets\/app\.js/);
    assert.doesNotMatch(page.text, new RegExp(s.app.token));
    const { session } = await s.signIn();
    for (const path of ['/api/state', '/assets/app.js', '/api/whoami?nonce=0123456789abcdef', '/api/passkeys/available', '/nope']) {
      const r = await rawRequest(s.base, 'GET', path, { ...nav, 'x-battuta-session': session });
      assert.equal(r.status, 403, path);
      isolated(r, path);
      const own = await rawRequest(s.base, 'GET', path, { 'x-battuta-session': session });
      isolated(own, `${path}, same origin (${own.status})`);
    }
    const head = await rawRequest(s.base, 'HEAD', '/', nav);
    assert.equal(head.status, 403, 'HEAD');
    isolated(head, 'HEAD');
    assert.equal((await rawRequest(s.base, 'GET', '/', { ...nav, 'sec-fetch-dest': 'iframe' })).status, 403, 'iframe');
    assert.equal((await rawRequest(s.base, 'GET', '/', { ...nav, 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'script' })).status, 403, 'subresource');
    const form = await rawRequest(s.base, 'POST', '/api/login', { ...nav, origin: 'https://evil.example', 'content-type': 'application/json' }, '{"code":"x"}');
    assert.equal(form.status, 403, 'a form posted from another site');
    isolated(form, 'a form posted from another site');
  } finally { await s.close(); }
});

test('the identity proof lets the CLI recognise its Battuta without sending the token', async () => {
  const s = await startApp();
  try {
    const { isOurBattuta } = await import('../src/server/client.ts');
    assert.equal(await isOurBattuta(s.app.port, s.app.token), true);
    assert.equal(await isOurBattuta(s.app.port, 'other-token'), false);
    assert.equal((await fetch(`${s.base}/api/whoami?nonce=short`)).status, 400);
  } finally { await s.close(); }
});

test('session API: state, ui with validation, method and route errors, assets', async () => {
  const s = await startApp();
  try {
    const { session } = await s.signIn();
    const h = { 'x-battuta-session': session };
    const state = (await (await fetch(`${s.base}/api/state`, { headers: h })).json()) as { ui: { sidebar: { collapsed: boolean }; context: { width: number } }; checks: unknown[]; boot: string; seq: number };
    assert.equal(state.ui.sidebar.collapsed, false, 'the rail starts expanded');
    assert.equal(state.ui.context.width, 280, 'the panel starts at 280');
    assert.ok(Array.isArray(state.checks));
    assert.equal(typeof state.boot, 'string');

    const post = (path: string, body: unknown, ct = 'application/json') => fetch(`${s.base}${path}`, { method: 'POST', headers: { ...h, 'content-type': ct }, body: JSON.stringify(body) });
    const onDisk = async () => JSON.parse(await readFile(join(s.dir, 'home', 'ui.json'), 'utf8')) as { sidebar: { collapsed: boolean; width: number }; context: { width: number } };
    assert.equal((await post('/api/ui', { sidebar: { collapsed: true, width: 300 } })).status, 204);
    assert.equal((await onDisk()).sidebar.collapsed, true);
    // The panel saves its block apart: the rail's stays, and the other way round (spec 6).
    assert.equal((await post('/api/ui', { context: { width: 360 } })).status, 204);
    assert.equal((await onDisk()).context.width, 360);
    assert.equal((await onDisk()).sidebar.width, 300, 'the rail\'s width is not dropped');
    assert.equal((await post('/api/ui', { sidebar: { collapsed: false, width: 250 } })).status, 204);
    assert.equal((await onDisk()).context.width, 360, 'nor is the panel\'s');
    assert.equal((await post('/api/ui', { context: { width: 240 } })).status, 204);
    assert.equal((await post('/api/ui', { context: { width: 480 } })).status, 204);
    assert.equal((await post('/api/ui', { context: { width: 239 } })).status, 400);
    assert.equal((await post('/api/ui', { context: { width: 481 } })).status, 400);
    assert.equal((await post('/api/ui', { sidebar: { collapsed: 'yes' } })).status, 400);
    // The panel's folds save as a third block, without dropping the other two.
    assert.equal((await post('/api/ui', { folds: { treeDone: true, scheduled: true } })).status, 204);
    const withFolds = (await onDisk()) as unknown as { folds: Record<string, boolean>; context: { width: number }; sidebar: { width: number } };
    assert.deepEqual(withFolds.folds, { treeDone: true, scheduled: true });
    assert.equal(withFolds.context.width, 480, 'the panel\'s width stays');
    assert.equal(withFolds.sidebar.width, 250, 'and the rail\'s');
    const again = (await (await fetch(`${s.base}/api/state`, { headers: h })).json()) as { ui: { folds: Record<string, boolean>; keys?: { letters: boolean } } };
    assert.deepEqual(again.ui.folds, { treeDone: true, scheduled: true }, 'the page gets them back');
    assert.equal((await post('/api/ui', { folds: { treeDone: 'yes' } })).status, 400);
    // The one-letter shortcuts (WCAG 2.1.4) save as one more block; another block's save keeps them,
    // on disk, in the state and in the event the other tabs redraw from.
    assert.equal(again.ui.keys?.letters, true, 'on by default');
    assert.equal((await post('/api/ui', { keys: { letters: false } })).status, 204);
    const sent: unknown[] = [];
    const publish = s.app.hub.publish.bind(s.app.hub);
    s.app.hub.publish = ((type: string, data: unknown) => { if (type === 'ui') sent.push(data); return publish(type, data); }) as typeof s.app.hub.publish;
    assert.equal((await post('/api/ui', { sidebar: { collapsed: false, width: 250 } })).status, 204);
    s.app.hub.publish = publish;
    assert.deepEqual((sent[0] as { keys: unknown }).keys, { letters: false }, 'the event keeps them');
    assert.deepEqual(((await onDisk()) as unknown as { keys: unknown }).keys, { letters: false });
    assert.deepEqual(((await (await fetch(`${s.base}/api/state`, { headers: h })).json()) as { ui: { keys: unknown } }).ui.keys, { letters: false });
    assert.equal((await post('/api/ui', { keys: { letters: 'off' } })).status, 400);
    // The projects whose git offer was answered: one more block, kept by the others' saves.
    assert.equal((await post('/api/ui', { gitOfferDismissed: ['p1'] })).status, 204);
    assert.equal((await post('/api/ui', { keys: { letters: false } })).status, 204);
    assert.deepEqual(((await onDisk()) as unknown as { gitOfferDismissed: unknown }).gitOfferDismissed, ['p1']);
    assert.deepEqual(((await (await fetch(`${s.base}/api/state`, { headers: h })).json()) as { ui: { gitOfferDismissed: unknown } }).ui.gitOfferDismissed, ['p1']);
    // The folded panels of each project page: one more block, kept by the others' saves.
    assert.equal((await post('/api/ui', { projectFolds: { a1b2c3d4e5f6: ['versions'] } })).status, 204);
    assert.equal((await post('/api/ui', { keys: { letters: true } })).status, 204);
    const withPanels = (await onDisk()) as unknown as { projectFolds: unknown; gitOfferDismissed: unknown; folds: unknown };
    assert.deepEqual(withPanels.projectFolds, { a1b2c3d4e5f6: ['versions'] });
    assert.deepEqual(withPanels.gitOfferDismissed, ['p1'], 'the git offers stay');
    assert.deepEqual(withPanels.folds, { treeDone: true, scheduled: true }, 'and the context panel\'s folds');
    assert.deepEqual(((await (await fetch(`${s.base}/api/state`, { headers: h })).json()) as { ui: { projectFolds: unknown } }).ui.projectFolds, { a1b2c3d4e5f6: ['versions'] });
    assert.equal((await post('/api/ui', { projectFolds: { p1: ['nope'] } })).status, 400);
    // The folds of the Sesiones column: one more block, kept by the others' saves.
    assert.equal((await post('/api/ui', { sessionFolds: { a1b2c3d4e5f6: true, p2: false } })).status, 204);
    assert.equal((await post('/api/ui', { keys: { letters: true } })).status, 204);
    assert.deepEqual(((await onDisk()) as unknown as { sessionFolds: unknown }).sessionFolds, { a1b2c3d4e5f6: true, p2: false });
    assert.deepEqual(((await onDisk()) as unknown as { projectFolds: unknown }).projectFolds, { a1b2c3d4e5f6: ['versions'] }, 'the project pages\' folds stay');
    assert.deepEqual(((await (await fetch(`${s.base}/api/state`, { headers: h })).json()) as { ui: { sessionFolds: unknown } }).ui.sessionFolds, { a1b2c3d4e5f6: true, p2: false });
    assert.equal((await post('/api/ui', { sessionFolds: { p1: 'yes' } })).status, 400);
    // Tareas is one block saved field by field: an older page's view alone, a filter alone or an
    // order alone keeps what this person already has.
    const tasksOf = async () => ((await onDisk()) as unknown as { tasks: unknown }).tasks;
    const tasks = { view: 'table', filters: { stage: 'running', project: '/proyecto', when: 'today' }, order: 'activity' } as const;
    assert.deepEqual(await tasksOf(), { view: 'table', filters: { stage: 'all', project: 'all', when: 'all' }, order: 'stage' }, 'the defaults');
    assert.equal((await post('/api/ui', { tasks })).status, 204);
    assert.deepEqual(await tasksOf(), tasks);
    assert.equal((await post('/api/ui', { tasks: { view: 'board' } })).status, 204, 'a view alone, as an older page saves it');
    assert.deepEqual(await tasksOf(), { ...tasks, view: 'board' }, 'keeps the filters and the order');
    assert.equal((await post('/api/ui', { tasks: { filters: { stage: 'waiting', project: '/otro', when: 'next' } } })).status, 204, 'a filter alone');
    assert.deepEqual(await tasksOf(), { view: 'board', filters: { stage: 'waiting', project: '/otro', when: 'next' }, order: 'activity' }, 'keeps the view and the order');
    assert.equal((await post('/api/ui', { tasks: { order: 'stage' } })).status, 204, 'an order alone');
    assert.deepEqual(await tasksOf(), { view: 'board', filters: { stage: 'waiting', project: '/otro', when: 'next' }, order: 'stage' });
    assert.deepEqual(((await (await fetch(`${s.base}/api/state`, { headers: h })).json()) as { ui: { tasks: unknown } }).ui.tasks, { view: 'board', filters: { stage: 'waiting', project: '/otro', when: 'next' }, order: 'stage' });
    assert.equal((await post('/api/ui', { tasks: { order: 'title' } })).status, 204, 'the title order alone');
    assert.deepEqual(await tasksOf(), { view: 'board', filters: { stage: 'waiting', project: '/otro', when: 'next' }, order: 'title' });
    assert.equal((await post('/api/ui', { tasks: { filters: { stage: 'cards', project: '/otro', when: 'next' } } })).status, 400);
    assert.equal((await post('/api/ui', { tasks: { filters: { stage: 'all', project: '/otro', when: 'all', query: 'informe' } } })).status, 400, 'the search is never saved');
    assert.equal((await post('/api/ui', { tasks: {} })).status, 400);
    // Nothing to save changes nothing: refused, not a 204 that rewrites the file to itself.
    assert.equal((await post('/api/ui', {})).status, 400);
    assert.equal((await post('/api/ui', {}, 'text/plain')).status, 415);
    assert.equal((await fetch(`${s.base}/api/ui`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);

    assert.equal((await fetch(`${s.base}/api/shutdown`, { headers: h })).status, 405);
    assert.equal((await fetch(`${s.base}/api/nothing`, { headers: h })).status, 404);
    assert.equal((await fetch(`${s.base}/assets/app.js`)).status, 200);
    assert.equal((await fetch(`${s.base}/assets/%E0%A4%A`)).status, 404, 'malformed escape is not a 500');
    assert.equal((await fetch(`${s.base}/assets/..%2f..%2fpackage.json`)).status, 404);
  } finally { await s.close(); }
});

test('a real ui.json with odd project ids in projectFolds starts whole, and saving the block keeps every other one', async () => {
  const real = JSON.parse(await readFile(new URL('./fixtures/ui-real.json', import.meta.url), 'utf8')) as Record<string, unknown>;
  const odd = { a1b2c3d4e5f6: ['versions', 'nope'], '../x': ['versions'], constructor: ['waiting'], [`p${'y'.repeat(300)}`]: ['versions'], b2c3d4e5f6a1: 'versions' };
  const s = await startApp({ ...real, projectFolds: odd });
  try {
    const { session } = await s.signIn();
    const h = { 'x-battuta-session': session };
    const state = (await (await fetch(`${s.base}/api/state`, { headers: h })).json()) as { ui: Record<string, unknown> };
    // The pins are left out: the start drops pins of sessions this data folder does not have, as always.
    for (const k of ['sidebar', 'context', 'folds', 'keys', 'recents', 'files', 'skin', 'gitOfferDismissed']) {
      assert.deepEqual(state.ui[k], real[k], `${k} read as it was`);
    }
    assert.deepEqual(state.ui.projectFolds, { a1b2c3d4e5f6: ['versions'] }, 'only what is readable of the block');
    const post = (body: unknown) => fetch(`${s.base}/api/ui`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await post({ projectFolds: { 'a/b': ['versions'] } })).status, 400, 'a bad id is refused');
    assert.equal((await post({ projectFolds: { a1b2c3d4e5f6: ['versions', 'waiting'] } })).status, 204);
    const disk = JSON.parse(await readFile(join(s.dir, 'home', 'ui.json'), 'utf8')) as Record<string, unknown>;
    for (const k of ['sidebar', 'context', 'folds', 'keys', 'recents', 'files', 'skin', 'gitOfferDismissed']) {
      assert.deepEqual(disk[k], real[k], `${k} on disk as it was`);
    }
    assert.deepEqual(disk.projectFolds, { a1b2c3d4e5f6: ['versions', 'waiting'] });
  } finally { await s.close(); }
});

test('rotating the token voids page sessions; shutdown works with the master token', async () => {
  const s = await startApp();
  try {
    const { session } = await s.signIn();
    const oldToken = s.app.token;
    assert.equal((await s.master('/api/rotate-token')).status, 204);
    assert.notEqual(s.app.token, oldToken);
    assert.equal((await fetch(`${s.base}/api/state`, { headers: { 'x-battuta-session': session } })).status, 401);
    assert.equal((await fetch(`${s.base}/api/shutdown`, { method: 'POST', headers: { 'x-battuta-token': oldToken, 'content-type': 'application/json' }, body: '{}' })).status, 401);
    assert.equal((await s.master('/api/shutdown')).status, 202);
    await new Promise((r) => setImmediate(r));
    assert.equal(s.shutdowns(), 1);
  } finally { await s.close(); }
});

test('events: live delivery, catch-up after a short disconnection, reset after a restart or a big gap', async () => {
  const s = await startApp();
  try {
    const { session } = await s.signIn();
    const h = { 'x-battuta-session': session };
    const boot = s.app.hub.bootId;
    const live = await readEvents(`${s.base}/api/events`, h, 'event: ui', () => { setTimeout(() => s.app.hub.publish('ui', { live: true }), 50); });
    assert.match(live, /id: \d+/);
    const first = s.app.hub.publish('ui', { n: 1 });
    s.app.hub.publish('ui', { n: 2 });
    const caught = await readEvents(`${s.base}/api/events?boot=${boot}&last=${first}`, h, 'event: hello');
    assert.match(caught, /"n":2/);
    assert.doesNotMatch(caught, /"n":1/);
    assert.match(await readEvents(`${s.base}/api/events?boot=another-run&last=${first}`, h, 'event: hello'), /event: reset/);
    assert.match(await readEvents(`${s.base}/api/events?boot=${boot}&last=abc`, h, 'event: hello'), /event: reset/);
    assert.equal((await fetch(`${s.base}/api/events`)).status, 401);
  } finally { await s.close(); }
});

test('a foreign Host header is refused even on public routes', async () => {
  const s = await startApp();
  try {
    const { request } = await import('node:http');
    const status = await new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: s.app.port, path: '/', headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on('error', reject);
      req.end();
    });
    assert.equal(status, 403);
  } finally { await s.close(); }
});
