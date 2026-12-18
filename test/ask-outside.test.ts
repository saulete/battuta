import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { outsidePaths } from '../src/core/accept-edits.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine, type FakeStep } from '../src/engine/fake.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A change outside the session's folder: it still asks as today (or goes, in «Saltarse los
 * permisos»), and its card says which files are outside, where Historial keeps no version to undo.
 */
const posix = process.platform !== 'win32';

test('the files of a change outside the session\'s folder: as named, links and «..» resolved; reads and commands are not changes', { skip: !posix && 'links need privileges on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = await realpath(dir);
    const cwd = join(root, 'proj');
    await mkdir(join(cwd, 'src'), { recursive: true });
    await mkdir(join(root, 'other'));
    await symlink(join(root, 'other'), join(cwd, 'out-link'));
    const edit = (...paths: string[]) => ({ kind: 'edit' as const, title: 'Edit', locations: paths.map((path) => ({ path })) });
    assert.deepEqual(outsidePaths(edit(join(cwd, 'src', 'a.ts'), 'b.md'), cwd), []);
    assert.deepEqual(outsidePaths(edit(join(root, 'other', 'x.md')), cwd), [join(root, 'other', 'x.md')]);
    assert.deepEqual(outsidePaths(edit('../other/y.md'), cwd), [join(root, 'other', 'y.md')]);
    assert.deepEqual(outsidePaths(edit(join(cwd, 'out-link', 'z.md')), cwd), [join(cwd, 'out-link', 'z.md')], 'through a link that leads out');
    await symlink(join(root, 'other', 'missing', 'gone.md'), join(cwd, 'dangling.md'));
    assert.deepEqual(outsidePaths(edit(join(cwd, 'dangling.md')), cwd), [join(cwd, 'dangling.md')], 'a link that leads nowhere: writing through it lands anywhere');
    assert.deepEqual(outsidePaths(edit(join(cwd, 'SRC', 'a.ts').replace(cwd, cwd.toUpperCase())), cwd), [], 'the same folder in other letters');
    assert.deepEqual(outsidePaths(edit(join(cwd, 'src', 'a.ts'), join(root, 'other', 'x.md')), cwd), [join(root, 'other', 'x.md')], 'only those outside');
    assert.deepEqual(outsidePaths({ kind: 'delete', title: 'Delete', locations: [{ path: join(root, 'other', 'x.md') }] }, cwd).length, 1);
    assert.deepEqual(outsidePaths({ kind: 'read', title: 'Read', locations: [{ path: join(root, 'other', 'x.md') }] }, cwd), []);
    assert.deepEqual(outsidePaths({ kind: 'execute', title: 'Bash' }, cwd), []);
  } finally { await cleanup(); }
});

test('the permission card of an edit outside the folder carries those files, in Te toca and in the chat; one inside carries none', async () => {
  const { dir, cleanup } = await tempDir();
  const root = await realpath(dir);
  const shop = join(root, 'shop');
  await mkdir(shop);
  const outside = join(root, 'informes', 'hoy.md');
  const turns: Record<string, FakeStep[]> = {
    fuera: [{ permission: { toolName: 'Write', input: { file_path: outside, content: '# Hoy' } } }, { text: 'hecho' }],
    dentro: [{ permission: { toolName: 'Write', input: { file_path: join(shop, 'hoy.md'), content: '# Hoy' } } }, { text: 'hecho' }],
  };
  const app = await createApp({ env: { BATTUTA_HOME: join(root, 'home'), CLAUDE_CONFIG_DIR: join(root, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, port: 0, webRoot: root, engine: new FakeEngine({ turns }) });
  try {
    const id = await app.sessions.create({ cwd: shop, text: 'fuera', permissionMode: 'default' });
    await until(() => (app.sessions.view(id)?.summary.asks.length ?? 0) > 0, 'the card');
    const ask = app.sessions.view(id)!.summary.asks[0]!;
    assert.deepEqual(ask.outside, [outside]);
    const item = (app.sessions.view(id)!.items as ChatItem[]).find((x) => x.kind === 'ask' && x.id === ask.id) as Extract<ChatItem, { kind: 'ask' }>;
    assert.deepEqual(item.outside, [outside], 'the chat\'s card too');
    await app.sessions.answer(id, ask.id, { kind: 'permission', decision: 'deny' });
    await until(() => app.sessions.view(id)?.summary.state === 'idle', 'the turn over');
    await app.sessions.send(id, 'dentro', 'now');
    await until(() => (app.sessions.view(id)?.summary.asks.length ?? 0) > 0, 'the second card');
    assert.equal(app.sessions.view(id)!.summary.asks[0]!.outside, undefined, 'inside: nothing to say');
  } finally {
    await app.close();
    await cleanup();
  }
});
