import { chown, stat } from 'node:fs/promises';

/**
 * A file written as root in the server's folder (a platform console) is left to the owner of that
 * folder, so the process that drops to the unprivileged user can read it. On a computer where the
 * command runs as the person it changes nothing; Windows has no uid.
 */
export async function ownByFolder(file: string, folder: string): Promise<boolean> {
  if (process.getuid?.() !== 0) return true;
  try {
    const s = await stat(folder);
    if (s.uid === 0) return true;
    await chown(file, s.uid, s.gid);
    return true;
  } catch {
    return false;
  }
}
