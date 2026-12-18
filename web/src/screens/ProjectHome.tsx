import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { DeliverableRow, ExternalView, ProjectPanel, ProjectView, RecipesView, SessionSummary } from '../../../src/shared/api.ts';
import type { UsageView } from '../../../src/shared/usage.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { api, ApiError, type WorktreeView } from '../api.ts';
import { attention } from '../attention.ts';
import { DemoTries } from '../components/DemoTries.tsx';
import { DeliverableReader, hasLiveBattutaSession } from '../components/DeliverableReader.tsx';
import { FileIcon } from '../components/FileIcon.tsx';
import { GitOffer } from '../components/GitOffer.tsx';
import { Composer } from '../components/composer/Composer.tsx';
import { DescriptionDialog, ProjectDescription } from '../components/ProjectDescription.tsx';
import { ProjectHeadActions } from './ProjectHeadActions.tsx';
import { ArchivedView, confirmDeleteSession } from './project-home/ArchivedView.tsx';
import { ProjectFacts } from './project-home/ProjectFacts.tsx';
import { ProjectFigures } from './project-home/ProjectFigures.tsx';
import { ProjectNameEditor } from './project-home/ProjectNameEditor.tsx';
import { ProjectSessionCard, rootOrder, waitingSessions } from './project-home/ProjectSessionCard.tsx';
import { lastProjectDoc, rememberProjectDoc } from './project-home/last-doc.ts';
import { DeliverablesSheet, VersionRows, WaitingRows } from './project-home/panels.tsx';
import { AppProjectParts } from '../app-kit/ProjectParts.tsx';
import { isPanelOpen, toggleProjectPanel } from '../ui-prefs.ts';
import { WorktreeRow, bytes } from '../components/WorktreeCard.tsx';
import { askConfirm } from '../confirm.ts';
import { dependsOn } from '../coordination.ts';
import { rowName, deliverablesTick } from '../deliverables.ts';
import { DesignIcon, type IconName } from '../design/Icon.tsx';
import { BannerBar, Button, ListRow, Page, ProjectAvatar, Sheet, StatusBadge } from '../design/primitives.tsx';
import { focusLaunch } from '../first-time.ts';
import { ago } from '../format.ts';
import { isOn, officeKey, tabOn } from '../modules.ts';
import { ConnectorsProjectPanel } from './SettingsConnectors.tsx';
import { originKey } from '../outside-look.ts';
import { FilesPanel } from '../panels/FilesPanel.tsx';
import { GitPanel } from '../panels/GitPanel.tsx';
import { InstructionsPanel, closeInstructions } from '../panels/InstructionsPanel.tsx';
import { TerminalTabs } from '../panels/TerminalTabs.tsx';
import { cronText, dayTime, entries, launchRoutine, routinesView, when, type Entry } from '../routines.ts';
import { aliveBelow, turnBlockOf } from '../session-order.ts';
import { loadProjects, loadSessions, outsideChanged, projects, sessions, shownExternal } from '../sessions.ts';
import { appState, go, now, openSession, repoCreated, routeId, routeQuery, routeRest, tab, t, type Tab } from '../store.ts';
import { showToast } from '../toast.ts';
import { shownCloud } from '../usage.ts';
import { isForeign } from '../worktree-facts.ts';
import { AllSessionsView, sessionSub } from '../components/ProjectSessions.tsx';
import { ProjectSessionsList } from './ProjectSessionsList.tsx';
import './projects-home.css';

type ProjectTab = 'summary' | 'sessions' | 'files' | 'deliverables' | 'instructions' | 'git' | 'terminal';

const MONTH = 30 * 864e5;
const SKIP_KEYS: [string, Key, Key][] = [
  ['live', 'projects.skipLive', 'projects.skipLiveOne'],
  ['writing', 'projects.skipWriting', 'projects.skipWritingOne'],
  ['busy', 'projects.skipBusy', 'projects.skipBusyOne'],
  ['unknown', 'projects.skipUnknown', 'projects.skipUnknownOne'],
  ['gone', 'projects.skipGone', 'projects.skipGoneOne'],
  ['unsaved', 'projects.skipUnsaved', 'projects.skipUnsavedOne'],
  ['retaken', 'projects.skipRetaken', 'projects.skipRetakenOne'],
  ['stuck', 'projects.skipStuck', 'projects.skipStuckOne'],
  ['failed', 'projects.skipFailed', 'projects.skipFailedOne'],
];

const projectTerm = new Set<string>();

function langNow(): 'es' | 'en' {
  return appState.value?.lang ?? 'es';
}

function tabFromRoute(routeTab: Tab, rest: string): ProjectTab {
  if (rest === 'sessions' && routeTab === 'chat') return 'sessions';
  if (routeTab === 'document') return 'deliverables';
  if (routeTab === 'files') return 'files';
  if (routeTab === 'instructions') return 'instructions';
  if (routeTab === 'git') return 'git';
  if (routeTab === 'terminal') return 'terminal';
  return 'summary';
}

/**
 * Redesigned `#/project/:id(/:tab)` screen enforcing the double filter (modules + real Git context):
 * - Tabs: Resumen, Sesiones (a list that opens in Sesiones), Ficheros, Entregables (`DeliverableReader`), Instrucciones,
 *   and conditionally Versiones (`isOn('vcs') && isGitRepo`) and Terminal (`isOn('terminal') && p.exists`).
 * - Summary: the launch `Composer` + 2-column grid (left 2/3: active sessions tree + worktrees ONLY when Git; right 1/3: deliverables + routines).
 */
export function ProjectHome(): VNode {
  const tr = t.value;
  const p = projects.value.find((x) => x.id === routeId.value);
  const [activeTab, setActiveTab] = useState<ProjectTab>(() => tabFromRoute(tab.value, routeRest.value));
  const [outside, setOutside] = useState<ExternalView[]>([]);
  const [wts, setWts] = useState<WorktreeView[]>([]);
  const [sizes, setSizes] = useState<Awaited<ReturnType<typeof api.sizes>> | null>(null);
  const [recipes, setRecipes] = useState<RecipesView | null>(null);
  const [week, setWeek] = useState<UsageView | null>(null);
  const [auto, setAuto] = useState<Awaited<ReturnType<typeof api.automatic>> | null>(null);
  const [delivs, setDelivs] = useState<DeliverableRow[]>([]);
  const [isGitRepo, setIsGitRepo] = useState<boolean | null>(null);
  const [gitBranch, setGitBranch] = useState<string | null>(null);
  const [gitChanged, setGitChanged] = useState(0);
  const [log, setLog] = useState<{ mode: 'test' | 'real'; lines: string[] } | null>(null);
  const [subView, setSubView] = useState<'none' | 'archived' | 'all'>('none');
  const [autoOpen, setAutoOpen] = useState(false);
  const [outOpen, setOutOpen] = useState(false);
  const [renaming, setRenaming] = useState(0);
  // The routine being launched from «Recetas y rutinas»: its button waits, so it never goes twice.
  const [launching, setLaunching] = useState<string | null>(null);

  useEffect(() => {
    const next = tabFromRoute(tab.value, routeRest.value);
    setActiveTab(next);
    if (routeRest.value !== 'sessions') setSubView('none');
  }, [routeId.value, tab.value, routeRest.value]);

  const loadWts = () => {
    if (p) void api.worktrees(p.id).then(setWts, () => setWts([]));
  };
  const loadAuto = () => {
    if (p) void api.automatic(p.id).then(setAuto, () => setAuto(null));
  };

  useEffect(loadWts, [p?.id, sessions.value.length]);
  useEffect(() => {
    if (p) void api.sizes(p.id).then(setSizes, () => setSizes(null));
  }, [p?.id, wts.length]);
  // The recipes are only asked for with their module on; this week's use of the project, always.
  const recipesOn = isOn('recipes');
  useEffect(() => {
    let live = true;
    setRecipes(null);
    setWeek(null);
    if (recipesOn) void api.recipes.view().then((v) => { if (live) setRecipes(v); }, () => {});
    if (p) void api.usage('week', { project: p.path }).then((v) => { if (live) setWeek(v); }, () => {});
    return () => { live = false; };
  }, [p?.id, p?.path, recipesOn]);
  useEffect(() => {
    loadAuto();
    setSubView('none');
    setLog(null);
    setAutoOpen(false);
    setOutOpen(false);
  }, [p?.id]);

  // Probe real Git status (double filter: never trust modules alone; non-Git projects hide Versiones & Worktrees).
  useEffect(() => {
    if (!p || !p.exists) {
      setIsGitRepo(false);
      setGitBranch(null);
      setGitChanged(0);
      return;
    }
    let live = true;
    setIsGitRepo(null);
    setGitBranch(null);
    void api.panel.status('project', p.id).then(
      (st) => {
        if (!live) return;
        setIsGitRepo(true);
        setGitBranch(st.branch ?? null);
        setGitChanged(st.files.length);
      },
      (e: unknown) => {
        if (!live) return;
        setGitChanged(0);
        setGitBranch(null);
        if (e instanceof ApiError && e.status === 409) {
          setIsGitRepo(false);
          return;
        }
        void api.placement(p.id).then(
          (pl) => {
            if (!live) return;
            setIsGitRepo(pl.git === true);
          },
          () => {
            if (live) setIsGitRepo(false);
          },
        );
      },
    );
    return () => {
      live = false;
    };
  }, [p?.id, p?.exists, repoCreated.value]);

  const delivTick = deliverablesTick.value;
  const addressDoc = routeQuery.value.get('doc');
  useEffect(() => {
    if (!p) {
      setDelivs([]);
      return;
    }
    let live = true;
    void api.deliverables(`?project=${encodeURIComponent(p.path)}`).then(
      (r) => {
        if (!live) return;
        const rows = [...r.delivered, ...r.suggested].filter((x) => x.exists);
        setDelivs(rows);
        // A document the list no longer has leaves the address, as a gone session does: nothing
        // fails and the first one shows.
        const doc = routeQuery.value.get('doc');
        if (doc && !rows.some((d) => d.id === doc)) go('project', p.id, 'document', { doc: null }, { replace: true });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [p?.path, sessions.value.length, delivTick]);

  // The document last read here: coming back to the tab reopens it, not the first one.
  useEffect(() => {
    if (p && addressDoc && delivs.some((d) => d.id === addressDoc)) rememberProjectDoc(p.id, addressDoc);
  }, [p?.id, addressDoc, delivs]);

  useEffect(() => () => {
    if (p) projectTerm.delete(p.id);
  }, [p?.id]);

  const liveKey =
    shownExternal.value.map((x) => `${x.id}:${x.status}`).join() + sessions.value.length + ':' + outsideChanged.value;
  useEffect(() => {
    if (p) void api.external(p.path).then(setOutside, () => setOutside([]));
  }, [p?.path, liveKey]);

  const focus = !!p && focusLaunch.value === p.id;
  useEffect(() => {
    if (focus) focusLaunch.value = null;
  }, [focus]);

  if (!p) {
    return <Page class="bt-project-page" width="wide" title={tr('projects.notFound')} />;
  }

  const l = langNow();
  const showVcs = isOn('vcs') && isGitRepo === true;
  const showWorktrees = isGitRepo === true && (isOn('worktrees') || wts.length > 0);
  const showTerminal = isOn('terminal') && p.exists;
  const showInstructions = p.exists && tabOn('instructions');

  const tabs: { id: ProjectTab; label: string; icon: IconName; badge?: number; title?: string }[] = [
    { id: 'summary', label: tr('tabs.summary'), icon: 'projects' },
    { id: 'sessions', label: tr('inbox.tabSessions'), icon: 'inbox' },
    { id: 'files', label: tr('tabs.files'), icon: 'folder' },
    {
      id: 'deliverables',
      label: tr('tabs.document'),
      icon: 'deliverables',
      ...(delivs.length > 0 ? { badge: delivs.length } : {}),
    },
    ...(showInstructions
      ? [
          {
            id: 'instructions' as const,
            label: tr('tabs.instructions'),
            icon: 'file-text' as const,
          },
        ]
      : []),
    ...(showVcs
      ? [
          {
            id: 'git' as const,
            label: tr('tabs.git'),
            title: tr('tabs.gitTitle'),
            icon: 'git-branch' as const,
            ...(gitChanged > 0 ? { badge: gitChanged } : {}),
          },
        ]
      : []),
    ...(showTerminal ? [{ id: 'terminal' as const, label: tr('tabs.terminal'), icon: 'terminal' as const }] : []),
  ];

  const effectiveTab: ProjectTab = tabs.some((item) => item.id === activeTab) ? activeTab : 'summary';

  if (effectiveTab === 'terminal' && showTerminal) projectTerm.add(p.id);
  const keepTerminal = projectTerm.has(p.id) && showTerminal;

  const selectTab = (next: ProjectTab) => {
    setSubView('none');
    setActiveTab(next);
    if (next === 'summary') go('project', p.id);
    else if (next === 'sessions') go('project', `${p.id}/sessions`);
    else if (next === 'deliverables') go('project', p.id, 'document', { doc: lastProjectDoc(p.id) });
    else go('project', p.id, next);
  };

  const toggleStar = async () => {
    await api.updateProject(p.id, { starred: !p.starred });
    await loadProjects();
  };

  const outsideShown = appState.value?.claudeCode?.on === false ? [] : outside;
  const human = outsideShown.filter((x) => !x.automatic);
  const autoRecent = outsideShown.filter((x) => x.automatic);
  const all = sessions.value.filter((s) => s.projectPath === p.path);
  const everyone = sessions.value;
  const below = aliveBelow(everyone);
  const att = attention(everyone, now.value);
  const runs = all.filter((s) => s.origin === 'routine' && turnBlockOf(s) === null && s.status !== 'archived');
  const mine = all.filter((s) => !runs.includes(s));
  const open = mine.filter((s) => s.status === 'open');
  const openIds = new Set(open.map((s) => s.id));
  const roots = open.filter((s) => !s.parentId || !openIds.has(s.parentId)).sort(rootOrder(below, att));
  const under = (id: string) => open.filter((s) => dependsOn(s, id, open)).sort((a, b) => a.createdAt - b.createdAt);
  const weekAgo = now.value - 7 * 864e5;
  const closed = mine
    .filter((s) => s.status === 'closed' && (s.closedAt ?? s.updatedAt) >= weekAgo)
    .sort((a, b) => (b.closedAt ?? b.updatedAt) - (a.closedAt ?? a.updatedAt));
  const archived = mine
    .filter((s) => s.status === 'archived' || (s.status === 'closed' && (s.closedAt ?? s.updatedAt) < weekAgo))
    .sort((a, b) => (b.closedAt ?? b.updatedAt) - (a.closedAt ?? a.updatedAt));
  const delivCount = (id: string) => delivs.filter((d) => d.sessionId === id).length;

  const ownWts = wts.filter((w) => !isForeign(w));
  const foreignWts = wts.filter(isForeign);

  const oldRuns = runs.filter((s) => s.status === 'closed' && (s.closedAt ?? s.updatedAt) < now.value - MONTH);
  const autoShown = appState.value?.claudeCode?.on === false ? null : auto;
  const autoTotal = (autoShown?.total ?? autoRecent.length) + runs.length;
  const autoOld = [...oldRuns.map((s) => s.id), ...(autoShown?.old ?? [])];

  const deleteOld = () =>
    askConfirm({
      title: tr('projects.deleteAutoTitle', { n: autoOld.length }),
      body: tr('projects.deleteAutoBody', { name: p.name, size: bytes(l, autoShown?.oldBytes ?? 0) }),
      action: tr('projects.deleteAutoAction', { n: autoOld.length }),
      danger: true,
      onYes: async () => {
        const trashed: string[] = [];
        const skipped: Record<string, number> = {};
        for (let i = 0; i < autoOld.length; i += 500) {
          const r = await api.removeAutomatic(p.id, autoOld.slice(i, i + 500));
          trashed.push(...r.trashed);
          for (const [why, n] of Object.entries(r.skipped ?? {})) skipped[why] = (skipped[why] ?? 0) + n;
        }
        await loadSessions();
        loadAuto();
        setOutside(await api.external(p.path).catch(() => []));
        const left = SKIP_KEYS.flatMap(([why, key, one]) =>
          skipped[why] ? [tr(skipped[why] === 1 ? one : key, { n: skipped[why] })] : [],
        );
        const leftN = Object.values(skipped).reduce((a, b) => a + b, 0);
        const said =
          tr('projects.deletedAuto', { n: trashed.length }) +
          (leftN
            ? ` · ${tr(leftN === 1 ? 'projects.notDeletedAutoOne' : 'projects.notDeletedAuto', { n: leftN, why: left.join(', ') })}`
            : '');
        showToast(said, async () => {
          let stayed = 0;
          for (const tid of trashed) await api.restoreTrash(tid).catch(() => { stayed++; });
          await loadSessions();
          loadAuto();
          setOutside(await api.external(p.path).catch(() => []));
          if (stayed) showToast(tr(stayed === 1 ? 'projects.undoAutoPartialOne' : 'projects.undoAutoPartial', { n: stayed }));
        });
      },
    });

  const toggleLog = async () => {
    if (log) {
      setLog(null);
      return;
    }
    const c = await api.cleanup().catch(() => null);
    setLog({ mode: c?.mode ?? 'test', lines: (c?.log ?? []).filter((x) => x.includes(p.path)).slice(-12) });
  };

  const logLine = (line: string) => {
    const [at, ...rest] = line.split(' ');
    const ms = Date.parse(at ?? '');
    const text = rest.join(' ').split(`${p.path}/`).join('').split(p.path).join(p.name);
    return {
      when: Number.isNaN(ms)
        ? ''
        : new Intl.DateTimeFormat(l, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(ms),
      text,
    };
  };

  const recipesHere = recipesOn ? (recipes?.recipes ?? []).filter((r) => r.project?.path === p.path) : [];
  const weekFacts = week?.totals ? { tokens: week.totals.tokens, costUsd: week.totals.costUsd } : null;
  const totalSize = sizes ? sizes.main.bytes + Object.values(sizes.worktrees).reduce((n, x) => n + x.bytes, 0) : null;

  const sortedDelivs = [...delivs].sort((a, b) => b.at - a.at);
  // The address names the open document (`?doc=`); without one, or with one that is gone, the first.
  const selectedDeliv =
    sortedDelivs.find((d) => d.id === routeQuery.value.get('doc')) ?? sortedDelivs[0] ?? null;

  const projectRoutines = entries(routinesView.value, sessions.value, now.value, shownCloud.value.routines).filter((e) =>
    e.cls === 'local'
      ? e.routine.projectPath === p.path
      : e.cls === 'scheduled'
        ? e.session?.projectPath === p.path
        : e.cls === 'session'
          ? e.session.projectPath === p.path
          : false,
  );
  const routineName = (e: Entry): string =>
    e.cls === 'local'
      ? e.routine.name
      : e.cls === 'scheduled'
        ? e.scheduled.text
        : e.cls === 'session'
          ? e.cron.prompt.split(':')[0] || e.cron.prompt
          : e.cloud.name;
  const routineWhen = (e: Entry): string =>
    e.next
      ? dayTime(l, e.next, now.value)
      : e.cls === 'local'
        ? cronText(e.routine.schedule, tr)
        : e.cls === 'scheduled'
          ? when(l, e.scheduled.at)
          : e.cls === 'session'
            ? cronText(e.cron.schedule, tr)
            : '';

  // The figures at the top: what waits, what is new, what runs next.
  // What waits, as «Lo que espera» lists it and the amber cards say: Te toca's rule (session-order.ts).
  const waitingHere = waitingSessions(open, below, att);
  const asksHere = open.flatMap((s) => s.asks);
  const nextUp = projectRoutines.filter((e) => e.next && !e.paused).sort((a, b) => a.next! - b.next!)[0];
  const showWorktreeFacts = showWorktrees && ownWts.length > 0;
  const routinesOn = isOn('routines');
  // Each panel folds with its title, remembered for this person and this project.
  const fold = (panel: ProjectPanel) => ({ open: isPanelOpen(p.id, panel), onToggle: () => toggleProjectPanel(p.id, panel) });
  // The head shows on every tab; the Worktrees panel lives in the summary.
  const toWorktrees = () => {
    if (effectiveTab !== 'summary' || subView !== 'none') selectTab('summary');
    if (!isPanelOpen(p.id, 'worktrees')) toggleProjectPanel(p.id, 'worktrees');
    requestAnimationFrame(() => {
      const panel = document.getElementById('bt-project-worktrees');
      panel?.scrollIntoView({ block: 'start' });
      panel?.focus();
    });
  };

  const card = (s: SessionSummary, nested = false, responding = 0) => (
    <ProjectSessionCard key={s.id} s={s} p={p} everyone={everyone} below={below} att={att} delivered={delivCount(s.id)} nested={nested} responding={responding} />
  );

  const fill = effectiveTab === 'files' || effectiveTab === 'git' || effectiveTab === 'terminal';
  return (
    <Page
      class="bt-project-page"
      width="wide"
      leading={<ProjectAvatar name={p.name} space={p.space} icon={p.space ? 'home' : undefined} class="bt-project-head-avatar" />}
      title={
        <>
          <ProjectNameEditor key={p.id} p={p} editSignal={renaming} />
          {!p.space ? (
            <Button
              variant="ghost"
              size="sm"
              icon="star"
              class={`bt-project-star${p.starred ? ' is-starred' : ''}`}
              ariaPressed={p.starred}
              ariaLabel={tr(p.starred ? 'projects.unstar' : 'projects.star')}
              title={tr(p.starred ? 'projects.unstar' : 'projects.star')}
              onClick={() => void toggleStar()}
            />
          ) : null}
          {!p.exists ? (
            <StatusBadge tone="amber" icon="alert">
              {tr('projects.missing')}
            </StatusBadge>
          ) : null}
        </>
      }
      subtitle={
        <span class="bt-project-sub">
          <ProjectDescription key={p.id} p={p} />
          <ProjectFacts
            branch={showVcs ? gitBranch : null}
            changes={showVcs ? gitChanged : null}
            worktrees={showWorktreeFacts ? ownWts.length : null}
            week={weekFacts}
            size={totalSize}
            onGit={() => selectTab('git')}
            onWorktrees={toWorktrees}
            onUsage={() => go('usage', undefined, undefined, { project: p.id })}
          />
        </span>
      }
      actions={
        <ProjectHeadActions
          key={p.id}
          p={p}
          onRename={() => setRenaming((n) => n + 1)} onToggleStar={() => void toggleStar()}
        />
      }
      views={{
        label: tr('tabs.workspace'),
        idPrefix: 'bt-project-tab',
        panelPrefix: 'bt-project-panel',
        value: effectiveTab,
        options: tabs.map((item) => ({ value: item.id, label: item.label, count: item.badge, title: item.title })),
        onChange: (next) => selectTab(next as ProjectTab),
      }}
      body={fill ? 'fill' : 'flow'}
    >
      <GitOffer project={p} isGit={isGitRepo} />
      <DescriptionDialog p={p} />
      <div
        id={`bt-project-panel-${effectiveTab}`}
        role="tabpanel"
        aria-labelledby={`bt-project-tab-${effectiveTab}`}
        class={`bt-project-panel${fill ? ' bt-project-panel--fill' : ''}`}
      >
        {effectiveTab === 'summary' && subView === 'all' ? (
          <AllSessionsView p={p} list={all} onBack={() => setSubView('none')} />
        ) : null}

        {effectiveTab === 'summary' && subView === 'archived' ? (
          <ArchivedView p={p} list={archived} onBack={() => setSubView('none')} />
        ) : null}

        {effectiveTab === 'summary' && subView === 'none' ? (
          <div class="bt-project-summary">
            {p.system ? <BannerBar tone="neutral">{tr('projects.systemNotIndexed')}</BannerBar> : null}
            <ProjectFigures
              active={open.length}
              waiting={waitingHere.length}
              permissions={asksHere.filter((a) => a.ask === 'permission').length}
              questions={asksHere.filter((a) => a.ask !== 'permission').length}
              onSessions={() => selectTab('sessions')}
              newDeliverables={isOn('deliverables') ? delivs.filter((d) => d.state === 'new' || d.state === 'glimpsed').length : null}
              onDeliverables={() => selectTab('deliverables')}
              nextRoutine={isOn('routines') ? (nextUp ? { name: routineName(nextUp), when: routineWhen(nextUp) } : 'none') : null}
              onRoutine={() => go('routines', nextUp?.key, undefined, { project: p.id })}
            />
            {!p.exists ? <BannerBar tone="amber">{tr('projects.missing')}</BannerBar> : null}
            {p.exists && p.demo ? <DemoTries project={p} /> : null}

            <div class="bt-project-grid">
              <div class="bt-project-col-main">
                {p.exists ? <Composer mode="launch" project={p} fixedProject compact autoFocus={focus} /> : null}

                <Sheet title={tr('projects.panels.waiting')} fold={fold('waiting')} elevated={false} padded={false}>
                  <WaitingRows waiting={waitingHere} onOpen={(s) => openSession(s.id, { from: { kind: 'project', id: p.id } })} />
                </Sheet>

                <Sheet
                  title={tr('projects.panels.sessions')}
                  fold={fold('sessions')}
                  actions={
                    <Button variant="ghost" size="sm" onClick={() => setSubView('all')}>
                      {tr('projects.allSessions', { n: all.length })}
                    </Button>
                  }
                  elevated={false}
                  padded={false}
                >
                  {roots.length > 0 ? (
                    <div class="bt-project-sessions-tree">
                      {roots.map((r) => {
                        const kids = under(r.id);
                        return (
                          <div key={r.id} class="bt-project-tree-group">
                            {card(r, false, kids.length)}
                            {kids.length > 0 ? (
                              <div class="bt-project-tree-children">{kids.map((c) => card(c, true))}</div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}

                  {human
                    .filter((x) => x.alive)
                    .map((x) => (
                      <ListRow
                        key={x.id}
                        leading={
                          <span
                            class={`bt-new-dot ${x.status === 'busy' ? 'bt-new-dot--running' : 'bt-new-dot--idle'}`}
                            aria-hidden="true"
                          />
                        }
                        title={x.name}
                        subtitle={tr(x.status === 'waiting' ? 'projects.outsideWaiting' : 'projects.outsideLive', {
                          origin: tr(originKey(x.entrypoint)),
                        })}
                        meta={tr('running.open')}
                        onClick={() => openSession(x.id, { outside: true })}
                      />
                    ))}

                  {closed.map((s) => {
                    const sub = sessionSub(s, everyone, below, att);
                    return (
                      <ListRow
                        key={s.id}
                        leading={<span class="bt-new-dot" aria-hidden="true" />}
                        title={s.name}
                        subtitle={sub.sub}
                        trailing={
                          <>
                            <Button size="sm" onClick={() => openSession(s.id, { from: { kind: 'project', id: p.id } })}>
                              {tr('life.reopen')}
                            </Button>
                            <Button variant="danger" size="sm" onClick={() => confirmDeleteSession(s)}>
                              {tr('life.delete')}
                            </Button>
                          </>
                        }
                      />
                    );
                  })}

                  {roots.length === 0 && closed.length === 0 && human.filter((x) => x.alive).length === 0 ? (
                    <p class="ds-meta bt-project-empty-pad">{tr('projects.none')}</p>
                  ) : null}

                  {archived.length > 0 ? (
                    <ListRow
                      leading={<DesignIcon name="chevron-right" size={14} />}
                      title={tr('life.archived', { n: archived.length })}
                      subtitle={tr('projects.archivedGroupSub')}
                      onClick={() => setSubView('archived')}
                    />
                  ) : null}

                  {human.filter((x) => !x.alive).length > 0 ? (
                    <>
                      <ListRow
                        leading={<DesignIcon name={outOpen ? 'chevron-down' : 'chevron-right'} size={14} />}
                        title={tr('projects.outsideN', { n: human.filter((x) => !x.alive).length })}
                        subtitle={tr(officeKey('projects.outsideSub', 'projects.outsideSubOffice'))}
                        onClick={() => setOutOpen(!outOpen)}
                      />
                      {outOpen
                        ? human
                            .filter((x) => !x.alive)
                            .slice(0, 30)
                            .map((x) => (
                              <ListRow
                                key={x.id}
                                leading={<span class="bt-new-dot" aria-hidden="true" />}
                                title={x.name}
                                subtitle={`${tr(originKey(x.entrypoint, x.handedOut))} · ${ago(l, x.lastActivity, now.value)}`}
                                meta={tr('running.open')}
                                onClick={() => openSession(x.id, { outside: true })}
                              />
                            ))
                        : null}
                    </>
                  ) : null}

                  {autoTotal > 0 ? (
                    <>
                      <ListRow
                        leading={<DesignIcon name={autoOpen ? 'chevron-down' : 'chevron-right'} size={14} />}
                        title={
                          <button
                            type="button"
                            class="bt-row-title-btn"
                            aria-expanded={autoOpen}
                            onClick={() => setAutoOpen(!autoOpen)}
                          >
                            {tr('rail.automaticN', { n: autoTotal })}
                          </button>
                        }
                        subtitle={[tr('projects.autoSub'), ...(autoShown ? [bytes(l, autoShown.bytes)] : [])].join(' · ')}
                        trailing={
                          autoOld.length ? (
                            <Button variant="danger" size="sm" onClick={deleteOld}>
                              {tr('projects.deleteOld')}
                            </Button>
                          ) : undefined
                        }
                      />
                      {autoOpen
                        ? [
                            ...runs.map((s) => ({
                              key: s.id,
                              name: s.name,
                              sub: sessionSub(s, everyone, below, att).sub,
                              at: s.updatedAt,
                              open: () => openSession(s.id, { from: { kind: 'project', id: p.id } }),
                            })),
                            ...autoRecent.map((x) => ({
                              key: x.id,
                              name: x.name,
                              sub: `${tr(originKey(x.entrypoint, x.handedOut))} · ${ago(l, x.lastActivity, now.value)}`,
                              at: x.lastActivity,
                              open: () => openSession(x.id, { outside: true }),
                            })),
                          ]
                            .sort((a, b) => b.at - a.at)
                            .slice(0, 50)
                            .map((x) => (
                              <ListRow
                                key={x.key}
                                leading={<span class="bt-new-dot" aria-hidden="true" />}
                                title={x.name}
                                subtitle={x.sub}
                                meta={tr('running.open')}
                                onClick={x.open}
                              />
                            ))
                        : null}
                    </>
                  ) : null}
                </Sheet>

                {showWorktrees ? (
                  <Sheet id="bt-project-worktrees" title={tr('worktree.title')} fold={fold('worktrees')} elevated={false} padded={false}>
                    {ownWts.map((w) => (
                      <WorktreeRow key={w.path} w={w} size={sizes?.worktrees[w.path] ?? null} onChange={loadWts} />
                    ))}
                    {ownWts.length === 0 ? (
                      <p class="ds-meta bt-project-empty-pad">
                        {tr(foreignWts.length ? 'worktree.noneOfBattuta' : 'projects.allInMain')}
                      </p>
                    ) : null}
                    {foreignWts.length > 0 ? (
                      <>
                        <p class="ds-meta bt-project-empty-pad">{tr('worktree.foreignTitle')}</p>
                        {foreignWts.map((w) => (
                          <WorktreeRow key={w.path} w={w} size={sizes?.worktrees[w.path] ?? null} onChange={loadWts} />
                        ))}
                      </>
                    ) : null}
                    {isOn('worktrees') ? (
                      <div class="bt-project-wt-foot">
                        <Button variant="link" type="button" ariaExpanded={!!log} onClick={() => void toggleLog()}
                        >
                          {tr(log ? 'projects.hideLog' : 'projects.showLog')}
                        </Button>
                        {log ? (
                          <div class="cleanup-log">
                            <span class="ds-meta">{tr(log.mode === 'test' ? 'projects.logTest' : 'projects.logReal')}</span>
                            {log.lines.map((x, i) => {
                              const v = logLine(x);
                              return (
                                <span key={i} class="log-line">
                                  {v.when ? <span class="ds-mono">{v.when}</span> : null}
                                  {v.when ? ' · ' : null}
                                  {v.text}
                                </span>
                              );
                            })}
                            {log.lines.length === 0 ? <span class="log-line">{tr('projects.logEmpty')}</span> : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </Sheet>
                ) : null}
              </div>

              <div class="bt-project-col-side">
                {isOn('deliverables') ? (
                  <DeliverablesSheet rows={sortedDelivs} open={isPanelOpen(p.id, 'deliverables')} fold={fold('deliverables')} onAll={() => selectTab('deliverables')} onOpen={(d) => go('project', p.id, 'document', { doc: d.id })} />
                ) : null}
                <AppProjectParts project={p} />

                {isOn('connectors') && p.exists ? (
                  <Sheet
                    title={tr('projects.panels.connectors')}
                    fold={fold('connectors')}
                    actions={
                      <Button variant="ghost" size="sm" onClick={() => go('settings', 'connectors')}>
                        {tr('connectors.projectPanelAll')}
                      </Button>
                    }
                    elevated={false}
                    padded={false}
                  >
                    {isPanelOpen(p.id, 'connectors') ? <ConnectorsProjectPanel project={p.path} /> : null}
                  </Sheet>
                ) : null}

                {routinesOn || recipesOn ? (
                  <Sheet
                    title={tr('projects.panels.automation')}
                    fold={fold('automation')}
                    actions={
                      <Button variant="ghost" size="sm" onClick={() => go(routinesOn ? 'routines' : 'recipes', undefined, undefined, { project: p.id })}>
                        {tr('projectPanel.seeAll')}
                      </Button>
                    }
                    elevated={false}
                    padded={false}
                  >
                    {routinesOn
                      ? projectRoutines.slice(0, 5).map((e) => (
                          <ListRow
                            key={e.key}
                            leading={<DesignIcon name="automate" size={14} />}
                            title={
                              <button type="button" class="bt-row-title-btn" onClick={() => go('routines', e.key, undefined, { project: p.id })}>
                                {routineName(e)}
                              </button>
                            }
                            subtitle={e.paused ? tr('projects.paused') : routineWhen(e)}
                            trailing={
                              e.cls === 'local' && !e.paused && p.exists ? (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  ai={e.routine.kind === 'ai'}
                                  disabled={launching === e.key}
                                  onClick={() => {
                                    const r = e.routine;
                                    setLaunching(e.key);
                                    void launchRoutine(r).finally(() => setLaunching(null));
                                  }}
                                >
                                  {tr('routines.runNow')}
                                </Button>
                              ) : undefined
                            }
                          />
                        ))
                      : null}
                    {recipesHere.slice(0, 3).map((r) => (
                      <ListRow
                        key={`${r.layer}:${r.name}`}
                        leading={<DesignIcon name="file-text" size={14} />}
                        title={r.title || r.name}
                        meta={r.fields.length > 0 ? tr('projectPanel.stepsN', { n: r.fields.length }) : undefined}
                        onClick={() => go('recipes', r.name, undefined, { project: p.id })}
                      />
                    ))}
                    {(routinesOn ? projectRoutines.length : 0) + recipesHere.length === 0 ? (
                      <p class="ds-meta bt-project-empty-pad">{tr('projects.noRoutines')}</p>
                    ) : null}
                  </Sheet>
                ) : null}

                {showVcs ? (
                  <Sheet
                    title={tr('tabs.git')}
                    fold={fold('versions')}
                    actions={
                      <Button variant="ghost" size="sm" onClick={() => selectTab('git')}>
                        {tr('projects.panels.seeVersions')}
                      </Button>
                    }
                    elevated={false}
                    padded={false}
                  >
                    {isPanelOpen(p.id, 'versions') ? <VersionRows projectId={p.id} tick={gitChanged} /> : null}
                  </Sheet>
                ) : null}

              </div>
            </div>
          </div>
        ) : null}

        {effectiveTab === 'sessions' ? (
          <div class="bt-project-panel-wrap">
            <ProjectSessionsList p={p} list={all} runs={runs} outside={human} automatic={autoRecent} automaticTotal={autoTotal} />
          </div>
        ) : null}

        {effectiveTab === 'files' ? (
          <div class="bt-project-panel-wrap">
            <FilesPanel key={p.id} kind="project" id={p.id} writable={p.exists} roReason={null} />
          </div>
        ) : null}

        {effectiveTab === 'deliverables' ? (
          sortedDelivs.length > 0 ? (
            <div class="bt-project-deliv-split">
              <aside class="bt-project-deliv-list" aria-label={tr('deliverables.selectListLabel')}>
                {sortedDelivs.map((d) => (
                  <ListRow
                    key={d.id}
                    selected={selectedDeliv?.id === d.id}
                    leading={<FileIcon name={d.path} image={d.kind === 'image'} size={15} />}
                    title={rowName(d)}
                    subtitle={d.sessionName ?? undefined}
                    meta={ago(l, d.at, now.value)}
                    onClick={() => go('project', p.id, 'document', { doc: d.id }, { replace: true })}
                  />
                ))}
              </aside>
              <div class="bt-project-deliv-reader">
                <DeliverableReader
                  row={selectedDeliv}
                  now={now.value}
                  showOpenChat={selectedDeliv ? hasLiveBattutaSession(selectedDeliv) : false}
                  onOpenChat={(r) => openSession(r.sessionId!, { tab: 'document', params: { doc: r.id }, from: { kind: 'project', id: p.id } })}
                />
              </div>
            </div>
          ) : (
            <div class="bt-project-summary">
              <Sheet elevated={false}>
                <p class="ds-meta">{tr('projects.deliverablesEmptyHint')}</p>
              </Sheet>
            </div>
          )
        ) : null}

        {effectiveTab === 'instructions' && showInstructions ? (
          <div class="bt-project-panel-wrap">
            <InstructionsPanel
              key={p.id}
              kind="project"
              id={p.id}
              writable={p.exists}
              onClose={() => closeInstructions('project', p.id)}
            />
          </div>
        ) : null}

        {effectiveTab === 'git' && showVcs ? (
          <div class="bt-project-panel-wrap">
            <GitPanel key={p.id} kind="project" id={p.id} writable={p.exists} roReason={null} />
          </div>
        ) : null}

        {keepTerminal ? (
          <div key="term" class="terminal-keep bt-project-panel-wrap" hidden={effectiveTab !== 'terminal'}>
            <TerminalTabs key={`t-${p.id}`} kind="project" id={p.id} />
          </div>
        ) : null}
      </div>
    </Page>
  );
}
