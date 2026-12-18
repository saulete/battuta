/**
 * The folders of an account outside the pass: the catalogue the page asks about, the bodies the
 * reader fetches when a message is over the person's days, and the trim when a cap goes down.
 */
import { MailBodies } from '../bodies.ts';
import type { MailIo } from './deps.ts';

/** Whether an account of this core has that folder and can open it: `filter=folder` answers 404 when not. */
export async function folderExists(io: MailIo, accountId: string, name: string): Promise<boolean> {
  if (!io.accounts.account(accountId)) return false;
  await io.ensureStore();
  return (await io.store?.folders(accountId) ?? []).some((f) => f.name === name && f.selectable);
}

/** The reader's bodies, with the same permission, parser and timeout as the pass. */
export function openBodies(io: MailIo): MailBodies {
  return new MailBodies({
    accounts: io.accounts,
    store: io.store!,
    ...(io.access ? { access: io.access, personId: io.d.principalId } : {}),
    ...(io.d.importParse ? { parse: io.d.importParse } : {}),
    ...(io.d.log ? { log: io.d.log } : {}),
  });
}

/**
 * A lower per-folder cap drops what is over it from Battuta, never from the account; each folder's
 * trim keeps the rows with work waiting.
 */
export async function capTrim(io: MailIo, perFolder: number | undefined): Promise<void> {
  if (perFolder === undefined || !io.store?.isOpen()) return;
  for (const account of io.accounts.accounts()) {
    for (const one of await io.store.folders(account.id)) {
      await io.store.trimFolder(account.id, one.name, perFolder).catch((e: unknown) => {
        io.d.log?.(`mail trim ${one.name}: ${e instanceof Error ? e.message : String(e)}`);
      });
    }
  }
}
