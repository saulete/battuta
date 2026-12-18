import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { singleUserTenancy } from '../src/system/single-user.ts';
import { fakeTenancy } from './fake-tenancy.ts';
import { tempDir } from './helpers.ts';

test('single user: one person, their home, a process as them, no audit', async () => {
  const t = await tempDir();
  try {
    const tenancy = singleUserTenancy(t.dir);
    const who = tenancy.identity.current();
    assert.equal(who.id, 'local');
    assert.equal(tenancy.data.forPrincipal(who), t.dir);
    assert.throws(() => tenancy.data.forPrincipal({ id: 'other', name: 'Other' }), /one person/);

    const got = await tenancy.launcher.launch(who, { program: process.execPath, args: ['-e', 'process.exit(0)'] });
    assert.equal(got.code, 0);
    await assert.rejects(tenancy.launcher.launch({ id: 'other', name: 'Other' }, { program: process.execPath, args: [] }), /one person/);
    assert.equal(tenancy.audit.record({ at: 1, principal: who.id, action: 'test' }), undefined);
  } finally {
    await t.cleanup();
  }
});

test('the fake multiuser answers per person: data, launch and audit', async () => {
  const t = await tempDir();
  try {
    const tenancy = fakeTenancy(t.dir);
    assert.equal(tenancy.people.length, 3);
    const [ana, luis, marta] = tenancy.people;
    assert.notEqual(tenancy.data.forPrincipal(ana!), tenancy.data.forPrincipal(luis!));
    assert.ok(tenancy.data.forPrincipal(marta!).startsWith(join(t.dir, 'people')));
    tenancy.setCurrent(luis!);
    assert.equal(tenancy.identity.current().id, luis!.id);

    await tenancy.launcher.launch(marta!, { program: '/bin/true', args: [] });
    assert.deepEqual(tenancy.launches.map((x) => x.principal), [marta!.id]);
    tenancy.audit.record({ at: 2, principal: marta!.id, action: 'read' });
    assert.equal(tenancy.events.length, 1);
    assert.throws(() => tenancy.data.forPrincipal({ id: 'nope', name: 'Nope' }), /unknown/);
  } finally {
    await t.cleanup();
  }
});
