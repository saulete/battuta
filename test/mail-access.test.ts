import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { Access, AccessError, type Actor } from '../src/core/access.ts';
import { MailAccess, MailAccessError, mailboxBase } from '../src/core/mail/access.ts';
import { MailService } from '../src/core/mail/service.ts';
import { MailSendError, type MailSendAudit, type MailSendMessage } from '../src/core/mail/send.ts';
import type { MailAccountView } from '../src/core/mail/settings.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { startSmtpServer } from './support/smtp-server.ts';
import { tempDir } from './helpers.ts';

/**
 * A mailbox in the common permissions: who may read it, who may send and who decides, with the
 * person's «Enviar» as their approval. The grant «puede enviar sin mi visto bueno» is one concession
 * for the actor, and the person's `no` still wins.
 */
const person: Actor = { kind: 'person', id: 'p1' };
const session: Actor = { kind: 'session', id: 's1', for: 'p1' };
const app: Actor = { kind: 'app', id: 'mail', for: 'p1' };
const account = { id: 'abc' } as MailAccountView;

class MemorySecrets implements Secrets {
  readonly kind = 'env' as const;
  readonly values = new Map<string, string>();
  async get(name: string): Promise<string | null> { return this.values.get(name) ?? null; }
  async set(name: string, value: string): Promise<void> { this.values.set(name, value); }
  async delete(name: string): Promise<void> { this.values.delete(name); }
  async check(): Promise<{ ok: true }> { return { ok: true }; }
}

test('mailbox permissions: the person does everything, its app reads, and a session asks', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const mail = new MailAccess(access, 'p1');
    for (const action of ['see', 'send', 'change', 'delete', 'add'] as const) {
      assert.equal(mail.check(account, person, action).decision, 'yes', `the person may ${action}`);
    }
    assert.equal(mail.check(account, app, 'see').decision, 'yes', 'the mail app reads to sync');
    assert.equal(mail.check(account, app, 'send').decision, 'ask');
    assert.equal(mail.check(account, app, 'add').decision, 'no', 'old mail is imported by the person');
    assert.equal(mail.check(account, session, 'see').decision, 'ask');
    assert.equal(mail.check(account, session, 'send').decision, 'ask');
    assert.equal(mail.check(account, session, 'add').decision, 'no');
    assert.deepEqual(mailboxBase(session, 'add'), { base: 'no' });
    assert.deepEqual(mailboxBase(person, 'delete'), { base: 'yes' });
  } finally { await cleanup(); }
});

test('mailbox permissions: an actor of another person is always no, whatever it was granted', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const mail = new MailAccess(access, 'p1');
    const otherPerson: Actor = { kind: 'person', id: 'p2' };
    const otherSession: Actor = { kind: 'session', id: 's2', for: 'p2' };
    for (const action of ['see', 'send', 'change', 'delete', 'add'] as const) {
      assert.equal(mail.check(account, otherPerson, action).decision, 'no', `another person cannot ${action}`);
      assert.equal(mail.check(account, otherSession, action).decision, 'no', `another person's session cannot ${action}`);
    }
    // Even a grant written by mistake does not let them in: the owner check comes first.
    await access.grant({ actor: otherSession, subject: { kind: 'mailbox', id: 'abc' }, actions: ['send'], decision: 'yes' });
    assert.equal(mail.decide(account, otherSession), 'no');
  } finally { await cleanup(); }
});

test('mailbox permissions: «puede enviar sin mi visto bueno» is one grant, and the person can still say no', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const mail = new MailAccess(access, 'p1');
    // The gate the sender asks: de serie, the session waits for the person.
    assert.equal(mail.decide(account, session), 'ask');
    await mail.grantSend(account, session, 'yes');
    assert.equal(mail.decide(account, session), 'yes', 'one concession: the person never had to ask');
    // Only a session (or app, agent, routine) of this person, and never a person granting themselves.
    assert.throws(() => mail.grantSend(account, person, 'yes'), (e: unknown) => e instanceof MailAccessError && e.code === 'not-here');
    assert.throws(() => mail.grantSend(account, { kind: 'session', id: 's2', for: 'p2' }, 'yes'), (e: unknown) => e instanceof MailAccessError);
    // The person's own send still needs no grant.
    assert.equal(mail.decide(account, person), 'yes');
    // A company ceiling lowers it.
    assert.equal(mail.check(account, session, 'send', 'no').decision, 'no');
    // A `no` for the session itself turns its grant, and the person's own send stays their click.
    await access.grant({ actor: session, subject: { kind: 'mailbox', id: 'abc' }, actions: ['send'], decision: 'no' });
    assert.equal(mail.decide(account, session), 'no');
    assert.equal(mail.decide(account, person), 'yes', 'the person asks nothing of themselves');
    // The person cannot keep an ask or a no for their own sending with the generic grant either.
    for (const decision of ['ask', 'no'] as const) {
      await assert.rejects(access.grant({ subject: { kind: 'mailbox', id: 'abc' }, actions: ['send'], decision }), (e: unknown) => e instanceof AccessError && e.code === 'own-send');
    }
    // Another mailbox is not touched by that grant.
    assert.equal(mail.decide({ id: 'other' } as MailAccountView, session), 'ask');
    // The session's yes is the row Ajustes › Permisos shows, with whom it is for; the person's own
    // yes is their click, never «puede enviar sin mi visto bueno».
    await mail.grantSend(account, session, 'yes');
    await access.grant({ subject: { kind: 'mailbox', id: 'abc' }, actions: ['send'], decision: 'yes' });
    const rows = access.rows(() => 'Trabajo');
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.rule, 'mailbox:Trabajo:send');
    assert.equal(rows[0]!.actor.kind, 'session');
    assert.equal(rows[0]!.actor.id, 's1');
  } finally { await cleanup(); }
});

test('mail send through the service: nothing without approval, and one grant is enough', async () => {
  const server = await startSmtpServer({ user: 'ana@example.com', password: 'secreto' });
  const { dir, cleanup } = await tempDir();
  try {
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const audited: MailSendAudit[] = [];
    const service = new MailService({ home: dir, secrets: new MemorySecrets(), principalId: 'p1', moduleOn: () => true, access, audit: (e) => { audited.push(e); } });
    await service.start();
    const account = await service.accounts.add({
      name: 'Trabajo', address: 'ana@example.com', user: 'ana@example.com', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' }, smtp: { host: '127.0.0.1', port: server.port, tls: 'plain' },
    }, 'secreto');
    const message: MailSendMessage = { to: ['bea@example.com'], subject: 'Hola', text: 'Un saludo.\r\n' };
    await assert.rejects(service.send(account.id, message, session), (e: unknown) => e instanceof MailSendError && e.code === 'needs-approval');
    assert.equal(server.messages.length, 0, 'the gate said ask: not a byte');
    await new MailAccess(access, 'p1').grantSend(account, session, 'yes');
    const sent = await service.send(account.id, message, session);
    assert.equal(server.messages.length, 1);
    assert.match(server.messages[0]!.raw, /^Subject: Hola\r\n/m);
    assert.equal(audited.at(-1)!.action, 'mail.send');
    assert.equal(audited.at(-1)!.principal, 'p1');
    assert.ok(audited.at(-1)!.detail!.includes(sent.messageId));
    // Removing the account takes its grants with it, as a connector's removal does.
    assert.equal(access.list().some((g) => g.subject.kind === 'mailbox' && g.subject.id === account.id), true);
    await service.removeAccount(account.id);
    assert.equal(access.list().some((g) => g.subject.kind === 'mailbox' && g.subject.id === account.id), false);
    // The module off: nothing is sent, and it says so.
    await service.stop();
    await assert.rejects(service.send(account.id, message, session), (e: unknown) => e instanceof MailSendError && e.code === 'off');
  } finally {
    await cleanup();
    await server.close();
  }
});

test('a routine’s «puede enviar» is bound to its steps: other steps, and it asks again; revoking takes it away', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    let steps: string | null = 'v1';
    const mail = new MailAccess(access, 'p1', () => steps);
    const routine: Actor = { kind: 'flow', id: 'r1', for: 'p1' };
    assert.equal(mail.decide(account, routine), 'ask', 'de serie a routine asks');
    await mail.grantSend(account, routine, 'yes', 'v1');
    assert.equal(mail.decide(account, routine), 'yes');
    assert.deepEqual(mail.sendGrants(routine).map((g) => g.steps), ['v1']);
    steps = 'v2';
    assert.equal(mail.decide(account, routine), 'ask', 'changed steps: the grant does not answer');
    // Its other permissions are not bound to the steps.
    assert.equal(mail.check(account, routine, 'change').decision, 'ask');
    steps = null;
    assert.equal(mail.decide(account, routine), 'ask', 'a routine with no steps now: no answer either');
    // Another person's routine never sends here, whatever it was granted.
    const other: Actor = { kind: 'flow', id: 'r1', for: 'p2' };
    assert.throws(() => mail.grantSend(account, other, 'yes', 'v1'), (e: unknown) => e instanceof MailAccessError);
    await access.grant({ actor: other, subject: { kind: 'mailbox', id: 'abc' }, actions: ['send'], decision: 'yes' });
    assert.equal(mail.decide(account, other), 'no');
    steps = 'v1';
    assert.equal(await mail.revokeSend(routine), 1);
    assert.equal(mail.decide(account, routine), 'ask');
    assert.deepEqual(mail.sendGrants(routine), []);
  } finally { await cleanup(); }
});
