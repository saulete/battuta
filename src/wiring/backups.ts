import { join, isAbsolute } from 'node:path';
import { readJson, writeJsonAtomic, ensureDir } from '../system/store.ts';
import { realSpellingNow } from '../system/fsinfo.ts';
import { forbiddenPlace, forbiddenRoots, inside, foldCase } from '../system/changed-files.ts';
import { isRealFolder } from '../system/backup-folders.ts';
import { testFolder } from '../system/backup-folders.ts';
import { listCopies, deleteCopy, removeParts } from '../system/backup-folders.ts';
import { writeBackup } from '../system/backup-write.ts';
import { stageBackup } from '../system/backup-read.ts';
import { summarizeStaged } from '../system/restore-summary.ts';
import { dropStaging, writePendingRestore, dropPendingRestore, readRestoreResult, STAGING_DIR } from '../system/restore-apply.ts';
import { Backups } from '../core/backups.ts';
import { BackupConfigSchema, defaultBackupConfig, PASSWORD_SECRET } from '../core/backups.ts';
import { Restore } from '../core/restore.ts';
import { KEY_RULES } from '../core/key-destinations.ts';
import { randomUUID } from 'node:crypto';
import pkg from '../../package.json' with { type: 'json' };
import type { KeyAgainView } from '../shared/api.ts';
import type { Paths } from '../system/paths.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { Deliverables } from '../core/deliverables.ts';
import type { EventHub } from '../server/events.ts';
import type { Secrets } from '../system/secrets.ts';
import type { Extension } from '../core/extension.ts';
import type { DataStore } from '../core/data-store.ts';
import type { ConversationReader } from '../core/conversation-reader.ts';

export interface BackupsDeps {
  paths: Paths;
  serverHome: string;
  dataStore: DataStore | null;
  extension: Extension | null;
  secrets: Secrets;
  storeSnapshot: (to: string) => Promise<boolean>;
  reader: ConversationReader;
  sessions: SessionManager;
  hub: EventHub;
  restored: unknown;
  deliverables: Deliverables;
  onServer: boolean;
  forbidden: string[];
  /** The folders of the apps this data folder has held (core/apps), installed now or not. */
  appFolders?: () => string[] | 'any';
}

export async function createBackups(d: BackupsDeps) {
  const backupFile = join(d.paths.battutaHome, 'backup.json');
  const backupDefault = join(d.paths.battutaHome, 'backups');
  const backups = new Backups({
    dataFolder: d.paths.battutaHome, defaultFolder: backupDefault, onServer: d.onServer, storeBackups: d.dataStore?.backups ?? (d.extension ? 'admin' : 'core'),
    load: () => readJson(backupFile, BackupConfigSchema, defaultBackupConfig),
    save: (c) => writeJsonAtomic(backupFile, c),
    getSecret: (n) => d.secrets.get(n), setSecret: (n, v) => d.secrets.set(n, v), secretsReadOnly: d.secrets.kind === 'env',
    passwordFromVariable: () => !!d.secrets.variableHint?.(PASSWORD_SECRET),
    checkFolder: async (folder) => {
      if (!isAbsolute(folder)) return { ok: false, reason: 'relative' };
      // The server's folder is made when first needed; any other must be there already.
      if (folder === backupDefault) await ensureDir(backupDefault);
      const real = await realSpellingNow(folder, { strict: true }).catch(() => null);
      if (!real) return { ok: false, reason: 'missing' };
      // The data folder's own `backups`, chosen on purpose with its warning, only when it is a real
      // folder right there (never a link to somewhere else).
      const own = await isRealFolder(backupDefault) && real === join(await realSpellingNow(d.paths.battutaHome, { strict: true }), 'backups');
      // Anything else: never in a forbidden place (credentials, Claude's or Battuta's folders), by any
      // spelling or link, and never a folder that holds one.
      if (!own) {
        const roots = await forbiddenRoots(d.forbidden);
        if (await forbiddenPlace(real, roots) || roots.roots.some((r) => inside(r, foldCase(real)) || inside(foldCase(real), r))) return { ok: false, reason: 'forbidden' };
      }
      const t = await testFolder(real);
      return t.ok ? { ok: true, folder: real } : t;
    },
    write: ({ folder, name, password }) => writeBackup({
      dataHome: d.paths.battutaHome, claudeHome: d.paths.claudeHome, locateTranscript: (id) => d.reader.locatePlain(id), withSettings: d.paths.battutaHome === d.serverHome,
      sessions: d.sessions.list().map((x) => ({ id: x.id, assistant: x.assistant, projectPath: x.projectPath })),
      snapshotStore: d.storeSnapshot,
      ...(d.appFolders ? { apps: d.appFolders() } : {}),
      password, folder, name, version: pkg.version,
    }),
    list: (folder) => listCopies(folder), remove: (folder, name) => deleteCopy(folder, name), removeParts: (folder) => removeParts(folder),
    busy: () => d.sessions.list().some((x) => x.status === 'open' && ['starting', 'running', 'requires_action'].includes(x.state)),
    publish: (v) => d.hub.publish('backup', v),
    log: (m) => console.log(m),
  });
  await backups.load().catch((e: unknown) => console.error('backup: could not read its settings:', e instanceof Error ? e.message : e));
  /** A folder of copies the person picked on a desktop, checked as a backups folder is (never a forbidden place). */
  const otherCopiesFolder = async (folder: string): Promise<string | null> => {
    if (backups.status().onServer || !isAbsolute(folder) || !(await isRealFolder(folder))) return null;
    const real = await realSpellingNow(folder, { strict: true }).catch(() => null);
    if (!real || await forbiddenPlace(real, await forbiddenRoots(d.forbidden))) return null;
    return real;
  };
  /** Without the ones a variable gives: they go on working, and typing one here would change nothing. */
  const again = (keys: KeyAgainView[]) => keys.filter((k) => !d.secrets.variableHint?.(k.scope));
  const restore = new Restore({
    locate: async (name, folder) => {
      const dir = folder === undefined ? backups.folder() : await otherCopiesFolder(folder);
      if (!dir || !(await listCopies(dir)).some((c) => c.name === name)) return null;
      return join(dir, name);
    },
    stage: async (file, password, id, signal) => {
      const staged = await stageBackup({ file, password, staging: join(d.paths.battutaHome, STAGING_DIR, id), version: pkg.version, signal });
      const summary = await summarizeStaged(staged, { dataHome: d.paths.battutaHome, claudeHome: d.paths.claudeHome, withSettings: d.paths.battutaHome === d.serverHome, keyRules: KEY_RULES, mayLook: async (p) => !(await forbiddenPlace(p, await forbiddenRoots(d.forbidden))) });
      return { ...summary, keys: again(summary.keys) };
    },
    dropStaging: () => dropStaging(d.paths.battutaHome),
    writePending: (id) => writePendingRestore(d.paths.battutaHome, id),
    dropPending: () => dropPendingRestore(d.paths.battutaHome),
    newId: () => randomUUID().replace(/-/g, '').slice(0, 16),
    done: async () => { const r = await readRestoreResult(d.paths.battutaHome); return r ? { at: r.at, copyAt: r.copyAt, keys: again(r.keys), conversations: r.conversations } : null; },
    publish: (v) => d.hub.publish('restore', v),
    log: (m) => console.log(m),
  });
  await restore.load();
  // A register brought by the copy may lack rows its records have: Entregables rebuilds them.
  if (d.restored) void d.deliverables.rebuildFromRecords().catch((e: unknown) => console.error('deliverables: rebuild after restore:', e instanceof Error ? e.message : e));
  return { backups, restore, otherCopiesFolder };
}
