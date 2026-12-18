import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { AutomationView, DeliverableRow, SessionSummary } from '../../../../src/shared/api.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { api, ApiError } from '../../api.ts';
import { automationAvailable, automationUnseenOf } from '../../automation.ts';
import { AutomatePanel } from '../../builder/AutomatePanel.tsx';
import { DeliverableReader } from '../../components/DeliverableReader.tsx';
import { BannerBar, Button } from '../../design/primitives.tsx';
import { rowName } from '../../deliverables.ts';
import { inWorktree, placeOf } from '../../format.ts';
import { isOn, tabOn, technicalOn } from '../../modules.ts';
import { ActivityPanel } from '../../panels/ActivityPanel.tsx';
import { FilesPanel } from '../../panels/FilesPanel.tsx';
import { GitPanel } from '../../panels/GitPanel.tsx';
import { HistoryTab } from '../../panels/HistoryPanel.tsx';
import { InstructionsPanel } from '../../panels/InstructionsPanel.tsx';
import { TerminalTabs } from '../../panels/TerminalTabs.tsx';
import type { WorkTabItem } from '../../shell/WorkspaceSplit.tsx';
import { repoCreated, routeQuery, t, type Tab } from '../../store.ts';
import { teamEvents } from '../../team.ts';
import { termOpen } from './shared.ts';
import { appOfSession } from '../../app-kit/plugs.ts';
import { AppPart, appCall } from '../../app-kit/guard.tsx';
import { appName } from '../../app-kit/shown.ts';

/** Shared hook probing Git repository status & uncommitted file count for a session or external session. */
export function useGitRepoStatus(
  kind: 'session' | 'outside' | null,
  id: string | null,
  projectId: string | null,
): { isRepo: boolean | null; changed: number } {
  const vcs = isOn('vcs');
  const tick = repoCreated.value;
  const [isRepo, setIsRepo] = useState<boolean | null>(null);
  const [changed, setChanged] = useState(0);

  useEffect(() => {
    if (!kind || !id || !vcs) {
      setIsRepo(null);
      setChanged(0);
      return;
    }
    let live = true;
    const probe = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void api.panel.status(kind, id).then(
        (st) => {
          if (!live) return;
          setIsRepo(true);
          setChanged(st.files.length);
        },
        (e: unknown) => {
          if (!live) return;
          setChanged(0);
          if (e instanceof ApiError && e.status === 409) {
            setIsRepo(false);
            return;
          }
          if (projectId) {
            void api.placement(projectId).then(
              (pl) => {
                if (live) setIsRepo(pl.git !== false);
              },
              () => {
                if (live) setIsRepo(true);
              },
            );
          } else {
            setIsRepo(true);
          }
        },
      );
    };
    probe();
    const timer = setInterval(probe, 10_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [kind, id, projectId, vcs, tick]);

  return { isRepo, changed };
}

/**
 * A session that has run or answered at least once has something in Actividad. `lastTurnAt` is
 * kept in its record across restarts; the turn count and the last text may not be.
 */
const hasActivity = (s: SessionSummary): boolean =>
  s.lastTurnAt !== null || (s.turns ?? 0) > 0 || s.lastText !== null || s.state === 'running' || s.state === 'requires_action';

/**
 * Computes available work tabs for a Battuta session using the double filter (modules + Git/context).
 * The tabs of results (Entregables, Historial, Actividad) show only with something in them; `null`
 * is not known yet and counts as something, so a direct address to one keeps its canvas. The tools
 * stay whatever is in them.
 */
export function sessionWorkTabs(
  s: SessionSummary,
  opts: {
    gitRepo: boolean | null;
    gitChanged: number;
    delivCount: number | null;
    hasHistory: boolean | null;
    /** The tab open now: a tab of results stays while it is open, even with nothing in it. */
    active?: Tab | null;
  },
): WorkTabItem[] {
  const tr = t.value;
  const writable = s.status === 'open' && s.state !== 'orphan' && !s.alsoOutside;
  const roReason: Key | null = writable
    ? null
    : s.state === 'orphan' || s.alsoOutside
      ? 'tabs.roOrphan'
      : 'tabs.roClosed';
  const noTerminal = writable ? undefined : tr(roReason ?? 'tabs.roClosed');
  const autoOn = automationAvailable(s);
  const out: WorkTabItem[] = [];

  const open = (id: Tab) => opts.active === id;
  // A session of an app's project: the app's panel beside the chat, first.
  const app = appOfSession(s);
  const panel = app?.session?.panel;
  if (app && panel) out.push({ id: 'app', label: appCall(app.id, 'panel', () => panel.label(), appName(app)), icon: panel.icon });
  if (isOn('deliverables') && (opts.delivCount !== 0 || open('document'))) {
    out.push({
      id: 'document',
      label: tr('tabs.document'),
      icon: 'deliverables',
      ...(opts.delivCount ? { badge: opts.delivCount } : {}),
    });
  }
  if (tabOn('files')) {
    out.push({ id: 'files', label: tr('tabs.files'), icon: 'folder' });
  }
  if (inWorktree(s) && !s.alsoOutside && s.state !== 'orphan' && tabOn('instructions')) {
    out.push({
      id: 'instructions',
      label: tr('tabs.instructions'),
      icon: 'file-text',
    });
  }
  if (isOn('history') && (opts.hasHistory !== false || open('history'))) {
    out.push({ id: 'history', label: tr('tabs.history'), icon: 'history' });
  }
  if (isOn('vcs') && opts.gitRepo === true) {
    out.push({
      id: 'git',
      label: tr('tabs.git'),
      icon: 'git-branch',
      ...(opts.gitChanged > 0 ? { badge: opts.gitChanged } : {}),
    });
  }
  if (isOn('terminal')) {
    out.push({
      id: 'terminal',
      label: tr('tabs.terminal'),
      icon: 'terminal',
      ...(noTerminal ? { disabled: true, disabledReason: noTerminal } : {}),
    });
  }
  // Without the developer tools, Actividad stays only where a coordinator answered, closed or archived
  // for this session: it is the one place that says so and how to revoke a «Permitir siempre».
  if ((technicalOn() || teamEvents(s.id) || open('activity')) && tabOn('activity') && (hasActivity(s) || teamEvents(s.id) || open('activity'))) {
    out.push({ id: 'activity', label: tr('tabs.activity'), icon: 'activity' });
  }
  if (autoOn) {
    const unseen = automationUnseenOf(s);
    out.push({
      id: 'automate',
      label: tr('tabs.automate'),
      icon: 'automate',
      ...(unseen > 0 ? { badge: unseen } : {}),
    });
  }
  return out;
}

/** Resolves the effective active work tab against allowed `workTabs` (and pending Git status). */
export function resolveWorkTab(
  requested: Tab | null,
  workTabs: readonly WorkTabItem[],
  gitRepo: boolean | null,
): Tab | null {
  if (!requested || requested === 'chat') return null;
  if (requested === 'git' && isOn('vcs') && gitRepo === null) return 'git';
  return workTabs.some((t) => t.id === requested && !t.disabled) ? requested : null;
}

/** The panel of the app whose project the session works in. */
function AppPanel({ session }: { session: SessionSummary }): VNode | null {
  const app = appOfSession(session);
  const View = app?.session?.panel?.view;
  return app && View ? <AppPart key={session.id} app={app.id} what="panel"><View session={session} /></AppPart> : null;
}

/** Work canvas content for a live Battuta session inside `WorkspaceSplit`'s `work` slot. */
export function SessionWorkContent({
  session: s,
  activeWork,
  deliverables,
  autoView,
  onCloseWork,
  onToggleFullscreen,
}: {
  session: SessionSummary;
  activeWork: Tab;
  deliverables: DeliverableRow[];
  autoView: AutomationView | null | undefined;
  onCloseWork: () => void;
  onToggleFullscreen: () => void;
}): VNode {
  const tr = t.value;
  const writable = s.status === 'open' && s.state !== 'orphan' && !s.alsoOutside;
  const roReason: Key | null = writable
    ? null
    : s.state === 'orphan' || s.alsoOutside
      ? 'tabs.roOrphan'
      : 'tabs.roClosed';
  const keepTerminal = termOpen.has(s.id) && writable && isOn('terminal');
  if (activeWork === 'terminal' && writable) termOpen.add(s.id);

  const queryDoc = routeQuery.value.get('doc');
  const [pickedDocId, setPickedDocId] = useState<string | null>(queryDoc);
  useEffect(() => {
    setPickedDocId(routeQuery.value.get('doc'));
  }, [s.id, routeQuery.value.get('doc')]);

  const picked = pickedDocId ? deliverables.flatMap((d) => [d, ...(d.versions ?? [])]).find((d) => d.id === pickedDocId) : undefined;
  const activeDoc = picked ? deliverables.find((d) => d.id === picked.id || d.versions?.some((v) => v.id === picked.id)) ?? picked : deliverables[0] ?? null;
  const activeVersionId = activeDoc && picked && picked.id !== activeDoc.id ? picked.id : undefined;

  const focusMoreButton = () => {
    const focus = () => {
      const btn = document.querySelector('.bt-session-more-btn');
      if (btn instanceof HTMLElement) btn.focus();
    };
    // After the commit that unmounts the panel, and once more on the next task for jsdom and slow frames.
    requestAnimationFrame(focus);
    setTimeout(focus, 0);
  };

  return (
    <div class="bt-work-panel-wrap">
      {roReason ? (
        <BannerBar tone="neutral" icon="lock" class="bt-work-ro-banner">
          {tr('tabs.readOnly', { reason: tr(roReason) })}
        </BannerBar>
      ) : null}

      {activeWork === 'app' ? <AppPanel session={s} /> : null}

      {activeWork === 'document' ? (
        <div class="bt-doc-work">
          {deliverables.length > 1 ? (
            <div class="bt-doc-switcher" role="navigation" aria-label={tr('inbox.pickDocument')}>
              {deliverables.map((d) => (
                <Button
                  key={d.id}
                  size="sm"
                  variant={activeDoc?.id === d.id ? 'primary' : 'secondary'}
                  onClick={() => setPickedDocId(d.id)}
                >
                  {rowName(d)}
                </Button>
              ))}
            </div>
          ) : null}
          <DeliverableReader
            row={activeDoc}
            initialVersionId={activeVersionId}
            showOpenChat={false}
            expandable={false}
            emptyText={tr('deliverables.deliveredEmpty')}
          />
        </div>
      ) : null}

      {activeWork === 'files' ? (
        <FilesPanel
          key={s.id}
          kind="session"
          id={s.id}
          writable={writable}
          roReason={null}
          sessionName={s.name}
          place={placeOf(s)}
          sheetExpand={false}
        />
      ) : null}

      {activeWork === 'instructions' ? (
        <InstructionsPanel
          key={s.id}
          kind="session"
          id={s.id}
          writable={writable}
          worktree={inWorktree(s)}
          onClose={() => {
            onCloseWork();
            focusMoreButton();
          }}
        />
      ) : null}

      {activeWork === 'git' ? (
        <GitPanel key={s.id} kind="session" id={s.id} writable={writable} roReason={null} session={s} />
      ) : null}

      {activeWork === 'history' ? (
        <HistoryTab key={s.id} kind="session" id={s.id} writable={writable} route="session" />
      ) : null}

      {activeWork === 'activity' ? (
        <ActivityPanel
          key={s.id}
          id={s.id}
          costUsd={s.totalCostUsd}
          name={s.name}
          onAmplified={onToggleFullscreen}
        />
      ) : null}

      {activeWork === 'automate' ? (
        <div class="automate-tab">
          <AutomatePanel s={s} view={autoView ?? null} loading={autoView === undefined} />
        </div>
      ) : null}

      {keepTerminal || activeWork === 'terminal' ? (
        <div class="terminal-keep" hidden={activeWork !== 'terminal'}>
          <TerminalTabs key={`t-${s.id}`} kind="session" id={s.id} place={placeOf(s)} />
        </div>
      ) : null}
    </div>
  );
}
