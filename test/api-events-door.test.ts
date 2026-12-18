import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { issueSession } from '../src/server/auth.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * The door of the event stream and the read-only promise of GET. `/api/events` is the one stream the
 * page keeps open: it passes the same Host, Origin and session checks as any signed-in route, which
 * `test/auth.test.ts` covers as a unit; here the route itself is asked. Then every GET route of the
 * inventory is called twice: its first call may create or touch only the lazy stores, indexes and
 * probes listed with their reason, and a repeated call may change nothing at all. `BATTUTA_HOME`,
 * Claude Code's folder and the project are compared by content. The app's own passes are off
 * (`passes: false`), so the sweep sees only what the routes do. A GET that writes on purpose is
 * listed with its reason; one that writes without a reason fails and goes to the report.
 */

const SESSION_EXPIRED_MS = 31 * 86_400_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One request that reads only the status line and drops the stream (an SSE never ends by itself). */
function door(port: number, headers: Record<string, string>): Promise<{ status: number; type: string | undefined }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path: '/api/events', method: 'GET', headers }, (res) => {
      const out = { status: res.statusCode ?? 0, type: res.headers['content-type'] };
      res.destroy();
      resolve(out);
    });
    r.on('error', reject);
    r.end();
  });
}

async function start() {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  const claude = join(dir, 'claude');
  const project = join(dir, 'work', 'proyecto');
  await mkdir(home, { recursive: true });
  await mkdir(claude, { recursive: true });
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'a.txt'), 'uno\n');
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH },
    // The sweep is of the routes: the app's own passes (the index, Documental, the routines' clock)
    // are off, so a pass that lands while a GET is asked is never taken for that route's write.
    port: 0, webRoot: dir, engine: new FakeEngine(), passes: false,
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const made = (await (await fetch(`${base}/api/projects`, { method: 'POST', headers: h, body: JSON.stringify({ path: project }) })).json()) as { id: string };
  return { dir, home, claude, project, app, base, h, projectId: made.id, cleanup };
}

/** Every file of these folders, by relative path, with a hash of its bytes (no mtime: it says nothing). */
async function snapshot(root: string, rel = ''): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (dir: string, prefix: string) => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = join(dir, e.name);
      const key = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(p, key);
      else if (e.isFile()) {
        const bytes = await readFile(p).catch(() => null);
        if (bytes) out.set(key, createHash('sha256').update(bytes).digest('hex'));
      }
    }
  };
  await walk(root, rel);
  return out;
}

const changes = (a: Map<string, string>, b: Map<string, string>): string[] => {
  const out: string[] = [];
  for (const [k, v] of a) if (b.get(k) !== v) out.push(k);
  for (const k of b.keys()) if (!a.has(k)) out.push(k);
  return out.sort();
};

/** The GETs that write on purpose, each with the reason it is not a change of the person's data. */
const WRITES_ON_PURPOSE: Record<string, string> = {
  // A visit: the rows shown are marked seen, so Te toca stops offering them. It is the person's
  // read of the tray, not a change of a document.
  '/api/deliverables/shown': 'marks the shown rows as seen',
};

/** What a first call may create or touch: stores, indexes and caches that open on use, each with its reason. */
const LAZY_INIT: { file: RegExp; why: string }[] = [
  // A new file is made in SQLite's rollback mode before it turns to write-ahead: `-journal` for that moment.
  { file: /^store\.sqlite(?:-(?:shm|wal|journal))?$/, why: 'the data store opens on first use, and SQLite touches its shared-memory and write-ahead files whenever it is read' },
  { file: /^index\.sqlite(?:-(?:shm|wal|journal))?$/, why: 'the search index opens on first use, and SQLite touches its shared-memory and write-ahead files whenever it is read' },
  { file: /^mail\.json$/, why: 'the mail store opens and backfills on first use' },
  { file: /^assistants\/opencode\/tmp\/\.exec-probe-/, why: 'the start probe of OpenCode rewrites its temporary file' },
];

test('the event stream has the same door as every signed-in route', async () => {
  const s = await start();
  try {
    const host = `127.0.0.1:${s.app.port}`;
    const good = { host, 'x-battuta-session': s.h['x-battuta-session'], origin: `http://${host}` };
    const ok = await door(s.app.port, good);
    assert.equal(ok.status, 200);
    assert.match(String(ok.type), /^text\/event-stream/);

    assert.equal((await door(s.app.port, { ...good, host: `evil.example:${s.app.port}` })).status, 403, 'foreign Host');
    assert.equal((await door(s.app.port, { ...good, origin: 'https://evil.example' })).status, 403, 'foreign Origin');
    assert.equal((await door(s.app.port, { ...good, 'sec-fetch-site': 'cross-site' })).status, 403, 'cross-site');
    assert.equal((await door(s.app.port, { host, origin: `http://${host}` })).status, 401, 'no session');
    const expired = issueSession(s.app.token, Date.now() - SESSION_EXPIRED_MS).value;
    assert.equal((await door(s.app.port, { host, 'x-battuta-session': expired, origin: `http://${host}` })).status, 401, 'an expired session');
  } finally { await s.app.close(); await s.cleanup(); }
});

test('every GET route leaves BATTUTA_HOME and the project as they were, first call included', async () => {
  const s = await start();
  try {
    const homes = [s.home, s.claude, s.project];
    const snap = async () => Promise.all(homes.map((r) => snapshot(r)));
    const equal = (a: Map<string, string>[], b: Map<string, string>[]) => a.every((m, i) => changes(m, b[i]!).length === 0);
    const pathOf = (r: { path: string }) => r.path
      .replace(':kind', 'project')
      .replace(':sid', s.projectId)
      .replace(':pid', s.projectId)
      .replace(':id', s.projectId)
      .replace(':vid', 'x')
      .replace(':runId', 'x')
      .replace(':name', 'x')
      .replace(':source', 'x')
      .replace(/:token.*$/, 'x');
    const get = async (r: { path: string; access: string }) => {
      const headers: Record<string, string> = r.access === 'master' ? { 'x-battuta-token': s.app.token } : r.access === 'public' ? {} : s.h;
      const res = await fetch(`${s.base}${pathOf(r)}`, { headers, redirect: 'manual' }).catch(() => null);
      if (res) await res.arrayBuffer().catch(() => Buffer.alloc(0));
    };
    const routes = s.app.routes().filter((r) => r.method === 'GET' && r.path !== '/api/events' && r.access !== 'callback');
    // The first call of each route: the stores, indexes and probes that open on use are listed with
    // their reason. The start launches their opening in the background, so those writes can land on
    // any of these calls; the app's passes are off in this test (`passes: false`), so theirs cannot.
    // The strict pass below sees only what the routes do. Any other file written on a first call is
    // a GET that changes data and fails.
    const firstWrites: string[] = [];
    for (const r of routes) {
      const beforeFirst = await snap();
      await get(r);
      const afterFirst = await snap();
      const changed = changes(beforeFirst[0]!, afterFirst[0]!).concat(changes(beforeFirst[1]!, afterFirst[1]!), changes(beforeFirst[2]!, afterFirst[2]!));
      const unknown = changed.filter((f) => !LAZY_INIT.some((x) => x.file.test(f)));
      if (unknown.length && !WRITES_ON_PURPOSE[r.path]) firstWrites.push(`${r.method} ${r.path}: ${unknown.join(', ')}`);
    }
    assert.deepEqual(firstWrites, [], 'GET routes that wrote on their first call outside a known lazy initialization');
    // The start's own writes and probes settle before the baseline.
    await until(async () => {
      const a = await snap();
      await sleep(30);
      return equal(a, await snap());
    }, 'the start to settle', 5_000);
    let before = await snap();
    const offenders: string[] = [];
    for (const r of routes) {
      await get(r);
      const after = await snap();
      const changed = changes(before[0]!, after[0]!).concat(changes(before[1]!, after[1]!), changes(before[2]!, after[2]!));
      if (changed.length && !WRITES_ON_PURPOSE[r.path]) offenders.push(`${r.method} ${r.path}: ${changed.join(', ')}`);
      before = after;
    }
    assert.deepEqual(offenders, [], 'GET routes that wrote without a reason');
  } finally { await s.app.close(); await s.cleanup(); }
});
