import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/** The launch contract accepts a folder that already is a worktree (spec 6, phase 3, from phase 1). */
async function manager() {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const asked: [string, string][] = [];
  let n = 0;
  const mgr = new SessionManager({
    onAsk: (id, ask) => { asked.push([id, ask.id]); },
    engine: new FakeEngine(), home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {},
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, t: makeT('es'),
  });
  await mgr.load();
  return { dir, mgr, asked, done: async () => { await mgr.shutdown(500); await mgr.flush(); await rules.flush(); await cleanup(); } };
}

test('an existing worktree is launched in its folder and keeps its name', async () => {
  const m = await manager();
  try {
    const wt = join(m.dir, 'worktrees', 'already');
    await mkdir(wt, { recursive: true });
    const id = await m.mgr.create({ cwd: wt, text: 'hola', permissionMode: 'default', existingWorktree: 'already' });
    assert.equal(m.mgr.view(id)!.summary.cwd, wt);
    assert.equal(m.mgr.view(id)!.summary.worktree, 'already');
  } finally { await m.done(); }
});

test('a new worktree and an existing one are not asked for at once', async () => {
  const m = await manager();
  try {
    await assert.rejects(
      () => m.mgr.create({ cwd: m.dir, text: 'hola', permissionMode: 'default', worktree: 'new-one', existingWorktree: 'already' }),
      (e: { code?: string }) => e.code === 'bad-folder',
    );
  } finally { await m.done(); }
});

test('a request of a daughter is announced when it appears', async () => {
  const m = await manager();
  try {
    const coord = await m.mgr.create({ cwd: m.dir, text: 'coordina', permissionMode: 'default', name: 'coord' });
    const child = await m.mgr.create({ cwd: m.dir, text: 'hola', permissionMode: 'default', name: 'hija', parentId: coord });
    await m.mgr.send(child, 'ask', 'after');
    await until(() => m.asked.length === 1, 'the daughter request');
    assert.equal(m.asked.length, 1);
    assert.equal(m.asked[0]![0], child);
    assert.ok(m.mgr.view(child)!.summary.asks[0]!.id);
  } finally { await m.done(); }
});
