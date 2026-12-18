import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { Access, AccessError } from '../src/core/access.ts';
import { tempDir } from './helpers.ts';

const fp = { connector: 'def-1', tool: 'tool-1' };
const person = { kind: 'person' as const, id: 'p1' };
const agent = { kind: 'agent' as const, id: 'a1', for: 'p1' };
const tool = { kind: 'connector' as const, id: 'calendar', tool: 'create' };

test('access: a grant is the person\'s, survives a reload, and the specific wins', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'access.json');
    const a = new Access(file, 'p1');
    await a.load();
    // Nothing granted: what the feature says by itself (a read-only tool is allowed, the rest asks).
    assert.deepEqual(a.decide({ actor: person, subject: tool, action: 'change', base: 'ask' }), { decision: 'ask', decidedBy: 'default' });
    assert.equal(a.decide({ actor: person, subject: tool, action: 'see', base: 'yes' }).decision, 'yes');
    // The whole connector may be used: every tool, but only while its fingerprint is current.
    await a.grant({ subject: { kind: 'connector', id: 'calendar' }, actions: [], decision: 'yes', fingerprint: 'def-1' });
    assert.equal(a.decide({ actor: person, subject: tool, action: 'change', fingerprints: fp, base: 'ask' }).decision, 'yes');
    assert.equal(a.decide({ actor: person, subject: tool, action: 'change', fingerprints: { connector: 'def-2', tool: 'tool-1' }, base: 'ask' }).decision, 'ask', 'the definition changed: asks again');
    // A tool says no: it wins over the connector's yes.
    await a.grant({ subject: tool, actions: ['change'], decision: 'no', fingerprint: 'tool-1' });
    assert.equal(a.decide({ actor: person, subject: tool, action: 'change', fingerprints: fp, base: 'ask' }).decision, 'no');
    // Another action of the same tool is still covered by the connector.
    assert.equal(a.decide({ actor: person, subject: tool, action: 'see', fingerprints: fp, base: 'ask' }).decision, 'yes');
    // A project approval only applies in its project.
    await a.grant({ subject: { kind: 'connector', id: 'mail', tool: 'send' }, actions: ['send'], decision: 'yes', project: '/p/one', fingerprint: 'tool-2' });
    const ask = { actor: person, subject: { kind: 'connector' as const, id: 'mail', tool: 'send' }, action: 'send' as const, fingerprints: { connector: 'def-2', tool: 'tool-2' }, base: 'ask' as const };
    assert.equal(a.decide({ ...ask, project: '/p/one' }).decision, 'yes');
    assert.equal(a.decide({ ...ask, project: '/p/two' }).decision, 'ask');
    // It survives a reload.
    const b = new Access(file, 'p1');
    await b.load();
    assert.equal(b.list().length, 3);
  } finally { await cleanup(); }
});

test('access: nobody acts above the person, and a ceiling can only lower what is allowed', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = new Access(join(dir, 'access.json'), 'p1');
    await a.load();
    // The person says no on one tool; an agent of theirs cannot get more than that.
    await a.grant({ subject: tool, actions: ['change'], decision: 'no', fingerprint: 'tool-1' });
    const q = { actor: agent, subject: tool, action: 'change' as const, fingerprints: fp, base: 'ask' as const };
    assert.equal(a.decide(q).decision, 'no', 'the person\'s no is the ceiling');
    // On another tool the person has no grant: the feature's base is the ceiling too (ask), even if the agent had a yes.
    const other = { kind: 'connector' as const, id: 'calendar', tool: 'read' };
    const q2 = { ...q, subject: other, action: 'see' as const, fingerprints: { connector: 'def-1', tool: 'tool-2' } };
    await a.grant({ actor: agent, subject: other, actions: ['see'], decision: 'yes', fingerprint: 'tool-2' });
    assert.equal(a.decide(q2).decision, 'ask', 'the agent cannot be above the person');
    // The person allows it: the agent's yes now stands.
    await a.grant({ subject: other, actions: ['see'], decision: 'yes', fingerprint: 'tool-2' });
    assert.equal(a.decide(q2).decision, 'yes');
    // A company ceiling lowers it again, and says who decided.
    assert.deepEqual(a.decide(q2, 'ask'), { decision: 'ask', decidedBy: 'ceiling' });
    assert.deepEqual(a.decide(q2, 'no').decision, 'no');
  } finally { await cleanup(); }
});

test('access: a grant of a kind this version does not know is kept, ignored, and the file is not set aside', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'access.json');
    const future = {
      id: 'future-1', actor: { kind: 'person', id: 'p1' },
      subject: { kind: 'mailbox', id: 'support', folder: 'inbox' },
      actions: ['see', 'send'], decision: 'yes', project: '/p', decidedBy: 'person', at: 1,
      note: 'from a newer Battuta',
    };
    const futureActor = {
      id: 'future-2', actor: { kind: 'team', id: 't1', for: 'p1', area: 'sales' },
      subject: { kind: 'connector', id: 'calendar', tool: 'read' },
      actions: ['see'], decision: 'yes', decidedBy: 'person', at: 2,
    };
    const futureAction = {
      id: 'future-3', actor: { kind: 'person', id: 'p1' },
      subject: { kind: 'connector', id: 'calendar', tool: 'read' },
      actions: ['archive'], decision: 'yes', decidedBy: 'person', at: 3,
    };
    await writeFile(file, JSON.stringify({ version: 1, grants: [future, futureActor, futureAction] }, null, 2));
    const a = new Access(file, 'p1');
    await a.load();
    assert.equal(a.list().length, 3);
    assert.equal(a.list()[0]!.subject.kind, 'mailbox');
    // None of them answers a connector's question: another subject, another actor, another action.
    const q = { actor: person, subject: { kind: 'connector' as const, id: 'calendar', tool: 'read' }, action: 'see' as const, base: 'ask' as const };
    assert.equal(a.decide(q).decision, 'ask');
    // A connector grant is saved, and the three rows are still there, whole.
    await a.grant({ subject: { kind: 'connector', id: 'calendar', tool: 'create' }, actions: ['change'], decision: 'yes', fingerprint: 'tool-1' });
    const saved = JSON.parse(await readFile(file, 'utf8')) as { grants: Record<string, unknown>[] };
    for (const row of [future, futureActor, futureAction]) assert.deepEqual(saved.grants.find((g) => g.id === row.id), row);
    assert.ok(saved.grants.some((g) => (g.subject as { kind?: string }).kind === 'connector' && g.id !== 'future-2' && g.id !== 'future-3'));
    // The file was never set aside.
    assert.deepEqual((await readdir(dir)).filter((n) => n.includes('broken')), []);
    await a.grant({ subject: { kind: 'connector', id: 'calendar', tool: 'create' }, actions: ['change'], decision: 'no', fingerprint: 'tool-1' });
    const again = new Access(file, 'p1');
    await again.load();
    assert.equal(again.list().length, 4);
  } finally { await cleanup(); }
});

test('access: the person may have a different default than the actor, and it is still the ceiling', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = new Access(join(dir, 'access.json'), 'p1');
    await a.load();
    const mailbox = { kind: 'mailbox', id: 'm1' };
    const session = { kind: 'session' as const, id: 's1', for: 'p1' };
    // A mailbox: the person sends without asking (their «Enviar» is the approval); a session asks.
    const q = (actor: typeof person | typeof session) => ({ actor, subject: mailbox, action: 'send' as const, base: actor.kind === 'person' ? 'yes' as const : 'ask' as const, baseForPerson: 'yes' as const });
    assert.equal(a.decide(q(person)).decision, 'yes');
    assert.equal(a.decide(q(session)).decision, 'ask');
    // One grant for the session is enough: the person's yes is a default, not a grant that caps it.
    await a.grant({ actor: session, subject: mailbox, actions: ['send'], decision: 'yes' });
    assert.equal(a.decide(q(session)).decision, 'yes');
    assert.equal(a.decide(q(session), 'ask').decision, 'ask', 'a ceiling still lowers it');
    // The session's own grant can be a `no`, and the person's own send is still their click.
    await a.grant({ actor: session, subject: mailbox, actions: ['send'], decision: 'no' });
    assert.equal(a.decide(q(session)).decision, 'no');
    assert.equal(a.decide(q(person)).decision, 'yes');
    // The person cannot keep an ask or a no for their own sending: it is their click, not a grant.
    for (const decision of ['ask', 'no'] as const) {
      await assert.rejects(a.grant({ subject: mailbox, actions: ['send'], decision }), (e: unknown) => e instanceof AccessError && e.code === 'own-send');
      await assert.rejects(a.grant({ subject: mailbox, actions: [], decision }), (e: unknown) => e instanceof AccessError && e.code === 'own-send');
    }
  } finally { await cleanup(); }
});

test('access: remove and restore, and the permissions list shows the connector grants', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = new Access(join(dir, 'access.json'), 'p1');
    await a.load();
    const g = await a.grant({ subject: tool, actions: ['change'], decision: 'yes', project: '/p', fingerprint: 'tool-1' });
    const rows = a.rows();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.rule, 'connector:calendar:create');
    assert.equal(rows[0]!.projectPath, '/p');
    assert.equal((await a.remove(g.id))?.id, g.id);
    assert.equal(a.rows().length, 0);
    assert.equal(await a.restore(g.id), true);
    assert.equal(a.rows().length, 1);
    // A connector cleared: its grants go.
    assert.equal(await a.clear((x) => x.subject.id === 'calendar'), 1);
    assert.equal(a.rows().length, 0);
  } finally { await cleanup(); }
});

test('access: a mailbox row is shown with its account name and whom it is for; the person\'s own is not', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = new Access(join(dir, 'access.json'), 'p1');
    await a.load();
    await a.grant({ actor: { kind: 'session', id: 's1', for: 'p1' }, subject: { kind: 'mailbox', id: 'abc' }, actions: ['send'], decision: 'yes' });
    // The person's own yes is their click, not a «puede enviar sin mi visto bueno».
    await a.grant({ subject: { kind: 'mailbox', id: 'abc' }, actions: ['send'], decision: 'yes' });
    await a.grant({ subject: { kind: 'table', id: 't1' }, actions: ['see'], decision: 'yes' });
    const rows = a.rows((s) => s.kind === 'mailbox' ? 'Trabajo' : undefined);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.kind, 'mailbox');
    assert.equal(rows[0]!.mailbox, 'abc');
    assert.equal(rows[0]!.mailboxName, 'Trabajo');
    assert.equal(rows[0]!.rule, 'mailbox:Trabajo:send');
    assert.deepEqual(rows[0]!.actions, ['send']);
    assert.equal(rows[0]!.actor.kind, 'session');
    assert.equal(rows[0]!.actor.id, 's1');
    // Without a name to ask, its id is what the row says.
    assert.equal(a.rows()[0]!.rule, 'mailbox:abc:send');
  } finally { await cleanup(); }
});
