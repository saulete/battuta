import { MAIL_MARKS_SPACE } from './specs.ts';
import type { StoreIo } from './io.ts';

/**
 * The threads that already had an important message and who sent it. An inherited important
 * message (`reason` `thread-*`) is left out: the rule must not feed itself into the next pass.
 */
export async function importantThreadParticipants(io: StoreIo, account: string, max = 1_000): Promise<Array<{ threadKey: string; from: string }>> {
  io.ensureOpen();
  const marks = await io.store.find(io.ctx, MAIL_MARKS_SPACE, {
    where: [
      { field: 'account', op: 'eq', value: account },
      { field: 'important', op: 'eq', value: true },
    ],
    order: [{ field: 'receivedAt', desc: true }], limit: max,
  });
  const out: Array<{ threadKey: string; from: string }> = [];
  for (const mark of marks) {
    const reason = String(mark.data.reason ?? '');
    if (reason === 'thread' || reason === 'thread-replied' || reason === 'thread-important') continue;
    // An unverified or blocked sender moved by hand is important for the person, but it must not
    // teach the free thread rule: nothing coming from it rescues anyone else.
    if (mark.data.category === 'auth' || mark.data.category === 'blocked') continue;
    const threadKey = String(mark.data.threadKey ?? '');
    const from = String(mark.data.from ?? '');
    if (threadKey && from) out.push({ threadKey, from });
  }
  return out;
}

/** The threads of an account that already have an important message: a new one inherits it. */
export async function importantThreads(io: StoreIo, account: string, max = 1_000): Promise<string[]> {
  const people = await importantThreadParticipants(io, account, max);
  return [...new Set(people.map((one) => one.threadKey))];
}
