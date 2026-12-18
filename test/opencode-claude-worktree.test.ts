import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { opencodeReadsInside } from '../src/system/opencode-reads.ts';
import { acceptEditsAllows } from '../src/core/accept-edits.ts';
import type { ToolCallView } from '../src/shared/events.ts';
import { tempDir } from './helpers.ts';

/**
 * An OpenCode session in a worktree Claude Code made (`<repo>/.claude/worktrees/<name>`): its folder
 * is the session's like any other. Its reads and searches inside are answered with no card, and
 * «Aceptar ediciones» lets its edits through, although the folder lies under a `.claude`: what counts
 * is the path inside the session's folder. Claude Code's settings there are still always asked, and the
 * main checkout around it is outside.
 */

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', '-c', 'core.hooksPath=/dev/null', ...a], { cwd, stdio: 'pipe' }).toString();
const edit = (paths: string[]): ToolCallView => ({ kind: 'edit', title: 'write', locations: paths.map((path) => ({ path })) });

test('in a worktree Claude Code made: reads, searches and edits inside answered as in any folder; its settings still asked', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const repo = join(base, 'repo');
    await mkdir(join(repo, 'src'), { recursive: true });
    await mkdir(join(repo, '.claude'));
    await writeFile(join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
    await writeFile(join(repo, '.claude', 'settings.json'), '{"hooks":{}}\n');
    git(base, 'init', '-q', '-b', 'main', repo);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'init');
    const wt = join(repo, '.claude', 'worktrees', 'de-claude');
    git(repo, 'worktree', 'add', '-q', '-b', 'worktree-de-claude', wt);
    // Claude Code's own folder of the person (a forbidden place), elsewhere: it does not reach the repository's `.claude`.
    const claudeHome = join(base, 'home', '.claude');
    await mkdir(claudeHome, { recursive: true });

    const reads = opencodeReadsInside({ cwd: wt, skills: null, forbidden: [claudeHome] });
    assert.equal(await reads('read', { path: 'src/a.ts' }), true, 'a relative read');
    assert.equal(await reads('read', { path: join(wt, 'src', 'a.ts') }), true, 'an absolute read');
    assert.equal(await reads('read', { path: '.claude/settings.json' }), true, 'reading its settings is a read like any other');
    assert.equal(await reads('grep', { pattern: 'export', path: '.' }), true, 'a search of the folder');
    assert.equal(await reads('glob', { pattern: '**/*.ts' }), true, 'a glob of the folder');
    assert.equal(await reads('read', { path: join(repo, 'src', 'a.ts') }), false, 'the main checkout around it is outside');
    assert.equal(await reads('read', { path: '../../../src/a.ts' }), false, 'climbing out is outside');
    assert.equal(await reads('read', { path: '.git' }), false, 'git\'s own never');

    assert.equal(await acceptEditsAllows(edit(['src/a.ts']), wt, [claudeHome]), true, 'an edit inside');
    assert.equal(await acceptEditsAllows(edit([join(wt, 'src', 'nuevo.ts')]), wt, [claudeHome]), true, 'a new file inside');
    assert.equal(await acceptEditsAllows(edit(['.claude/settings.json']), wt, [claudeHome]), false, 'Claude Code\'s settings there: always asked');
    assert.equal(await acceptEditsAllows(edit([join(repo, 'src', 'a.ts')]), wt, [claudeHome]), false, 'the main checkout: asked');
  } finally { await t.cleanup(); }
});
