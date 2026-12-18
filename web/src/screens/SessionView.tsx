import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import { automationAvailable, automationTab } from '../automation.ts';
import { narrowQuery } from '../breakpoints.ts';
import type { IconName } from '../design/Icon.tsx';
import type { OriginBack } from '../session-origin.ts';
import { externalLive, projects, sessionById } from '../sessions.ts';
import { appOfSession } from '../app-kit/plugs.ts';
import { WorkspaceSplit, useIsMobile, type WorkTabItem } from '../shell/WorkspaceSplit.tsx';
import { openSession, tab, t, type Tab } from '../store.ts';
import { Dialog } from '../design/primitives.tsx';
import {
  OutsidePane,
  OutsideWorkContent,
  SessionPane,
  SessionWorkContent,
  outsideWorkTabs,
  resolveWorkTab,
  sessionWorkTabs,
  useGitRepoStatus,
  useSessionAutomationView,
  useSessionResults,
} from './SessionPane.tsx';

/** What is open in the piece: a Battuta session, one of outside Battuta, or nothing. */
export type SessionTarget = { kind: 'session'; id: string } | { kind: 'outside'; id: string } | null;

export interface SessionCanvas {
  /** The element's own tabs (Vista · Editar), by their labels. */
  tabs: readonly { value: string; label: string }[];
  active: string;
  onSelect: (value: string) => void;
  /** What that tab shows: the element's document, or its form (4B). */
  render: (value: string) => ComponentChildren;
  /** On a phone, a sheet from the bottom over the chat instead of a pane in its place, with this name (a flow's drawing). */
  sheet?: { title: string };
  /** A card asked to see it: each new number opens it again (its sheet, on a phone). */
  ask?: number;
}

export interface SessionViewProps {
  /** The session (or outside session) the caller wants open; null shows `empty`. */
  target: SessionTarget;
  /** A draft of the element this session was opened from: its canvas instead of the session's tabs. */
  canvas?: SessionCanvas | null;
  /**
   * The column beside it (the Bandeja, a project's sessions), with what is open: the caller marks
   * its row with it. Without a list, the chat and the canvas take the room.
   */
  list?: (target: SessionTarget) => ComponentChildren;
  /** «‹ origin», also the phone's arrow: the section this session was opened from (4C). */
  back?: OriginBack;
  /** Writes the canvas tab in the address (`#/session/<id>/<tab>`, keeping `from`); false in embeds. */
  syncRoute?: boolean;
  /** The chat asked for another session (a child, the coordinator, «Siguiente»). */
  onOpenSession: (id: string, fromTurn?: boolean) => void;
  /** The chat handed a session out to the IDE or the terminal. */
  onOpenOutside?: (id: string) => void;
  /** The session left (deleted, handed out with no place): the caller decides where to go. */
  onGone: (projectId?: string | null) => void;
  /** «Volver a Te toca» (the next bar): the caller's list owns that place. */
  onBackToTurn?: () => void;
  /** The right side with nothing open: the Bandeja's empty pane, the Asistente, a turn's detail. */
  empty?: ComponentChildren;
  /** With no target, a phone shows `empty` instead of the list (the Asistente, a turn's detail). */
  emptyOnPhone?: boolean;
  /** «A session was opened» (a row, the Asistente, «Siguiente»): every opening is an event, even the
   * same one again, so the phone goes back to its chat and the canvas closes. */
  openSeq?: number;
  /** A work canvas opened or closed: the caller's own shortcuts stay still while it covers the list. */
  onWorkOpen?: (open: boolean) => void;
  /** «Siguiente» keeps its J; false where the list beside it owns J and K (Sesiones' column). */
  nextKeys?: boolean;
}

/**
 * A session as a piece (4C): the chat, its work canvas, the tabs in the address and the phone's
 * pane, which the Bandeja, a project, Automatizar or Entregables open with or without their list.
 */
export function SessionView({
  target,
  canvas = null,
  list,
  back,
  syncRoute = true,
  onOpenSession,
  onOpenOutside,
  onGone,
  onBackToTurn,
  empty,
  emptyOnPhone,
  openSeq = 0,
  onWorkOpen,
  nextKeys = true,
}: SessionViewProps): VNode {
  const tr = t.value;
  const targetKey = target ? `${target.kind}:${target.id}` : null;

  /** A session of an app's project opens with the app's panel beside the chat on a desktop, when the app asks so. */
  const appTabFor = (open: SessionTarget): Tab | null => {
    if (!open || open.kind !== 'session') return null;
    if (typeof matchMedia === 'function' && matchMedia(narrowQuery).matches) return null;
    return appOfSession(sessionById(open.id))?.session?.panel?.opensBeside ? 'app' : null;
  };
  /** «Automatizar» opens by itself on a desktop when a draft waits for this session (D9, U5). */
  const autoAsked = (open: SessionTarget): boolean => {
    if (!open || open.kind !== 'session') return false;
    if (typeof matchMedia === 'function' && matchMedia(narrowQuery).matches) return false;
    return automationTab.value?.sessionId === open.id && automationTab.value.tab === 'automate';
  };
  /** What opens by itself beside the chat: «Automatizar» when it was asked for, else an app's panel. */
  const autoTabFor = (open: SessionTarget): Tab | null => (autoAsked(open) ? 'automate' : appTabFor(open));

  // The canvas tab belongs to the session it was opened for: while the target changes, what was
  // open for the last one is not drawn for this one (not even for a frame).
  const [tabs, setTabsState] = useState<{ for: string | null; tab: Tab | null }>(() => ({
    for: targetKey,
    tab: target ? (syncRoute && tab.value !== 'chat' ? tab.value : autoTabFor(target)) : null,
  }));
  const workTab = tabs.for === targetKey ? tabs.tab : null;
  const workTabRef = useRef<Tab | null>(workTab);
  workTabRef.current = workTab;
  const setWorkTab = (next: Tab | null) => setTabsState({ for: targetKey, tab: next });

  // «Ampliar» is of the session, not of the tab: changing tabs keeps it; another session starts whole.
  const [fullscreen, setFullscreenState] = useState<{ for: string | null; on: boolean }>({ for: targetKey, on: false });
  const workFullscreen = fullscreen.for === targetKey ? fullscreen.on : false;
  const setWorkFullscreen = (on: boolean) => setFullscreenState({ for: targetKey, on });

  const [mobilePane, setMobilePane] = useState<'inbox' | 'work' | 'chat'>(() => {
    if (target) return syncRoute && tab.value !== 'chat' ? 'work' : 'chat';
    return list && !emptyOnPhone ? 'inbox' : 'chat';
  });
  const lastOpen = useRef(openSeq);

  // A session arrives (a row, a link, «Siguiente»), the same one is opened again, or the address
  // names another tab: the canvas follows it, and the phone starts at the chat (or at the canvas
  // the address asks for). An opening event always starts at the chat and with no canvas.
  useLayoutEffect(() => {
    const opened = openSeq !== lastOpen.current;
    lastOpen.current = openSeq;
    if (!target) return;
    const addressTab = syncRoute && tab.value !== 'chat' ? tab.value : null;
    // The element canvas has no tab of its own in the address: «Automatizar» asks for its Editar; any
    // other session tab (Git, Instrucciones…) leaves it and opens that tab of the session.
    if (canvas && addressTab) {
      if (addressTab === 'automate') { setLeftCanvas(false); setCanvasOpen(true); canvas.onSelect('edit'); }
      else setLeftCanvas(true);
    }
    setWorkTab(opened ? appTabFor(target) : addressTab ?? autoTabFor(target));
    setMobilePane(!opened && addressTab ? 'work' : 'chat');
  }, [targetKey, openSeq, syncRoute, syncRoute ? tab.value : null]);

  // An app's session known only once the sessions and projects arrive (a reload, a direct address):
  // its panel opens beside the chat then, unless something is open already. Closing it keeps it closed.
  const appNow = appTabFor(target);
  useEffect(() => {
    if (appNow && !workTabRef.current && !(syncRoute && tab.value !== 'chat')) setWorkTab(appNow);
  }, [targetKey, appNow]);

  // Another session: «Ampliar» does not follow it.
  useLayoutEffect(() => {
    setFullscreenState({ for: targetKey, on: false });
  }, [targetKey]);

  // «Automatizar» put in front by itself (D9 on arrival, U5): never in place of another tab open.
  // With the element's canvas in front, the draft is already its Vista: the person's own «Automatizar»
  // request (a tab of the session) is what takes it to Editar, in `selectWork`.
  // Only when it was asked for: an app's own tab is no request for «Automatizar», which would take
  // its place while the session's tab is not set yet.
  useEffect(() => {
    if (!autoAsked(target) || canvas) return;
    setWorkTab(workTabRef.current && workTabRef.current !== 'automate' ? workTabRef.current : 'automate');
  }, [automationTab.value, targetKey]);

  // A phone with nothing open: the list or what the caller put in its place. The canvas closes with
  // the session it belonged to.
  useEffect(() => {
    if (target) return;
    setWorkTab(null);
    setWorkFullscreen(false);
    setMobilePane(list && !emptyOnPhone ? 'inbox' : 'chat');
  }, [!!target, !!list, !!emptyOnPhone]);

  const activeSession = target?.kind === 'session' ? sessionById(target.id) : undefined;
  const sessionProject = activeSession
    ? projects.value.find((p) => p.path === activeSession.projectPath) ?? null
    : null;
  const outsideProjectId =
    target?.kind === 'outside'
      ? projects.value.find((p) => {
          const ext = externalLive.value.find((x) => x.id === target.id);
          return ext ? p.path === ext.cwd || ext.cwd.startsWith(`${p.path}/`) : false;
        })?.id ?? null
      : null;

  const gitStatus = useGitRepoStatus(
    target?.kind === 'session' && activeSession ? 'session' : target?.kind === 'outside' ? 'outside' : null,
    target?.kind === 'session' ? activeSession?.id ?? null : target?.kind === 'outside' ? target.id : null,
    target?.kind === 'session' ? sessionProject?.id ?? null : outsideProjectId,
  );
  const results = useSessionResults(activeSession);
  const sessionDelivs = results.rows;
  const autoView = useSessionAutomationView(activeSession);

  // A canvas of the element a session was opened from (4B): its own tabs replace the session's, and
  // its × (or its menu) hides it, leaving the chat with the tabs to bring it back. Another session tab
  // (Git, Instrucciones…) asks to leave the element canvas: the session's own tab opens, with its origin.
  const [canvasOpen, setCanvasOpen] = useState(true);
  const [leftCanvas, setLeftCanvas] = useState(false);
  useEffect(() => { setCanvasOpen(true); setLeftCanvas(false); }, [targetKey]);
  const usingCanvas = !!canvas && !leftCanvas && canvasOpen;
  const canvasTabs: Tab[] = canvas ? canvas.tabs.map((_, i) => (i === 0 ? 'document' : 'files')) : [];
  const canvasActive: Tab | null = canvas
    ? canvas.tabs.findIndex((x) => x.value === canvas.active) <= 0 ? 'document' : 'files'
    : null;

  const workTabs: WorkTabItem[] =
    canvas && !leftCanvas
      ? canvas.tabs.map((x, i) => ({ id: canvasTabs[i]!, label: x.label, icon: (i === 0 ? 'deliverables' : 'pencil') as IconName }))
      : target?.kind === 'session' && activeSession
        ? sessionWorkTabs(activeSession, {
            gitRepo: gitStatus.isRepo,
            gitChanged: gitStatus.changed,
            delivCount: results.delivCount,
            hasHistory: results.hasHistory,
            active: workTab,
          })
        : target?.kind === 'outside'
          ? outsideWorkTabs(gitStatus.isRepo)
          : [];
  const isMobile = useIsMobile();
  // A canvas that is a sheet on a phone opens over the chat; the chat stays the pane.
  const sheetCanvas = !!canvas?.sheet && isMobile;
  const [sheetOpen, setSheetOpen] = useState(false);
  useEffect(() => { setSheetOpen(false); }, [targetKey]);
  const lastAsk = useRef(canvas?.ask ?? 0);
  useEffect(() => {
    const asked = canvas?.ask ?? 0;
    if (asked === lastAsk.current) return;
    lastAsk.current = asked;
    if (!canvas) return;
    if (sheetCanvas) { setSheetOpen(true); return; }
    setLeftCanvas(false);
    setCanvasOpen(true);
    canvas.onSelect(canvas.tabs[0]?.value ?? 'vista');
  }, [canvas?.ask]);
  const effectiveWork = canvas && !leftCanvas ? (canvasOpen && !sheetCanvas ? canvasActive : null) : resolveWorkTab(workTab, workTabs, gitStatus.isRepo);
  // The work tabs are drawn once: above the work canvas when it sits beside the chat; otherwise
  // (no canvas, or a phone showing the chat alone) the chat header carries them to open it.
  const canvasBeside = effectiveWork !== null && !isMobile;

  useEffect(() => { onWorkOpen?.(effectiveWork !== null); }, [effectiveWork !== null]);

  const syncTab = (nextTab: Tab, force = false) => {
    // The element's canvas is not a tab of the session: its address stays the session's own, with its
    // origin. `force`: coming back to it from a session tab, the tab in the address goes.
    if (!target || !syncRoute || (canvas && !force)) return;
    openSession(target.id, { tab: nextTab, outside: target.kind === 'outside' });
  };

  const selectWork = (nextTab: Tab) => {
    if (canvas) {
      if (nextTab === 'chat') {
        setCanvasOpen(false);
        setMobilePane('chat');
        return;
      }
      if (nextTab === 'document' && sheetCanvas) { setSheetOpen(true); return; }
      // The canvas' own two tabs: Vista and Editar (its second tab is drawn as «Editar»).
      if (nextTab === 'document') {
        setLeftCanvas(false);
        setCanvasOpen(true);
        setMobilePane('work');
        canvas.onSelect(canvas.tabs[0]?.value ?? 'vista');
        syncTab('chat', true);
        return;
      }
      if (nextTab === 'files' || nextTab === 'automate') {
        setLeftCanvas(false);
        setCanvasOpen(true);
        setMobilePane('work');
        canvas.onSelect(canvas.tabs[1]?.value ?? 'edit');
        syncTab('chat', true);
        return;
      }
      // Any other tab of the session asks for its own content: the element canvas gives way, and the
      // address keeps where the session came from.
      setLeftCanvas(true);
      setWorkTab(nextTab);
      setMobilePane('work');
      if (target) openSession(target.id, { tab: nextTab, outside: target.kind === 'outside' });
      return;
    }
    if (target?.kind === 'session') {
      automationTab.value = { sessionId: target.id, tab: nextTab === 'automate' ? 'automate' : 'session' };
    }
    if (nextTab === 'chat') {
      setWorkTab(null);
      setWorkFullscreen(false);
      setMobilePane('chat');
      syncTab('chat');
      return;
    }
    setWorkTab(nextTab);
    setMobilePane('work');
    syncTab(nextTab);
  };

  const closeWork = () => {
    if (usingCanvas) {
      setCanvasOpen(false);
      setWorkFullscreen(false);
      setMobilePane('chat');
      return;
    }
    if (target?.kind === 'session') {
      automationTab.value = { sessionId: target.id, tab: 'session' };
    }
    setWorkTab(null);
    setWorkFullscreen(false);
    setMobilePane('chat');
    syncTab('chat');
  };

  const workSlot = !usingCanvas ? (effectiveWork && target?.kind === 'session' && activeSession ? (
      <SessionWorkContent
        session={activeSession}
        activeWork={effectiveWork}
        deliverables={sessionDelivs}
        autoView={autoView}
        onCloseWork={closeWork}
        onToggleFullscreen={() => setWorkFullscreen(!workFullscreen)}
      />
    ) : effectiveWork && target?.kind === 'outside' ? (
      <OutsideWorkContent outsideId={target.id} activeWork={effectiveWork} />
    ) : null) : (
    <div class="bt-session-canvas">{canvas!.render(canvas!.active)}</div>
  );

  const chatSlot =
    !target ? (
      empty
    ) : target.kind === 'session' ? (
      <SessionPane
        sessionId={activeSession?.id ?? target.id}
        activeWork={effectiveWork}
        workTabs={workTabs}
        canvasBeside={canvasBeside}
        splitNarrow={effectiveWork !== null}
        onSelectWork={selectWork}
        onOpenSession={onOpenSession}
        onHandedOut={(id) => onOpenOutside?.(id)}
        onBackToTurn={onBackToTurn}
        onMobileInbox={back ? undefined : list ? () => setMobilePane('inbox') : undefined}
        back={back}
        nextKeys={nextKeys}
      />
    ) : target.kind === 'outside' ? (
      <OutsidePane
        outsideId={target.id}
        activeWork={effectiveWork}
        workTabs={workTabs}
        canvasBeside={canvasBeside}
        onSelectWork={selectWork}
        onAdopted={onOpenSession}
        onDeleted={(pid) => onGone(pid)}
        onMobileInbox={back ? undefined : list ? () => setMobilePane('inbox') : undefined}
        back={back}
      />
    ) : (
      <div class="bt-empty-pane" role="status">
        <p class="ds-meta">{tr('session.loading')}</p>
      </div>
    );

  const split = (
    <WorkspaceSplit
      inbox={list ? list(target) : null}
      work={workSlot}
      chat={chatSlot}
      workTabs={workTabs}
      activeWork={effectiveWork}
      onSelectWork={selectWork}
      onCloseWork={closeWork}
      fullscreen={workFullscreen}
      onToggleFullscreen={() => setWorkFullscreen(!workFullscreen)}
      isMobile={isMobile}
      mobilePane={mobilePane}
      onBackToChat={() => setMobilePane('chat')}
      noList={!list}
    />
  );
  if (!sheetCanvas || !sheetOpen) return split;
  return (
    <>
      {split}
      <Dialog title={canvas!.sheet!.title} onClose={() => setSheetOpen(false)} size="wide" class="fv-step-dialog bt-canvas-sheet">
        {canvas!.render(canvas!.active)}
      </Dialog>
    </>
  );
}
