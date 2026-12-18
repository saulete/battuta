import { randomBytes } from 'node:crypto';
import { constants, createReadStream, type ReadStream } from 'node:fs';
import { lstat, open, readdir, realpath, rm, stat, writeFile, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { COPY_NAME } from '../shared/backup-rules.ts';
import { MAGIC } from './backup-crypto.ts';
import { readCopyHead } from './backup-write.ts';

/**
 * The folder backups go to (spec 4): the cloud folders found on this computer, a test of a
 * folder, the copies in it, and the only files Battuta ever deletes there (its own copies, checked by
 * their header first, and the `.part` a cut copy left).
 */
export type CloudKind = 'dropbox' | 'google-drive' | 'icloud' | 'onedrive';
export interface CloudFolder { kind: CloudKind; label: string; path: string }

/** `OneDrive`, `OneDrive-Personal` → «OneDrive»; `OneDrive - Contoso`, `OneDrive-Contoso` → «OneDrive (Contoso)». */
export function oneDriveLabel(folder: string): string {
  const rest = folder.replace(/^OneDrive\s*-?\s*/, '').trim();
  return !rest || rest === 'Personal' ? 'OneDrive' : `OneDrive (${rest})`;
}

/** A real folder right there: never a link to one. */
export const isRealFolder = (p: string) => lstat(p).then((s) => s.isDirectory(), () => false);
const isDir = isRealFolder;

/**
 * The Dropbox, Google Drive and iCloud Drive folders that are here, by the usual places of each system.
 * Only looked at: nothing is written in them (a cloud folder syncs at once) until the person chooses one.
 */
export async function findCloudFolders(o: { home: string; platform: NodeJS.Platform; env?: Record<string, string | undefined> }): Promise<CloudFolder[]> {
  const out: CloudFolder[] = [];
  const add = async (kind: CloudKind, path: string, label: string) => {
    if (out.some((x) => x.path === path)) return;
    if (await isDir(path)) out.push({ kind, label, path });
  };
  const names = async (dir: string) => (await readdir(dir).catch(() => [] as string[])).sort();
  // OneDrive's folders: `OneDrive` (personal), `OneDrive - <organisation>` or `OneDrive-<organisation>`.
  const oneDrive = (name: string) => /^OneDrive(?:$|[ -])/.test(name);
  if (o.platform === 'darwin') {
    const cloud = join(o.home, 'Library', 'CloudStorage');
    for (const n of await names(cloud)) {
      if (n.startsWith('Dropbox')) await add('dropbox', join(cloud, n), n.replace(/^Dropbox-?/, 'Dropbox ').trim());
      // OneDrive for Mac: `OneDrive-Personal` and `OneDrive-<organisation>`, each its own account.
      if (oneDrive(n)) await add('onedrive', join(cloud, n), oneDriveLabel(n));
      if (n.startsWith('GoogleDrive-')) {
        // Google Drive for desktop: `GoogleDrive-<account>/My Drive` (or its translated name).
        const inside = (await names(join(cloud, n))).filter((x) => !x.startsWith('.') && x !== 'Shared drives' && x !== 'Unidades compartidas' && x !== 'Other computers' && x !== 'Otros ordenadores');
        for (const x of inside.slice(0, 1)) await add('google-drive', join(cloud, n, x), `Google Drive (${n.slice('GoogleDrive-'.length)})`);
      }
    }
    await add('icloud', join(o.home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'), 'iCloud Drive');
    await add('dropbox', join(o.home, 'Dropbox'), 'Dropbox');
    // The older OneDrive app, before CloudStorage: right in the home folder.
    for (const n of (await names(o.home)).filter(oneDrive)) await add('onedrive', join(o.home, n), oneDriveLabel(n));
  } else if (o.platform === 'win32') {
    const profile = o.env?.USERPROFILE ?? o.home;
    await add('dropbox', join(profile, 'Dropbox'), 'Dropbox');
    // OneDrive says where its folders are: the personal one, the work or school one, and the one in use.
    for (const v of ['OneDriveConsumer', 'OneDriveCommercial', 'OneDrive']) {
      const path = o.env?.[v];
      if (path) await add('onedrive', path, oneDriveLabel(basename(path)));
    }
    for (const n of (await names(profile)).filter(oneDrive)) await add('onedrive', join(profile, n), oneDriveLabel(n));
    // Google Drive for desktop mounts its own drive, G by default, with «My Drive» (or its translated name).
    const drive = o.env?.BATTUTA_GOOGLE_DRIVE_LETTER ?? 'G';
    for (const n of ['Mi unidad', 'My Drive']) await add('google-drive', `${drive}:\\${n}`, 'Google Drive');
    await add('google-drive', join(profile, 'Google Drive'), 'Google Drive');
    await add('icloud', join(profile, 'iCloudDrive'), 'iCloud Drive');
  } else {
    await add('dropbox', join(o.home, 'Dropbox'), 'Dropbox');
    for (const n of ['GoogleDrive', 'Google Drive', 'google-drive', 'gdrive']) await add('google-drive', join(o.home, n), 'Google Drive');
    for (const a of await names(join(o.home, 'Insync'))) await add('google-drive', join(o.home, 'Insync', a, 'Google Drive'), `Google Drive (${a})`);
    // No official client: the usual `onedrive` client syncs to `~/OneDrive`; Insync keeps one per account.
    await add('onedrive', join(o.home, 'OneDrive'), 'OneDrive');
    for (const a of await names(join(o.home, 'Insync'))) await add('onedrive', join(o.home, 'Insync', a, 'OneDrive'), `OneDrive (${a})`);
  }
  return out;
}

/**
 * Whether a copy can be written there, only for the folder the person chose: a small file written,
 * read back and deleted, within
 * `timeoutMs` (a cloud folder that is not mounted can hang). Never leaves anything behind.
 */
export async function testFolder(dir: string, timeoutMs = 5000): Promise<{ ok: true } | { ok: false; reason: 'missing' | 'not-a-folder' | 'not-writable' | 'slow' }> {
  const run = async (): Promise<{ ok: true } | { ok: false; reason: 'missing' | 'not-a-folder' | 'not-writable' }> => {
    const st = await stat(dir).catch(() => null);
    if (!st) return { ok: false, reason: 'missing' };
    if (!st.isDirectory()) return { ok: false, reason: 'not-a-folder' };
    const probe = join(dir, `.battuta-test-${randomBytes(6).toString('hex')}`);
    const body = randomBytes(16).toString('hex');
    try {
      await writeFile(probe, body, { flag: 'wx', mode: 0o600 });
      if ((await readFile(probe, 'utf8')) !== body) return { ok: false, reason: 'not-writable' };
      return { ok: true };
    } catch { return { ok: false, reason: 'not-writable' }; } finally { await rm(probe, { force: true }).catch(() => {}); }
  };
  let timer: NodeJS.Timeout | undefined;
  const slow = new Promise<{ ok: false; reason: 'slow' }>((ok) => { timer = setTimeout(() => ok({ ok: false, reason: 'slow' }), timeoutMs); });
  try { return await Promise.race([run(), slow]); } finally { clearTimeout(timer); }
}

export interface CopyFile { name: string; size: number; at: number }

/** Whether a file is one of ours: its name and the first bytes of its header. */
async function isOurs(dir: string, name: string): Promise<boolean> {
  if (!COPY_NAME.test(name)) return false;
  const head = await readCopyHead(join(dir, name), MAGIC.length);
  return !!head && head.equals(MAGIC);
}

/** The copies in the folder, newest first: plain files with our name and our header, nothing else. */
export async function listCopies(dir: string): Promise<CopyFile[]> {
  const out: CopyFile[] = [];
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!COPY_NAME.test(name)) continue;
    const st = await lstat(join(dir, name)).catch(() => null);
    if (!st?.isFile() || !(await isOurs(dir, name))) continue;
    out.push({ name, size: st.size, at: st.mtimeMs });
  }
  return out.sort((a, b) => b.name.localeCompare(a.name));
}

/** One of our copies, deleted only once its name and header say it is ours. */
export async function deleteCopy(dir: string, name: string): Promise<boolean> {
  if (!(await isOurs(dir, name))) return false;
  await rm(join(dir, name), { force: true });
  return true;
}

/** The `.part` files a cut copy left: deleted at start and before each copy. */
export async function removeParts(dir: string): Promise<number> {
  let n = 0;
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!name.startsWith('.') || !name.endsWith('.part') || !COPY_NAME.test(name.slice(1, -'.part'.length))) continue;
    const st = await lstat(join(dir, name)).catch(() => null);
    if (!st?.isFile()) continue;
    await rm(join(dir, name), { force: true }).catch(() => {});
    n++;
  }
  return n;
}

/** A path's real spelling, for comparing a chosen folder against the forbidden places. */
export const realFolder = (p: string): Promise<string | null> => realpath(p).catch(() => null);

/**
 * One of our copies opened for «Descargar copia»: the name ours, opened once without following a
 * link or waiting on a FIFO, a plain file with our header. The stream reads that same file.
 */
export async function openCopyFile(dir: string, name: string): Promise<{ size: number; stream: ReadStream } | null> {
  if (!COPY_NAME.test(name)) return null;
  const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
  if (!NO_FOLLOW && !(await lstat(join(dir, name)).then((s) => s.isFile(), () => false))) return null;
  const fh = await open(join(dir, name), constants.O_RDONLY | NO_FOLLOW | (constants.O_NONBLOCK ?? 0)).catch(() => null);
  if (!fh) return null;
  try {
    const st = await fh.stat();
    const head = Buffer.alloc(MAGIC.length);
    if (!st.isFile() || (await fh.read(head, 0, head.length, 0)).bytesRead !== head.length || !head.equals(MAGIC)) { await fh.close(); return null; }
    return { size: st.size, stream: createReadStream('', { fd: fh, start: 0, end: Math.max(0, st.size - 1), autoClose: true }) };
  } catch { await fh.close().catch(() => {}); return null; }
}
