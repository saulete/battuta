import { SqliteDataEngine } from './data-store-engine.ts';
import { DataStoreError, type StoreContext, type StoreOp, type StoreSpaceSpec } from '../shared/data-store.ts';

/**
 * The store's process: one SQLite connection, opened here and never in the server's thread or a
 * worker whose `terminate` cannot interrupt native code. The parent kills this process with
 * SIGKILL when a query passes its deadline, waits for its exit and starts another; uncommitted
 * work is rolled back by SQLite when the file is opened again.
 */
type Init = { type: 'init'; file: string; readOnly: boolean; allowSlow?: boolean };
type Task =
  | { type: 'open'; spec: StoreSpaceSpec }
  | { type: 'batch'; ctx: StoreContext; ops: StoreOp[] }
  | { type: 'snapshot'; to: string }
  | { type: 'checkpoint' }
  | { type: 'slow'; ms: number }
  | { type: 'slow-tx'; ctx: StoreContext; spec: StoreSpaceSpec; record: unknown; ms: number }
  | { type: 'crash' }
  | { type: 'close' };

const send = (m: unknown): void => { try { process.send?.(m); } catch { /* parent gone */ } };

let engine: SqliteDataEngine | null = null;
let allowSlow = false;
process.on('message', (m: { type: 'init' } & Init | { id: number; task: Task }) => {
  if ((m as Init).type === 'init') {
    const init = m as Init;
    try {
      engine = new SqliteDataEngine(init.file, init.readOnly);
      allowSlow = init.allowSlow === true;
      send({ type: 'ready' });
    } catch (e) {
      send({ type: 'init-failed', code: e instanceof DataStoreError ? e.code : 'engine' });
    }
    return;
  }
  // A bare close (an older parent) is accepted too: it is the same order, with no one waiting for it.
  if ((m as { type?: string }).type === 'close') {
    try { engine?.close(); } catch { /* closing */ }
    process.exit(0);
  }
  const { id, task } = m as { id: number; task: Task };
  try {
    if (!engine) throw new DataStoreError('closed', 'the store process is not open');
    let result: unknown = null;
    if (task.type === 'slow' || task.type === 'slow-tx') {
      if (!allowSlow) throw new DataStoreError('engine', 'no test hook');
    }
    if (task.type === 'open') engine.open(task.spec);
    else if (task.type === 'batch') result = engine.batch(task.ctx, task.ops);
    else if (task.type === 'snapshot') result = engine.snapshot(task.to);
    else if (task.type === 'checkpoint') result = engine.checkpoint();
    else if (task.type === 'slow') engine.slow(task.ms);
    else if (task.type === 'slow-tx') engine.slowTx(task.ctx, task.spec, task.record as never);
    else if (task.type === 'crash') process.exit(1);
    else if (task.type === 'close') {
      engine.close();
      send({ id, ok: true, result: null });
      process.exit(0);
    }
    send({ id, ok: true, result });
  } catch (e) {
    const code = e instanceof DataStoreError ? e.code : sqliteCode(e);
    send({ id, ok: false, code, message: e instanceof Error ? e.message.slice(0, 300) : 'store failed' });
  }
});
process.on('disconnect', () => process.exit(0));

function sqliteCode(e: unknown): string {
  const code = (e as { errcode?: number } | null)?.errcode;
  if (typeof code === 'number') {
    const primary = code & 0xff;
    if (primary === 19) return 'duplicate';
    if (primary === 5 || primary === 6) return 'timeout';
    if (primary === 11 || primary === 26) return 'schema';
  }
  return 'engine';
}
