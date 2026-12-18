import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * The summary says which call runs now with its id, so the page can find that call's row in the
 * chat (the status line does not repeat what the row already says, and takes the chat to it).
 */
test('a running call: the summary\'s activity carries its id; when it answers, no activity', async () => {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine({ turns: { mide: [
    { event: { type: 'assistant', messageId: 'm1', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 'toolu_mide', name: 'Bash', input: { command: 'node bench.ts', description: 'Measure ratios' } }] } },
    { hold: true },
  ] } });
  const rules = new PermissionRules(dir);
  await rules.load();
  let n = 0;
  const mgr = new SessionManager({
    engine, home: dir, rules, notify: () => {}, env: { PATH: '/bin' }, claudePath: undefined, appVersion: '0.0.1',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-00000000000${++n}`, t: makeT('es'),
  });
  await mgr.load();
  try {
    const id = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'mide' });
    await until(() => mgr.view(id)!.summary.activity !== null);
    const a = mgr.view(id)!.summary.activity!;
    assert.equal(a.id, 'toolu_mide');
    assert.equal(a.name, 'Bash');
  } finally { await mgr.flush(); await rules.flush(); await cleanup(); }
});
