import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { writeJsonAtomic } from './store.ts';
import type { Manifest } from './backup-write.ts';
import { appFolderName, decideOpencode, decideTop, isKeysFile } from '../shared/backup-rules.ts';
import { claudeSlug } from './backup-read.ts';
import { holdKeys } from './held-keys.ts';
import type { KeyAgainView } from '../shared/api.ts';
import type { KeyFiles, KeyRules } from '../core/key-destinations.ts';

/**
 * Applying a restore at start, before anything reads the data folder (spec 4 «Copias de
 * seguridad»). The copy was staged whole and checked (backup-read.ts) into `restore-tmp/<id>/`, on
 * the same disk, and `restore-pending.json` names it. Here:
 *
 * 1. a journal is written: the parts to replace and where what is there now goes
 *    (`trash/restore-<date>/`, kept as long as the trash keeps things);
 * 2. each part in turn: what is there now goes aside, then the restored one takes its place, each
 *    step written down. A start cut in the middle finishes the change on the next start, never half;
 * 3. the saved keys whose connection came back with another destination are held until they are typed
 *    again: none is deleted, and a restore that is undone holds none;
 * 4. the person's Claude Code conversations are written into Claude Code's folder only where none
 *    is there (never over one), and only for a project still at its path;
 * 5. the result is written for Ajustes, and the staging, the pending note and the journal go.
 *
 * What the copy does not hold stays where it is: keys, the token, programs, logs.
 */
export const PENDING_FILE = 'restore-pending.json';
export const JOURNAL_FILE = 'restore-journal.json';
export const RESULT_FILE = 'restore-result.json';
export const STAGING_DIR = 'restore-tmp';

/** A part: one name right inside the data folder, or one of OpenCode's two folders of conversations. */
const PART = /^(?:[^/\\.][^/\\]{0,254}|assistants\/opencode\/(?:data|state))$/;
/** A pending note older than this is never applied: the person confirmed, then never restarted. */
export const PENDING_MAX_AGE_MS = 7 * 864e5;

export const PendingSchema = z.object({ version: z.literal(1), id: z.string().regex(/^[a-z0-9-]{6,64}$/), at: z.number() });
const JournalSchema = z.object({
  version: z.literal(1),
  id: z.string().regex(/^[a-z0-9-]{6,64}$/),
  /** The trash folder of what was there, relative to the data folder. */
  aside: z.string().regex(/^trash\/restore-[0-9T-]+$/),
  parts: z.array(z.string().regex(PART)),
  /** Parts whose current content went aside / whose restored content is in place. */
  moved: z.array(z.string()),
  placed: z.array(z.string()),
  conversations: z.boolean().default(false),
  /** OpenCode parts whose own files (its logins, its log, its plugins) came back from aside. */
  kept: z.array(z.string()).default([]),
  /** The keys left without a known destination are held (held-keys.ts). */
  held: z.boolean().default(false),
  /** The undo failed too: never tried again, and what went aside is never purged. */
  failed: z.boolean().default(false),
  at: z.number(),
});
type Journal = z.infer<typeof JournalSchema>;

export interface RestoreResult {
  version: 1;
  at: number;
  /** The copy's date. */
  copyAt: number;
  aside: string;
  /** The connections that need their key again. */
  keys: KeyAgainView[];
  conversations: { written: number; existing: number; noProject: number; failed: number };
}

const exists = (p: string) => lstat(p).then(() => true, () => false);

/**
 * The parts a staged copy replaces, as paths relative to the data folder: each top-level name, but
 * OpenCode's two folders of conversations in place of `assistants` (its program and configuration
 * stay), and never the server's `settings.json` where the person's folder is not the server's.
 */
/** The apps' folders a copy's manifest names. */
const CopyApps = z.object({ apps: z.array(z.string()).max(100).optional() }).passthrough();

export async function partsOf(stagedData: string, withSettings: boolean, apps: ReadonlySet<string> = new Set()): Promise<string[]> {
  const out: string[] = [];
  for (const name of (await readdir(stagedData)).sort()) {
    if (name === 'assistants') {
      for (const sub of ['data', 'state']) if (await exists(join(stagedData, 'assistants', 'opencode', sub))) out.push(`assistants/opencode/${sub}`);
      continue;
    }
    if (name === 'settings.json' && !withSettings) continue;
    // The trash's register goes with the trash folder, which stays: the copy's would name nothing.
    if (name.toLowerCase() === 'trash.json') continue;
    const st = await lstat(join(stagedData, name));
    if (!decideTop(name.normalize('NFC').toLowerCase(), st.isDirectory(), withSettings, apps).take || !PART.test(name)) continue;
    out.push(name);
  }
  return out;
}

const stamp = (at: number) => new Date(at).toISOString().replace(/[:.]/g, '-').replace(/Z$/, '');

async function readJsonOr<T>(file: string, schema: z.ZodType<T>): Promise<T | null> {
  try { return schema.parse(JSON.parse(await readFile(file, 'utf8'))); } catch { return null; }
}

/**
 * Applies a pending restore, or finishes one a stop cut short. Null when there is none. A broken
 * pending note or staging is set aside without touching anything and said in the log.
 */
export async function applyPendingRestore(o: { dataHome: string; claudeHome: string; withSettings: boolean; keyRules: KeyRules; now?: () => number; log?: (m: string) => void; /** A project folder Battuta may look at (never a forbidden place). */ mayWrite?: (projectPath: string) => Promise<boolean> }): Promise<RestoreResult | null> {
  const now = o.now ?? Date.now;
  const log = o.log ?? ((m: string) => console.log(m));
  const pendingFile = join(o.dataHome, PENDING_FILE);
  const journalFile = join(o.dataHome, JOURNAL_FILE);
  let journal = await readJsonOr(journalFile, JournalSchema);
  if (!journal) {
    if (!(await exists(pendingFile))) return null;
    const pending = await readJsonOr(pendingFile, PendingSchema);
    const stagedData = pending ? join(o.dataHome, STAGING_DIR, pending.id, 'data') : null;
    if (!pending || !stagedData || !(await lstat(stagedData).then((s) => s.isDirectory(), () => false)) || now() - pending.at > PENDING_MAX_AGE_MS) {
      log('restore: the pending restore is not usable (or too old); nothing was changed');
      await rm(pendingFile, { force: true });
      return null;
    }
    const at = now();
    // The apps' folders the copy names (checked when it was staged): taken back, installed now or not.
    const named = (await readJsonOr(join(o.dataHome, STAGING_DIR, pending.id, 'manifest.json'), CopyApps))?.apps ?? [];
    journal = { version: 1, id: pending.id, aside: `trash/restore-${stamp(at)}`, parts: await partsOf(stagedData, o.withSettings, new Set(named.filter(appFolderName))), moved: [], placed: [], conversations: false, kept: [], held: false, failed: false, at };
    await writeJsonAtomic(journalFile, journal);
  }
  const j: Journal = journal;
  const staged = join(o.dataHome, STAGING_DIR, j.id);
  const save = () => writeJsonAtomic(journalFile, j);
  /** Once per restore: a key typed again after it is never held by a start that repeats it. */
  const hold = async (): Promise<KeyAgainView[]> => {
    const moved = await movedByRestore(o.dataHome, j, staged, o.keyRules);
    if (!j.held) {
      await holdKeys(o.dataHome, moved.scopes);
      j.held = true;
      await save().catch(() => {});
    }
    return moved.again;
  };
  if (j.failed) {
    log(`restore: an earlier restore could not be applied nor undone; what was there is in ${j.aside}`);
    await hold();
    return null;
  }
  let keys: KeyAgainView[];
  try {
    await applyParts(o.dataHome, j, staged, save);
    // Last, and a list that cannot be written undoes the restore: no key is ever free with its connection changed.
    keys = await hold();
  } catch (e) {
    // Not a cut but a refusal of the disk (permissions, a full disk): undone, never left half.
    log(`restore: could not apply (${e instanceof Error ? e.message : String(e)}); undoing it`);
    try { await undoParts(o.dataHome, j, staged); } catch (u) {
      // Kept as it is: the journal says where everything is, and what went aside is never purged.
      log(`restore: could not undo everything: ${u instanceof Error ? u.message : String(u)}; what was there is in ${j.aside}`);
      j.failed = true;
      await save().catch(() => {});
      await hold();
      return null;
    }
    await rm(join(o.dataHome, STAGING_DIR), { recursive: true, force: true }).catch(() => {});
    await rm(pendingFile, { force: true });
    await rm(journalFile, { force: true });
    return null;
  }
  let conversations = { written: 0, existing: 0, noProject: 0, failed: 0 };
  if (!j.conversations) {
    // Never a reason to stop: the parts are in place, and a start must always finish from here.
    conversations = await writeConversations(staged, o.claudeHome, o.mayWrite).catch((e: unknown) => {
      log(`restore: Claude Code conversations not written: ${e instanceof Error ? e.message : String(e)}`);
      return { written: 0, existing: 0, noProject: 0, failed: 1 };
    });
    j.conversations = true;
    await save().catch(() => {});
  }
  const copyAt = await readFile(join(staged, 'battuta-copia.json'), 'utf8').then((t) => (JSON.parse(t) as { createdAt?: number }).createdAt ?? 0, () => 0);
  const result: RestoreResult = { version: 1, at: now(), copyAt, aside: j.aside, keys, conversations };
  await writeJsonAtomic(join(o.dataHome, RESULT_FILE), result);
  await rm(join(o.dataHome, STAGING_DIR), { recursive: true, force: true });
  await rm(pendingFile, { force: true });
  await rm(journalFile, { force: true });
  log(`restore: applied; what was there is in ${j.aside}; ${conversations.written} Claude Code conversations written, ${conversations.existing} already there, ${conversations.noProject} of projects not at their path`);
  return result;
}

/**
 * What `keyRules` say of this restore, from the files as they were and as they are after it, wherever
 * a cut or an undo left each one: also of a restore an earlier version began.
 */
async function movedByRestore(dataHome: string, j: Journal, staged: string, rules: KeyRules) {
  const before: KeyFiles = {};
  const after: KeyFiles = {};
  for (const f of rules.files) {
    const here = join(dataHome, f);
    before[f] = after[f] = await textOf(here);
    const part = partNamed(j.parts, f);
    if (!part) continue;
    const from = await textOf(join(staged, 'data', part));
    // In place with nothing aside: there was none.
    before[f] = await textOf(join(dataHome, ...j.aside.split('/'), part)) ?? (from === null ? null : before[f]);
    after[f] = from ?? after[f];
  }
  return rules.moved(before, after);
}
/** The part that takes a file's place, by any spelling: a disk that folds case takes `Mail.json` for `mail.json`. */
export function partNamed(parts: readonly string[], file: string): string | undefined {
  const fold = (s: string) => s.toLowerCase().toUpperCase();
  return parts.find((p) => fold(p) === fold(file));
}
/** Null when it is not there; one that is there and cannot be read is text no rule understands. */
const textOf = (file: string): Promise<string | null> => readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : ''));

/** Each part in turn: what is there goes aside, then the restored one takes its place, each step written down. */
async function applyParts(dataHome: string, j: Journal, staged: string, save: () => Promise<void>): Promise<void> {
  for (const dir of ['trash', STAGING_DIR, 'assistants', 'assistants/opencode', j.aside]) {
    const st = await lstat(join(dataHome, ...dir.split('/'))).catch(() => null);
    if (st && !st.isDirectory()) throw new Error(`${dir} is not a folder`);
  }
  // A journal begun by a version that still swapped the keys file: this Battuta's own goes back, and
  // the part leaves the journal, so that an undo does not take it away again.
  if (j.parts.some(isKeysFile)) {
    for (const part of j.parts.filter(isKeysFile)) {
      const away = join(dataHome, ...j.aside.split('/'), part);
      if (await exists(away)) await rename(away, join(dataHome, part));
    }
    j.parts = j.parts.filter((p) => !isKeysFile(p));
    await save();
  }
  for (const part of j.parts) {
    const here = join(dataHome, ...part.split('/'));
    const away = join(dataHome, ...j.aside.split('/'), ...part.split('/'));
    const from = join(staged, 'data', ...part.split('/'));
    if (!j.moved.includes(part)) {
      // What is there now goes aside, unless an earlier start already did it.
      if (await exists(here) && !(await exists(away))) {
        await mkdir(dirname(away), { recursive: true });
        await rename(here, away);
      }
      if (part === 'store.sqlite') {
        // Its side files go with the base that goes aside: a WAL left next to another base corrupts it.
        for (const side of ['-wal', '-shm', '-journal']) {
          if (await exists(`${here}${side}`) && !(await exists(`${away}${side}`))) {
            await mkdir(dirname(`${away}${side}`), { recursive: true });
            await rename(`${here}${side}`, `${away}${side}`).catch(() => {});
          }
        }
      }
      j.moved.push(part);
      await save();
    }
    if (!j.placed.includes(part)) {
      if (part === 'store.sqlite') for (const side of ['-wal', '-shm', '-journal']) await rm(`${here}${side}`, { force: true }).catch(() => {});
      if (await exists(from)) {
        await mkdir(dirname(here), { recursive: true });
        // A start cut between the two renames left nothing here: the staged one goes in.
        if (!(await exists(here))) await rename(from, here);
      }
      j.placed.push(part);
      await save();
    }
    if (part.startsWith('assistants/opencode/') && !j.kept.includes(part)) {
      await keepOpencodeOwn(away, here, part.slice('assistants/opencode/'.length));
      j.kept.push(part);
      await save();
    }
  }
}

/**
 * What OpenCode keeps that a copy never carries — its logins, its log, its plugins — comes back from
 * aside into the restored folder, where nothing of the same name is. Never its base's side files: they
 * belong to the base that went aside.
 */
async function keepOpencodeOwn(away: string, here: string, sub: string, rel = ''): Promise<void> {
  const from = rel ? join(away, ...rel.split('/')) : away;
  for (const d of await readdir(from, { withFileTypes: true }).catch(() => [])) {
    const r = rel ? `${rel}/${d.name}` : d.name;
    if (d.isSymbolicLink()) continue;
    const decision = decideOpencode(`${sub}/${r}`.toLowerCase());
    const own = !decision.take && ['secret', 'log', 'program'].includes(decision.reason);
    const to = join(here, ...r.split('/'));
    if (own) {
      if (!(await exists(to))) { await mkdir(dirname(to), { recursive: true }); await rename(join(from, d.name), to); }
    } else if (d.isDirectory()) await keepOpencodeOwn(away, here, sub, r);
  }
}

/** Back as it was: each restored part returns to the staging, and what went aside comes back. */
async function undoParts(dataHome: string, j: Journal, staged: string): Promise<void> {
  for (const part of [...j.parts].reverse()) {
    const here = join(dataHome, ...part.split('/'));
    const away = join(dataHome, ...j.aside.split('/'), ...part.split('/'));
    const from = join(staged, 'data', ...part.split('/'));
    if (j.placed.includes(part) && await exists(here) && !(await exists(from))) {
      await mkdir(dirname(from), { recursive: true });
      await rename(here, from);
    }
    if (j.moved.includes(part) && await exists(away) && !(await exists(here))) await rename(away, here);
    if (part === 'store.sqlite') {
      for (const side of ['-wal', '-shm', '-journal']) {
        if (await exists(`${away}${side}`) && !(await exists(`${here}${side}`))) await rename(`${away}${side}`, `${here}${side}`).catch(() => {});
      }
    }
  }
}

/**
 * The copy's Claude Code conversations, written only where none is (never over one), and only for
 * a project still at its path. Each file is created new (never through a link, never replacing).
 */
async function writeConversations(staged: string, claudeHome: string, mayWrite?: (p: string) => Promise<boolean>): Promise<RestoreResult['conversations']> {
  const out = { written: 0, existing: 0, noProject: 0, failed: 0 };
  let manifest: Manifest;
  try { manifest = JSON.parse(await readFile(join(staged, 'manifest.json'), 'utf8')) as Manifest; } catch { return out; }
  const root = join(claudeHome, 'projects');
  for (const c of Array.isArray(manifest.claude) ? manifest.claude : []) {
    try {
      // Checked at staging; checked again here, for a staging that waited for the start.
      if (typeof c?.projectPath !== 'string' || typeof c.sessionId !== 'string' || !/^[A-Za-z0-9-]{1,80}$/.test(c.sessionId) || !isAbsolute(c.projectPath)) { out.failed++; continue; }
      const slug = claudeSlug(c.projectPath);
      if (c.name !== `claude/projects/${slug}/${c.sessionId}.jsonl`) { out.failed++; continue; }
      const projectThere = (!mayWrite || await mayWrite(c.projectPath)) && await lstat(c.projectPath).then((s) => s.isDirectory(), () => false);
      if (!projectThere) { out.noProject++; continue; }
      const rootStat = await lstat(root).catch(() => null);
      if (rootStat && !rootStat.isDirectory()) { out.failed++; continue; }
      const target = join(root, slug, `${c.sessionId}.jsonl`);
      if (await exists(target)) { out.existing++; continue; }
      const slugDir = join(root, slug);
      const st = await lstat(slugDir).catch(() => null);
      if (st && !st.isDirectory()) { out.failed++; continue; }
      if (!st) await mkdir(slugDir, { recursive: true });
      await copyFile(join(staged, 'claude', 'projects', slug, `${c.sessionId}.jsonl`), target, constants.COPYFILE_EXCL);
      out.written++;
      // Its subagents' conversations, each only where none is.
      const subFrom = join(staged, 'claude', 'projects', slug, c.sessionId, 'subagents');
      const names = (await readdir(subFrom).catch(() => [] as string[])).filter((n) => /^[\w.-]{1,200}\.(jsonl|meta\.json)$/.test(n));
      if (!names.length) continue;
      const sessionDir = join(root, slug, c.sessionId);
      const sd = await lstat(sessionDir).catch(() => null);
      if (sd && !sd.isDirectory()) continue;
      const subTo = join(sessionDir, 'subagents');
      await mkdir(subTo, { recursive: true });
      if (!(await lstat(subTo)).isDirectory()) continue;
      for (const n of names) await copyFile(join(subFrom, n), join(subTo, n), constants.COPYFILE_EXCL).catch(() => {});
    } catch { out.failed++; }
  }
  return out;
}

/** A restore stopped before it could hold the keys whose connection it changed: nobody knows which are safe to use. */
export async function restoreUnsettled(dataHome: string): Promise<boolean> {
  const j = await readJsonOr(join(dataHome, JOURNAL_FILE), JournalSchema);
  return j !== null && !j.held;
}

/** The note the next start applies: the staging `id`, checked whole already. */
export async function writePendingRestore(dataHome: string, id: string, now = Date.now()): Promise<void> {
  await writeJsonAtomic(join(dataHome, PENDING_FILE), { version: 1, id: PendingSchema.shape.id.parse(id), at: now });
}

export async function dropPendingRestore(dataHome: string): Promise<void> {
  // Never while a restore is half applied: its journal finishes it on the next start.
  if (await exists(join(dataHome, JOURNAL_FILE))) return;
  await rm(join(dataHome, PENDING_FILE), { force: true });
}

/** Every staged copy, unless a restore is pending or half applied (then it is the one to apply). */
export async function dropStaging(dataHome: string): Promise<void> {
  if (await exists(join(dataHome, JOURNAL_FILE)) || await exists(join(dataHome, PENDING_FILE))) return;
  await rm(join(dataHome, STAGING_DIR), { recursive: true, force: true });
}

const ResultSchema = z.object({
  version: z.literal(1), at: z.number(), copyAt: z.number(), aside: z.string(),
  keys: z.array(z.object({ scope: z.string(), kind: z.enum(['provider', 'mail', 'connector', 'tracing', 'page']), name: z.string(), why: z.enum(['changed', 'new']) })).default([]),
  conversations: z.object({ written: z.number(), existing: z.number(), noProject: z.number(), failed: z.number().default(0) }),
});
/** The last restore applied, until the person has seen it. */
export async function readRestoreResult(dataHome: string): Promise<RestoreResult | null> {
  return readJsonOr(join(dataHome, RESULT_FILE), ResultSchema) as Promise<RestoreResult | null>;
}
export async function dropRestoreResult(dataHome: string): Promise<void> {
  await rm(join(dataHome, RESULT_FILE), { force: true });
}

/** What was there before a restore stays as long as the trash keeps things: then it goes. */
export async function purgeRestoreAsides(dataHome: string, now = Date.now(), days = 7): Promise<number> {
  let n = 0;
  // A restore that could not be applied nor undone keeps what went aside until someone looks.
  const held = (await readJsonOr(join(dataHome, JOURNAL_FILE), JournalSchema))?.aside;
  for (const name of await readdir(join(dataHome, 'trash')).catch(() => [] as string[])) {
    const m = /^restore-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})$/.exec(name);
    if (!m || held === `trash/${name}`) continue;
    const [y, mo, d, h, mi, se, ms] = m.slice(1).map(Number) as [number, number, number, number, number, number, number];
    if (now - Date.UTC(y, mo - 1, d, h, mi, se, ms) < days * 864e5) continue;
    const st = await lstat(join(dataHome, 'trash', name)).catch(() => null);
    if (!st?.isDirectory()) continue;
    await rm(join(dataHome, 'trash', name), { recursive: true, force: true });
    n++;
  }
  return n;
}
