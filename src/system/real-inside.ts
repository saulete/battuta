import { realpath } from 'node:fs/promises';
import { sep } from 'node:path';

/**
 * Whether a path, as it really is (every link on the way followed), is strictly inside a folder as it
 * really is. False when either is not there: a link inside the folder that leads out of it never
 * counts as inside.
 */
export async function reallyInside(folder: string, path: string): Promise<boolean> {
  if (!folder.trim() || !path.trim()) return false;
  const [f, p] = await Promise.all([realpath(folder).catch(() => null), realpath(path).catch(() => null)]);
  return !!f && !!p && p !== f && p.startsWith(f.endsWith(sep) ? f : f + sep);
}
