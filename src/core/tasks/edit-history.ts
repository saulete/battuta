import {
  TASK_EDIT_KEPT_MAX, TASK_KEPT_FIELDS,
  type TaskEditChange, type TaskEditChangeView, type TaskKeptField,
} from '../../shared/tasks.ts';

/**
 * What an `edited` event keeps of the long fields (title, brief, criteria): each one's value before
 * and after the edit, so the panel shows what changed and can put the old text back. It lives in the
 * event's own row (`change`, one JSON text), so the history's cap and «Quitar» take it with the
 * event; an event from before has none and reads as it always did.
 */

const value = (raw: unknown): string | null => (typeof raw === 'string' && raw ? raw : null);

/**
 * The `change` of an edit: `was` is the row as it was read under the task's lock, `data` what the
 * edit writes. Only the long fields it really changes, in their order, while they fit in
 * TASK_EDIT_KEPT_MAX; one that does not fit is named in `cut`. Null when no long field changes.
 */
export function editChangeOf(was: Record<string, unknown>, data: Record<string, unknown>): string | null {
  const changes: TaskEditChange[] = [];
  const cut: TaskKeptField[] = [];
  let room = TASK_EDIT_KEPT_MAX;
  for (const field of TASK_KEPT_FIELDS) {
    if (data[field] === undefined) continue;
    const before = value(was[field]);
    const after = value(data[field]);
    if (before === after) continue;
    const size = (before?.length ?? 0) + (after?.length ?? 0);
    if (size > room) { cut.push(field); continue; }
    room -= size;
    changes.push({ field, before, after });
  }
  return changes.length || cut.length ? JSON.stringify({ changes, cut }) : null;
}

const isKept = (f: unknown): f is TaskKeptField => typeof f === 'string' && (TASK_KEPT_FIELDS as readonly string[]).includes(f);
const isText = (v: unknown) => v === null || typeof v === 'string';

/** An event's `change` as it was written; a row from before, or one that cannot be read, is null. */
export function editChangeView(raw: unknown): TaskEditChangeView | null {
  if (typeof raw !== 'string' || !raw) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const p = parsed as { changes?: unknown; cut?: unknown };
  const changes = Array.isArray(p.changes) ? p.changes.flatMap((c) => {
    const x = c as Partial<TaskEditChange> | null;
    return x && isKept(x.field) && isText(x.before) && isText(x.after)
      ? [{ field: x.field, before: x.before ?? null, after: x.after ?? null }] : [];
  }) : [];
  const cut = Array.isArray(p.cut) ? p.cut.filter(isKept) : [];
  return changes.length || cut.length ? { changes, cut } : null;
}

/** What the history line says of an event's `change`: the fields kept and cut, only when there are any. */
export function editChangeMarks(raw: unknown): { kept?: TaskKeptField[]; cut?: TaskKeptField[] } {
  const view = editChangeView(raw);
  if (!view) return {};
  return {
    ...(view.changes.length ? { kept: view.changes.map((c) => c.field) } : {}),
    ...(view.cut.length ? { cut: view.cut } : {}),
  };
}
