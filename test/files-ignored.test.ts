import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { execFile, execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Files, forgetIgnored, ignoredStats, type FileEntry } from '../src/system/files.ts';
import { tempDir } from './helpers.ts';

/**
 * What git ignores in the Files tree: until «Ver ocultos e ignorados» it is not listed (nor what starts
 * with a dot); with it, `list` marks it grey, asked once per folder with Battuta's hardened git, inside
 * a repository only; when git cannot tell, nothing is marked and the list is as before.
 */
const root = fileURLToPath(new URL('..', import.meta.url));
const isolated = (dir: string) => ({ ...process.env, GIT_CONFIG_GLOBAL: join(dir, 'empty-gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@e.st', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@e.st' });
/** A home without a global excludes file: only the repository's rules count. */
const ENV = { HOME: '/nonexistent-home' };

async function folder(dir: string, files: Record<string, string>, name = 'proj') {
  const at = join(dir, name);
  await mkdir(at, { recursive: true });
  for (const [p, data] of Object.entries(files)) { await mkdir(join(at, p, '..'), { recursive: true }); await writeFile(join(at, p), data); }
  return realpath(at);
}
async function repo(dir: string, files: Record<string, string>, name = 'repo') {
  await writeFile(join(dir, 'empty-gitconfig'), '');
  const at = await folder(dir, files, name);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: at, env: isolated(dir) }).toString();
  git('init', '-q', '-b', 'main');
  return { root: at, git };
}
const grey = (entries: FileEntry[]) => entries.filter((e) => e.ignored).map((e) => e.name).sort();

test('the entries git ignores are marked, folder by folder; tracked files and the rest are not', { skip: process.platform === 'win32' && 'Windows cannot name a file «:odd.log»: a colon is not allowed in its names' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = await repo(dir, {
      '.gitignore': 'dist/\n*.log\nsrc/gen.ts\n!keep.log\nnode_modules/\n',
      'dist/app.js': '', 'dist/sub/b.js': '', 'debug.log': '', 'keep.log': '', 'tracked.log': '', ':odd.log': '', 'two words.log': '',
      'src/app.ts': '', 'src/gen.ts': '', 'node_modules/x/i.js': '', 'README.md': '',
    });
    // A tracked file matching a pattern is not ignored (as git status and the project search have it).
    r.git('add', '-f', 'tracked.log');
    const files = new Files(r.root, join(dir, 'trash'));
    // Until «Ver ocultos e ignorados»: what git ignores and what starts with a dot are not listed at all.
    const shown = (await files.list('', false, { env: ENV })).map((e) => e.name);
    assert.deepEqual(shown, ['src', 'keep.log', 'README.md', 'tracked.log']);
    // With it: everything, what git ignores in grey (node_modules too); `.git` never.
    assert.deepEqual(grey(await files.list('', true, { env: ENV })), [':odd.log', 'debug.log', 'dist', 'node_modules', 'two words.log']);
    assert.ok((await files.list('', true, { env: ENV })).some((e) => e.name === '.gitignore'));
    assert.ok(!(await files.list('', true, { env: ENV })).some((e) => e.name === '.git'));
    assert.deepEqual(grey(await files.list('src', true, { env: ENV })), ['gen.ts']);
    assert.deepEqual((await files.list('src', false, { env: ENV })).map((e) => e.name), ['app.ts']);
    // Inside an ignored folder, everything is.
    assert.deepEqual(grey(await files.list('dist', true, { env: ENV })), ['app.js', 'sub']);
    // The repository's own info/exclude counts too.
    await writeFile(join(r.root, '.git', 'info', 'exclude'), 'README.md\n');
    forgetIgnored(); // an answer is kept a few seconds (below)
    assert.ok(grey(await files.list('', true, { env: ENV })).includes('README.md'));
  } finally { await cleanup(); }
});

test('nothing of the repository runs (fsmonitor, hooks) and Battuta\'s own GIT_DIR is not the one asked', { skip: process.platform === 'win32' }, async () => {
  const { dir, cleanup } = await tempDir();
  const was = process.env.GIT_DIR;
  try {
    const r = await repo(dir, { '.gitignore': '*.log\n', 'a.log': '', 'b.txt': '' });
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'c');
    const marker = join(dir, 'ran');
    r.git('config', 'core.fsmonitor', `sh -c 'echo fsmonitor >> ${marker}'`);
    r.git('config', 'core.hooksPath', join(dir, 'hooks'));
    await mkdir(join(dir, 'hooks'));
    for (const h of ['post-checkout', 'post-index-change', 'reference-transaction']) await writeFile(join(dir, 'hooks', h), `#!/bin/sh\necho ${h} >> ${marker}\n`, { mode: 0o755 });
    // Another repository that ignores everything, which Battuta's own environment points at.
    const other = await repo(dir, { '.gitignore': '*\n' }, 'other');
    process.env.GIT_DIR = join(other.root, '.git');
    const got = await new Files(r.root, join(dir, 'trash')).list('', true, { env: ENV });
    assert.deepEqual(grey(got), ['a.log'], 'the folder\'s own repository answered');
    assert.equal(existsSync(marker), false, 'nothing of the repository ran');
    // The control: a plain git status in that repository starts its fsmonitor.
    delete process.env.GIT_DIR;
    execFileSync('git', ['status'], { cwd: r.root, env: isolated(dir), stdio: 'ignore' });
    assert.equal(existsSync(marker), true, 'control: git without Battuta\'s settings runs it');
  } finally {
    if (was === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = was;
    await cleanup();
  }
});

test('no marks, and no error, where git cannot tell: outside a repository, a repository git refuses, a folder too big, no git at all', { skip: process.platform === 'win32' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    // Outside any repository a .gitignore means nothing to git.
    const plain = await folder(dir, { '.gitignore': '*.log\n', 'a.log': '' }, 'plain');
    assert.deepEqual(grey(await new Files(plain, join(dir, 'trash')).list('', true, { env: ENV })), []);
    // A repository git will not read (its config broken): listed as it is.
    const broken = (await repo(dir, { '.gitignore': '*.log\n', 'a.log': '' }, 'broken')).root;
    await writeFile(join(broken, '.git', 'config'), '[core\nbroken');
    const got = await new Files(broken, join(dir, 'trash')).list('', true, { env: ENV });
    assert.deepEqual(got.map((e) => e.name).sort(), ['.gitignore', 'a.log']);
    assert.deepEqual(grey(got), []);
    // A folder of more than 5000 entries is not asked about.
    const big = (await repo(dir, { '.gitignore': '*.log\n' }, 'big')).root;
    await mkdir(join(big, 'many'));
    await Promise.all(Array.from({ length: 5001 }, (_, i) => writeFile(join(big, 'many', `f${i}.log`), '')));
    const many = await new Files(big, join(dir, 'trash')).list('many', true, { env: ENV });
    assert.equal(many.length, 5001);
    assert.deepEqual(grey(many), []);
    // No git on the PATH (a fresh process: git's place is looked up once): the list, without marks.
    const r = await repo(dir, { '.gitignore': '*.log\n', 'a.log': '', 'b.txt': '' }, 'nogit');
    const script = `const { Files } = await import(${JSON.stringify(pathToFileURL(join(root, 'src/system/files.ts')).href)});
      const l = await new Files(${JSON.stringify(r.root)}, ${JSON.stringify(join(dir, 'trash'))}).list('', true, { env: { HOME: '/nonexistent-home' } });
      console.log(JSON.stringify(l.map((e) => [e.name, !!e.ignored])));`;
    const out = await new Promise<string>((done, fail) => execFile(process.execPath, ['--input-type=module', '-e', script], { env: { PATH: '' } }, (e, so, se) => (e ? fail(new Error(se)) : done(so))));
    assert.deepEqual(JSON.parse(out), [['.gitignore', false], ['a.log', false], ['b.txt', false]]);
  } finally { await cleanup(); }
});

test('a refresh of many open folders runs at most four checks at once, and the same folder asked again soon takes the answer it got', { skip: process.platform === 'win32' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const files: Record<string, string> = { '.gitignore': '*.log\n' };
    for (let i = 0; i < 16; i++) { files[`d${i}/a.log`] = ''; files[`d${i}/b.txt`] = ''; }
    const r = await repo(dir, files);
    const f = new Files(r.root, join(dir, 'trash'));
    forgetIgnored();
    // Sixteen open folders listed together, as a refresh does.
    const all = await Promise.all(Array.from({ length: 16 }, (_, i) => f.list(`d${i}`, true, { env: ENV })));
    for (const l of all) assert.deepEqual(grey(l), ['a.log']);
    assert.equal(ignoredStats.calls, 16, 'one per folder');
    assert.ok(ignoredStats.peak <= 4, `at most four at once (${ignoredStats.peak})`);
    assert.equal(ignoredStats.running, 0);
    // The next refresh, right after: no git at all.
    await Promise.all(Array.from({ length: 16 }, (_, i) => f.list(`d${i}`, true, { env: ENV })));
    assert.equal(ignoredStats.calls, 16);
    // A folder whose entries changed is asked again.
    await writeFile(join(r.root, 'd0', 'c.log'), '');
    assert.deepEqual(grey(await f.list('d0', true, { env: ENV })), ['a.log', 'c.log']);
    assert.equal(ignoredStats.calls, 17);
  } finally { await cleanup(); }
});

test('the tree paints them with an existing grey token', async () => {
  const css = await readFile(join(root, 'web/styles/session.css'), 'utf8');
  assert.match(css, /\.tree-row\.ignored \.tree-name \{ color: var\(--s-muted\); \}/);
});
