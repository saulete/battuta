import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { acceptEditsAllows, checkedEditPaths, EDIT_PATHS_MAX } from '../src/core/accept-edits.ts';
import type { ToolCallView } from '../src/shared/events.ts';
import { tempDir } from './helpers.ts';

/**
 * «Aceptar ediciones» does not trust an agent's word (spec 5): every path checked as show_file
 * does, also new files; never .git, an assistant's configuration or a forbidden place; no command.
 */
const edit = (paths: string[], more: Partial<ToolCallView> = {}): ToolCallView => ({ kind: 'edit', title: 'write', locations: paths.map((path) => ({ path })), ...more });

test('a table of what passes and what asks', async () => {
  const { dir, cleanup } = await tempDir();
  const outside = await tempDir();
  try {
    await mkdir(join(dir, 'src'), { recursive: true });
    await mkdir(join(dir, '.git'), { recursive: true });
    await mkdir(join(dir, 'secret'), { recursive: true });
    await writeFile(join(dir, 'src', 'a.ts'), 'x');
    await symlink(outside.dir, join(dir, 'out'));
    const forbidden = [join(dir, 'secret')];
    const rows: [string, ToolCallView, boolean][] = [
      ['an existing file inside', edit([join(dir, 'src', 'a.ts')]), true],
      ['a new file inside, in a new folder', edit([join(dir, 'new', 'b.ts')]), true],
      ['a relative path inside', edit(['src/a.ts']), true],
      ['the diff\'s path counts too', edit([join(dir, 'src', 'a.ts')], { content: [{ type: 'diff', path: join(dir, '..', 'x.ts'), newText: '' }] }), false],
      ['no path at all', edit([]), false],
      ['outside the folder', edit([join(outside.dir, 'x.ts')]), false],
      ['up and out with ..', edit([join(dir, 'src', '..', '..', 'x.ts')]), false],
      ['through a symlink out', edit([join(dir, 'out', 'x.ts')]), false],
      ['git\'s folder', edit([join(dir, '.git', 'config')]), false],
      ['a forbidden place', edit([join(dir, 'secret', 'k')]), false],
      ['an assistant\'s folder', edit([join(dir, '.opencode', 'plugins', 'p.ts')]), false],
      ['Claude Code\'s folder', edit([join(dir, '.claude', 'settings.json')]), false],
      ['another session\'s worktree, in Battuta\'s folder of them', edit([join(dir, '.battuta-worktrees', 'otra', 'src', 'a.ts')]), false],
      ['an assistant\'s instructions', edit([join(dir, 'AGENTS.md')]), false],
      ['OpenCode\'s configuration', edit([join(dir, 'opencode.json')]), false],
      ['npm\'s configuration', edit([join(dir, '.npmrc')]), false],
      ['yarn\'s configuration', edit([join(dir, '.yarnrc')]), false],
      ['yarn\'s YAML configuration', edit([join(dir, '.yarnrc.yml')]), false],
      ['Cargo\'s configuration', edit([join(dir, '.cargo', 'config.toml')]), false],
      ['with a command', edit([join(dir, 'src', 'a.ts')], { detail: { command: 'rm -rf /' } }), false],
      ['an execute call', { kind: 'execute', title: 'shell', locations: [{ path: join(dir, 'src', 'a.ts') }] }, false],
      ['too many files', edit(Array.from({ length: EDIT_PATHS_MAX + 1 }, (_, i) => join(dir, `f${i}`))), false],
    ];
    for (const [what, view, ok] of rows) assert.equal(await acceptEditsAllows(view, dir, forbidden), ok, what);
  } finally { await cleanup(); await outside.cleanup(); }
});

test('the paths that pass come back real and absolute, for Historial', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await writeFile(join(dir, 'a.md'), 'x');
    const got = await checkedEditPaths(edit(['a.md']), dir, []);
    assert.equal(got?.length, 1);
    assert.ok(got![0]!.endsWith('a.md'));
    assert.equal(await checkedEditPaths(edit(['a.md', '/etc/hosts']), dir, []), null, 'one that does not pass: none trusted');
  } finally { await cleanup(); }
});
