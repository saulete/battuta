import type { SessionSummary } from '../../../../src/shared/api.ts';
import { api } from '../../api.ts';
import type { Confirm } from '../../confirm.ts';
import { inWorktree } from '../../format.ts';
import { inactiveUndo } from '../../inactive-archive.ts';
import { isOn, officeKey } from '../../modules.ts';
import { runLife, type LifeAction, type LifeWhy } from '../../session-life.ts';
import { isBusy, sessionById } from '../../sessions.ts';
import { t } from '../../store.ts';
import { showToast } from '../../toast.ts';
import { admits, countOf } from './rules.ts';

/** Why one of a batch was not done: the single action's reasons, or it no longer admits it. */
type BatchWhy = LifeWhy | 'changed';
export interface BatchResult {
  done: string[];
  /** Those done that Deshacer can bring back (one that went as it was closed cannot). */
  undoable: string[];
  failed: { id: string; why: BatchWhy }[];
}

const oneOrMany = (one: Parameters<typeof t.value>[0], many: Parameters<typeof t.value>[0], n: number): string =>
  n === 1 ? t.value(one) : t.value(many, { n: countOf(n) });

/** The one question of a batch: how many, how many work, what happens, those left out. Null: nothing to ask. */
export function batchQuestion(action: LifeAction, chosen: readonly SessionSummary[]): Pick<Confirm, 'title' | 'body' | 'action'> | null {
  if (action === 'reopen') return null;
  const tr = t.value;
  const list = chosen.filter((s) => admits(s, action));
  const working = list.filter(isBusy).length;
  const open = list.filter((s) => s.status === 'open').length;
  const queued = action === 'delete' ? list.reduce((n, s) => n + s.queue.length, 0) : 0;
  const left = chosen.length - list.length;
  const copies = list.some((s) => s.status === 'open' && inWorktree(s));
  const body = [
    working ? oneOrMany('sessions.list.askWorkingOne', 'sessions.list.askWorkingN', working) : '',
    action === 'delete' && open ? oneOrMany('sessions.list.askOpenOne', 'sessions.list.askOpenN', open) : '',
    tr(action === 'close' ? 'sessions.list.askCloseBody' : action === 'archive' ? 'sessions.list.askArchiveBody' : officeKey('sessions.list.askDeleteBody', 'sessions.list.askDeleteBodyOffice')),
    copies ? tr(isOn('worktrees') ? 'sessions.list.askCopies' : 'sessions.list.askCopiesOffice') : '',
    queued ? oneOrMany('sessions.list.askQueueOne', 'sessions.list.askQueueN', queued) : '',
    left ? oneOrMany('sessions.list.leftOne', 'sessions.list.leftN', left) : '',
  ].filter(Boolean).join(' ');
  return {
    title: list.length === 1 ? tr(`sessions.list.askOne.${action}`) : tr(`sessions.list.askN.${action}`, { n: countOf(list.length) }),
    body,
    action: tr(`sessions.list.doN.${action}`, { n: countOf(list.length) }),
  };
}

/**
 * One action over many, one after another and each looked at again as its turn comes: one that changed
 * or went meanwhile is left as it is and said. `onStep`: which one it is on.
 */
export async function runBatch(action: LifeAction, ids: readonly string[], onStep: (n: number, of: number) => void = () => {}): Promise<BatchResult> {
  const r: BatchResult = { done: [], undoable: [], failed: [] };
  for (const [i, id] of ids.entries()) {
    onStep(i + 1, ids.length);
    const s = sessionById(id);
    if (!s || !admits(s, action)) { r.failed.push({ id, why: s ? 'changed' : 'gone' }); continue; }
    const one = await runLife(action, id);
    if (!one.done) { r.failed.push({ id, why: one.why }); continue; }
    r.done.push(id);
    if (!one.removed) r.undoable.push(id);
  }
  return r;
}

/** «12 sesiones cerradas · 3 no: ya no estaba (2), hubo un error (1)». */
export function batchSaid(action: LifeAction, r: BatchResult): string {
  const tr = t.value;
  const n = r.done.length;
  const done = n === 0 ? tr(`sessions.list.doneNone.${action}`) : n === 1 ? tr(`sessions.list.doneOne.${action}`) : tr(`sessions.list.doneN.${action}`, { n: countOf(n) });
  if (!r.failed.length) return done;
  const by = new Map<BatchWhy, number>();
  for (const f of r.failed) by.set(f.why, (by.get(f.why) ?? 0) + 1);
  const why = [...by].map(([w, of]) => (by.size === 1 ? tr(`sessions.list.why.${w}`) : tr('sessions.list.whyN', { why: tr(`sessions.list.why.${w}`), n: countOf(of) }))).join(', ');
  return `${done} · ${tr('sessions.list.notDone', { n: countOf(r.failed.length), why })}`;
}

/** Deshacer of a batch: each one as Deshacer of a single one; those that could not come back are said. */
async function undoBatch(action: LifeAction, ids: readonly string[]): Promise<void> {
  let back = 0;
  if (action === 'archive') back = await inactiveUndo(ids).then((r) => r.unarchived.length, () => 0);
  else for (const id of ids) back += await api.reopen(id).then(() => 1, () => 0);
  const stayed = ids.length - back;
  if (stayed) showToast(oneOrMany('sessions.list.undoPartialOne', 'sessions.list.undoPartial', stayed));
}

/** The batch and its notice, with Deshacer when it closed or archived something. */
export async function doBatch(action: LifeAction, ids: readonly string[], onStep: (n: number, of: number) => void): Promise<void> {
  const r = await runBatch(action, ids, onStep);
  const undo = (action === 'close' || action === 'archive') && r.undoable.length > 0;
  showToast(batchSaid(action, r), undo ? () => undoBatch(action, r.undoable) : undefined);
}
