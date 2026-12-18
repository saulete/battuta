import { open, rename } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';

/** What the tests swap: the rename (a file held open on Windows), the platform and the wait. */
export interface RenameOps {
  rename?: (from: string, to: string) => Promise<void>;
  platform?: NodeJS.Platform;
  wait?: (ms: number) => Promise<void>;
}

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code ?? '';

/**
 * On Windows a rename over a file someone has open (antivirus, indexer, the editor) fails for a
 * moment: it is tried again a few times, a little longer each time. Elsewhere it fails at once.
 */
export async function renameWithRetry(from: string, to: string, ops: RenameOps = {}): Promise<void> {
  const doRename = ops.rename ?? rename;
  const platform = ops.platform ?? process.platform;
  const wait = ops.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      await doRename(from, to);
      return;
    } catch (e) {
      if (platform !== 'win32' || attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(codeOf(e))) throw e;
      await wait(20 * 2 ** attempt);
    }
  }
}

/** A disk that cannot flush on demand (some network and FUSE mounts): saving goes on without it. */
const UNSUPPORTED = new Set(['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);

/** Flushes a file to the disk; a disk that does not support it is not an error, a failing one is. */
export async function syncFile(fh: Pick<FileHandle, 'sync'>): Promise<void> {
  try {
    await fh.sync();
  } catch (e) {
    if (!UNSUPPORTED.has(codeOf(e))) throw e;
  }
}

/**
 * Flushes a folder, so a rename just made in it survives a power cut. Never on Windows (a folder
 * cannot be opened there); where it cannot be done, nothing fails: the file itself is already safe.
 */
export async function syncDir(dir: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform === 'win32') return;
  const dh = await open(dir, 'r').catch(() => null);
  if (!dh) return;
  try { await dh.sync(); } catch { /* not supported by this disk */ } finally { await dh.close().catch(() => {}); }
}
