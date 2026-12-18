import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { closedAround, openChain, verifyAgentHome, type StatLike } from '../src/system/agent-folders.ts';
import { tempDir } from './helpers.ts';

/**
 * With an extension's launcher, assistants run as each person's own user: the way to
 * OpenCode's program and to the person's folders opens for them (0711, to pass through, never to look
 * in), and nothing else beside that way may be reachable by others; the person's folders are checked
 * against the user and group the launcher says, without following a link anywhere.
 */
const posix = process.platform !== 'win32';

test('the way to the program: 0711 above, 0755 at the end, and everything beside it closed', { skip: !posix }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const server = join(dir, 'server');
    await mkdir(join(server, 'assistants', 'opencode', '2.3.0'), { recursive: true, mode: 0o700 });
    await writeFile(join(server, 'sessions.json'), '{}', { mode: 0o644 });
    await mkdir(join(server, 'library'), { mode: 0o755 });
    await writeFile(join(server, 'assistants', 'opencode', '2.3.0', 'opencode'), 'x', { mode: 0o700 });
    await openChain([server, join(server, 'assistants'), join(server, 'assistants', 'opencode')], join(server, 'assistants', 'opencode', '2.3.0'));
    const mode = async (p: string) => (await stat(p)).mode & 0o777;
    assert.equal(await mode(server), 0o711);
    assert.equal(await mode(join(server, 'assistants')), 0o711);
    assert.equal(await mode(join(server, 'assistants', 'opencode', '2.3.0')), 0o755);
    assert.equal(await mode(join(server, 'sessions.json')), 0o600, 'what was open beside it, closed');
    assert.equal(await mode(join(server, 'library')), 0o700);
    // Later something beside it opens up: found, said, and nothing starts.
    await chmod(join(server, 'sessions.json'), 0o644);
    await assert.rejects(closedAround([server, join(server, 'assistants'), join(server, 'assistants', 'opencode')], new Set([join(server, 'assistants'), join(server, 'assistants', 'opencode'), join(server, 'assistants', 'opencode', '2.3.0')])), /agent-folder: sessions\.json open-to-others/);
  } finally { await cleanup(); }
});

const st = (o: Partial<StatLike>): StatLike => ({ uid: 501, gid: 20, mode: 0o40700, isDirectory: () => true, isSymbolicLink: () => false, ...o });

test('the person\'s folders against the user and group the launcher says; the parent the core\'s; no link anywhere', async () => {
  const me = { uid: 501 };
  const home = { uid: 2001, gid: 3001 };
  // The paths are the system's own (join), the same way verifyAgentHome spells them.
  const base = join('/p', 'assistants', 'opencode');
  const at = (...parts: string[]) => join(base, ...parts);
  const good: Record<string, StatLike> = {
    [base]: st({ uid: 501, mode: 0o40711 }),
    [at('config')]: st({ uid: 501, gid: 3001, mode: 0o42750 }),
    [at('system')]: st({ uid: 501, gid: 3001, mode: 0o42750 }),
    ...Object.fromEntries(['data', 'state', 'cache', 'tmp', 'home'].map((d) => [at(d), st({ uid: 2001, gid: 3001, mode: 0o40700 })])),
  };
  const lstat = (over: Record<string, StatLike> = {}) => async (p: string) => ({ ...good, ...over })[p] ?? null;
  await verifyAgentHome(base, home, me, lstat());
  const refuse = async (over: Record<string, StatLike>, why: RegExp) => assert.rejects(verifyAgentHome(base, home, me, lstat(over)), why);
  await refuse({ [base]: st({ uid: 2001, mode: 0o40711 }) }, /agent-folder: assistants\/opencode not-own/);
  await refuse({ [base]: st({ uid: 501, mode: 0o40777 }) }, /agent-folder: assistants\/opencode not-alone/);
  await refuse({ [at('config')]: st({ uid: 2001, gid: 3001, mode: 0o42750 }) }, /agent-folder: config not-own/);
  await refuse({ [at('config')]: st({ uid: 501, gid: 3001, mode: 0o42770 }) }, /agent-folder: config not-alone/);
  await refuse({ [at('config')]: st({ uid: 501, gid: 20, mode: 0o42750 }) }, /agent-folder: config not-alone/);
  await refuse({ [at('config')]: st({ uid: 501, gid: 3001, mode: 0o40750 }) }, /agent-folder: config not-alone/, );
  await refuse({ [at('data')]: st({ uid: 501, mode: 0o40700 }) }, /agent-folder: data not-own/);
  await refuse({ [at('data')]: st({ uid: 2001, mode: 0o40755 }) }, /agent-folder: data not-alone/);
  await refuse({ [at('tmp')]: st({ uid: 2001, isSymbolicLink: () => true }) }, /agent-folder: tmp not-own/);
});

test('a link on the way to the program is refused', { skip: !posix }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await mkdir(join(dir, 'real'), { mode: 0o700 });
    await symlink(join(dir, 'real'), join(dir, 'server'));
    await assert.rejects(openChain([join(dir, 'server')], join(dir, 'server', 'x')), /agent-folder: server not-own/);
  } finally { await cleanup(); }
});
