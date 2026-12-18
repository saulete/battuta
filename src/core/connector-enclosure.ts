import { dirname, isAbsolute, join, sep } from 'node:path';
import { realFolder } from '../system/enclose.ts';

/**
 * The rules of «Encerrada» a connector obeys: the folder it may write in, the folder that would
 * put Battuta's own data within its reach, and what its program must read to start. They are pure
 * decisions over the folders the caller hands in, so nothing here touches the connector's state.
 */

/** What the rules need of a connector's definition and of where it runs. */
export interface EncloseTarget {
  /** The catalogue's own folder, when it has one. */
  path?: string;
  /** The project's folder, when the connector is the project's. */
  cwd?: string;
}

/** The folder «Encerrada» allows writes in: the catalogue's folder, or the project's. */
export async function enclosedFolder(target: EncloseTarget, ownCwd: string | undefined): Promise<string | undefined> {
  if (target.path && isAbsolute(target.path)) return realFolder(target.path);
  const cwd = target.cwd ?? ownCwd;
  return cwd ? realFolder(cwd) : undefined;
}

/** A folder that contains Battuta's data (or is inside it) is never enclosed: it could open its own door. */
export async function enclosedProblem(target: EncloseTarget, ownCwd: string | undefined, battutaHome: string | undefined): Promise<string | null> {
  const folder = await enclosedFolder(target, ownCwd);
  const home = battutaHome ? await realFolder(battutaHome) : undefined;
  if (!folder || !home) return null;
  if (folder === home || folder.startsWith(home.endsWith(sep) ? home : home + sep) || home.startsWith(folder.endsWith(sep) ? folder : folder + sep)) {
    return 'connector: that folder contains Battuta\'s data; choose another one for «Encerrada»';
  }
  return null;
}

/** What the enclosed program must read to start: its Node, its package tree and its command. */export async function enclosedRead(command: readonly string[], battutaHome: string | undefined): Promise<string[]> {
  const out: string[] = [];
  if (isAbsolute(process.execPath)) { const p = await realFolder(dirname(process.execPath)); if (p) out.push(p); }
  if (command[0] && isAbsolute(command[0])) { const p = await realFolder(dirname(command[0])); if (p) out.push(p); }
  if (battutaHome) { const p = await realFolder(join(battutaHome, 'connectors', 'packages')); if (p) out.push(p); }
  return [...new Set(out)];
}

/** A failure inside «Encerrada» says so and its way out: the person can turn it off for that connector. */
export function enclosedError(enclosed: boolean, e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  return enclosed ? `connector: «Encerrada»: ${message} (you can turn «Encerrada» off for it)` : message;
}
