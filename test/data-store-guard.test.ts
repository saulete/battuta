import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DataStoreError, GuardedDataStore, type DataStore, type StoreContext, type StoreOp, type StoreRecord,
  type StoreResult, type StoreSpaceSpec,
} from '../src/core/data-store.ts';

const ANA: StoreContext = { person: { id: 'ana', name: 'Ana' }, actor: { kind: 'person', id: 'ana' } };
const BOB: StoreContext = { person: { id: 'bob', name: 'Bob' }, actor: { kind: 'person', id: 'bob' } };
const SPEC: StoreSpaceSpec = { name: 'guard.mail', fields: { text: { type: 'text' } } };

class Fake {
  readonly kind = 'postgres' as const;
  readonly backups = 'admin' as const;
  seen: StoreOp[] = [];
  lastCtx: StoreContext | null = null;
  private readonly leak: boolean;
  constructor(leak = false) { this.leak = leak; }
  async open(_spec: StoreSpaceSpec): Promise<void> {}
  async batch(ctx: StoreContext, ops: StoreOp[]): Promise<StoreResult[]> {
    this.seen.push(...ops);
    this.lastCtx = ctx;
    return ops.map((op): StoreResult => {
      if (op.op === 'insert') return { ids: op.records.map((r) => r.id!) };
      if (op.op === 'update') return { updated: true };
      if (op.op === 'delete') return { deleted: 0 };
      if (op.op === 'trim') return { removed: 0 };
      if (op.op === 'count') return { count: 1 };
      const rec: StoreRecord = {
        id: 'r1', owner: this.leak ? 'bob' : 'ana', actor: { kind: 'person', id: 'ana' }, batch: null,
        scope: { kind: 'home' }, createdAt: 1, updatedAt: 1, data: { text: 'x' },
      };
      return { records: [rec] };
    });
  }
  async insert(ctx: StoreContext, space: string, records: never[], opts?: never): Promise<string[]> { return this.batch(ctx, [{ op: 'insert', space, records }]).then((r) => (r[0] as { ids: string[] }).ids); }
  async find(ctx: StoreContext, space: string, query?: never): Promise<StoreRecord[]> { return this.batch(ctx, [{ op: 'find', space, query }]).then((r) => (r[0] as { records: StoreRecord[] }).records); }
  async count(): Promise<number> { return 0; }
  async update(): Promise<void> {}
  async delete(): Promise<number> { return 0; }
  async trim(): Promise<number> { return 0; }
  async close(): Promise<void> {}
}

test('a store from an extension is wrapped: ids are made, the person is kept and another person’s rows never pass', async () => {
  const fake = new Fake();
  const store = new GuardedDataStore(fake as unknown as DataStore);
  await store.open(SPEC);
  const ids = await store.insert(ANA, SPEC.name, [{ scope: { kind: 'home' }, data: { text: 'x' } }]);
  assert.equal(ids.length, 1);
  assert.ok(ids[0]!.length >= 8);
  assert.equal((fake.seen[0] as { records: { id: string }[] }).records[0]!.id, ids[0], 'the id was made before the engine saw it');
  await store.find(ANA, SPEC.name);
  const leak = new GuardedDataStore(new Fake(true) as unknown as DataStore);
  await leak.open(SPEC);
  await assert.rejects(leak.find(ANA, SPEC.name), (e: unknown) => e instanceof DataStoreError && e.code === 'engine');
  const failing = new Fake();
  failing.open = async () => { throw new DataStoreError('schema', 'newer'); };
  const refused = new GuardedDataStore(failing as unknown as DataStore);
  await assert.rejects(refused.open(SPEC), (e: unknown) => e instanceof DataStoreError && e.code === 'schema');
  assert.equal(refused.error(), 'schema', 'the page can say why the store is not usable');

  const boundFake = new Fake();
  const bound = new GuardedDataStore(boundFake as unknown as DataStore, { id: 'ana', name: 'Ana' });
  await bound.open(SPEC);
  await assert.rejects(bound.find(BOB, SPEC.name), (e: unknown) => e instanceof DataStoreError && e.code === 'bad-context', 'another person never enters');
  await bound.find(ANA, SPEC.name);
  assert.equal(boundFake.lastCtx!.person.id, 'ana', 'the core put the owner');
});

test('a store that is not whole does not mount', () => {
  const noBatch = { kind: 'postgres', backups: 'admin', open: async () => {}, insert: async () => [], find: async () => [], count: async () => 0, update: async () => {}, delete: async () => 0, trim: async () => 0, close: async () => {} };
  assert.throws(() => new GuardedDataStore(noBatch as unknown as DataStore), /no batch/);
  const noKind = new Fake() as unknown as { kind: string };
  noKind.kind = 'other';
  assert.throws(() => new GuardedDataStore(noKind as unknown as DataStore), /no engine/);
  const noCopy = new Fake() as unknown as { backups: string };
  noCopy.backups = 'core';
  assert.throws(() => new GuardedDataStore(noCopy as unknown as DataStore), /needs snapshot/);
});
