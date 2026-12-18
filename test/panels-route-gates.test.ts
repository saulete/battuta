import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { panelRoutes, type PanelDeps } from '../src/server/routes/panels.ts';
import { HttpError, type Ctx, type Route } from '../src/server/http.ts';
import { tempDir } from './helpers.ts';

/**
 * The two gates of `panelRoutes` that do not need the server: a panel whose repository is not trusted
 * writes nothing, and a view-only scope only reaches the viewer's reads. `test/api-repo-writes-trust.ts`
 * covers trust through the app with its hooks; `test/project-search.test.ts` covers a scope that may
 * not write. This pins the route factory's own gate: `repoTrust` absent, and the `VIEW_ONLY` list.
 */

interface Answer { status: number; body: unknown; error?: string }

function deps(root: string, o: { writable?: boolean; viewOnly?: boolean; trusted?: boolean } = {}): PanelDeps {
  return {
    resolve: async () => ({ root, writable: o.writable ?? true, ...(o.viewOnly ? { viewOnly: { forbidden: [] } } : {}) }),
    trashDir: join(root, '..', 'trash'), hub: { publish() {} } as never, forbidden: [],
    trash: { keep: async () => ({ id: null, result: undefined as never }), restore: async () => null },
    local: () => true, openPath: async () => {},
    init: { target: async () => null, busyBy: () => null, lastIdentity: () => null, done: async () => {} },
    env: {},
    ...(o.trusted ? { repoTrust: { decision: () => 'trusted' as const, decide: async () => {} } } : {}),
  };
}

function route(routes: Route[], method: string, end: string): Route {
  const r = routes.find((x) => x.method === method && x.path.endsWith(end));
  assert.ok(r, `${method} ${end}`);
  return r;
}

/** Runs a handler and reads what it wrote; a thrown `HttpError` becomes the answer, as the server does. */
async function call(r: Route, o: { path: string; body?: unknown }): Promise<Answer> {
  let status = 0;
  let text = '';
  const res = {
    writeHead: (s: number) => { status = s; },
    end: (b?: string) => { text = b ?? ''; },
  } as unknown as ServerResponse;
  const ctx = {
    req: { method: r.method } as IncomingMessage, res,
    url: new URL(`http://x/api/panel/project/p${o.path}`), params: { kind: 'project', sid: 'p' },
    body: async <S>(schema: { parse(v: unknown): S }) => schema.parse(o.body),
    raw: async () => Buffer.alloc(0),
  } as unknown as Ctx;
  try {
    await r.handler(ctx);
    return { status, body: text ? JSON.parse(text) : null };
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, body: null, error: e.message };
    throw e;
  }
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, stdio: 'pipe' }).toString().trim();
}

test('without a trust source, every git write is refused before git runs and the repository is untouched', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const repo = join(dir, 'repo');
    await mkdir(repo);
    git(repo, 'init', '-q', '-b', 'main');
    await writeFile(join(repo, 'a.txt'), 'uno\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'uno');
    git(repo, 'branch', 'otra');
    await writeFile(join(repo, 'a.txt'), 'cambiado\n');
    await writeFile(join(repo, 'b.txt'), 'nuevo\n');
    git(repo, 'add', 'b.txt');
    const before = { head: git(repo, 'rev-parse', 'HEAD'), status: git(repo, 'status', '--porcelain'), branch: git(repo, 'branch', '--show-current') };

    const routes = panelRoutes(deps(repo));
    const writes: [string, unknown][] = [
      ['/git/stage', { paths: ['a.txt'] }], ['/git/unstage', { paths: ['b.txt'] }],
      ['/git/discard', { paths: ['a.txt'] }], ['/git/commit', { message: 'no' }],
      ['/git/switch', { name: 'otra', create: false }], ['/git/delete-branch', { name: 'otra' }],
    ];
    for (const [path, body] of writes) {
      const answer = await call(route(routes, 'POST', path), { path, body });
      assert.equal(answer.status, 409, path);
      assert.equal((answer.body as { error?: string }).error, 'repo-untrusted', path);
    }
    assert.deepEqual({ head: git(repo, 'rev-parse', 'HEAD'), status: git(repo, 'status', '--porcelain'), branch: git(repo, 'branch', '--show-current') }, before, 'nothing changed');
  } finally { await cleanup(); }
});

test('delete-branch route refuses an unmerged branch, deletes merged and squashed ones; branches lists local names only', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const repo = join(dir, 'repo');
    await mkdir(repo);
    git(repo, 'init', '-q', '-b', 'main');
    await writeFile(join(repo, 'a.txt'), 'uno\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'uno');
    git(repo, 'switch', '-q', '-c', 'merged');
    await writeFile(join(repo, 'b.txt'), 'b\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'merged');
    git(repo, 'switch', '-q', 'main'); git(repo, 'merge', '-q', '--no-ff', 'merged');
    git(repo, 'switch', '-q', '-c', 'squashed');
    await writeFile(join(repo, 'c.txt'), 'c\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'squashed');
    git(repo, 'switch', '-q', 'main'); git(repo, 'merge', '-q', '--squash', 'squashed'); git(repo, 'commit', '-qm', 'squash');
    git(repo, 'switch', '-q', '-c', 'pending');
    await writeFile(join(repo, 'd.txt'), 'd\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'pending');
    git(repo, 'switch', '-q', 'main');
    const routes = panelRoutes(deps(repo, { trusted: true }));
    const listed = await call(route(routes, 'GET', '/git/branches'), { path: '/git/branches' });
    assert.deepEqual(
      (listed.body as { name: string; current: boolean }[]).map((b) => [b.name, b.current]).sort(),
      [['main', true], ['merged', false], ['pending', false], ['squashed', false]].sort(),
    );
    const refused = await call(route(routes, 'POST', '/git/delete-branch'), { path: '/git/delete-branch', body: { name: 'pending' } });
    assert.deepEqual([refused.status, (refused.body as { error?: string }).error], [409, 'not-merged']);
    assert.match(git(repo, 'branch', '--list', 'pending'), /pending/);
    for (const name of ['merged', 'squashed']) {
      const done = await call(route(routes, 'POST', '/git/delete-branch'), { path: '/git/delete-branch', body: { name } });
      assert.equal(done.status, 200, name);
      assert.equal(git(repo, 'branch', '--list', name), '', name);
    }
  } finally { await cleanup(); }
});

test('a view-only scope reaches the viewer’s reads and refuses every other route, also a write it could make', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = join(dir, 'files');
    await mkdir(root);
    await writeFile(join(root, 'a.txt'), 'uno\n');
    const routes = panelRoutes(deps(root, { viewOnly: true }));

    const list = await call(route(routes, 'GET', '/fs/list'), { path: '/fs/list' });
    assert.equal(list.status, 200);
    assert.deepEqual((list.body as { entries: { name: string }[] }).entries.map((f) => f.name), ['a.txt']);

    const write = await call(route(routes, 'POST', '/fs/file'), { path: '/fs/file', body: { path: 'a.txt', text: 'dos\n', etag: null } });
    assert.deepEqual([write.status, write.error], [404, 'not-found'], 'nothing else reaches a view-only folder');
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'uno\n');

    const gitStatus = await call(route(routes, 'GET', '/git/status'), { path: '/git/status' });
    assert.deepEqual([gitStatus.status, gitStatus.error], [404, 'not-found']);
  } finally { await cleanup(); }
});

test('a writable scope that is not view-only still refuses a write when it may not write', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = join(dir, 'files');
    await mkdir(root);
    await writeFile(join(root, 'a.txt'), 'uno\n');
    const routes = panelRoutes(deps(root, { writable: false }));
    const write = await call(route(routes, 'POST', '/fs/file'), { path: '/fs/file', body: { path: 'a.txt', text: 'dos\n', etag: null } });
    assert.deepEqual([write.status, write.error], [403, 'read-only']);
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'uno\n');
  } finally { await cleanup(); }
});
