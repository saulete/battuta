import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { eraseOpencodeFolder, eraseOpencodeSession, type OpencodeEraseDeps } from '../src/system/opencode-erase.ts';
import { tempDir } from './helpers.ts';

/**
 * What OpenCode keeps of a session, erased with its own command (`opencode session delete`), and
 * its log without the lines that name the session or the folder. A fake program stands in for
 * OpenCode: it deletes its record of the session and, as the real one does, writes a log line of
 * its own while it runs. All the data is invented.
 */
const MARK = 'Marcador-opencode-inventado-4a90';
const exists = (p: string) => stat(p).then(() => true, () => false);

const FAKE = `
const { appendFileSync, mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const args = process.argv.slice(2);
const data = join(process.env.XDG_DATA_HOME, 'opencode');
writeFileSync(join(data, 'args.json'), JSON.stringify({ args, cwd: process.cwd(), env: { XDG_DATA_HOME: process.env.XDG_DATA_HOME, XDG_STATE_HOME: process.env.XDG_STATE_HOME } }));
const id = args[args.length - 1];
if (id === 'ses_fails') { process.stderr.write('no such session'); process.exit(1); }
appendFileSync(join(data, 'log', 'opencode.log'), 'level=INFO message="session deleted" session=' + id + '\\n');
rmSync(join(data, 'sessions', id + '.json'), { force: true });
`;

async function setup() {
  const { dir, cleanup } = await tempDir();
  const base = join(dir, 'assistants', 'opencode');
  const dirs = { config: join(base, 'config'), data: join(base, 'data'), state: join(base, 'state'), cache: join(base, 'cache'), tmp: join(base, 'tmp'), home: join(base, 'home') };
  const data = join(dirs.data, 'opencode');
  const folder = join(dir, 'proyectos', 'Casos', 'caso-abc');
  for (const d of [join(data, 'log'), join(data, 'sessions'), folder, ...Object.values(dirs)]) await mkdir(d, { recursive: true });
  await writeFile(join(data, 'sessions', 'ses_one.json'), MARK);
  await writeFile(join(data, 'sessions', 'ses_other.json'), 'se queda');
  await writeFile(join(data, 'log', 'opencode.log'), [
    `level=INFO message="watcher subscribe" path=${folder} type=directory`,
    `level=ERROR message="Failed to drain Session" session=ses_one cause="${MARK}"`,
    'level=INFO message="cli starting" version=2.3.0',
  ].join('\n') + '\n');
  await writeFile(join(data, 'log', '2026-12-01T000000.log'), `level=INFO path=${join(folder, 'informes')}\nlevel=INFO otra\n`);
  const fake = join(dir, 'fake-opencode.cjs');
  await writeFile(fake, FAKE);
  const deps: OpencodeEraseDeps = { program: async () => ({ command: process.execPath, args: [fake] }), dirs: async () => dirs, timeoutMs: 20_000 };
  return { dir, cleanup, deps, data, folder };
}

test('a session of OpenCode goes by its own command, in the folder and with Battuta\'s folders of OpenCode; its log lines go after', async () => {
  const t = await setup();
  try {
    assert.deepEqual(await eraseOpencodeSession(t.deps, { assistantSessionId: 'ses_one', cwd: t.folder }), []);
    assert.equal(await exists(join(t.data, 'sessions', 'ses_one.json')), false);
    assert.equal(await exists(join(t.data, 'sessions', 'ses_other.json')), true);
    const ran = JSON.parse(await readFile(join(t.data, 'args.json'), 'utf8')) as { args: string[]; cwd: string; env: Record<string, string> };
    assert.deepEqual(ran.args, ['session', 'delete', '--standalone', 'ses_one']);
    assert.equal(ran.env.XDG_DATA_HOME, join(t.dir, 'assistants', 'opencode', 'data'));
    const log = await readFile(join(t.data, 'log', 'opencode.log'), 'utf8');
    assert.equal(log.includes('ses_one'), false, 'not even the line its own delete wrote');
    assert.equal(log.includes(MARK), false);
    assert.equal(log.includes('cli starting'), true);
  } finally { await t.cleanup(); }
});

test('a session OpenCode never had (no id), or one its command refuses: said, and nothing else breaks', async () => {
  const t = await setup();
  try {
    assert.deepEqual(await eraseOpencodeSession(t.deps, { assistantSessionId: null, cwd: t.folder }), []);
    assert.deepEqual(await eraseOpencodeSession(t.deps, { assistantSessionId: 'ses_fails', cwd: t.folder }), ['opencode:session']);
    assert.deepEqual(await eraseOpencodeSession(t.deps, { assistantSessionId: '../x', cwd: t.folder }), []);
    const noProgram = { ...t.deps, program: async () => null };
    assert.deepEqual(await eraseOpencodeSession(noProgram, { assistantSessionId: 'ses_one', cwd: t.folder }), ['opencode:session']);
  } finally { await t.cleanup(); }
});

test('the folder: every log line that names it goes, in every log file; the rest stays', async () => {
  const t = await setup();
  try {
    assert.deepEqual(await eraseOpencodeFolder(t.deps, t.folder), []);
    for (const n of await readdir(join(t.data, 'log'))) {
      const text = await readFile(join(t.data, 'log', n), 'utf8');
      assert.equal(text.includes(t.folder), false, n);
    }
    assert.equal((await readFile(join(t.data, 'log', '2026-12-01T000000.log'), 'utf8')).includes('otra'), true);
  } finally { await t.cleanup(); }
});
