import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { ToolCallView } from '../../shared/events.ts';
import { danglingLink, realSpelling } from '../../system/fsinfo.ts';
import { EDIT_PATHS_MAX, editPaths } from '../accept-edits.ts';

const escapes = (rel: string) => rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);

/** A link on the way that leads nowhere: writing through it would create the file at its target, anywhere. */
function danglingOnTheWay(abs: string, root: string): boolean {
  for (let p = abs; ; p = dirname(p)) {
    if (danglingLink(p)) return true;
    if (p === root || dirname(p) === p) return false;
  }
}

/**
 * Whether a call only reads or writes inside the flow a session is writing (`.battuta-project/flujos/`,
 * spec 6), by the paths of its neutral view: with `name`, the flow's own folder; without it, any flow
 * of that folder (a session writing a new one does not know its name yet). Every path the call names
 * must be there, by its real spelling, so a link out or a `..` never passes. Commands and any other
 * tool keep asking: what a shell writes is not in this view.
 */
export function insideFlowDraft(view: ToolCallView, cwd: string, name?: string): boolean {
  if (view.kind !== 'read' && view.kind !== 'search' && view.kind !== 'edit') return false;
  const paths = editPaths(view);
  if (!paths.length || paths.length > EDIT_PATHS_MAX) return false;
  const project = realSpelling(cwd);
  const root = realSpelling(resolve(cwd, '.battuta-project', 'flujos'));
  // The drafts folder itself must be in the project: a linked `.battuta-project` is not.
  if (escapes(relative(project, root))) return false;
  return paths.every((p) => {
    if (!p || p.includes('\0') || p.length > 4096) return false;
    const abs = resolve(cwd, p);
    if (danglingOnTheWay(abs, root)) return false;
    const rel = relative(root, realSpelling(abs));
    if (escapes(rel)) return false;
    return !name || rel.split(sep)[0] === name;
  });
}
