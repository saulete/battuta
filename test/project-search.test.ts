import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { compile, expand, findAll, preview, replaceAll, QueryError } from '../src/system/text-search.ts';
import { BusyError, replaceInFiles, searchProject, searchable, isLinkIn, runningSearches } from '../src/system/project-search.ts';
import { panelRoutes } from '../src/server/routes/panels.ts';
import { HttpError } from '../src/server/http.ts';
import { EventEmitter } from 'node:events';
import type { ZodType } from 'zod';
import { Files } from '../src/system/files.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { HistoryVersionView as VersionView } from '../src/shared/api.ts';
import { shPath, tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Buscar en el proyecto» (spec 6): what is looked in (what the Files tree shows), how
 * git is run to list it (nothing of the repository runs), the matcher (literal, regex, case, word),
 * the limits that keep a pathological pattern from holding the server, and «Reemplazar» file by file
 * through the path of «Guardar».
 */

const LIT = { matchCase: false, wholeWord: false, regex: false };
const isolated = (dir: string) => ({ ...process.env, GIT_CONFIG_GLOBAL: join(dir, 'empty-gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@e.st', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@e.st' });

async function folder(dir: string, files: Record<string, string | Buffer>, name = 'proj') {
  const root = join(dir, name);
  await mkdir(root, { recursive: true });
  for (const [p, data] of Object.entries(files)) { await mkdir(join(root, p, '..'), { recursive: true }); await writeFile(join(root, p), data); }
  return realpath(root);
}
async function repo(dir: string, files: Record<string, string | Buffer>, name = 'repo') {
  await writeFile(join(dir, 'empty-gitconfig'), '');
  const root = await folder(dir, files, name);
  const env = isolated(dir);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env }).toString();
  git('init', '-q', '-b', 'main');
  return { root, git, commit: () => { git('add', '-A'); git('commit', '-q', '-m', 'c'); } };
}
const paths = (r: { files: { path: string }[] }) => r.files.map((f) => f.path).sort();
const search = (root: string, q: string, o: Partial<typeof LIT> = {}, more: Partial<Parameters<typeof searchProject>[3]> = {}) =>
  searchProject(root, q, { ...LIT, ...o }, { forbidden: [], showHidden: false, env: { HOME: '/nonexistent-home' }, ...more });

test('the matcher: literal by default, case, whole word (any script) and regular expressions; never empty matches; previews cut around the match', () => {
  const text = 'Foo foo food\r\nfoo_bar año foo\nniño\n';
  const spots = (q: string, o: Partial<typeof LIT> = {}) => findAll(text, compile(q, { ...LIT, ...o })).map((s) => [s.line, s.col, s.len]);
  assert.deepEqual(spots('foo'), [[1, 0, 3], [1, 4, 3], [1, 8, 3], [2, 0, 3], [2, 12, 3]]);
  assert.deepEqual(spots('foo', { matchCase: true }), [[1, 4, 3], [1, 8, 3], [2, 0, 3], [2, 12, 3]]);
  assert.deepEqual(spots('foo', { wholeWord: true }), [[1, 0, 3], [1, 4, 3], [2, 12, 3]], 'foo_bar and food are other words');
  assert.deepEqual(spots('año', { wholeWord: true }), [[2, 8, 3]]);
  assert.deepEqual(spots('ni', { wholeWord: true }), [], '«niño» is one word');
  // A literal query is never a pattern.
  assert.deepEqual(spots('f.o'), []);
  assert.deepEqual(spots('f.o', { regex: true }).length, 5);
  assert.deepEqual(spots('o*', { regex: true }).length, 7, 'empty matches are stepped over, never listed');
  assert.deepEqual(spots('$', { regex: true }), []);
  // The \r of a Windows line is not part of the line.
  assert.deepEqual(spots('food$', { regex: true }), [[1, 8, 4]]);
  assert.throws(() => compile('(', { ...LIT, regex: true }), QueryError);
  assert.throws(() => compile('', LIT), QueryError);
  assert.throws(() => compile('a\nb', LIT), QueryError);
  // Replacing: literal text as typed ($1 is just text); with a pattern, its groups.
  assert.equal(replaceAll('a-1 b-2', compile('(\\w)-(\\d)', { ...LIT, regex: true }), '$2:$1$$', true).text, '1:a$ 2:b$');
  assert.equal(replaceAll('a-1', compile('a-1', LIT), '$1', false).text, '$1');
  assert.equal(replaceAll('x y x', compile('x', LIT), 'z', false, { line: 1, col: 4, len: 1 }).text, 'x y z', 'only the one asked for');
  assert.equal(replaceAll('x\r\nx', compile('x', LIT), 'yy', false).text, 'yy\r\nyy', 'line ends kept');
  assert.equal(expand('$<w>!', /(?<w>a)/u.exec('a')!, true), 'a!');
  const p = preview('x'.repeat(1000) + 'MATCH' + 'y'.repeat(1000), 1000, 5, 100);
  assert.equal(p.text.slice(p.at, p.at + 5), 'MATCH');
  assert.ok(p.text.length <= 100 && p.cutStart && p.cutEnd);
});

test('git lists the files and nothing of the repository runs: no filter, textconv, fsmonitor or hook; Battuta\'s own GIT_DIR is ignored', async () => {
  const { dir, cleanup } = await tempDir();
  const was = process.env.GIT_DIR;
  try {
    const r = await repo(dir, { 'src/a.ts': 'const needle = 1;\n', '.gitattributes': '* filter=evil diff=evil\n' });
    r.commit();
    const marker = join(dir, 'ran');
    // Written with forward slashes: git runs these through sh, also on Windows, where a backslash is an escape.
    const touch = `sh -c 'echo $0 >> ${shPath(marker)}; cat'`;
    for (const k of ['filter.evil.smudge', 'filter.evil.clean', 'filter.evil.process', 'diff.evil.textconv', 'diff.evil.command', 'diff.external', 'core.fsmonitor']) r.git('config', k, touch);
    r.git('config', 'core.hooksPath', shPath(join(dir, 'hooks')));
    await mkdir(join(dir, 'hooks'));
    for (const h of ['post-checkout', 'post-index-change', 'reference-transaction']) await writeFile(join(dir, 'hooks', h), `#!/bin/sh\necho ${h} >> ${shPath(marker)}\n`, { mode: 0o755 });
    // Changed since the commit, and a new file git does not know yet: both found, as the tree shows them.
    await writeFile(join(r.root, 'src/a.ts'), 'const needle = 2;\n');
    await writeFile(join(r.root, 'new.md'), 'a needle here\n');
    // Another repository Battuta's own environment points at: never the one listed.
    const other = await repo(dir, { 'elsewhere.txt': 'needle\n' }, 'other');
    other.commit();
    process.env.GIT_DIR = join(other.root, '.git');
    const got = await search(r.root, 'needle');
    assert.deepEqual(paths(got), ['new.md', 'src/a.ts']);
    assert.equal(got.files.find((f) => f.path === 'src/a.ts')!.matches[0]!.text, 'const needle = 2;', 'the file on disk, read by Battuta, not git');
    assert.equal(existsSync(marker), false, 'nothing of the repository ran');
    // The control: the same repository with a plain git status starts its fsmonitor.
    delete process.env.GIT_DIR;
    execFileSync('git', ['status'], { cwd: r.root, env: isolated(dir), stdio: 'ignore' });
    assert.equal(existsSync(marker), true, 'control: git without Battuta\'s settings runs it');
  } finally {
    if (was === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = was;
    await cleanup();
  }
});

test('what is looked in is what the tree shows: never .git, forbidden places (any case), key names, links, binaries or big files; ignored and node_modules only when shown', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const outside = await folder(dir, { 'secret.txt': 'needle outside\n' }, 'outside');
    const files = {
      'src/a.ts': 'needle\n', '.github/ci.yml': 'needle\n', 'dist/out.js': 'needle\n', '.gitignore': 'dist/\n*.log\n', 'debug.log': 'needle\n',
      'node_modules/pkg/i.js': 'needle\n', 'venv/lib/x.py': 'needle\n', '.env': 'needle\n', 'id_rsa': 'needle\n', 'credentials.txt': 'needle\n',
      'Store/inside.txt': 'needle\n', 'bin.dat': Buffer.concat([Buffer.from('needle'), Buffer.alloc(10), Buffer.from('needle')]), 'big.txt': `needle${'x'.repeat(5000)}`,
    };
    for (const [kind, make] of [['repo', () => repo(dir, files).then((r) => { r.commit(); return r.root; })], ['plain', () => folder(dir, files, 'plain')]] as const) {
      const root = await make();
      await symlink(join(outside, 'secret.txt'), join(root, 'link.txt'));
      await symlink(outside, join(root, 'linked-dir'));
      // A forbidden place inside the folder, written in another case than the list has it.
      const more = { forbidden: [join(root, 'store')], limits: { maxFileBytes: 1000 } };
      const got = await search(root, 'needle', {}, more);
      const seen = paths(got);
      for (const never of ['.env', 'id_rsa', 'credentials.txt', 'Store/inside.txt', 'link.txt', 'linked-dir/secret.txt', 'bin.dat', 'big.txt']) assert.ok(!seen.includes(never), `${kind}: ${never}`);
      assert.ok(!seen.some((p) => p.startsWith('.git/')), kind);
      assert.ok(seen.includes('src/a.ts'), `${kind}: ${seen.join(', ')}`);
      // What starts with a dot is hidden, as the tree hides it, with git or without.
      assert.ok(!seen.includes('.github/ci.yml'), kind);
      assert.ok(!seen.includes('node_modules/pkg/i.js'), kind);
      // A tool's folder: left out of Battuta's walk; versioned in git (as here), searched like the tree shows it.
      assert.equal(seen.includes('venv/lib/x.py'), kind === 'repo', kind);
      assert.equal(got.binary, 1, kind);
      assert.equal(got.tooBig, 1, kind);
      if (kind === 'repo') assert.ok(!seen.includes('dist/out.js') && !seen.includes('debug.log'), 'what git ignores is not looked in');
      // «Ver lo ignorado»: the tools' folders and what git ignores too, but still nothing forbidden or secret.
      const all = paths(await search(root, 'needle', {}, { ...more, showHidden: true }));
      for (const p of ['dist/out.js', 'debug.log', 'node_modules/pkg/i.js', 'venv/lib/x.py', '.github/ci.yml']) assert.ok(all.includes(p), `${kind} shown: ${p}`);
      for (const never of ['.env', 'id_rsa', 'Store/inside.txt', 'link.txt', 'linked-dir/secret.txt']) assert.ok(!all.includes(never), `${kind} shown: ${never}`);
      // The list itself, as the worker gets it.
      const list = await searchable(root, { forbidden: [join(root, 'STORE')], showHidden: false, env: {} });
      assert.ok(!list.files.some((p) => /^(store|\.git)\//i.test(p)), kind);
    }
  } finally { await cleanup(); }
});

test('what starts with a dot is not looked in until «Ver ocultos e ignorados», at any depth, home or not', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = await folder(dir, { 'notes.txt': 'needle\n', '.zsh_history': 'needle\n', '.ssh/config': 'needle\n', 'proj/notes.txt': 'needle\n', 'proj/.toolrc': 'needle\n', '.config/nvim/init.lua': 'needle\n' }, 'person');
    const listed = async (more: { showHidden?: boolean } = {}) => (await searchable(home, { forbidden: [], showHidden: false, env: {}, home, ...more })).files;
    assert.deepEqual(await listed(), ['notes.txt', 'proj/notes.txt'], 'dot entries are left out, deeper ones too');
    assert.ok((await listed({ showHidden: true })).includes('.zsh_history'), 'the toggle looks in them');
    assert.ok((await listed({ showHidden: true })).includes('proj/.toolrc'));
    // A panel opened inside home (a dot folder as a project): its files are found, as in any project.
    const inner = join(home, '.config', 'nvim');
    assert.deepEqual((await searchable(inner, { forbidden: [], showHidden: false, env: {}, home })).files, ['init.lua']);
    // A project that contains home: home's own dot entries are out, the rest of home is searched.
    const above = await searchable(dir, { forbidden: [], showHidden: false, env: {}, home });
    assert.ok(!above.files.some((p) => /^person\/\./.test(p)), above.files.join(' '));
    assert.ok(above.files.includes('person/notes.txt'));
    // No home given (any other project): the same rule.
    const other = await searchable(home, { forbidden: [], showHidden: false, env: {} });
    assert.ok(!other.files.includes('.zsh_history'));
  } finally { await cleanup(); }
});

test('the limits: a pathological pattern is stopped per file, the rest is still searched, and the caps say there is more', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = await folder(dir, { 'a.txt': 'aaa\n', 'slow.txt': `${'a'.repeat(40)}!\n`, 'z.txt': 'aaaa\n' });
    const t0 = Date.now();
    // The product's limit per file (2 s): on a busy machine a normal file never reaches it (issue
    // 181), while this pattern on slow.txt takes some 2^40 steps. Under the total limit, so what
    // stops it is the limit per file; without it, it would take hours.
    const got = await search(root, '(a+)+$', { regex: true }, { limits: { fileMs: 2000, maxMs: 20_000 } });
    assert.ok(Date.now() - t0 < 12_000, `bounded (${Date.now() - t0} ms)`);
    assert.deepEqual(got.slow, ['slow.txt']);
    assert.deepEqual(paths(got), ['a.txt', 'z.txt'], 'the files around it are still searched');
    assert.equal(runningSearches(), 0);
    // The total limit: with a short one, the answer says it did not look at everything.
    const late = await search(root, '(a+)+$', { regex: true }, { limits: { fileMs: 5000, maxMs: 300 } });
    assert.equal(late.partial, true);
    // At most so many matches shown; the count of each file is whole.
    const many = await folder(dir, { 'm.txt': 'x '.repeat(50), 'n.txt': 'x\n' }, 'many');
    const capped = await search(many, 'x', {}, { limits: { maxMatches: 10 } });
    assert.equal(capped.more, true);
    assert.equal(capped.files[0]!.count, 50);
    assert.equal(capped.files[0]!.matches.length, 10);
    await assert.rejects(search(root, '(', { regex: true }), QueryError);
  } finally { await cleanup(); }
});

test('«Reemplazar»: one at a time, a file changed meanwhile is left as it is and said; forbidden places, key names, links and .git are refused', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = await folder(dir, { 'a.txt': 'foo foo\n', 'b.txt': 'foo\n', 'c.txt': 'x foo\n', 'Store/s.txt': 'foo\n', '.env': 'foo\n' });
    await symlink(join(root, 'a.txt'), join(root, 'l.txt'));
    const files = new Files(root, join(dir, 'trash'), [join(root, 'store')]);
    const saved: string[] = [];
    const io = {
      read: (rel: string) => files.read(rel),
      save: async (rel: string, text: string, etag: string) => { saved.push(rel); return files.write(rel, text, etag); },
      isLink: (rel: string) => isLinkIn(root, rel),
    };
    const found = await search(root, 'foo', {}, { forbidden: [join(root, 'store')] });
    const of = (p: string) => found.files.find((f) => f.path === p)!;
    assert.deepEqual(paths(found), ['a.txt', 'b.txt', 'c.txt']);
    // b.txt changes after the search.
    await writeFile(join(root, 'b.txt'), 'foo, by the session\n');
    const r = await replaceInFiles([
      ...['a.txt', 'b.txt', 'c.txt'].map((p) => ({ path: p, etag: of(p).etag, count: of(p).count })),
      { path: 'Store/s.txt', etag: 'x', count: 1 }, { path: '.env', etag: 'x', count: 1 }, { path: 'l.txt', etag: of('a.txt').etag, count: 2 },
      { path: '.GIT/config', etag: 'x', count: 1 }, { path: '../a.txt', etag: 'x', count: 1 },
    ], 'foo', LIT, 'bar', io);
    assert.deepEqual(r.map((x) => [x.path, x.status, 'why' in x ? x.why : 'replaced' in x ? x.replaced : '']), [
      ['a.txt', 'done', 2], ['b.txt', 'changed', ''], ['c.txt', 'done', 1],
      ['Store/s.txt', 'refused', 'forbidden'], ['.env', 'refused', 'secret'], ['l.txt', 'refused', 'link'], ['.GIT/config', 'refused', 'forbidden'], ['../a.txt', 'refused', 'outside'],
    ]);
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'bar bar\n');
    assert.equal(await readFile(join(root, 'b.txt'), 'utf8'), 'foo, by the session\n', 'never overwritten');
    assert.equal(await readFile(join(root, 'c.txt'), 'utf8'), 'x bar\n');
    assert.equal(await readFile(join(root, 'Store/s.txt'), 'utf8'), 'foo\n');
    assert.deepEqual(saved, ['a.txt', 'c.txt'], 'only through «Guardar»');
    const done = r[0] as { etag: string };
    assert.equal(done.etag, (await files.read('a.txt')).etag, 'the new tag, for the open tab');
    // One by one: the match asked for, only if it is still where the page saw it.
    const again = await search(root, 'bar');
    const a = again.files.find((f) => f.path === 'a.txt')!;
    const one = await replaceInFiles([{ path: 'a.txt', etag: a.etag, count: a.count, only: { line: 1, col: 4, len: 3 } }], 'bar', LIT, 'baz', io);
    assert.equal(one[0]!.status, 'done');
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'bar baz\n');
    const gone = await replaceInFiles([{ path: 'a.txt', etag: (await files.read('a.txt')).etag, count: 1, only: { line: 1, col: 4, len: 3 } }], 'bar', LIT, 'baz', io);
    assert.equal(gone[0]!.status, 'changed', 'that match is not there any more');
    // Other matches than shown (the same tag cannot have them, but a wrong count is never trusted).
    const wrong = await replaceInFiles([{ path: 'c.txt', etag: (await files.read('c.txt')).etag, count: 3 }], 'bar', LIT, 'q', io);
    assert.equal(wrong[0]!.status, 'changed');
  } finally { await cleanup(); }
});

async function app(dir: string) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const empty = join(dir, 'empty-gitconfig');
  await writeFile(empty, '');
  const a = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, GIT_CONFIG_GLOBAL: empty }, port: 0, webRoot: dir, engine: new FakeEngine(null) });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    app: a,
    get: (p: string) => fetch(`${base}${p}`, { headers: h }),
    post: (p: string, body: unknown) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(body) }),
  };
}

test('the routes: the server answers other requests while a pathological search runs; «Reemplazar todos» keeps the Historial copy before each file and reports each one', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await app(dir);
  try {
    const work = await folder(dir, { 'acta.md': 'foo uno\n', 'notas.md': 'foo dos\nfoo tres\n', 'otra.md': 'foo\n', 'slow.txt': `${'a'.repeat(40)}!\n` }, 'informes');
    const p = (await (await c.post('/api/projects', { path: work })).json()) as { id: string };
    const panel = `/api/panel/project/${p.id}`;
    // A pattern that backtracks without end on slow.txt: the list of files still answers at once.
    const slow = c.get(`${panel}/fs/search?q=${encodeURIComponent('(a+)+$')}&regex=1`);
    await new Promise((r) => setTimeout(r, 150));
    const t0 = Date.now();
    assert.equal((await c.get(`${panel}/fs/list?path=`)).status, 200);
    assert.ok(Date.now() - t0 < 1000, `the server answered in ${Date.now() - t0} ms`);
    const s = (await (await slow).json()) as { slow: string[] };
    assert.deepEqual(s.slow, ['slow.txt']);
    assert.equal((await c.get(`${panel}/fs/search?q=(&regex=1`)).status, 400);

    const found = (await (await c.get(`${panel}/fs/search?q=foo`)).json()) as { files: { path: string; etag: string; count: number }[] };
    assert.deepEqual(found.files.map((f) => [f.path, f.count]), [['acta.md', 1], ['notas.md', 2], ['otra.md', 1]]);
    await writeFile(join(work, 'otra.md'), 'foo, changed meanwhile\n');
    const res = await c.post(`${panel}/fs/replace-text`, { query: 'foo', options: LIT, replacement: 'bar', files: found.files.map((f) => ({ path: f.path, etag: f.etag, count: f.count })) });
    assert.equal(res.status, 200);
    const { results } = (await res.json()) as { results: { path: string; status: string; replaced?: number }[] };
    assert.deepEqual(results.map((r) => [r.path, r.status, r.replaced]), [['acta.md', 'done', 1], ['notas.md', 'done', 2], ['otra.md', 'changed', undefined]]);
    assert.equal(await readFile(join(work, 'notas.md'), 'utf8'), 'bar dos\nbar tres\n');
    assert.equal(await readFile(join(work, 'otra.md'), 'utf8'), 'foo, changed meanwhile\n');
    // Historial: the version there was, then the new one, for each file replaced; none for the one left.
    const list = async (path: string) => ((await (await c.get(`${panel}/history?path=${path}`)).json()) as { versions: VersionView[] }).versions;
    await until(async () => (await list('notas.md')).length === 2);
    assert.deepEqual((await list('notas.md')).map((v) => v.why), ['save', 'before-save']);
    const before = (await (await c.get(`${panel}/history/${(await list('notas.md'))[1]!.id}/file`)).json()) as { text: string };
    assert.equal(before.text, 'foo dos\nfoo tres\n');
    await until(async () => (await list('acta.md')).length === 2);
    assert.deepEqual(await list('otra.md'), []);
    // Bad requests: too many files.
    assert.equal((await c.post(`${panel}/fs/replace-text`, { query: 'foo', options: LIT, replacement: 'x', files: Array.from({ length: 201 }, (_, i) => ({ path: `f${i}`, etag: 'e', count: 1 })) })).status, 400);

    // Searches and replaces share four places for their worker threads: the fifth hears 429 `busy`.
    const slowOnes = Array.from({ length: 4 }, () => c.get(`${panel}/fs/search?q=${encodeURIComponent('(a+)+$')}&regex=1`));
    await until(() => runningSearches() === 4);
    assert.equal((await c.get(`${panel}/fs/search?q=foo`)).status, 429);
    const busy = await c.post(`${panel}/fs/replace-text`, { query: 'bar', options: LIT, replacement: 'x', files: [{ path: 'acta.md', etag: 'e', count: 1 }] });
    assert.equal(busy.status, 429);
    assert.equal(((await busy.json()) as { error: string }).error, 'busy');
    for (const r of await Promise.all(slowOnes)) assert.equal(r.status, 200);
    assert.equal(runningSearches(), 0);
    assert.equal((await c.get(`${panel}/fs/search?q=foo`)).status, 200, 'and a place again once they end');
  } finally { await c.app.close(); await cleanup(); }
});

test('a page that may not write: «Reemplazar» answers 403 `read-only` and touches nothing; searching is fine', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = await folder(dir, { 'a.txt': 'foo\n' });
    const routes = panelRoutes({
      resolve: async () => ({ root, writable: false }), trashDir: join(dir, 'trash'), hub: { publish() {} } as never, forbidden: [],
      trash: { keep: () => Promise.reject(new Error('no')), restore: async () => null }, local: () => true, openPath: async () => {},
      init: { target: async () => null, busyBy: () => null, lastIdentity: () => null, done: async () => {} }, env: {},
    });
    const route = (method: string, end: string) => routes.find((r) => r.method === method && r.path.endsWith(end))!;
    const ctx = (query: string, body: unknown = null) => {
      const sent: { status?: number; body?: string } = {};
      const res = Object.assign(new EventEmitter(), {
        writableFinished: false,
        writeHead(s: number) { sent.status = s; return res; }, setHeader() {}, end(b?: string) { sent.body = b; res.writableFinished = true; },
      });
      return { sent, c: { req: {} as never, res: res as never, url: new URL(`http://x/api/panel/project/p${query}`), params: { kind: 'project', sid: 'p' }, body: async <S>(s: ZodType<S>) => s.parse(body), raw: async () => Buffer.alloc(0) } };
    };
    const etag = (await new Files(root, join(dir, 'trash')).read('a.txt')).etag;
    const r = ctx('', { query: 'foo', options: LIT, replacement: 'bar', files: [{ path: 'a.txt', etag, count: 1 }] });
    await assert.rejects(Promise.resolve(route('POST', '/fs/replace-text').handler(r.c)), (e: unknown) => e instanceof HttpError && e.status === 403 && e.message === 'read-only');
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'foo\n');
    const s = ctx('?q=foo');
    await route('GET', '/fs/search').handler(s.c);
    assert.equal(s.sent.status, 200);
    assert.equal((JSON.parse(s.sent.body!) as { files: unknown[] }).files.length, 1);
  } finally { await cleanup(); }
});

test('git\'s list is searched as the tree shows it: a versioned file in a folder named like a tool\'s (env, venv, Pods) is looked in', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const files = { 'src/env/production.ts': 'needle\n', 'venv/tracked.py': 'needle\n', 'Pods/Podfile.txt': 'needle\n', 'node_modules/x/i.js': 'needle\n', 'a.ts': 'needle\n' };
    const r = await repo(dir, files);
    r.commit();
    assert.deepEqual(paths(await search(r.root, 'needle')), ['Pods/Podfile.txt', 'a.ts', 'src/env/production.ts', 'venv/tracked.py'], 'node_modules stays out, as the tree hides it');
    // Battuta's own walk (no git) still leaves the tools' folders out.
    const plain = await folder(dir, files, 'plain');
    assert.deepEqual(paths(await search(plain, 'needle')), ['a.ts']);
  } finally { await cleanup(); }
});

test('a repository git will not list: walked instead, and the answer says so', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = await repo(dir, { 'a.ts': 'needle\n', 'dist/out.js': 'needle\n', '.gitignore': 'dist/\n' });
    r.commit();
    // A config git cannot read: every git call there fails.
    await writeFile(join(r.root, '.git', 'config'), '[[[ not a config\n');
    const got = await search(r.root, 'needle');
    assert.equal(got.note, 'git-refused');
    assert.deepEqual(paths(got), ['a.ts', 'dist/out.js'], 'the walk does not know what git ignores');
    // A plain folder is no repository: no note.
    assert.equal((await search(await folder(dir, { 'b.ts': 'needle\n' }, 'plain'), 'needle')).note, null);
  } finally { await cleanup(); }
});

test('on a Mac, a folder the disk spells otherwise than git (decomposed «año», «Src» for «src») is searched and replaced in', { skip: process.platform !== 'darwin' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const nfd = 'año';
    const r = await repo(dir, { [`${nfd}/x.txt`]: 'needle\n', 'src/y.txt': 'needle\n' });
    r.commit();
    // git keeps «src»; the disk now says «Src» (a rename that only changes the case).
    execFileSync('mv', [join(r.root, 'src'), join(r.root, 'tmp-src')]);
    execFileSync('mv', [join(r.root, 'tmp-src'), join(r.root, 'Src')]);
    const listed = await searchable(r.root, { forbidden: [], showHidden: false, env: {} });
    assert.deepEqual(listed.files.map((p) => p.normalize('NFC')).sort(), ['año/x.txt', 'src/y.txt'], 'as git lists them');
    const got = await search(r.root, 'needle');
    assert.equal(got.files.length, 2, got.files.map((f) => f.path).join(', '));
    const files = new Files(r.root, join(dir, 'trash'));
    const io = { read: (rel: string) => files.read(rel), save: (rel: string, text: string, etag: string) => files.write(rel, text, etag), isLink: (rel: string) => isLinkIn(r.root, rel) };
    const done = await replaceInFiles(got.files.map((f) => ({ path: f.path, etag: f.etag, count: f.count })), 'needle', LIT, 'pin', io);
    assert.deepEqual(done.map((d) => d.status), ['done', 'done']);
    assert.equal(await readFile(join(r.root, 'Src', 'y.txt'), 'utf8'), 'pin\n');
    assert.equal(await readFile(join(r.root, nfd, 'x.txt'), 'utf8'), 'pin\n');
    // A real link on the way is still refused.
    await symlink(join(r.root, 'Src'), join(r.root, 'linked'));
    assert.equal(await isLinkIn(r.root, 'linked/y.txt'), true);
  } finally { await cleanup(); }
});

test('searches and replaces share the places for worker threads: the fifth at once is refused (BusyError)', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = await folder(dir, { 'slow.txt': `${'a'.repeat(40)}!\n`, 'a.txt': 'foo\n' });
    const slowOnes = Array.from({ length: 4 }, () => search(root, '(a+)+$', { regex: true }, { limits: { fileMs: 600, maxMs: 2000 } }));
    assert.equal(runningSearches(), 4);
    await assert.rejects(search(root, 'foo'), BusyError);
    const io = { read: async () => ({ text: 'foo', etag: 'e', damaged: false, tooBig: false, binary: false }), save: async () => ({ etag: 'f' }), isLink: async () => false };
    await assert.rejects(replaceInFiles([{ path: 'a.txt', etag: 'e', count: 1 }], 'foo', LIT, 'bar', io), BusyError);
    await Promise.all(slowOnes);
    assert.equal(runningSearches(), 0);
    assert.equal((await replaceInFiles([{ path: 'a.txt', etag: 'e', count: 1 }], 'foo', LIT, 'bar', io))[0]!.status, 'done', 'a replace holds a place and gives it back');
    assert.equal(runningSearches(), 0);
  } finally { await cleanup(); }
});
