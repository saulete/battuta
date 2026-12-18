import type { Secrets } from '../system/secrets.ts';
import { said } from './connector-problems.ts';

/**
 * What removing a connector takes out of the secret store: every name that may still hold a value of
 * it —its account's refresh token, its catalogue's key fields (also the ones an older catalogue had)
 * and the environment and header values it was brought with. Deleting here and not in the removal
 * itself keeps the one rule in one place.
 */

/** The fields of a connector that may have a value in the store, by secret name. */
export function secretNamesOf(
  connector: string,
  entry: { secretFields?: readonly string[]; secretNames?: readonly string[] },
  catalogFields: readonly { key: string; secret?: boolean }[],
  accountSecret: string,
  secretName: (connector: string, field: string) => string,
): Set<string> {
  const names = new Set<string>([accountSecret]);
  for (const f of entry.secretFields ?? []) names.add(secretName(connector, f));
  for (const n of entry.secretNames ?? []) names.add(n);
  for (const f of catalogFields) if (f.secret) names.add(secretName(connector, f.key));
  return names;
}

/** Closes an account for good: its refresh token is deleted, waiting for a refresh in flight, so it cannot be written again after the connector is gone. */
export async function forgetAccount(account: { signOut(): Promise<void> } | undefined, connector: string): Promise<void> {
  if (account) await account.signOut().catch((e: unknown) => console.error(`connector ${connector}: its account could not be closed: ${said(e)}`));
}

/** Deletes them; a store that cannot delete (`BATTUTA_SECRETS=env`) has nothing of its own to take away. */
export async function deleteSecrets(secrets: Secrets | undefined, names: Iterable<string>, connector: string): Promise<void> {
  for (const n of names) {
    try {
      if (secrets?.deleteLong) await secrets.deleteLong(n);
      else if (secrets) await secrets.delete(n);
    } catch (e) {
      if (secrets?.kind !== 'env') console.error(`connector ${connector}: its secret ${n} could not be deleted: ${said(e)}`);
    }
  }
}
