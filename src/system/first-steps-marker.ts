import { mkdir, open, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

/** What the pending mark keeps: the folder the tasks belong to, written before any of them exists. */
const PendingSchema = z.object({ version: z.literal(1), space: z.string().min(1).max(4_096) });
export type Pending = z.infer<typeof PendingSchema>;

const folder = (home: string) => join(home, 'first-steps');
const pendingFile = (home: string) => join(folder(home), 'pending.json');
const claimedFile = (home: string) => join(folder(home), 'claimed.json');

const exists = async (file: string): Promise<boolean> => readFile(file).then(() => true, (e: NodeJS.ErrnoException) => {
  if (e.code === 'ENOENT') return false;
  throw e;
});

/**
 * The mark that says «this install's Mi Espacio is new and still owes its Primeros pasos». It is
 * made only once, always before the tasks: a restart, a second tab or a second process finds it and
 * adds nothing.
 */
export async function markPending(home: string, space: string): Promise<'made' | 'already'> {
  await mkdir(folder(home), { recursive: true });
  if (await exists(claimedFile(home)) || await exists(pendingFile(home))) return 'already';
  let fh;
  try {
    fh = await open(pendingFile(home), 'wx', 0o600);
  } catch (e) {
    // Another tab or process made the mark between the look and the open.
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return 'already';
    throw e;
  }
  try {
    await fh.writeFile(`${JSON.stringify({ version: 1, space } satisfies Pending, null, 2)}\n`);
    await fh.sync();
  } finally {
    await fh.close();
  }
  return 'made';
}

/**
 * The pending mark, `broken` when the file is there but cannot be read as one, and null when there
 * is none. A broken mark creates nothing: a doubtful file never makes the tasks twice.
 */
export async function readPending(home: string): Promise<Pending | 'broken' | null> {
  let text: string;
  try {
    text = await readFile(pendingFile(home), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  try {
    const parsed = PendingSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : 'broken';
  } catch {
    return 'broken';
  }
}

/**
 * Takes the pending mark as the one that creates the tasks: a rename is atomic, so only one tab or
 * process gets it and a restart afterwards finds nothing pending. Null when another one took it.
 */
export async function claimPending(home: string): Promise<Pending | null> {
  const pending = await readPending(home);
  if (!pending || pending === 'broken') return null;
  try {
    await rename(pendingFile(home), claimedFile(home));
  } catch (e) {
    // Another tab or process renamed it first, or a stop took the folder: nothing to create.
    if (['ENOENT', 'EACCES', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? '')) return null;
    throw e;
  }
  return pending;
}
