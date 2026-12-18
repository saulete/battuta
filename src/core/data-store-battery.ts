import {
  type DataStore, type StoreContext, type StoreNewRecord, type StoreSpaceSpec, type StoreRecord,
  type StoreValue,
} from './data-store.ts';
import { scopeKey, type StoreScope } from '../shared/data-store.ts';

/**
 * The battery every engine passes (spec 6): SQLite here, the test Postgres, and the multi-user
 * layer's own engine. It is not tied to `node:test`: a runner gives it three checks, so the layer
 * can use it from its own suite. Types, times, order, filters, trims, transactions, owners and
 * additive migrations are the same for every engine; an engine that differs fails here, not in
 * the mail.
 */
export interface BatteryStore {
  readonly store: DataStore;
  /** Closes and opens the same data again, as after a restart. */
  reopen(): Promise<DataStore>;
  close(): Promise<void>;
}
export interface BatteryChecks {
  ok(value: unknown, what: string): void;
  equal(actual: unknown, expected: unknown, what: string): void;
  rejects(fn: () => Promise<unknown>, code: string, what: string): Promise<void>;
}

const ANA: StoreContext = { person: { id: 'ana', name: 'Ana' }, actor: { kind: 'person', id: 'ana' } };
const BOB: StoreContext = { person: { id: 'bob', name: 'Bob' }, actor: { kind: 'session', id: 's-1' } };
const home: StoreScope = { kind: 'home' };
const project = (id: string): StoreScope => ({ kind: 'project', id });
const all: StoreScope = { kind: 'all' };

const SPACE = 'battery.mail';
const SPEC: StoreSpaceSpec = {
  name: SPACE,
  fields: {
    account: { type: 'text', index: true },
    folder: { type: 'text' },
    uid: { type: 'number' },
    messageId: { type: 'text' },
    from: { type: 'text' },
    subject: { type: 'text' },
    at: { type: 'time', index: true },
    unread: { type: 'boolean' },
    important: { type: 'boolean' },
    score: { type: 'number' },
  },
};

const rec = (data: Record<string, StoreValue>, scope: StoreScope = home, id?: string): StoreNewRecord => ({ ...(id ? { id } : {}), scope, data });
const bytes = (s: string) => Buffer.from(s, 'utf8');

export async function runDataStoreBattery(open: () => Promise<BatteryStore>, t: BatteryChecks): Promise<void> {
  /** A fresh store, closed even when a check throws. */
  const scenario = async (name: string, fn: (store: DataStore, b: BatteryStore) => Promise<void>): Promise<void> => {
    const b = await open();
    try {
      await b.store.open(SPEC);
      await fn(b.store, b);
      t.ok(true, name);
    } finally {
      await b.close().catch(() => {});
    }
  };

  await scenario('basic: insert, find, update, delete and count', async (store) => {
    const ids = await store.insert(ANA, SPACE, [
      rec({ account: 'a', folder: 'INBOX', uid: 1, messageId: 'm1', from: 'Zoe', subject: 'Zeta', at: 1000, unread: true, important: false, score: 0.5 }),
      rec({ account: 'a', folder: 'INBOX', uid: 2, messageId: 'm2', from: 'álvaro', subject: 'áureo', at: 2000, unread: false, important: true, score: -3 }),
      rec({ account: 'b', folder: 'Junk', uid: 1, messageId: 'm3', from: 'bob', subject: 'ok', at: 1500, unread: true, important: null, score: 0 }),
      rec({ account: 'b', folder: 'INBOX', uid: 2, messageId: 'm4', from: '😀', subject: null, at: -5, unread: false, important: false, score: 2 ** 40 }),
      rec({ account: 'c', folder: 'INBOX', uid: 3, messageId: 'm5', from: '', subject: '', at: 3000, unread: true, important: true, score: 1.25 }, all),
    ]);
    t.equal(ids.length, 5, 'five ids');
    const rows = await store.find(ANA, SPACE, { order: [{ field: 'at', desc: true }, { field: 'id' }] });
    t.equal(rows.map((r) => r.data.messageId), ['m5', 'm2', 'm3', 'm1', 'm4'], 'order by time, then id');
    t.equal(rows[0]!.owner, 'ana', 'the owner is the person');
    t.equal(scopeKey(rows[0]!.scope), 'all', 'the scope comes back');
    t.equal(rows[1]!.actor.kind, 'person', 'the actor comes back');
    t.ok(typeof rows[0]!.createdAt === 'number' && typeof rows[0]!.updatedAt === 'number', 'times are numbers');

    t.equal((await store.find(ANA, SPACE, { where: [{ field: 'account', op: 'eq', value: 'b' }], order: [{ field: 'uid' }] })).map((r) => r.data.messageId), ['m3', 'm4'], 'filter text');
    t.equal((await store.find(ANA, SPACE, { where: [{ field: 'unread', op: 'eq', value: true }] })).length, 3, 'filter boolean');
    t.equal((await store.find(ANA, SPACE, { where: [{ field: 'account', op: 'in', value: ['a', 'c'] }] })).length, 3, 'filter in');
    t.equal((await store.find(ANA, SPACE, { where: [{ field: 'account', op: 'in', value: [] }] })).length, 0, 'empty in matches nothing');
    t.equal((await store.find(ANA, SPACE, { where: [{ field: 'score', op: 'gt', value: 0 }], order: [{ field: 'score' }] })).map((r) => r.data.score), [0.5, 1.25, 2 ** 40], 'filter number and order');
    t.equal((await store.find(ANA, SPACE, { where: [{ field: 'important', op: 'null' }] })).map((r) => r.data.messageId), ['m3'], 'is null');
    t.equal((await store.find(ANA, SPACE, { where: [{ field: 'important', op: 'not-null' }] })).length, 4, 'not null');
    t.equal((await store.find(ANA, SPACE, { where: [{ field: 'score', op: 'ge', value: -3 }, { field: 'unread', op: 'eq', value: true }] })).length, 3, 'two conditions');
    t.equal(await store.count(ANA, SPACE), 5, 'count all');
    t.equal(await store.count(ANA, SPACE, { where: [{ field: 'account', op: 'eq', value: 'a' }] }), 2, 'count with filter');

    await store.update(ANA, SPACE, ids[0]!, { unread: false, subject: 'cambiado' });
    const one = await store.find(ANA, SPACE, { where: [{ field: 'id', op: 'eq', value: ids[0]! }] });
    t.equal(one[0]!.data.unread, false, 'update boolean');
    t.equal(one[0]!.data.subject, 'cambiado', 'update text');
    t.equal(await store.delete(ANA, SPACE, [ids[4]!]), 1, 'delete one');
    t.equal(await store.count(ANA, SPACE), 4, 'count after delete');
    t.equal(await store.delete(ANA, SPACE, ['does-not-exist']), 0, 'delete nothing');
  });

  await scenario('types: text, number, boolean, time and null', async (store) => {
    const big = 'x'.repeat(1024 * 1024);
    const id = (await store.insert(ANA, SPACE, [rec({
      account: 'text', from: 'Añó 😀\nlínea 2', subject: big, at: -5, score: 0.30000000000000004,
      unread: true, important: null, uid: Number.MAX_SAFE_INTEGER, messageId: '',
    })]))[0]!;
    const r = (await store.find(ANA, SPACE, { where: [{ field: 'id', op: 'eq', value: id }] }))[0]!;
    t.equal(r.data.from, 'Añó 😀\nlínea 2', 'text with accents, emoji and newlines');
    t.equal((r.data.subject as string).length, big.length, 'a big text');
    t.equal(r.data.at, -5, 'a time before 1970');
    t.equal(r.data.score, 0.30000000000000004, 'a decimal number');
    t.equal(r.data.uid, Number.MAX_SAFE_INTEGER, 'the biggest safe integer');
    t.equal(r.data.important, null, 'null');
    t.equal(r.data.messageId, '', 'an empty text is not null');
    await store.insert(ANA, SPACE, [rec({ account: 'future', at: 8_640_000_000_000, uid: 0 })]);
    t.equal((await store.find(ANA, SPACE, { where: [{ field: 'account', op: 'eq', value: 'future' }] }))[0]!.data.at, 8_640_000_000_000, 'a far time');
    await t.rejects(() => store.insert(ANA, SPACE, [rec({ account: 'a\u0000b' })]), 'bad-value', 'NUL is refused');
    await t.rejects(() => store.insert(ANA, SPACE, [rec({ account: 'a\ud800b' })]), 'bad-value', 'an unpaired surrogate is refused');
    await t.rejects(() => store.insert(ANA, SPACE, [rec({ score: Number.NaN })]), 'bad-value', 'NaN is refused');
    await t.rejects(() => store.insert(ANA, SPACE, [rec({ score: Number.POSITIVE_INFINITY })]), 'bad-value', 'Infinity is refused');
    await t.rejects(() => store.insert(ANA, SPACE, [rec({ account: 1 })]), 'bad-value', 'a wrong type is refused');
    await t.rejects(() => store.insert(ANA, SPACE, [rec({ nope: 'x' })]), 'bad-field', 'an unknown field is refused');
  });

  await scenario('order: bytes, NULLS LAST, limit and offset', async (store) => {
    const values = ['', 'Zoe', 'álvaro', 'bob', '😀', 'Ángel', 'a'];
    await store.insert(ANA, SPACE, values.map((from, i) => rec({ from, at: i, important: i % 2 ? true : null })));
    const rows = await store.find(ANA, SPACE, { order: [{ field: 'from' }], limit: 7 });
    const expected = [...values].sort((a, b) => Buffer.compare(bytes(a), bytes(b)));
    t.equal(rows.map((r) => r.data.from), expected, 'text by UTF-8 bytes');
    const byNull = await store.find(ANA, SPACE, { order: [{ field: 'important' }, { field: 'id' }] });
    t.equal(byNull.at(-1)!.data.important, null, 'null goes last');
    const page = await store.find(ANA, SPACE, { order: [{ field: 'at' }], limit: 2, offset: 2 });
    t.equal(page.map((r) => r.data.at), [2, 3], 'limit and offset');
    t.equal((await store.find(ANA, SPACE, { where: [{ field: 'at', op: 'lt', value: 2 }], order: [{ field: 'at', desc: true }] })).map((r) => r.data.at), [1, 0], 'desc');
  });

  await scenario('trim: the newest by an explicit order, per account', async (store) => {
    await store.insert(ANA, SPACE, [
      rec({ account: 'a', at: 1 }), rec({ account: 'a', at: 3 }), rec({ account: 'a', at: 2 }),
      rec({ account: 'b', at: 5 }), rec({ account: 'b', at: 4 }),
    ]);
    const removed = await store.trim(ANA, SPACE, { keep: 1, where: [{ field: 'account', op: 'eq', value: 'a' }], order: [{ field: 'at', desc: true }] });
    t.equal(removed, 2, 'trim removes the rest');
    t.equal((await store.find(ANA, SPACE, { where: [{ field: 'account', op: 'eq', value: 'a' }] })).map((r) => r.data.at), [3], 'keeps the newest');
    t.equal(await store.count(ANA, SPACE), 3, 'the other account stays');
    t.equal(await store.trim(ANA, SPACE, { keep: 0, order: [{ field: 'at', desc: true }] }), 3, 'keep 0 removes all');
  });

  await scenario('duplicates: id errors and ifExists ignore', async (store) => {
    const id = 'fixed-0000-0000-0001';
    t.equal((await store.insert(ANA, SPACE, [rec({ account: 'x' }, home, id)])).length, 1, 'insert with a fixed id');
    await t.rejects(() => store.insert(ANA, SPACE, [rec({ account: 'x' }, home, id)]), 'duplicate', 'the same id errors');
    t.equal((await store.insert(ANA, SPACE, [rec({ account: 'x' }, home, id)], { ifExists: 'ignore' })).length, 0, 'ifExists ignore is quiet');
    t.equal(await store.count(ANA, SPACE), 1, 'only one');
    const auto = (await store.insert(ANA, SPACE, [rec({ account: 'auto' })]))[0]!;
    t.ok(auto.length >= 8 && auto !== id, 'an id is made when absent');
  });

  await scenario('people: one store, only its owner sees and changes', async (store) => {
    const id = (await store.insert(ANA, SPACE, [rec({ account: 'ana' })]))[0]!;
    t.equal(await store.count(BOB, SPACE), 0, 'Bob counts nothing');
    t.equal((await store.find(BOB, SPACE)).length, 0, 'Bob finds nothing');
    await t.rejects(() => store.update(BOB, SPACE, id, { account: 'bob' }), 'not-found', 'Bob cannot update Ana’s row');
    t.equal(await store.delete(BOB, SPACE, [id]), 0, 'Bob cannot delete it');
    t.equal((await store.find(ANA, SPACE))[0]!.data.account, 'ana', 'Ana’s row is as it was');
    await t.rejects(() => store.update(ANA, SPACE, 'missing', { account: 'x' }), 'not-found', 'updating a missing id says so');
    // The same id belongs to each person: the key is (owner, id), not id alone.
    const shared = 'shared-0000-0001';
    t.equal((await store.insert(ANA, SPACE, [rec({ account: 'ana-shared' }, home, shared)])).length, 1, 'Ana inserts the shared id');
    t.equal((await store.insert(BOB, SPACE, [rec({ account: 'bob-shared' }, home, shared)])).length, 1, 'Bob inserts the same id');
    t.equal((await store.find(BOB, SPACE, { where: [{ field: 'id', op: 'eq', value: shared }] }))[0]!.data.account, 'bob-shared', 'each person has their own row');
    t.equal((await store.find(ANA, SPACE, { where: [{ field: 'id', op: 'eq', value: shared }] }))[0]!.data.account, 'ana-shared', 'Ana keeps hers');
    t.equal((await store.insert(BOB, SPACE, [rec({ account: 'again' }, home, shared)], { ifExists: 'ignore' })).length, 0, 'Bob’s duplicate is ignored');
    t.equal((await store.find(ANA, SPACE, { where: [{ field: 'id', op: 'eq', value: shared }] }))[0]!.data.account, 'ana-shared', 'Ana’s row is untouched');
  });

  await scenario('scope: project, Mi Espacio and all', async (store) => {
    await store.insert(ANA, SPACE, [
      rec({ account: 'home' }, home), rec({ account: 'p1' }, project('p1')), rec({ account: 'p1b' }, project('p1')), rec({ account: 'all' }, all),
    ]);
    t.equal((await store.find(ANA, SPACE, { scope: [home] })).map((r) => r.data.account), ['home'], 'scope home');
    t.equal((await store.find(ANA, SPACE, { scope: [project('p1')] })).length, 2, 'scope project');
    t.equal(await store.count(ANA, SPACE, { scope: [all] }), 1, 'count scope all');
    t.equal((await store.find(ANA, SPACE)).length, 4, 'no scope means all of the person’s');
    t.equal(await store.trim(ANA, SPACE, { keep: 1, scope: [project('p1')], order: [{ field: 'id', desc: true }] }), 1, 'trim one scope');
  });

  await scenario('a batch is one transaction', async (store) => {
    const out = await store.batch(ANA, [
      { op: 'insert', space: SPACE, records: [rec({ account: 'batch', messageId: 'b1', at: 1 })] },
      { op: 'find', space: SPACE, query: { where: [{ field: 'account', op: 'eq', value: 'batch' }] } },
      { op: 'trim', space: SPACE, trim: { keep: 0, where: [{ field: 'account', op: 'eq', value: 'batch' }], order: [{ field: 'at' }] } },
    ]);
    t.equal((out[1] as { records: StoreRecord[] }).records.length, 1, 'the batch sees its own write');
    t.equal((out[2] as { removed: number }).removed, 1, 'and trims it');
    t.equal(await store.count(ANA, SPACE), 0, 'all in one transaction');

    const id = 'rollback-0000-0001';
    await t.rejects(() => store.batch(ANA, [
      { op: 'insert', space: SPACE, records: [rec({ account: 'rollback' }, home, id)] },
      { op: 'insert', space: SPACE, records: [rec({ account: 'rollback' }, home, id)] },
    ]), 'duplicate', 'one failing op fails the batch');
    t.equal(await store.count(ANA, SPACE), 0, 'and nothing is kept');

    await t.rejects(() => store.batch(ANA, [
      { op: 'insert', space: SPACE, records: [rec({ account: 'rollback' })] },
      { op: 'update', space: SPACE, id: 'missing', data: { account: 'x' } },
    ]), 'not-found', 'a missing row fails it too');
    t.equal(await store.count(ANA, SPACE), 0, 'rolled back again');
  });

  await scenario('concurrent: many writes at once do not get lost', async (store) => {
    await Promise.all(Array.from({ length: 30 }, (_, i) => store.insert(ANA, SPACE, [rec({ account: 'many', uid: i, at: i })])));
    t.equal(await store.count(ANA, SPACE), 30, 'all thirty rows');
    t.equal((await store.find(ANA, SPACE, { order: [{ field: 'uid' }] })).map((r) => r.data.uid), Array.from({ length: 30 }, (_, i) => i), 'all in order');
  });

  await scenario('migration: a field is added and old rows stay', async (store, b) => {
    const id = (await store.insert(ANA, SPACE, [rec({ account: 'old', subject: 'kept' })]))[0]!;
    const next = await b.reopen();
    await next.open({ ...SPEC, fields: { ...SPEC.fields, spam: { type: 'boolean', index: true } } });
    const old = (await next.find(ANA, SPACE, { where: [{ field: 'id', op: 'eq', value: id }] }))[0]!;
    t.equal(old.data.subject, 'kept', 'the old row is there');
    t.equal(old.data.spam, null, 'the new field is null on it');
    await next.insert(ANA, SPACE, [rec({ account: 'new', spam: true })]);
    t.equal((await next.find(ANA, SPACE, { where: [{ field: 'spam', op: 'eq', value: true }] })).length, 1, 'the new field can be filtered');
  });

  await scenario('additive: an older program opens a file with a newer field', async (_store, b) => {
    const id = (await b.store.insert(ANA, SPACE, [rec({ account: 'old', subject: 'kept' })].map((r) => ({ ...r, id: 'add-0000-0000-0001' }))))[0]!;
    const newer = await b.reopen();
    await newer.open({ ...SPEC, fields: { ...SPEC.fields, spam: { type: 'boolean' } } });
    await newer.insert(ANA, SPACE, [rec({ account: 'new', spam: true })]);
    const older = await b.reopen();
    await older.open(SPEC);
    const rows = await older.find(ANA, SPACE, { order: [{ field: 'id' }] });
    t.equal(rows.length, 2, 'both rows are there');
    t.equal(rows.find((r) => r.id === id)!.data.subject, 'kept', 'the old row still reads');
    t.equal('spam' in rows[0]!.data, false, 'the older program does not read the field it does not know');
    await older.insert(ANA, SPACE, [rec({ account: 'older' })]);
    t.equal((await older.find(ANA, SPACE, { where: [{ field: 'account', op: 'eq', value: 'older' }] })).length, 1, 'and can still write');
  });

  await scenario('persistence: close and open again', async (_store, b) => {
    await b.store.insert(ANA, SPACE, [rec({ account: 'persisted', messageId: 'p1' })]);
    const again = await b.reopen();
    await again.open(SPEC);
    t.equal((await again.find(ANA, SPACE)).map((r) => r.data.messageId), ['p1'], 'the row is there after a restart');
  });

  await scenario('checks: context, space, field and limits', async (store) => {
    await t.rejects(() => store.find(ANA, 'battery.nope'), 'bad-space', 'an unopened space is refused');
    await t.rejects(() => store.insert({ person: { id: '', name: '' }, actor: { kind: 'person', id: 'x' } }, SPACE, [rec({})]), 'bad-context', 'a bad person is refused');
    await t.rejects(() => store.insert({ person: ANA.person, actor: { kind: 'robot' as never, id: 'x' } }, SPACE, []), 'bad-context', 'a bad actor is refused');
    await t.rejects(() => store.find(ANA, SPACE, { where: [{ field: 'nope', op: 'eq', value: 1 }] }), 'bad-field', 'an unknown filter is refused');
    await t.rejects(() => store.find(ANA, SPACE, { where: [{ field: 'toString', op: 'eq', value: 1 }] }), 'bad-field', 'an inherited filter is refused');
    await t.rejects(() => store.find(ANA, SPACE, { order: [{ field: 'toString' }] }), 'bad-field', 'an inherited order is refused');
    await t.rejects(() => store.insert(ANA, SPACE, [rec({ toString: 'x' } as never)]), 'bad-field', 'an inherited field is refused');
    await t.rejects(() => store.find(ANA, SPACE, { where: [{ field: 'score', op: 'eq', value: null }] }), 'bad-value', 'eq null is refused');
    await t.rejects(() => store.find(ANA, SPACE, { limit: 0 }), 'bad-value', 'limit 0 is refused');
    await t.rejects(() => store.trim(ANA, SPACE, { keep: 1, order: [] }), 'bad-value', 'trim needs an order');
    await t.rejects(() => store.insert(ANA, SPACE, [{ scope: { kind: 'weird' } as never, data: { account: 'x' } }]), 'bad-value', 'a bad scope is refused');
    await t.rejects(() => store.insert(ANA, SPACE, [{ scope: { kind: 'project' } as never, data: { account: 'x' } }]), 'bad-value', 'a project scope without id is refused');
    await t.rejects(() => store.insert(ANA, SPACE, [{ scope: { kind: 'project', id: 7 } as never, data: { account: 'x' } }]), 'bad-value', 'a project scope with a number is refused');
    await t.rejects(() => store.insert(ANA, SPACE, [{ data: { account: 'x' } } as never]), 'bad-value', 'a missing scope is refused');
    await t.rejects(() => store.insert(ANA, SPACE, [rec({}, home, 'bad\u0000id')]), 'bad-value', 'an id with NUL is refused');
    await t.rejects(() => store.delete(ANA, SPACE, ['bad\u0000id']), 'bad-value', 'deleting an id with NUL is refused');
    await t.rejects(() => store.insert({ person: { id: 'a\u0000b', name: 'Ana' }, actor: { kind: 'person', id: 'ana' } }, SPACE, [rec({})]), 'bad-context', 'a person with NUL is refused');
    await t.rejects(() => store.insert(ANA, SPACE, [{ scope: { kind: 'project', id: 'p\u0000' } as never, data: {} }]), 'bad-value', 'a scope with NUL is refused');
    await t.rejects(() => store.insert(ANA, SPACE, Array.from({ length: 5 }, () => rec({ subject: 'x'.repeat(4 * 1024 * 1024) }))), 'too-many', 'a batch over its bytes is refused');
    await t.rejects(() => store.insert(ANA, SPACE, Array.from({ length: 501 }, () => rec({ account: 'x' }))), 'too-many', 'too many rows');
    await t.rejects(() => store.batch(ANA, Array.from({ length: 101 }, () => ({ op: 'find', space: SPACE }))), 'too-many', 'too many ops');
  });
}
