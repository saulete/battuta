import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { OpencodeModels, freeModelsOf, listFreeModels } from '../src/system/opencode-models.ts';
import { tempDir } from './helpers.ts';

/**
 * The names of OpenCode's free models: Battuta keeps none of its own; it keeps the list OpenCode
 * gave last (when a session opened, or from `opencode models --standalone`), with its date, in the
 * person's folder. A file that cannot be read is set aside and nothing is offered but the generic entry.
 */
const posix = process.platform !== 'win32';

test('only OpenCode\'s own models are kept, by their exact names, with the date', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const m = new OpencodeModels(join(dir, 'models.json'));
    assert.equal(await m.read(), null, 'none yet');
    await m.save(freeModelsOf([{ value: 'opencode/big-pickle', name: 'opencode/Big Pickle' }, { value: 'openrouter/qwen/qwen3', name: 'Qwen' }, { value: 'opencode/beam-free', name: 'opencode/Beam Free' }, { value: 'opencode/../x', name: 'bad' }]), Date.UTC(2026, 10, 14));
    assert.deepEqual(await m.read(), { at: Date.UTC(2026, 10, 14), models: [{ value: 'opencode/big-pickle', name: 'Big Pickle' }, { value: 'opencode/beam-free', name: 'Beam Free' }] });
  } finally { await cleanup(); }
});

test('a file that cannot be read is set aside, and there is no list', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'models.json');
    await writeFile(file, '{ broken');
    const errors: unknown[] = [];
    const m = new OpencodeModels(file, (e) => errors.push(e));
    assert.equal(await m.read(), null);
    assert.ok((await readdir(dir)).some((n) => n.startsWith('models.json.broken-')), 'kept aside, not lost');
    assert.ok(!(await readdir(dir)).includes('models.json'));
    assert.equal(errors.length, 1);
    await writeFile(file, JSON.stringify({ version: 1, at: 'yesterday', models: 'many' }));
    assert.equal(await m.read(), null, 'one of another shape too');
    await writeFile(file, JSON.stringify({ version: 1, at: 1, models: [{ value: 'opencode/x', name: '' }] }));
    assert.equal(await m.read(), null, 'a blank name is no list');
    await writeFile(file, JSON.stringify({ version: 1, at: Date.now() + 10 * 864e5, models: [{ value: 'opencode/x', name: 'X' }] }));
    assert.equal(await m.read(), null, 'a date from the future is no list');
  } finally { await cleanup(); }
});

test('`opencode models --standalone`: its OpenCode lines, by name; nothing else it prints', { skip: !posix }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const program = join(dir, 'opencode');
    await writeFile(program, `#!/bin/sh\n[ "$1" = models ] && [ "$2" = --standalone ] || exit 3\necho "opencode/big-pickle"\necho "opencode/beam-free"\necho "openrouter/qwen/qwen3"\necho "a warning"\n`);
    await chmod(program, 0o755);
    assert.deepEqual(await listFreeModels(program, {}, 5000), [{ value: 'opencode/big-pickle', name: 'big-pickle' }, { value: 'opencode/beam-free', name: 'beam-free' }]);
  } finally { await cleanup(); }
});

test('a listing that hangs is given up after its time; one that fails gives nothing', { skip: !posix }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const slow = join(dir, 'slow');
    await writeFile(slow, '#!/bin/sh\nsleep 5\n');
    await chmod(slow, 0o755);
    const started = Date.now();
    await assert.rejects(listFreeModels(slow, {}, 200));
    assert.ok(Date.now() - started < 3000);
    const failing = join(dir, 'failing');
    await writeFile(failing, '#!/bin/sh\necho opencode/x\nexit 1\n');
    await chmod(failing, 0o755);
    await assert.rejects(listFreeModels(failing, {}, 5000));
  } finally { await cleanup(); }
});

void readFile;

test('what `opencode models` runs with: the person\'s own OpenCode folders, its free models not hidden, no secret, a folder of its own to run in', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { opencodeListEnv } = await import('../src/core/opencode-launch.ts');
    const env = await opencodeListEnv(join(dir, 'home'), { on: true, allowed: true, why: 'allowed' });
    assert.equal(env.OPENCODE_DISABLE_FREE_MODELS, undefined);
    assert.ok(env.XDG_CONFIG_HOME!.startsWith(join(dir, 'home')));
    assert.ok(!Object.keys(env).some((k) => /SECRET|TOKEN|KEY|ANTHROPIC/i.test(k)), Object.keys(env).join(','));
    assert.equal(JSON.parse(env.OPENCODE_CONFIG_CONTENT!).enabled_providers.join(), 'opencode', 'only its own provider');
  } finally { await cleanup(); }
});
