import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { api } from '../api.ts';
import { attention } from '../attention.ts';
import {
  automationAsked,
  automationAvailable,
  automationCreated,
  automationUnseenOf,
  automationViews,
  openTrialSession,
} from '../automation.ts';
import { EditButton } from '../builder/PieceChange.tsx';
import { Composer } from '../components/composer/Composer.tsx';
import { switchWaitsOnTasks } from '../components/composer/session-state.ts';
import { QueueList, SessionStatus } from '../components/SessionQueue.tsx';
import { ChatView, FlowProposalCard, openChatFind } from '../components/chat/index.ts';
import { MenuItems, type MenuEntry } from '../components/Menu.tsx';
import { PlaceWaitBanner } from '../components/PlaceWait.tsx';
import { ProposalCard } from '../components/ProposalCard.tsx';
import { SessionName } from '../components/SessionActions.tsx';
import { CutStrip, OrphanStrip } from '../components/SessionLifeStrips.tsx';
import { SessionProposalCard } from '../components/SessionProposalCard.tsx';
import { SkillProposalCard } from '../components/SkillProposalCard.tsx';
import { StartupNotice } from '../components/StartupNotice.tsx';
import { BannerBar, Button, PopoverMenu, StatusBadge } from '../design/primitives.tsx';
import { GitPill, GitPillPanel, gitPillShort, useGitPill } from '../components/GitPill.tsx';
import { useHeadFit } from './session-head-fit.ts';
import { TaskStrip } from './session-tasks.tsx';
import { appOfSession } from '../app-kit/plugs.ts';
import { AppPart } from '../app-kit/guard.tsx';
import { FlowDrawingStrip } from '../components/flow-draft/index.ts';
import { OriginBackMark } from '../components/OriginBackMark.tsx';
import { TaskFromSessionPanel } from './TaskFromSessionPanel.tsx';
import { libraryProposals, libraryView, loadLibrary } from '../library.ts';
import { isOn, officeKey } from '../modules.ts';
import { pendingProposals } from '../pending-proposals.ts';
import { shownPlace } from '../place.ts';
import { routinesView } from '../routines.ts';
import { sessionProposals } from '../session-proposals.ts';
import { sessionDone, sessionLaterDone } from '../session-turn-actions.ts';
import {
  chats,
  isBusy,
  loadChat,
  showChat,
  projects,
  sessionById,
  sessions,
  sessionsLoaded,
} from '../sessions.ts';
import { DetailsDrawer } from '../shell/DetailsDrawer.tsx';
import { useIsMobile, type WorkTabItem } from '../shell/WorkspaceSplit.tsx';
import type { OriginBack } from '../session-origin.ts';
import { appState, chatAnchor, go, now, t, type Tab } from '../store.ts';
import { showToast } from '../toast.ts';
import { setAsideOnLeave } from '../turn-blocks.ts';
import { SessionHead, modelOf, NAME_KEPT, stateChip } from './session-pane/head.tsx';
import { SessionPick, TrialOwnerAway } from './session-pane/pick.tsx';
import { termOpen, type MenuView } from './session-pane/shared.ts';
import { AutomationMarks, CapStrip, FinishedCard, NextBar, RemoteChip, ScheduledStrip } from './session-pane/strips.tsx';
import { useAutomateArrival } from './session-pane/automate-arrival.ts';
import { useAutomationLock } from './session-pane/automation-lock.ts';
import { useLeaveMarks } from './session-pane/leave-marks.ts';
import { sessionMenuItems, withGitEntry, type SessionMenuContext } from './session-pane/menu.ts';
import { useSessionAutomationView } from './session-pane/hooks.ts';
import { useSessionKeys } from './session-pane/session-keys.ts';
import './workspace.css';

export { useSessionAutomationView, useSessionDeliverables, useSessionResults } from './session-pane/hooks.ts';
export { OutsidePane, OutsideWorkContent, outsideSummary, outsideWorkTabs } from './session-pane/outside.tsx';
export { SessionWorkContent, resolveWorkTab, sessionWorkTabs, useGitRepoStatus } from './session-pane/work-tabs.tsx';

/** Live Battuta session chat pane with full header actions, `DetailsDrawer`, `···` menu, and the session's `Composer`. */
export function SessionPane({
  sessionId,
  activeWork,
  workTabs,
  canvasBeside = false,
  splitNarrow,
  onSelectWork,
  onOpenSession,
  onHandedOut,
  onBackToTurn,
  onMobileInbox,
  back,
  nextKeys = true,
}: {
  sessionId: string;
  activeWork: Tab | null;
  workTabs: readonly WorkTabItem[];
  /**
   * The work canvas sits beside the chat (desktop): it carries the tabs, drawn once, and the header
   * keeps only the session's name, state, meta and actions (the project goes to the title's tooltip).
   */
  canvasBeside?: boolean;
  splitNarrow: boolean;
  onSelectWork: (tab: Tab) => void;
  onOpenSession: (id: string, fromTurn?: boolean) => void;
  onHandedOut?: (outsideId: string) => void;
  onBackToTurn?: () => void;
  onMobileInbox?: () => void;
  /** The session was opened from outside the Bandeja (4C): «‹ origin», also the phone's arrow. */
  back?: OriginBack;
  /** «Siguiente» keeps its J: false where the list beside the chat owns J and K. */
  nextKeys?: boolean;
}): VNode {
  const tr = t.value;
  const s = sessionById(sessionId);
  const items = chats.value[sessionId];
  const [answered, setAnswered] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [menu, setMenu] = useState<MenuView | null>(null);
  const phone = useIsMobile();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [taskPanel, setTaskPanel] = useState(false);
  const paneRef = useRef<HTMLElement>(null);
  // Git in the header: a short pill on the second line, or with no room there the first entry of «···».
  const git = useGitPill(s);
  const head = useHeadFit(`${!!s}|${canvasBeside ? '' : workTabs.map((w) => `${w.id}:${w.badge ?? 0}`).join(',')}|${activeWork}|${git ? gitPillShort(git.w, tr) : ''}|${appState.value?.lang}`);
  // Nothing left to bring in while its view of «···» is open: the menu closes, never an empty dialog.
  useEffect(() => { if (menu === 'git' && !git) setMenu(null); }, [menu, !!git]);

  // Opened from outside the Bandeja (4C): the keyboard starts at the session's title, the way a
  // page's focus goes to what it opened (and back to the origin when «‹» is pressed).
  // With the list beside it (Sesiones' column), the keyboard stays in the list.
  useEffect(() => {
    if (!back || back.beside || !s) return;
    paneRef.current?.querySelector<HTMLElement>('.session-name .name-btn')?.focus({ preventScroll: true });
  }, [sessionId, !!back, !!s]);

  useEffect(() => {
    setAnswered(null);
    setMenu(null);
    setLoadError(false);
    // On screen, whatever the address: a refresh (reconnect, restart) fetches this chat again.
    const hide = showChat(sessionId);
    void loadChat(sessionId).then(
      () => setLoadError(false),
      () => setLoadError(true),
    );
    return () => {
      hide();
      termOpen.delete(sessionId);
    };
  }, [sessionId]);

  const autoOn = !!s && automationAvailable(s);
  const autoView = useSessionAutomationView(s);

  useAutomationLock(s, sessionId, items);

  const libraryOn = isOn('library');
  useEffect(() => {
    if (libraryOn && !libraryView.value) void loadLibrary().catch(() => {});
  }, [libraryOn]);

  // E7: A draft's trial redirects to the session whose draft it runs, on its Automate panel.
  const trialOwner = s?.automation?.role === 'trial' ? s.automation.sessionId : null;
  const ownerKnown = !!trialOwner && !!sessionById(trialOwner);
  useEffect(() => {
    if (s && trialOwner && ownerKnown) openTrialSession(s, true);
  }, [sessionId, trialOwner, ownerKnown]);

  useAutomateArrival(s, autoOn, autoView, activeWork);

  useLeaveMarks(s, sessionId);

  useSessionKeys(s);

  // A draft's trial is shown in the session whose draft it runs; if that one is in the trash or gone, it says where.
  if (trialOwner && !ownerKnown) return <TrialOwnerAway owner={trialOwner} />;
  if (s?.automation?.role === 'trial') return <></>;
  if (!s) {
    return (
      <section class="bt-session-pane">
        {back || onMobileInbox ? <SessionHead title={<OriginBackMark back={back} onMobileInbox={onMobileInbox} />} /> : null}
        <div class="bt-empty-pane" role="status">
          <p class="ds-meta">{tr(sessionsLoaded.value ? 'session.notFound' : 'session.loading')}</p>
        </div>
      </section>
    );
  }

  const project = projects.value.find((x) => x.path === s.projectPath);
  const routine = s.routineId ? routinesView.value.routines.find((x) => x.id === s.routineId) : undefined;
  const coordinator = s.parentId ? sessions.value.find((x) => x.id === s.parentId) : undefined;
  const badge = stateChip(s, phone);
  const working = s.status === 'open' && (s.state === 'running' || s.state === 'starting');
  const writable = s.status === 'open' && s.state !== 'orphan' && !s.alsoOutside;
  const readOnly = s.state === 'orphan' ? tr('session.phOrphan') : s.alsoOutside ? tr('session.phAlsoOutside') : null;
  const stoppedHeld = s.status === 'open' && !isBusy(s) && s.queue.some((q) => q.held && q.heldBy === 'stop');
  const metaText = [
    routine ? tr('session.runOf', { name: routine.name }) : '',
    shownPlace(s) ? tr(officeKey('session.where', 'session.whereOffice'), { place: shownPlace(s) }) : '',
    modelOf(s),
    tr(`modes.${s.permissionMode}` as Key).toLowerCase(),
  ]
    .filter(Boolean)
    .join(' · ');

  const openAutomate = (created = false) => {
    automationAsked.value = { ...automationAsked.value, [s.id]: true };
    onSelectWork('automate');
    if (created) automationCreated.value = s.id;
  };

  const waitingProp = pendingProposals(s.id, items ?? []);
  const waitingPropLabel =
    waitingProp.length === 1
      ? tr('session.proposalsOne')
      : tr('session.proposalsMany', { n: waitingProp.length });
  const autoDraft = automationViews.value[s.id]?.draft;
  const autoUnseen = automationUnseenOf(s);
  const expired = attention(sessions.value, now.value).expired.has(s.id);
  // A turn that ended well is «para ver»: the chat being read says it, no strip over it does.
  const toSee = setAsideOnLeave(s, expired);
  const menuItems = (): MenuEntry[] => {
    const ctx: SessionMenuContext = { s, tr, routine, coordinator, toSee, phone, openAutomate, onSelectWork, onOpenSession, onHandedOut, openTaskPanel: () => setTaskPanel(true), setMenu };
    return withGitEntry(sessionMenuItems(ctx), git, head.fit.gitInMenu, tr, () => setMenu('git'));
  };
  const panel = menu && menu !== 'main' ? menu : null;

  return (
    <section class="bt-session-pane" aria-label={s.name} ref={paneRef}>
      <SessionHead
        headRef={head.ref}
        titleTip={`${project?.name ?? s.projectPath.split(/[\\/]/).pop()} / ${s.name}`}
        longName={s.name.length > NAME_KEPT}
        fit={head.fit}
        title={
          <>
            <OriginBackMark back={back} onMobileInbox={onMobileInbox} />
            {canvasBeside || (back?.projectId && project?.id === back.projectId) ? null : project ? (
              <button type="button" class="bt-session-crumb bt-session-project" title={project.name} onClick={() => go('project', project.id)}>
                {project.name} /
              </button>
            ) : (
              <span class="ds-meta bt-session-project">{s.projectPath.split(/[\\/]/).pop()} /</span>
            )}
            <SessionName s={s} />
            <AutomationMarks s={s} onOpenAutomate={() => openAutomate(true)} />
            <StatusBadge tone={badge.tone} dot pulse={badge.pulse}>
              <span class="bt-session-state" title={badge.text}>{badge.text}</span>
            </StatusBadge>
            <RemoteChip s={s} />
          </>
        }
        context={[
          <span class="ds-meta bt-session-meta" title={metaText}>{metaText}</span>,
          coordinator ? (
            <Button variant="link" class="bt-session-child-of" type="button" onClick={() => onOpenSession(coordinator.id)}
            >
              {tr('session.childOfShort', { name: coordinator.name })}
            </Button>
          ) : null,
          s.origin === 'routine' && routine && isOn('routines') ? (
            <EditButton
              target={{ kind: 'routine', id: routine.id, name: routine.name }}
            />
          ) : null,
        ]}
        tabs={canvasBeside ? null : { items: workTabs, active: activeWork, onSelect: onSelectWork }}
        git={git ? <GitPill git={git} short away={head.fit.gitInMenu} onOpenGit={() => onSelectWork('git')} /> : null}
        actions={
          <>
            {/* The strip over the chat has «Retomar»; one that did not start has its own notice there, without it. */}
            {s.status !== 'open' && s.state !== 'orphan' && s.startup ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => void (s.status === 'archived' ? api.unarchive(s.id) : api.reopen(s.id))}
              >
                {tr('life.reopen')}
              </Button>
            ) : null}
            {working ? (
              <Button
                variant="danger"
                size="sm"
                title={tr('session.stopHint')}
                onClick={() => void api.interrupt(s.id)}
              >
                {tr('session.stop')}
              </Button>
            ) : null}
            {phone ? null : (
              <Button
                variant="ghost"
                size="sm"
                icon="search"
                class="bt-session-find-btn"
                ariaLabel={tr('session.find.open')}
                tip={tr('session.find.open')}
                onClick={() => openChatFind(s.id)}
              />
            )}
            <Button
              variant="ghost"
              size="sm"
              icon="info"
              active={detailsOpen}
              ariaLabel={tr('inbox.detailsButton')}
              tip={tr('inbox.detailsButton')}
              onClick={() => setDetailsOpen((v) => !v)}
            />
            <PopoverMenu
              open={!!menu}
              onClose={() => setMenu(null)}
              align="right"
              role={panel ? 'dialog' : 'menu'}
              label={tr(panel === 'git' ? officeKey('tabs.gitTitle', 'tabs.gitTitleOffice') : panel === 'reply-to' ? 'life.replyToTitle' : panel ? 'life.coordinateTitle' : 'life.menu')}
              class={`bt-session-menu${panel ? ' pick-menu' : ''}`}
              trigger={
                <Button
                  variant="ghost"
                  size="sm"
                  icon="more"
                  class="bt-session-more-btn"
                  ariaLabel={tr('life.menu')}
                  ariaExpanded={!!menu}
                  ariaHaspopup="menu"
                  onClick={() => setMenu((cur) => (cur ? null : 'main'))}
                />
              }
            >
              {panel === 'git' ? (
                git ? <GitPillPanel git={git} onOpenGit={() => onSelectWork('git')} close={() => setMenu(null)} /> : null
              ) : panel ? (
                <SessionPick
                  key={panel}
                  s={s}
                  view={panel}
                  back={() => setMenu('main')}
                  close={() => setMenu(null)}
                />
              ) : (
                <MenuItems key="main" items={menuItems()} close={() => setMenu(null)} />
              )}
            </PopoverMenu>
          </>
        }
      />

      <div class="bt-session-banners">
        {s.state === 'orphan' ? <OrphanStrip key={`orphan-${s.id}`} s={s} /> : null}
        {s.status !== 'open' && s.state !== 'orphan' ? (
          s.startup ? (
            <StartupNotice
              view={appState.value?.startup ?? null}
              code={s.startup.code}
              vars={s.startup.vars}
              sessionId={s.id}
              where="session"
            />
          ) : (
            <BannerBar
              tone="neutral"
              action={
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void (s.status === 'archived' ? api.unarchive(s.id) : api.reopen(s.id))}
                >
                  {tr('life.reopen')}
                </Button>
              }
            >
              {tr(s.status === 'archived' ? 'life.archivedChip' : 'state.closedShort')}
            </BannerBar>
          )
        ) : null}
        {((app) => (app?.session?.banner ? <AppPart app={app.id} what="banner"><app.session.banner session={s} /></AppPart> : null))(appOfSession(s))}
        {s.alsoOutside ? <BannerBar tone="amber">{tr(officeKey('life.alsoOutside', 'life.alsoOutsideOffice'))}</BannerBar> : null}
        {s.placeWait ? <PlaceWaitBanner s={s} /> : null}
        {s.interrupted !== null ? <CutStrip s={s} /> : null}
        {s.status === 'open' && s.unseen && !s.asks.length && s.interrupted === null && !toSee ? (
          <BannerBar
            tone="amber"
            action={
              <Button variant="ghost" size="sm" onClick={() => void sessionDone(s)}>
                {tr('card.done')}
              </Button>
            }
          >
            {tr('inbox.turnWaitBanner')}
          </BannerBar>
        ) : null}
        {s.unansweredSince !== null ? (
          <BannerBar
            tone="neutral"
            action={
              <Button variant="ghost" size="sm" onClick={() => void sessionLaterDone(s)}>
                {tr('card.done')}
              </Button>
            }
          >
            {tr('inbox.turnLaterBanner')}
          </BannerBar>
        ) : null}
        <TaskStrip s={s} />
      </div>

      <div class="bt-session-chat-body">
        {loadError && items === undefined ? (
          <p class="error session-load-error" role="alert">
            {tr('session.chatLoadFailed')}
          </p>
        ) : (
          <ChatView
            key={s.id}
            find
            items={items ?? []}
            loading={items === undefined}
            cwd={s.cwd}
            projectPath={s.projectPath}
            sessionId={s.id}
            asks={s.asks}
            model={modelOf(s)}
            provider={s.provider}
            onAnswered={() => setAnswered(s.id)}
            tail={
              <>
                {routinesView.value.proposals
                  .filter(
                    (p) =>
                      p.sessionId === s.id &&
                      !(items ?? []).some((i) => i.kind === 'proposal' && i.id === p.id),
                  )
                  .map((p) => (
                    p.draft.kind === 'flow'
                      ? <FlowProposalCard key={p.id} item={{ kind: 'proposal', id: p.id, routine: p.draft, status: 'waiting' }} sessionId={s.id} />
                      : <ProposalCard key={p.id} item={{ kind: 'proposal', id: p.id, routine: p.draft, status: 'waiting' }} sessionId={s.id} />
                  ))}
                {(isOn('library') ? libraryView.value?.proposals ?? libraryProposals.value ?? [] : [])
                  .filter(
                    (p) =>
                      p.sessionId === s.id &&
                      !(items ?? []).some((i) => i.kind === 'skill-proposal' && i.id === p.id),
                  )
                  .map((p) => (
                    <SkillProposalCard
                      key={p.id}
                      item={{ kind: 'skill-proposal', id: p.id, skill: p.draft, status: 'waiting' }}
                      sessionId={s.id}
                    />
                  ))}
                {(sessionProposals.value ?? [])
                  .filter(
                    (p) =>
                      p.sessionId === s.id &&
                      !(items ?? []).some((i) => i.kind === 'session-proposal' && i.id === p.id),
                  )
                  .map((p) => (
                    <SessionProposalCard
                      key={p.id}
                      item={{ kind: 'session-proposal', id: p.id, draft: p.draft, status: 'waiting' }}
                      sessionId={s.id}
                    />
                  ))}
                {answered === s.id ? (
                  <NextBar s={s} onOpenSession={onOpenSession} onBackToTurn={onBackToTurn} keys={nextKeys} />
                ) : null}
                <FinishedCard s={s} onSeeChanges={onSelectWork} />
                {/* The waiting messages, open, at the end of the chat: only the chat scrolls. */}
                <QueueList key={`queue-${s.id}`} s={s} />
              </>
            }
          />
        )}
      </div>

      <div class="bt-session-composer-area">
        {switchWaitsOnTasks(s) ? (
          <BannerBar
            tone="amber"
            action={
              <Button
                size="sm"
                onClick={() =>
                  void Promise.all(s.tasks.map((task) => api.stopTask(s.id, task.id))).catch(() =>
                    showToast(tr('files.failed', { detail: '' })),
                  )
                }
              >
                {tr('session.switchStopTasks')}
              </Button>
            }
          >
            {tr('session.switchWaits')}
          </BannerBar>
        ) : null}
        {waitingProp.length > 0 ? (
          <BannerBar tone="accent" class="proposals-line">
            <Button variant="link" type="button" onClick={() => {
                chatAnchor.value = { sessionId: s.id, itemId: waitingProp[0]!.id };
              }}
            >
              {waitingPropLabel}
            </Button>
          </BannerBar>
        ) : null}
        {autoDraft && autoUnseen > 0 ? (
          <BannerBar
            tone="accent"
            action={
              <Button size="sm" onClick={() => openAutomate()}>
                {tr('session.seeDraft')}
              </Button>
            }
          >
            {tr('session.automationLine')}
          </BannerBar>
        ) : null}
        <FlowDrawingStrip s={s} />
        <CapStrip key={`cap-${s.id}`} s={s} />
        <ScheduledStrip s={s} />
        {/* What happens now and what waits, in one line right above the box. */}
        <SessionStatus key={s.id} s={s} stoppedHeld={stoppedHeld} />
        <Composer key={s.id} mode="session" session={s} splitNarrow={splitNarrow} readOnly={readOnly} />
      </div>

      <DetailsDrawer session={s} items={items ?? []} open={detailsOpen} onClose={() => setDetailsOpen(false)} />
      {taskPanel ? <TaskFromSessionPanel session={s} items={items} onClose={() => setTaskPanel(false)} /> : null}
    </section>
  );
}

export { stateChip };
