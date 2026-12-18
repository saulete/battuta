import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PermissionRules } from '../src/core/permissions.ts';
import { tempDir } from './helpers.ts';

test('a «Permitir siempre» rule is attributed to the coordinator and survives a reload', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const rules = new PermissionRules(dir);
    await rules.load();
    const r = await rules.add('/work', 'Bash(ls)', 'claude-code');
    await rules.attribute(r.id, { id: 'c1', name: 'Coord' });
    const again = new PermissionRules(dir);
    await again.load();
    assert.deepEqual((again.list().find((x) => x.id === r.id) as { by?: unknown }).by, { id: 'c1', name: 'Coord' });
  } finally { await cleanup(); }
});
