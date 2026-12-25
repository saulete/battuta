import { join } from 'node:path';
import { Access } from '../core/access.ts';
import { PermissionRules } from '../core/permissions.ts';
import { Trash, type TrashEntry } from '../core/trash.ts';
import { DELIVERABLES_DIR } from '../core/deliverables.ts';
import { ProcessIdentity } from '../system/process-identity.ts';
import { createSecrets, type Secrets } from '../system/secrets.ts';
import { withHeldKeys } from '../system/held-keys.ts';
import { restoreUnsettled } from '../system/restore-apply.ts';
import { secretsCheck, type Check } from '../system/checks.ts';
import type { Paths } from '../system/paths.ts';
import type { Principal } from '../core/tenancy.ts';
import type { Extension } from '../core/extension.ts';
import type { AppOptions } from '../wiring.ts';
import type { ConversationReader } from '../core/conversation-reader.ts';

export interface AccessDeps {
  opts: AppOptions;
  env: Record<string, string | undefined>;
  paths: Paths;
  serverHome: string;
  principal: Principal;
  extension: Extension | null;
  reader: ConversationReader;
  forbidden: string[];
  onPurge: (id: string) => void | Promise<void>;
}

export async function createAccess(d: AccessDeps) {
  const trash = new Trash({
    home: d.paths.battutaHome, claudeHome: d.paths.claudeHome, reader: d.reader, forbidden: d.forbidden, restorable: [join(d.paths.battutaHome, DELIVERABLES_DIR)],
    onPurge: (entry: TrashEntry) => {
      const id = entry.sessionId;
      if (!id) return;
      return d.onPurge(id);
    },
  });
  await trash.load();
  // A purge that fails is logged: it never keeps Battuta from starting.
  await trash.purge().catch((e: unknown) => console.error('trash purge:', e));
  const rules = new PermissionRules(d.paths.battutaHome, d.forbidden);
  await rules.load();
  // Battuta's own permissions (connectors now; mail and tables later), apart from each engine's rules.
  const access = new Access(join(d.paths.battutaHome, 'access.json'), d.principal.id, { homes: [d.paths.userHome], forbidden: d.forbidden });
  await access.load();
  // Other providers (spec 6): their keys only in the system's secret store (spec 4), the server's; in a
  // container, Battuta's encrypted file in the person's data folder, its master key the server's.
  const secretsIdentity = new ProcessIdentity();
  // One person only without an extension or another tenancy: never inferred from the folders.
  const onePerson = !d.extension && !d.opts.tenancy;
  const store = d.opts.secrets ?? createSecrets({ home: d.serverHome, dataHome: d.paths.battutaHome, owner: d.principal.id, env: d.env, onePerson, startOf: (pid) => secretsIdentity.startOf(pid) });
  // The one door every key is read through: a key a restore left without its destination waits here.
  const secrets = await withHeldKeys(store, d.paths.battutaHome, await restoreUnsettled(d.paths.battutaHome));
  return { trash, rules, access, secrets, onePerson };
}

/** The key store's rotation and its line in Estado, once the mail service has started. */
export async function sealSecrets(d: { secrets: Secrets; onePerson: boolean; env: Record<string, string | undefined> }): Promise<Check> {
  // A rotation of the master key (BATTUTA_SECRETS_KEY_OLD, or a move from the generated key to the
  // variable): this person's keys pass to the current key now. A failure never stops the start; the
  // keys still read with the previous one and are moved when read.
  await d.secrets.reseal?.().then(
    (r) => { if (r.resealed || r.unreadable) console.log(`secrets: ${r.resealed} key(s) sealed with the current master key${r.unreadable ? `, ${r.unreadable} that no master key here opens` : ''}`); },
    (e: unknown) => console.error(`secrets: could not seal the keys with the current master key (${e instanceof Error ? e.message : 'error'}); they still read with the previous one`),
  );
  // Estado's line of the key store is this person's (their file), from now on.
  return secretsCheck(d.secrets, d.env, { onePerson: d.onePerson });
}
