import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { ProjectView } from '../../../src/shared/api.ts';
import { api } from '../api.ts';
import { BannerBar, Button } from '../design/primitives.tsx';
import { isOn } from '../modules.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { appState, go, t } from '../store.ts';
import { showToast, showToastActions } from '../toast.ts';
import { dismissGitOffer, gitOfferDismissed } from '../ui-prefs.ts';

/** What «Encender» turns on, in this order (Worktrees needs Control de versiones on first). */
const DEV_TOOLS = ['vcs', 'worktrees', 'terminal'] as const;

/**
 * Whether a project may be offered developer tools: version control off, never answered there by
 * this person, and only on a desktop. On a server the modules are the whole installation's and
 * there are no roles, so turning them on (the terminal above all) is decided in Ajustes › Módulos.
 * The module decides what shows; this offer is the only thing that may turn it on, and only when asked.
 */
export function gitOfferWanted(projectId: string): boolean {
  const s = appState.value;
  if (!s || s.capabilities?.server) return false;
  if (isOn('vcs')) return false;
  return !gitOfferDismissed().includes(projectId);
}

/**
 * «Este proyecto usa git. ¿Encender las herramientas de desarrollo?»: a quiet banner at the top of
 * the Project Home of a project with a git repository while version control is off (`isGit`: the
 * page probes it). «Encender» turns on terminal, version control and worktrees; either answer is
 * remembered for the project.
 */
export function GitOffer({ project, isGit }: { project: ProjectView | undefined; isGit: boolean | null }): VNode | null {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  if (!project || !project.exists || isGit !== true || !gitOfferWanted(project.id)) return null;

  const turnOn = async () => {
    setBusy(true);
    const failed: string[] = [];
    // Each one apart, each answer into the page as it comes: one that fails leaves the others on.
    for (const id of DEV_TOOLS) {
      try {
        const r = await api.setModule(id, true);
        const s = appState.value;
        if (s) appState.value = { ...s, modules: r.view };
      } catch { failed.push(id); }
    }
    setBusy(false);
    if (!failed.length) {
      dismissGitOffer(project.id);
      showToast(tr('modules.gitOffer.done'));
      return;
    }
    // What did not turn on, by name, and where it is turned on.
    const names = new Intl.ListFormat(appState.value?.lang ?? 'es', { type: 'conjunction' }).format(failed.map((id) => tr(`modules.name.${id}` as Key)));
    showToastActions(tr('modules.gitOffer.failed', { names }), [{ label: tr('modules.gitOffer.go'), run: () => go('settings', 'modules') }]);
  };
  return (
    <BannerBar
      tone="neutral"
      icon="git-branch"
      class="bt-git-offer"
      action={
        <div class="bt-turn-actions">
          <Button size="sm" disabled={busy} onClick={() => void turnOn()}>{tr('modules.gitOffer.on')}</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => dismissGitOffer(project.id)}>{tr('modules.gitOffer.no')}</Button>
        </div>
      }
    >
      {tr('modules.gitOffer.body')}
    </BannerBar>
  );
}
