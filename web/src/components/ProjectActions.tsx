import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { DeletePlanView, ProjectView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { sameName } from '../../../src/shared/confirm-name.ts';
import { api, ApiError } from '../api.ts';
import { appState, t, go, route, routeId } from '../store.ts';
import { isOn, tabOn } from '../modules.ts';
import { loadProjects, loadSessions } from '../sessions.ts';
import { showToast } from '../toast.ts';
import { Dialog, Button, Field, IconButton, Input } from '../design/primitives.tsx';
import { Menu, MenuItems, type MenuEntry } from './Menu.tsx';
import { forgetKeptTabsFor } from '../panels/FilesPanel.tsx';

/**
 * «Quitar de Battuta» and «Borrar el proyecto…» (spec 6): the «⋯» of a card, a row and
 * a project's page, and the dialog that asks for the name before deleting.
 */

/** The project whose «Borrar el proyecto…» dialog is open (one at a time). */
export const deletingProject = signal<ProjectView | null>(null);

/** Out of the lists, nothing on disk touched; Deshacer brings it back (spec 8). */
export async function removeProject(p: ProjectView): Promise<void> {
  await api.updateProject(p.id, { hidden: true });
  await loadProjects();
  showToast(t.value('projects.removedToast', { name: p.name }), async () => { await bringBackInLists(p); });
}

/** Back in Battuta: true when the server did it. A failure says so; reloading the lists is the
 * caller's, so a reload that fails is never taken for a bring-back that failed. */
export async function bringBack(p: ProjectView): Promise<boolean> {
  try {
    await api.updateProject(p.id, { hidden: false });
    return true;
  } catch {
    showToast(t.value('projects.bringBackFailed', { name: p.name }));
    return false;
  }
}

/** Back in Battuta and the lists reloaded: the menu and Deshacer's way. */
async function bringBackInLists(p: ProjectView): Promise<boolean> {
  if (!(await bringBack(p))) return false;
  await loadProjects().catch(() => {});
  return true;
}

/**
 * The project's own entries of a «⋯»: while its folder is there, its instructions; remove it
 * (or bring it back) and, while its folder is there, delete it. One line each (the rule of menus):
 * what removing does is its tooltip; what deleting does, its confirmation.
 */
export function projectEntries(p: ProjectView): MenuEntry[] {
  const tr = t.value;
  return [
    ...(p.exists && tabOn('instructions') ? [{ label: tr('tabs.instructions'), run: () => go('project', p.id, 'instructions') }] : []),
    { ...(p.hidden ? { label: tr('projects.bringBack'), run: () => void bringBackInLists(p) } : { label: tr('projects.remove'), tip: tr('projects.removeTip'), run: () => void removeProject(p) }), sep: true },
    ...(p.exists ? [{ label: tr('projects.deleteProject'), danger: true, run: () => { deletingProject.value = p; } }] : []),
  ];
}

/** The «⋯» of a card or a row; a click or a key inside it never opens the card around it. */
export function ProjectMore({ p, cls }: { p: ProjectView; cls?: string }) {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  return (
    <span class={`menu-anchor ${cls ?? ''}`} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <IconButton icon="more" class="more-act" label={tr('projects.moreOf', { name: p.name })} ariaHaspopup="menu" expanded={open} onClick={() => setOpen(!open)} />
      <Menu open={open} onClose={() => setOpen(false)} class="project-menu" label={tr('projects.moreOf', { name: p.name })}>
        <MenuItems items={projectEntries(p)} close={() => setOpen(false)} />
      </Menu>
    </span>
  );
}

const WHY: Record<string, Key> = {
  missing: 'projects.delWhy.missing', link: 'projects.delWhy.link', forbidden: 'projects.delWhy.forbidden', home: 'projects.delWhy.home',
  ancestor: 'projects.delWhy.ancestor', 'top-level': 'projects.delWhy.top-level', 'projects-folder': 'projects.delWhy.projects-folder',
  'contains-projects': 'projects.delWhy.contains-projects', 'outside-running': 'projects.delWhy.outside-running', busy: 'projects.delWhy.busy',
  changed: 'projects.delWhy.changed', 'sessions-open': 'projects.delWhy.sessions-open', 'trash-failed': 'projects.delWhy.trash-failed',
  'trash-unsaved': 'projects.delWhy.trash-unsaved', 'bad-confirm': 'projects.delWhy.bad-confirm', 'close-failed': 'projects.delWhy.close-failed',
  'plan-changed': 'projects.delWhy.plan-changed',
};
const UNCHECKED: Record<DeletePlanView['unchecked'][number], Key> = {
  git: 'projects.delUncheckedGit', dirty: 'projects.delUncheckedDirty', unpushed: 'projects.delUncheckedUnpushed', stashes: 'projects.delUncheckedStashes',
};

/** Why it was not deleted, in words: a refusal of the plan, or what the delete answered. */
function whyText(code: string, plan: DeletePlanView | null, detail = ''): string {
  const tr = t.value;
  return tr(WHY[code] ?? 'projects.delWhy.other', {
    list: (plan?.inside ?? []).join(', '), names: (plan?.outside ?? []).map((s) => s.name).join(', '), detail,
  });
}

/**
 * What would be lost, one line each (spec 6). What git could not answer is said as such, never
 * as «nothing uncommitted or unpushed».
 */
function Losses({ plan }: { plan: DeletePlanView }) {
  const tr = t.value;
  // Without Control de versiones the git words are not shown; a loss of unsaved work still is,
  // in plain words, because it is data the person would not get back.
  const technical = isOn('vcs');
  const lines: string[] = [];
  if (!technical) {
    // First of what is lost, and even with no session or routine: what git knows is not saved elsewhere.
    if (plan.dirty.length || plan.unpushed.length || plan.detached.length || plan.stashes) lines.push(tr('projects.delPlain'));
    else if (plan.unchecked.length || plan.branchesCut) lines.push(tr('projects.delPlainUnchecked'));
  } else {
    for (const d of plan.dirty) lines.push(tr(d.files === 1 ? 'projects.delDirtyOne' : 'projects.delDirty', { n: d.files, path: d.path }));
    for (const u of plan.unpushed) lines.push(tr(u.commits === 1 ? 'projects.delUnpushedOne' : 'projects.delUnpushed', { n: u.commits, branch: u.branch }));
    for (const d of plan.detached) lines.push(tr('projects.delDetached', { n: d.commits, path: d.path }));
    if (plan.stashes) lines.push(tr(plan.stashes === 1 ? 'projects.delStashesOne' : 'projects.delStashes', { n: plan.stashes }));
    for (const w of plan.worktrees) lines.push(tr(w.inside ? 'projects.delWorktreeIn' : 'projects.delWorktreeOut', { path: w.path, branch: w.branch ?? '—' }));
  }
  if (plan.sessions.length) lines.push(tr('projects.delOpen', { names: plan.sessions.map((s) => (s.working ? tr('projects.delWorking', { name: s.name }) : s.name)).join(', ') }));
  if (plan.total) lines.push(tr(plan.total === 1 ? 'projects.delSessionsOne' : 'projects.delSessions', { n: plan.total }));
  if (plan.routines.length) lines.push(tr(plan.routines.length === 1 ? 'projects.delRoutinesOne' : 'projects.delRoutines', { n: plan.routines.length, names: plan.routines.map((r) => r.name).join(', ') }));
  const notes: string[] = [];
  if (technical) {
    notes.push(...plan.unchecked.map((u) => tr(UNCHECKED[u])));
    if (plan.branchesCut) notes.push(tr('projects.delBranchesCut'));
    const lost = plan.dirty.length || plan.unpushed.length || plan.detached.length || plan.stashes;
    if (!plan.git && !plan.unchecked.includes('git')) notes.push(tr('projects.delNoGit'));
    else if (plan.git && !lost && !plan.unchecked.length && !plan.branchesCut) notes.push(tr('projects.delGitClean'));
  }
  return (
    <div class="delete-losses">
      <p>{tr(plan.to === 'system-trash' ? 'projects.delToSystem' : 'projects.delToBattuta', { path: plan.path })}</p>
      {lines.length > 0 && <p class="delete-loses-title">{tr('projects.delLoses')}</p>}
      {lines.length > 0 && <ul class="delete-loss-list">{lines.map((l) => <li key={l}>{l}</li>)}</ul>}
      {notes.map((n) => <p key={n} class="meta delete-git-note">{n}</p>)}
    </div>
  );
}

/**
 * «Borrar el proyecto…»: what would be lost first, then the name typed to confirm; the button stays
 * off until it matches (the server checks it again, and that the list is still the one shown). Esc
 * or Cancelar closes it and does nothing; never while the delete is under way.
 */
export function DeleteProjectDialog() {
  const p = deletingProject.value;
  const tr = t.value;
  const [plan, setPlan] = useState<DeletePlanView | null>(null);
  const [typed, setTyped] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  // Read by Esc and the click outside, which were set up before the delete started.
  const busy = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const close = () => { if (!busy.current) deletingProject.value = null; };
  const load = (pid: string, live: () => boolean) => api.deleteProjectPlan(pid).then((v) => { if (live()) setPlan(v); }, (e: unknown) => {
    if (live()) setErr(whyText(e instanceof ApiError ? String((e.body as { error?: string } | null)?.error ?? '') : '', null));
  });
  useEffect(() => {
    setPlan(null); setTyped(''); setErr(null); setNote(null); setWorking(false); busy.current = false;
    if (!p) return;
    let live = true;
    void load(p.id, () => live);
    return () => { live = false; };
  }, [p]);
  // The field has the focus once there is something to confirm; until then, Cancelar.
  useEffect(() => { if (plan && !plan.refused) field.current?.focus(); }, [plan, p]);
  if (!p) return null;
  const matches = !!plan && !plan.refused && sameName(typed, plan.name);
  const go_ = async () => {
    if (!matches || busy.current || !plan) return;
    busy.current = true;
    setWorking(true);
    setErr(null);
    setNote(null);
    try {
      const done = await api.deleteProject(p.id, typed, plan.fingerprint);
      forgetKeptTabsFor('project', p.id);
      busy.current = false;
      deletingProject.value = null;
      await Promise.all([loadProjects(), loadSessions()]);
      if (route.value === 'project' && routeId.value === p.id) go('projects');
      const parts = [tr(done.to === 'system-trash' ? 'projects.delDoneSystem' : 'projects.delDoneBattuta', { name: p.name })];
      if (done.paused) parts.push(tr('projects.delPaused', { n: done.paused }));
      if (done.sessionsLeft) parts.push(tr('projects.delLeft', { n: done.sessionsLeft }));
      showToast(parts.join(' · '));
    } catch (e) {
      busy.current = false;
      setWorking(false);
      const body = e instanceof ApiError ? (e.body as { error?: string; detail?: string; closed?: number } | null) : null;
      // The list moved under the person's eyes: shown again, the name typed again.
      if (body?.error === 'plan-changed') {
        setTyped('');
        setNote(tr('projects.delPlanChanged'));
        void load(p.id, () => deletingProject.value?.id === p.id);
      } else {
        const closedNote = body?.closed ? ` ${tr('projects.delClosedNote')}` : '';
        setErr(`${whyText(body?.error ?? '', plan, body?.detail ?? '')} ${tr('projects.delNotDeleted')}${closedNote}`);
      }
      // What it closed shows as closed, and anything that changed meanwhile is seen.
      void loadSessions();
    }
  };
  return (
    <Dialog
      alert
      class="delete-dialog"
      title={tr('projects.delTitle', { name: p.name })}
      onClose={close}
      actions={<>
        <Button type="button" disabled={working} onClick={close}>{tr('life.cancel')}</Button>
        {plan && !plan.refused && <Button variant="danger" type="button" disabled={!matches || working} onClick={() => void go_()}>{tr('projects.delAction')}</Button>}
      </>}
    >
      {!plan && !err && <p class="meta">{tr('projects.delLooking')}</p>}
      {note && <p class="delete-plan-changed" role="status">{note}</p>}
      {plan?.refused && <p class="delete-refused" role="alert">{whyText(plan.refused, plan)}</p>}
      {plan && !plan.refused && (
        <>
          <Losses plan={plan} />
          <Field label={tr('projects.delType', { name: plan.name })}>
            <Input ref={field} class="mono delete-name" autoComplete="off" spellcheck={false} value={typed} disabled={working}
              onInput={(e) => setTyped((e.target as HTMLInputElement).value)} onKeyDown={(e) => { if (e.key === 'Enter') void go_(); }} />
          </Field>
        </>
      )}
      {err && <p class="error" role="alert">{err}</p>}
    </Dialog>
  );
}
