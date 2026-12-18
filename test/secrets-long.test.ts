import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createSecrets, withLongSecrets, type Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';

const LONG = 'A'.repeat(2500);

function memory(): { secrets: Secrets; kept: Map<string, string> } {
  const kept = new Map<string, string>();
  const base: Secrets = {
    kind: 'file',
    get: async (n) => kept.get(n) ?? null,
    set: async (n, v) => { kept.set(n, v); },
    delete: async (n) => { kept.delete(n); },
    check: async () => ({ ok: true }),
  };
  return { secrets: withLongSecrets(base), kept };
}

test('a long secret is split into normal entries and comes back whole; deleting removes every piece', async () => {
  const { secrets, kept } = memory();
  await secrets.setLong!('connector.calendar.oauth', LONG);
  assert.equal(kept.has('connector.calendar.oauth'), false, 'not one entry over the cap');
  assert.equal(kept.get('connector.calendar.oauth.count'), '3');
  for (const i of [0, 1, 2]) assert.ok((kept.get(`connector.calendar.oauth.${i}`) ?? '').length <= 1024);
  assert.equal(await secrets.getLong!('connector.calendar.oauth'), LONG);
  await secrets.deleteLong!('connector.calendar.oauth');
  assert.deepEqual([...kept.keys()], []);
  assert.equal(await secrets.getLong!('connector.calendar.oauth'), null);
});

test('the encrypted file store keeps a long secret whole, also after another Battuta opens it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const person = join(dir, 'person');
    await mkdir(person, { recursive: true });
    const make = () => createSecrets({ platform: 'linux', env: { BATTUTA_SECRETS: 'file' }, home: dir, dataHome: person, run: async () => { throw new Error('no program for the file store'); } });
    const one = make();
    await one.setLong!('connector.calendar.oauth', LONG);
    assert.equal(await make().getLong!('connector.calendar.oauth'), LONG);
    await one.deleteLong!('connector.calendar.oauth');
    assert.equal(await make().getLong!('connector.calendar.oauth'), null);
  } finally { await cleanup(); }
});
