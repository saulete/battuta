import { dirname, join, relative, sep } from 'node:path';
import { Files } from '../system/files.ts';
import type { Trash } from '../core/trash.ts';

/**
 * One file to Battuta's trash with Files' own checks, as «Borrar» in Ficheros: the one way
 * Entregables' copies, the chat's linked copies, a flow's older files and a deleted panel's file go
 * there. `root`: the folder Files works in (the file's own by default), which holds `abs`;
 * `forbidden`: what stays forbidden inside it.
 * The trash entry's id, or null when nothing was moved.
 */
export function fileTrasher(o: { battutaHome: string; trash: Pick<Trash, 'keepFile'> }) {
  return async (abs: string, forbidden: string[], root = dirname(abs)): Promise<string | null> => {
    const f = new Files(root, join(o.battutaHome, 'trash', 'files'), forbidden);
    const plan = await f.trashPlan(relative(root, abs).split(sep).join('/'), 'remove');
    const { id } = await o.trash.keepFile(abs, [{ from: join(root, plan.path), to: plan.trashPath }], () => f.remove(plan.path, plan.trashPath), Date.now(), root);
    return id;
  };
}
