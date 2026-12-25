import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { InactivePlanView, InactiveWorktreeView } from '../../../src/shared/session-archive.ts';
import { INACTIVE_DAYS_CHOICES, INACTIVE_DAYS_DEFAULT, inactiveSessions } from '../../../src/shared/session-archive.ts';
import { Button, Dialog, Field, ListRow, Select } from '../design/primitives.tsx';
import { inactiveArchive, inactivePlan, inactiveUndo } from '../inactive-archive.ts';
import { loadSessions, projectName, sessions } from '../sessions.ts';
import { now, t } from '../store.ts';
import { isOn, officeKey } from '../modules.ts';
import { showToast } from '../toast.ts';

/** The archive's explanation without the worktree sentence when that module is off. */
export const inactiveExplainKey = (daughters: boolean): 'inactive.daughtersExplainOffice' | 'inactive.sessionsExplainOffice' | 'inactive.daughtersExplain' | 'inactive.sessionsExplain' =>
  daughters ? (isOn('worktrees') ? 'inactive.daughtersExplain' : 'inactive.daughtersExplainOffice') : (isOn('worktrees') ? 'inactive.sessionsExplain' : 'inactive.sessionsExplainOffice');

/** At most this many rows and worktrees in the dialog: past it, the count says how many more. */
const SHOWN = 50;

export interface InactiveArchiveButtonProps {
  /** Only daughters of these coordinators; absent: every session of the person. */
  parents?: readonly string[];
  /** Only this project's sessions (its own list); absent: all of the person's. */
  projectPath?: string;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'link';
  size?: 'sm' | 'md';
  class?: string;
  /** The days the button counts with, before the dialog changes it. */
  days?: number;
  /** A tip for the button, when the place needs one. */
  tip?: string;
}

const parentsOf = (key: string): string[] => (key ? key.split(',') : []);

/** Why a worktree is kept, or that it has nothing to keep. */
function worktreeState(w: InactiveWorktreeView): string {
  const tr = t.value;
  if (w.foreign) return tr('inactive.worktreeForeign');
  if (w.unknown) return tr('inactive.worktreeUnknown');
  if (!w.kept) return tr('inactive.worktreeClean');
  const kept = w.kept === 'unmerged' ? officeKey('inactive.kept.unmerged', 'inactive.kept.unmergedOffice')
    : w.kept === 'changes-and-unmerged' ? officeKey('inactive.kept.changes-and-unmerged', 'inactive.kept.changes-and-unmergedOffice')
    : officeKey('inactive.kept.changes', 'inactive.kept.changesOffice');
  return tr(kept, { changed: w.changed, ahead: w.ahead });
}

/**
 * «Archivar hijas inactivas (N)» / «Archivar inactivas (N)» (issue 282): the wait can be chosen in
 * the dialog, the list of sessions and worktrees is shown before anything closes, and Deshacer is the
 * one of a single archive. Nothing here archives by itself.
 */
export function InactiveArchiveButton({ parents, projectPath, variant = 'ghost', size = 'sm', class: cls, days: startDays = INACTIVE_DAYS_DEFAULT, tip }: InactiveArchiveButtonProps): VNode | null {
  const tr = t.value;
  const key = parents?.join(',') ?? '';
  const daughters = key !== '';
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState(startDays);
  const [plan, setPlan] = useState<InactivePlanView | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const count = inactiveSessions(sessions.value, startDays, now.value, parents)
    .filter((s) => !projectPath || s.projectPath === projectPath).length;

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setFailed(false);
    setPlan(null);
    const list = parentsOf(key);
    inactivePlan({ days, ...(list.length ? { parents: list } : {}), ...(projectPath ? { projectPath } : {}) })
      .then((p) => { if (alive) setPlan(p); }, () => { if (alive) setFailed(true); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [open, days, key, projectPath]);

  // Nothing to archive and the dialog closed: no button that would open an empty list.
  if (!open && count === 0) return null;

  const confirm = async (): Promise<void> => {
    const ids = plan?.sessions.map((s) => s.id) ?? [];
    if (!ids.length) return;
    setBusy(true);
    try {
      const list = parentsOf(key);
      const r = await inactiveArchive({ days, ...(list.length ? { parents: list } : {}), ...(projectPath ? { projectPath } : {}), ids });
      setOpen(false);
      await loadSessions().catch(() => {});
      const n = r.archived.length;
      const text = n === 0
        ? tr('inactive.noneNow')
        : tr(n === 1 ? 'inactive.archivedOne' : 'inactive.archivedMany', { n }) + (r.skipped ? ` · ${tr('inactive.skipped', { n: r.skipped })}` : '');
      showToast(text, n ? async () => {
        await inactiveUndo(r.archived).catch(() => {});
        await loadSessions().catch(() => {});
      } : undefined);
    } catch {
      // The request can fail because Battuta restarted midway: the journal resumes the batch at
      // the next start, so the notice says so instead of «they could not be archived».
      showToast(tr('inactive.resumesOnRestart'), undefined, { alert: true });
    } finally {
      setBusy(false);
    }
  };

  const total = plan?.sessions.length ?? 0;
  const moreSessions = Math.max(0, total - SHOWN);
  const moreWorktrees = Math.max(0, (plan?.worktrees.length ?? 0) - SHOWN);
  const title = tr(daughters ? 'inactive.daughtersTitle' : 'inactive.sessionsTitle');
  return (
    <>
      <Button
        variant={variant}
        size={size}
        class={cls}
        {...(tip ? { tip } : {})}
        onClick={() => { setDays(startDays); setOpen(true); }}
      >
        {tr(daughters ? 'inactive.daughtersButton' : 'inactive.sessionsButton', { n: count })}
      </Button>
      {open ? (
        <Dialog
          title={title}
          size="wide"
          onClose={() => { if (!busy) setOpen(false); }}
          actions={(
            <>
              <Button type="button" onClick={() => setOpen(false)} disabled={busy}>{tr('common.cancel')}</Button>
              <Button type="button" variant="danger" disabled={busy || loading || total === 0} ariaBusy={busy} onClick={() => void confirm()}>
                {tr('inactive.confirm', { n: total })}
              </Button>
            </>
          )}
        >
          <Field label={tr('inactive.days')}>
            <Select value={String(days)} onChange={(e) => setDays(Number((e.target as HTMLSelectElement).value))}>
              {INACTIVE_DAYS_CHOICES.map((d) => <option key={d} value={d}>{tr('inactive.dayOption', { n: d })}</option>)}
            </Select>
          </Field>
          <p class="ds-meta">{tr(inactiveExplainKey(daughters), { days })}</p>
          {loading ? <p class="ds-meta" role="status">{tr('inactive.loading')}</p> : null}
          {failed ? <p class="ds-field-help ds-field-help--error" role="alert">{tr('inactive.failed')}</p> : null}
          {plan && !loading ? (
            plan.sessions.length === 0 ? <p class="ds-meta">{tr('inactive.none')}</p> : (
              <>
                <p class="ds-meta">{tr(plan.sessions.length === 1 ? 'inactive.countOne' : 'inactive.countMany', { n: plan.sessions.length })}</p>
                <div role="list" aria-label={tr('inactive.sessionList')}>
                  {plan.sessions.slice(0, SHOWN).map((s) => (
                    <div role="listitem" key={s.id}>
                      <ListRow
                        title={s.name}
                        subtitle={s.worktree ? tr('inactive.inWorktree', { name: s.worktree }) : projectName(s.projectPath)}
                      />
                    </div>
                  ))}
                </div>
                {moreSessions ? <p class="ds-meta">{tr('inactive.moreSessions', { n: moreSessions })}</p> : null}
                {plan.worktrees.length ? (
                  <>
                    <p class="ds-meta">{tr(plan.worktrees.length === 1 ? officeKey('inactive.worktreeOne', 'inactive.worktreeOneOffice') : officeKey('inactive.worktreesMany', 'inactive.worktreesManyOffice'), { n: plan.worktrees.length })}</p>
                    <div role="list" aria-label={tr(officeKey('inactive.worktreeList', 'inactive.worktreeListOffice'))}>
                      {plan.worktrees.slice(0, SHOWN).map((w) => (
                        <p role="listitem" key={w.path} class="ds-meta">
                          <strong>{w.name}</strong> · {tr(w.sessions === 1 ? 'inactive.worktreeSessionOne' : 'inactive.worktreeSessionsMany', { n: w.sessions })} · {worktreeState(w)}
                        </p>
                      ))}
                    </div>
                    {moreWorktrees ? <p class="ds-meta">{tr(officeKey('inactive.moreWorktrees', 'inactive.moreWorktreesOffice'), { n: moreWorktrees })}</p> : null}
                  </>
                ) : null}
              </>
            )
          ) : null}
        </Dialog>
      ) : null}
    </>
  );
}
