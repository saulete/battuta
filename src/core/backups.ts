import { z } from 'zod';
import { DATA_FOLDER_CHOICE, type BackupView } from '../shared/api.ts';
import { BACKUP_PARTS, copiesToKeep, copyName, type BackupPart } from '../shared/backup-rules.ts';

/**
 * Backups of a person's data (spec 4 «Copias de seguridad» and spec 6 «Ajustes › Copia de
 * seguridad»). The rules live here; the files, the encryption and the folders are given (system/).
 *
 * - A copy needs a folder and a password. On a desktop the person chooses the folder (a cloud folder
 *   it found, any other, or, with a warning, the data folder); without one the daily copy is off.
 *   On a server it is always `<data folder>/backups`, and the copies are downloaded from Ajustes.
 * - The daily copy runs at the chosen time when nothing is working, or at start when the last one is
 *   older than a day. With something working it waits and tries again; after `MAX_WAIT_MS` it is made
 *   anyway and Ajustes says so.
 * - It keeps the last of each of the newest days and the first of each of the newest weeks.
 */
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 256;
export const PASSWORD_SECRET = 'backup.password';
/** How long the daily copy waits for nothing to be working before it is made anyway. */
export const MAX_WAIT_MS = 6 * 60 * 60_000;
/** A copy this big is said in Ajustes: it may be too much for a cloud folder's free space. */
export const BIG_COPY = 2 * 1024 ** 3;

export const BackupConfigSchema = z.object({
  version: z.literal(1),
  /** The folder the person chose (desktop). Absent: not chosen yet, and the daily copy stays off. */
  folder: z.string().max(4096).optional(),
  daily: z.boolean().default(false),
  hour: z.number().int().min(0).max(23).default(3),
  minute: z.number().int().min(0).max(59).default(0),
  keepDaily: z.number().int().min(1).max(60).default(7),
  keepWeekly: z.number().int().min(0).max(52).default(4),
  last: z.object({
    at: z.number(),
    ok: z.boolean(),
    error: z.string().max(200).optional(),
    name: z.string().max(200).optional(),
    size: z.number().optional(),
    parts: z.record(z.string(), z.number()).optional(),
    files: z.number().optional(),
    excluded: z.number().optional(),
    notIncluded: z.array(z.string().max(100)).max(10).optional(),
    /** Made after waiting the longest for nothing to be working. */
    madeBusy: z.boolean().optional(),
  }).optional(),
  /** The last copy that came out whole: when the next daily one is due. */
  lastOk: z.number().optional(),
});
export type BackupConfig = z.infer<typeof BackupConfigSchema>;
export const defaultBackupConfig = (): BackupConfig => ({ version: 1, daily: false, hour: 3, minute: 0, keepDaily: 7, keepWeekly: 4 });

export const ScheduleSchema = z.object({
  daily: z.boolean().optional(),
  hour: z.number().int().min(0).max(23).optional(),
  minute: z.number().int().min(0).max(59).optional(),
  keepDaily: z.number().int().min(1).max(60).optional(),
  keepWeekly: z.number().int().min(0).max(52).optional(),
});
export const PasswordSchema = z.object({ password: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX) });
export const FolderSchema = z.object({ folder: z.string().min(1).max(4096) });

export type FolderProblem = 'missing' | 'not-a-folder' | 'not-writable' | 'slow' | 'forbidden' | 'relative';
export type BackupError = 'no-folder' | 'no-password' | 'folder' | 'failed' | 'busy';

export interface BackupDeps {
  /** The person's data folder, and where its copies go on a server (or when chosen on a desktop). */
  dataFolder: string;
  defaultFolder: string;
  onServer: boolean;
  /** Who copies the data store: this Battuta, or whoever administers its Postgres. */
  storeBackups: 'core' | 'admin';
  load(): Promise<BackupConfig>;
  save(c: BackupConfig): Promise<void>;
  /** The secrets store: null when nothing is saved there (or it cannot be read). */
  getSecret(name: string): Promise<string | null>;
  setSecret(name: string, value: string): Promise<void>;
  /** `BATTUTA_SECRETS=env`: nothing can be saved, only `BATTUTA_SECRET_BACKUP_PASSWORD` is read. */
  secretsReadOnly: boolean;
  /** The password comes from `BATTUTA_SECRET_BACKUP_PASSWORD` (it wins over the store): taken as it is. */
  passwordFromVariable?: () => boolean;
  /** Whether a copy can be written there (absolute, outside the forbidden places, writable). */
  checkFolder(folder: string): Promise<{ ok: true; folder: string } | { ok: false; reason: FolderProblem }>;
  write(o: { folder: string; name: string; password: string }): Promise<{ size: number; parts: Record<BackupPart, number>; files: number; excluded: number; notIncluded: string[] }>;
  list(folder: string): Promise<{ name: string; size: number; at: number }[]>;
  remove(folder: string, name: string): Promise<boolean>;
  removeParts(folder: string): Promise<number>;
  /** A session working now: the daily copy waits for it. */
  busy(): boolean;
  publish(status: BackupStatus): void;
  now?: () => number;
  log?: (msg: string) => void;
}

/** What Ajustes shows (shared/api.ts). */
export type BackupStatus = BackupView;

/** A password kept in the store as base64, so any character fits its rules; a variable's is taken as it is. */
const sealPassword = (p: string) => `b64:${Buffer.from(p, 'utf8').toString('base64url')}`;
const openPassword = (v: string) => (v.startsWith('b64:') ? Buffer.from(v.slice(4), 'base64url').toString('utf8') : v);

export class Backups {
  private config: BackupConfig = defaultBackupConfig();
  private running: Promise<void> | null = null;
  private waitingSince: number | null = null;
  /** Taken before the first wait, so two starts at once (a double click, a tick) never make two copies. */
  private claimed = false;
  private passwordSaved = false;
  private readonly now: () => number;

  private readonly d: BackupDeps;
  constructor(d: BackupDeps) { this.d = d; this.now = d.now ?? Date.now; }

  async load(): Promise<void> {
    this.config = await this.d.load();
    this.passwordSaved = !!(await this.d.getSecret(PASSWORD_SECRET).catch(() => null));
  }

  /** Where copies go now: the server's fixed folder, or the one the person chose. */
  folder(): string | null {
    return this.d.onServer ? this.d.defaultFolder : this.config.folder ?? null;
  }

  status(): BackupStatus {
    const folder = this.folder();
    const c = this.config;
    return {
      onServer: this.d.onServer, folder, folderIsData: !this.d.onServer && folder === this.d.defaultFolder,
      passwordSaved: this.passwordSaved, passwordFromVariable: this.d.secretsReadOnly,
      daily: c.daily && !!folder, hour: c.hour, minute: c.minute, keepDaily: c.keepDaily, keepWeekly: c.keepWeekly,
      running: !!this.running, waiting: this.waitingSince !== null, last: c.last ?? null,
      big: (c.last?.size ?? 0) > BIG_COPY, storeBackups: this.d.storeBackups, parts: BACKUP_PARTS,
    };
  }

  private async persist(): Promise<void> {
    await this.d.save(this.config);
    this.d.publish(this.status());
  }

  /** The folder chosen on a desktop: checked, then kept. A server's is fixed. */
  async setFolder(folder: string): Promise<{ ok: true } | { ok: false; reason: FolderProblem | 'server' | 'running' }> {
    if (this.d.onServer) return { ok: false, reason: 'server' };
    // Not while a copy is being written: its `.part` is in the folder it has.
    if (this.claimed) return { ok: false, reason: 'running' };
    const checked = await this.d.checkFolder(folder === DATA_FOLDER_CHOICE ? this.d.defaultFolder : folder);
    if (!checked.ok) return checked;
    this.config = { ...this.config, folder: checked.folder };
    await this.d.removeParts(checked.folder).catch(() => 0);
    await this.persist();
    return { ok: true };
  }

  async setSchedule(s: z.infer<typeof ScheduleSchema>): Promise<{ ok: true } | { ok: false; reason: 'no-folder' | 'no-password' }> {
    if (s.daily && !this.folder()) return { ok: false, reason: 'no-folder' };
    if (s.daily && !(await this.password())) return { ok: false, reason: 'no-password' };
    const next = { ...this.config, ...Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) };
    this.config = BackupConfigSchema.parse(next);
    await this.persist();
    // Fewer to keep: what is now beyond goes at once.
    const folder = this.folder();
    if (folder && (s.keepDaily !== undefined || s.keepWeekly !== undefined)) await this.prune(folder).catch(() => {});
    return { ok: true };
  }

  async setPassword(password: string): Promise<{ ok: true } | { ok: false; reason: 'read-only' | 'failed' }> {
    if (this.d.secretsReadOnly) return { ok: false, reason: 'read-only' };
    try { await this.d.setSecret(PASSWORD_SECRET, sealPassword(password)); } catch { return { ok: false, reason: 'failed' }; }
    this.passwordSaved = true;
    this.d.publish(this.status());
    return { ok: true };
  }

  private async password(): Promise<string | null> {
    const v = await this.d.getSecret(PASSWORD_SECRET).catch(() => null);
    if (!v) return null;
    return this.d.passwordFromVariable?.() ? v : openPassword(v);
  }

  /** «Hacer copia ahora»: started, and said through `publish` when it ends. */
  async runNow(): Promise<{ ok: true } | { ok: false; reason: BackupError }> {
    if (this.claimed) return { ok: false, reason: 'busy' };
    const folder = this.folder();
    if (!folder) return { ok: false, reason: 'no-folder' };
    this.claimed = true;
    const password = await this.password();
    if (!password) { this.claimed = false; return { ok: false, reason: 'no-password' }; }
    this.start(folder, password, false);
    return { ok: true };
  }

  /** The copy, with the slot already claimed; said through `publish` when it starts and ends. */
  private start(folder: string, password: string, madeBusy: boolean): void {
    this.waitingSince = null;
    this.running = this.make(folder, password, madeBusy).finally(() => { this.running = null; this.claimed = false; this.d.publish(this.status()); });
    this.d.publish(this.status());
  }

  /** Waits for the copy running now, if any (tests and shutdown). */
  async settled(): Promise<void> { await this.running; }

  private async make(folder: string, password: string, madeBusy: boolean): Promise<void> {
    const at = this.now();
    const checked = await this.d.checkFolder(folder);
    if (!checked.ok) {
      this.config.last = { at, ok: false, error: `folder-${checked.reason}` };
      await this.persist();
      return;
    }
    // From here on, the folder as it really is: the one just checked.
    const real = checked.folder;
    try {
      await this.d.removeParts(real).catch(() => 0);
      const existing = new Set((await this.d.list(real)).map((c) => c.name));
      let name = copyName(new Date(at));
      for (let n = 1; existing.has(name); n++) name = copyName(new Date(at), n);
      const r = await this.d.write({ folder: real, name, password });
      this.config.last = { at, ok: true, name, size: r.size, parts: r.parts, files: r.files, excluded: r.excluded, ...(r.notIncluded.length ? { notIncluded: r.notIncluded } : {}), ...(madeBusy ? { madeBusy } : {}) };
      this.config.lastOk = at;
      this.d.log?.(`backup: ${name} written, ${r.files} files, ${r.size} bytes${r.notIncluded.length ? `, not included: ${r.notIncluded.join(', ')}` : ''}`);
      await this.prune(real).catch((e: unknown) => this.d.log?.(`backup: could not remove old copies: ${e instanceof Error ? e.message : String(e)}`));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.d.log?.(`backup: failed: ${msg}`);
      // Never the message itself in the file shown to the page: a code and nothing that names the person's files.
      const code = (e as NodeJS.ErrnoException)?.code;
      this.config.last = { at, ok: false, error: code && /^[A-Z0-9_]{2,20}$/.test(code) ? code : 'failed' };
    }
    await this.persist();
  }

  /** Old copies past what is kept: only files whose name and header are ours. */
  private async prune(folder: string): Promise<void> {
    const names = (await this.d.list(folder)).map((c) => c.name);
    const keep = copiesToKeep(names, this.config.keepDaily, this.config.keepWeekly);
    for (const n of names) if (!keep.has(n)) await this.d.remove(folder, n);
  }

  /** When today's daily copy was due, as a time: the chosen hour and minute of this local day. */
  private dueToday(at: number): number {
    const d = new Date(at);
    d.setHours(this.config.hour, this.config.minute, 0, 0);
    return d.getTime();
  }

  /**
   * Every minute: the daily copy, when it is on, a folder and a password are there, and it is due
   * (today's time has passed and the last good copy is older, or the last good copy is older than a
   * day, as after a computer that was off at that time).
   */
  async tick(): Promise<void> {
    const c = this.config;
    const folder = this.folder();
    if (this.claimed) return;
    const now = this.now();
    const lastOk = c.lastOk ?? 0;
    const due = c.daily && !!folder && ((now >= this.dueToday(now) && lastOk < this.dueToday(now)) || now - lastOk > 24 * 60 * 60_000);
    // A failed copy is tried again an hour later, not every minute.
    if (!due || !folder || (c.last && !c.last.ok && now - c.last.at < 60 * 60_000)) {
      // Nothing waits any more: a wait that was counting starts again next time.
      if (this.waitingSince !== null) { this.waitingSince = null; this.d.publish(this.status()); }
      return;
    }
    let madeBusy = false;
    if (this.d.busy()) {
      const first = this.waitingSince === null;
      this.waitingSince ??= now;
      if (now - this.waitingSince < MAX_WAIT_MS) { if (first) this.d.publish(this.status()); return; }
      madeBusy = true;
    }
    this.claimed = true;
    const password = await this.password();
    if (!password) {
      this.claimed = false;
      this.waitingSince = null;
      this.config.last = { at: now, ok: false, error: 'no-password' };
      await this.persist();
      return;
    }
    this.start(folder, password, madeBusy);
    await this.running;
  }

  /** The copies there are, newest first (Ajustes and «Descargar copia»). */
  async copies(): Promise<{ name: string; size: number; at: number }[]> {
    const folder = this.folder();
    return folder ? this.d.list(folder) : [];
  }
}
