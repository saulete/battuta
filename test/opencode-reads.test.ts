import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { opencodeReadsInside } from '../src/system/opencode-reads.ts';
import { tempDir } from './helpers.ts';

/**
 * Which of OpenCode's reads and searches Battuta answers by itself (no card): only what really
 * is inside the session's folder (its links resolved), or inside that session's own copy of the
 * Library's skills; never a secret-looking file, git's folder, a forbidden place, a path that does not
 * exist, nor a pattern that could reach out. Everything else is a card.
 */
const posix = process.platform !== 'win32';

async function place() {
  const t = await tempDir();
  const dir = await realpath(t.dir);
  const work = join(dir, 'repo', 'project');
  await mkdir(join(work, 'docs'), { recursive: true });
  await mkdir(join(work, '.git'), { recursive: true });
  await writeFile(join(work, '.git', 'config'), '[core]\n');
  await writeFile(join(work, 'notes.txt'), 'n\n');
  await writeFile(join(work, 'docs', 'a.md'), 'a\n');
  for (const f of ['.env', '.env.local', '.npmrc', '.netrc', '.git-credentials', 'server.pem', 'credentials.json']) await writeFile(join(work, f), 'x\n');
  await writeFile(join(dir, 'repo', 'secret.txt'), 's\n');
  const outside = join(dir, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'o.txt'), 'o\n');
  await symlink(join(outside, 'o.txt'), join(work, 'file-link.txt'));
  await symlink(outside, join(work, 'folder-link'));
  await symlink(join(work, 'notes.txt'), join(work, 'inner-link.txt'));
  const skills = join(dir, 'person', 'run', 'opencode-library', 's1', 'skills');
  await mkdir(join(skills, 'demo'), { recursive: true });
  await writeFile(join(skills, 'demo', 'SKILL.md'), '---\nname: demo\n---\n');
  await symlink(join(outside, 'o.txt'), join(skills, 'demo', 'escape.txt'));
  const near = join(dir, 'person', 'run', 'opencode-library', 's1', 'skills-other');
  await mkdir(near, { recursive: true });
  await writeFile(join(near, 'x.md'), 'x\n');
  const recipeFiles = join(dir, 'person', 'run', 'opencode-recipe-files', 's1');
  await mkdir(join(recipeFiles, 'informe'), { recursive: true });
  await writeFile(join(recipeFiles, 'informe', 'plantilla.md'), 'p\n');
  await symlink(join(outside, 'o.txt'), join(recipeFiles, 'informe', 'escape.md'));
  const forbidden = join(work, 'docs', 'private');
  await mkdir(forbidden);
  await writeFile(join(forbidden, 'p.txt'), 'p\n');
  return { ...t, dir, work, outside, skills, near, forbidden, recipeFiles };
}

test('reads inside the session\'s folder pass; outside, through a link out, or that do not exist ask', { skip: !posix }, async () => {
  const p = await place();
  try {
    const ok = opencodeReadsInside({ cwd: p.work, skills: p.skills, forbidden: [p.forbidden] });
    const read = (path: unknown) => ok('read', { path });
    assert.equal(await read(join(p.work, 'notes.txt')), true);
    assert.equal(await read('notes.txt'), true, 'relative to the session\'s folder');
    assert.equal(await read('docs/a.md'), true);
    assert.equal(await read(join(p.work, 'docs')), true, 'a folder inside (its entries)');
    assert.equal(await read(p.work), true, 'the folder itself');
    assert.equal(await read(join(p.work, 'inner-link.txt')), true, 'a link that stays inside');
    assert.equal(await read(join(p.dir, 'repo', 'secret.txt')), false, 'the repository above');
    assert.equal(await read('../secret.txt'), false);
    assert.equal(await read(join(p.work, 'file-link.txt')), false, 'a link out');
    assert.equal(await read(join(p.work, 'folder-link', 'o.txt')), false, 'through a folder link out');
    assert.equal(await read(join(p.work, 'folder-link')), false);
    assert.equal(await read(p.outside), false);
    assert.equal(await read(join(p.work, 'missing.txt')), false, 'what does not exist');
    assert.equal(await read('~/notes.txt'), false, 'the home folder');
    assert.equal(await read(join(p.work, 'docs', '*.md')), false, 'wildcards in a path');
    assert.equal(await read(join(p.forbidden, 'p.txt')), false, 'a forbidden place');
    for (const bad of [undefined, 3, '', 'a\0b']) assert.equal(await read(bad), false, `a path ${JSON.stringify(bad)}`);
  } finally { await p.cleanup(); }
});

test('secret-looking files and git\'s folder ask even inside', { skip: !posix }, async () => {
  const p = await place();
  try {
    const ok = opencodeReadsInside({ cwd: p.work, skills: null, forbidden: [] });
    for (const f of ['.env', '.env.local', '.npmrc', '.netrc', '.git-credentials', 'server.pem', 'credentials.json', '.git/config', '.git']) assert.equal(await ok('read', { path: join(p.work, f) }), false, f);
  } finally { await p.cleanup(); }
});

test('that session\'s skills: their real path inside its copy, no link out, and not a folder whose name only starts the same', { skip: !posix }, async () => {
  const p = await place();
  try {
    const ok = opencodeReadsInside({ cwd: p.work, skills: p.skills, forbidden: [] });
    assert.equal(await ok('read', { path: 'skill://demo/SKILL.md' }), true, 'OpenCode\'s own name for a configured skill');
    assert.equal(await ok('read', { path: 'skill://demo' }), true);
    assert.equal(await ok('read', { path: join(p.skills, 'demo', 'SKILL.md') }), true);
    assert.equal(await ok('read', { path: join(p.skills, 'demo', 'escape.txt') }), false, 'a link out of the copy');
    assert.equal(await ok('read', { path: join(p.near, 'x.md') }), false, 'same prefix, another folder');
    assert.equal(await ok('grep', { pattern: 'x', path: p.skills }), false, 'only reads of the skills, never searches there');
    const none = opencodeReadsInside({ cwd: p.work, skills: null, forbidden: [] });
    assert.equal(await none('read', { path: join(p.skills, 'demo', 'SKILL.md') }), false, 'without skills, nothing there');
  } finally { await p.cleanup(); }
});

test('that session\'s recipe files: read without a card inside its folder, never through a link out nor searched', { skip: !posix }, async () => {
  const p = await place();
  try {
    const none = opencodeReadsInside({ cwd: p.work, skills: p.skills, forbidden: [] });
    assert.equal(await none('read', { path: join(p.recipeFiles, 'informe', 'plantilla.md') }), false, 'without recipe files, nothing there');
    const ok = opencodeReadsInside({ cwd: p.work, skills: null, recipeFiles: p.recipeFiles, forbidden: [] });
    assert.equal(await ok('read', { path: join(p.recipeFiles, 'informe', 'plantilla.md') }), true, 'inside the session\'s recipe folder');
    assert.equal(await ok('read', { path: p.recipeFiles }), true, 'the folder itself');
    assert.equal(await ok('read', { path: join(p.recipeFiles, 'informe', 'escape.md') }), false, 'a link out of the folder asks');
    assert.equal(await ok('read', { path: join(p.outside, 'o.txt') }), false, 'the file it points at is out');
    assert.equal(await ok('read', { path: join(p.recipeFiles, 'informe', 'missing.md') }), false, 'what does not exist');
    assert.equal(await ok('grep', { pattern: 'x', path: p.recipeFiles }), false, 'only reads of the recipe files, never searches there');
    const off = opencodeReadsInside({ cwd: p.work, skills: null, recipeFiles: null, forbidden: [] });
    assert.equal(await off('read', { path: join(p.recipeFiles, 'informe', 'plantilla.md') }), false, 'off: nothing there');
  } finally { await p.cleanup(); }
});

test('searches: their folder, their include and their pattern are paths; anything that could reach out asks', { skip: !posix }, async () => {
  const p = await place();
  try {
    const ok = opencodeReadsInside({ cwd: p.work, skills: null, forbidden: [join(p.dir, 'elsewhere')] });
    assert.equal(await ok('grep', { pattern: 'TODO' }), true, 'no path: the session\'s folder');
    assert.equal(await ok('grep', { pattern: 'TODO', path: 'docs' }), true);
    assert.equal(await ok('grep', { pattern: 'TODO', path: p.work, include: '*.md' }), false, 'any include asks: it reaches what git ignores too');
    assert.equal(await ok('grep', { pattern: '../../etc', path: p.work }), true, 'what is searched for is not a path');
    assert.equal(await ok('grep', { pattern: 'x', path: join(p.dir, 'repo') }), false);
    assert.equal(await ok('grep', { pattern: 'x', include: '../../*.txt' }), false, 'an include that climbs');
    assert.equal(await ok('grep', { pattern: 'x', include: '/etc/*' }), false, 'an absolute include');
    assert.equal(await ok('grep', { pattern: 'x', include: '**/.env' }), false, 'an include aimed at secrets');
    assert.equal(await ok('grep', { pattern: 'x', path: join(p.work, 'folder-link') }), false);
    assert.equal(await opencodeReadsInside({ cwd: p.work, skills: null, forbidden: [p.forbidden] })('grep', { pattern: 'x', path: p.forbidden }), false, 'in a forbidden place');
    assert.equal(await ok('glob', { pattern: '**/*.md' }), true);
    assert.equal(await ok('glob', { pattern: '*.md', path: 'docs' }), true);
    assert.equal(await ok('glob', { pattern: join(p.outside, '*') }), false, 'an absolute pattern');
    assert.equal(await ok('glob', { pattern: '../**/*' }), false, 'a pattern that climbs');
    assert.equal(await ok('glob', { pattern: 'docs/../../*' }), false);
    assert.equal(await ok('glob', { pattern: '~/*' }), false);
    assert.equal(await ok('glob', { pattern: '*', path: join(p.dir, 'repo') }), false);
    assert.equal(await ok('glob', { pattern: '*', path: 'docs/*' }), false, 'wildcards in its folder');
  } finally { await p.cleanup(); }
});

test('a search over a folder with a forbidden place below asks; every include asks', { skip: !posix }, async () => {
  const p = await place();
  try {
    const ok = opencodeReadsInside({ cwd: p.work, skills: null, forbidden: [p.forbidden] });
    assert.equal(await ok('grep', { pattern: 'x' }), false, 'the forbidden place is below the folder');
    assert.equal(await ok('grep', { pattern: 'x', path: 'docs' }), false, 'and below docs');
    assert.equal(await ok('glob', { pattern: '**/*', hidden: true }), false, 'its names too');
    const clean = opencodeReadsInside({ cwd: p.work, skills: null, forbidden: [join(p.dir, 'elsewhere')] });
    assert.equal(await clean('grep', { pattern: 'x', path: 'docs' }), true, 'a forbidden place elsewhere does not matter');
    // An include also reaches what git ignores (`*.sh` finds an ignored `.env.sh`): every one asks.
    const bad = [
      '.env*', '.en?', '[.]env', '{.env,x}', '**/.env', '*.pem', 'id_*', '.npmrc', '**/.git/**', '*credentials*',
      'sub/[.]env', 'sub/?env', 'sub/.e*', 'sub/*', 'sub/**', 'config/[.]env', 'sub/d*/**/[.]env', '.e\\nv', 'id_rs\\a', '*.p\\em',
      '[].]env', '{[.,]env}', 'id_ecdsa', '*.p12', '*.pfx', '*.kdbx', 'pass*', '*.yml', '*.json', '*kubeconfig', '[.]envrc', 'README', '*', '**/*',
      'src/.hidden/**/*.ts', '*.{ts,env}', '*.t?', 'node_modules/**/*.js/../x',
    ];
    for (const include of bad) assert.equal(await clean('grep', { pattern: 'x', include }), false, `include ${include}`);
    for (const include of ['*.md', '**/*.ts', 'src/**/*.{js,ts}', '*.sh', '!*.min.js']) assert.equal(await clean('grep', { pattern: 'x', include }), false, `include ${include}`);
    assert.equal(await clean('grep', { pattern: 'x', include: '' }), true, 'an empty include is none');
    // A glob lists names only: it stays below its folder, aims at no secret by name, and has no escapes.
    for (const pattern of ['.env*', '**/.git/**', 'a\\b', '**/.npmrc']) assert.equal(await clean('glob', { pattern }), false, `glob ${pattern}`);
    for (const pattern of ['**/*', '*.json', 'src/**/*.{ts,tsx}']) assert.equal(await clean('glob', { pattern }), true, `glob ${pattern}`);
  } finally { await p.cleanup(); }
});

test('a search with a filter of files always asks: an include, or the Grep glob', { skip: !posix }, async () => {
  const p = await place();
  try {
    const on = opencodeReadsInside({ cwd: p.work, skills: null, forbidden: [] });
    assert.equal(await on('grep', { pattern: 'x', include: '*.ts' }), false, 'an ordinary include, inside');
    assert.equal(await on('grep', { pattern: 'x', include: '**/*.ts' }), false);
    assert.equal(await on('grep', { pattern: 'x', include: '*.{ts,tsx}' }), false);
    assert.equal(await on('grep', { pattern: 'x', include: '*.md', path: 'docs' }), false);
    assert.equal(await on('grep', { pattern: 'x', glob: '*.ts' }), false, 'Claude Code\'s glob too');
    assert.equal(await on('grep', { pattern: 'x', glob: '*nv' }), false);
    assert.equal(await on('grep', { pattern: 'x', include: '' }), true, 'an empty include is no filter');
    assert.equal(await on('grep', { pattern: 'x', include: '*.ts', path: join(p.dir, 'repo') }), false, 'outside');
    const blocked = opencodeReadsInside({ cwd: p.work, skills: null, forbidden: [p.forbidden] });
    assert.equal(await blocked('grep', { pattern: 'x', include: '*.ts', path: p.forbidden }), false, 'a forbidden place');
    assert.equal(await on('grep', { pattern: 'x', include: '*.ts', hidden: true }), false, 'hidden: a card');
    assert.equal(await blocked('grep', { pattern: 'x', path: 'docs' }), false, 'a forbidden place below still asks');
    assert.equal(await on('glob', { pattern: '**/*.ts', hidden: true }), true, 'glob lists names only, as before');
  } finally { await p.cleanup(); }
});

test('only read, grep and glob; anything else is never answered here', async () => {
  const ok = opencodeReadsInside({ cwd: '/', skills: null, forbidden: [] });
  for (const name of ['edit', 'write', 'shell', 'webfetch', 'skill', 'execute', 'list', 'external_directory', 'battuta_show_file']) assert.equal(await ok(name, { path: '/' }), false, name);
});

test('a file Battuta attached to the session reads with no card, by its absolute path only, and never by a search', { skip: !posix }, async () => {
  const p = await place();
  try {
    const attachedFile = join(p.outside, 'o.txt');
    const asked: string[] = [];
    const ok = opencodeReadsInside({ cwd: p.work, skills: null, forbidden: [], attached: async (path) => { asked.push(path); return path === attachedFile; } });
    assert.equal(await ok('read', { path: attachedFile }), true, 'its own attachment');
    assert.equal(await ok('read', { path: join(p.dir, 'repo', 'secret.txt') }), false, 'anything else outside still asks');
    assert.equal(await ok('read', { path: join(p.outside, '*.txt') }), false, 'no wildcard');
    assert.equal(await ok('read', { path: '../../outside/o.txt' }), false, 'a relative path is the folder\'s rule only');
    assert.equal(await ok('grep', { pattern: 'x', path: p.outside }), false, 'a search is never an attachment');
    assert.equal(await ok('glob', { pattern: '*', path: p.outside }), false);
    assert.deepEqual(asked, [attachedFile, join(p.dir, 'repo', 'secret.txt')]);
  } finally { await p.cleanup(); }
});
