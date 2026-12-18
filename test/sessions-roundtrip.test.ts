import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { tempDir } from './helpers.ts';

/**
 * The parts of the `sessions.json` round trip the existing tests do not pin: a model written as a
 * variant is read and saved as the alias its family serves, and a held queue keeps its reasons when
 * the file is written again, also when a broken record sits next to it. `test/sessions-load.test.ts`
 * already covers a broken record and a held queue on load; `test/sessions-save-failure.test.ts`, the
 * retry of a save that fails. Those are not repeated here.
 */

const GOOD = '11111111-1111-4111-8111-111111111111';
const BROKEN = '22222222-2222-4222-8222-222222222222';

const record = (dir: string, id: string, model?: string) => ({
  id, projectPath: dir, cwd: dir, name: 'Informe', nameSource: 'user',
  assistant: 'claude-code', ...(model ? { model } : {}), permissionMode: 'default',
  status: 'closed', origin: 'battuta', totalCostUsd: 0, createdAt: 1, updatedAt: 1,
});

async function manager(dir: string, catalog: { value: string }[] = []) {
  const rules = new PermissionRules(dir);
  await rules.load();
  let n = 0;
  return new SessionManager({
    engine: new FakeEngine(), home: dir, rules, notify: () => {}, env: {}, claudePath: undefined,
    appVersion: '0', publish: () => {}, newId: () => `00000000-0000-4000-8000-00000000000${++n}`,
    t: makeT('es'), catalogModels: () => catalog,
  });
}

const fileOf = async (dir: string) => JSON.parse(await readFile(join(dir, 'sessions.json'), 'utf8')) as {
  sessions: { id: string; model?: string }[];
  queues?: Record<string, { id: string; held: boolean; heldBy?: string }[]>;
  broken?: { kind: string; entry: { id?: string } }[];
};

test('a model saved as a provider variant is read and written as the alias its family serves', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await writeFile(join(dir, 'sessions.json'), JSON.stringify({
      version: 1,
      sessions: [record(dir, GOOD, 'claude/claude-fable-5-2')],
    }));
    const catalog = [{ value: 'claude-fable-5-2' }, { value: 'fable' }];
    const first = await manager(dir, catalog);
    await first.load();
    assert.equal(first.view(GOOD)!.summary.modelRef, 'claude/fable', 'the alias that answers, not the dead variant');
    assert.equal((await fileOf(dir)).sessions[0]!.model, 'claude/fable', 'written again at once');
    await first.flush();

    // A later start reads the alias as it is: nothing is normalised again.
    const second = await manager(dir, catalog);
    await second.load();
    assert.equal(second.view(GOOD)!.summary.modelRef, 'claude/fable');
    await second.flush();
    assert.equal((await fileOf(dir)).sessions[0]!.model, 'claude/fable');
  } finally { await cleanup(); }
});

test('a held queue keeps its reasons across a save and a new start, beside a broken record', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const queues = {
      [GOOD]: [
        { id: 'q1', text: 'tras parar', held: true, heldBy: 'stop', createdAt: 1 },
        { id: 'q2', text: 'al seguir', held: true, heldBy: 'cap', createdAt: 2 },
        { id: 'q3', text: 'esperaba', held: false, createdAt: 3 },
        { id: 'q4', text: 'fuera', held: true, heldBy: 'outside', createdAt: 4 },
      ],
    };
    await writeFile(join(dir, 'sessions.json'), JSON.stringify({
      version: 1,
      sessions: [record(dir, GOOD, 'claude/claude-fable-5-2'), { ...record(dir, BROKEN), status: 'somewhere' }],
      queues,
    }));

    const first = await manager(dir, [{ value: 'claude-fable-5-2' }, { value: 'fable' }]);
    await first.load();
    assert.deepEqual(first.view(GOOD)!.summary.queue.map((q) => [q.id, q.held, q.heldBy]), [
      ['q1', true, 'stop'], ['q2', true, 'cap'], ['q3', true, 'restart'], ['q4', true, 'restart'],
    ], 'a plain wait and one held for a coordinator outside are held by the restart; the rest keep their reason');

    await first.rename(GOOD, 'Otro nombre');
    await first.flush();
    const saved = await fileOf(dir);
    assert.deepEqual(saved.queues?.[GOOD]?.map((q) => [q.id, q.held, q.heldBy]), [
      ['q1', true, 'stop'], ['q2', true, 'cap'], ['q3', true, 'restart'], ['q4', true, 'restart'],
    ], 'the reasons are written back as they were; the broken one did not stop it');
    assert.equal(saved.sessions.find((s) => s.id === GOOD)?.model, 'claude/fable', 'and the variant was normalised');

    const second = await manager(dir, [{ value: 'claude-fable-5-2' }, { value: 'fable' }]);
    await second.load();
    assert.deepEqual(second.view(GOOD)!.summary.queue.map((q) => [q.id, q.held, q.heldBy]), [
      ['q1', true, 'stop'], ['q2', true, 'cap'], ['q3', true, 'restart'], ['q4', true, 'restart'],
    ], 'a new start reads the same queue');
    assert.equal(second.view(BROKEN), null, 'the broken record is still kept aside, not run');
  } finally { await cleanup(); }
});
