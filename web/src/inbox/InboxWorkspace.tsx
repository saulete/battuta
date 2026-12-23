import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { FlowCardView } from '../../../src/shared/api.ts';
import { api, ApiError } from '../api.ts';
import { answerShortcut } from '../components/AskCard.tsx';
import { SheetFocusContext } from '../components/sheet-focus.ts';
import { moveDeliverables, restoreDeliverables } from '../deliverables-turn.ts';
import { Button } from '../design/primitives.tsx';
import { hasBlockingOverlay, isTypingEvent } from '../list-keys.ts';
import { routinesFor } from '../modules.ts';
import { entries, loadRoutines, routinesView } from '../routines.ts';
import { loadLibraryProposals } from '../library.ts';
import { counts, projects, projectsLoaded, sessions } from '../sessions.ts';
import { useIsMobile, WorkspaceSplit } from '../shell/WorkspaceSplit.tsx';
import { go, now, openSession, routeQuery, t } from '../store.ts';
import { showToast } from '../toast.ts';
import { openedFromTurn } from '../turn-blocks.ts';
import { lettersOn } from '../ui-prefs.ts';
import { shownCloud } from '../usage.ts';
import { GuideWelcome } from '../screens/GuideWelcome.tsx';
import { flowCardsView, loadFlowCards } from '../flows-cards.ts';
import { FlowCasesDetail } from './FlowCasesDetail.tsx';
import { InboxList, type ListOpen } from './InboxList.tsx';
import { SessionTurnDetail, type SessionTurnItem } from './SessionTurnDetail.tsx';
import { useNextWaiting } from './next-waiting.ts';
import { inboxListRequest, inboxSheetOpen } from './sheet.ts';
import { TodayCover, TodaySummaryLine } from './today/index.ts';
import { SHOWN_ROWS, buildTurnRows, type TurnEntry } from './turn-rows.ts';
import { staleTurnProposals, turnProposals } from '../turn-proposals.ts';
import { TurnEmpty, nextUp } from './TurnEmpty.tsx';
import { YourTurnDetail, type YourTurnDetailItem } from './YourTurnDetail.tsx';
import { MailSendDetail } from './MailSendDetail.tsx';
import type { AppTurnRow } from '../app-kit/list.ts';
import type { MailRoutineAskView } from '../../../src/shared/mail-routine-send.ts';
import '../screens/workspace.css';

/** The rows a phone's list may have with «Hoy» still in sight under it. */
const PHONE_COVER_ROWS = 3;

/** A row's sheet: a session of Battuta, one of outside Battuta, or another detail of Te toca. */
type SheetItem =
  | SessionTurnItem
  | { kind: 'detail'; item: YourTurnDetailItem }
  | { kind: 'flow-cards'; cards: FlowCardView[] }
  | { kind: 'mail-send'; ask: MailRoutineAskView }
  | { kind: 'app'; row: AppTurnRow };

const failedToast = (e: unknown) => {
  showToast(
    t.value('files.failed', {
      detail: e instanceof ApiError ? e.message : e instanceof Error ? e.message : '',
    }),
  );
  return null;
};

/**
 * Te toca (`#/your-turn`): the list of Te toca, with the sheet of the row the person opens
 * beside it (or alone, on a phone). Its rows are triage, never a chat: every session opens in
 * Sesiones with «‹ Te toca» as its way back. `?project=<id>` leaves one project's work.
 */
export function InboxWorkspace(): VNode {
  const tr = t.value;
  const isMobile = useIsMobile();
  // The Asistente is in the address (`?guide=1`): the header's button, ⌘J and «atrás» open and
  // close it while this screen stays mounted.
  const guide = routeQuery.value.get('guide') === '1';
  const projectId = routeQuery.value.get('project');
  const project = projectId ? projects.value.find((p) => p.id === projectId && !p.hidden) : undefined;
  const scope = project?.path ?? null;
  // A project that was removed or hidden is not one to show all of Te toca as if nothing happened:
  // its filter leaves the address, replacing the step.
  useEffect(() => {
    if (!projectId || !projectsLoaded.value || project) return;
    go('your-turn', undefined, undefined, {}, { replace: true });
  }, [projectId, projectsLoaded.value, project?.id]);

  const [sheet, setSheet] = useState<SheetItem | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  /** The block the open row was in: only what waited gives way to the next. */
  const [openBlock, setOpenBlock] = useState<TurnEntry['block']>('waiting');
  /** The row a closed sheet came from: the focus goes back to it once the list is drawn again. */
  const focusRowKey = useRef<string | null>(null);
  /** A detail asked for the focus on its own first action while its sheet opened. */
  const focusClaim = useRef(false);
  /** The open sheet came on its own after answering another: it starts at its title, whatever it asks for. */
  const cameAlone = useRef(false);
  const [delegatedOpen, setDelegatedOpen] = useState(false);
  // «Para ver» and «Para luego» show ten rows and «Ver N más» (spec 6); opened, all of them.
  const [seeOpen, setSeeOpen] = useState(false);
  const [laterOpen, setLaterOpen] = useState(false);

  // The cards of flows are their own list (spec 6): read once when the Bandeja opens; a decision
  // takes its card out at once, and the next read confirms it.
  useEffect(() => {
    if (flowCardsView.value === null) void loadFlowCards();
  }, []);

  const closeSheet = () => {
    focusRowKey.current = selectedKey;
    setSheet(null);
    setSelectedKey(null);
  };

  // The phone's bar reads whether there is a sheet to close: without one, «Bandeja» is navigation.
  useEffect(() => {
    inboxSheetOpen.value = !!sheet;
    return () => { inboxSheetOpen.value = false; };
  }, [sheet]);

  // «Bandeja» pressed in the phone's bar while already here: close the sheet, as its «‹ Te toca» does.
  const handledInboxRequest = useRef(inboxListRequest.value);
  useEffect(() => {
    if (inboxListRequest.value === handledInboxRequest.current) return;
    handledInboxRequest.current = inboxListRequest.value;
    if (sheet) closeSheet();
  }, [inboxListRequest.value, sheet]);

  useEffect(() => {
    if (sheet) {
      requestAnimationFrame(() => {
        const host = document.querySelector<HTMLElement>('.bt-inbox-sheet');
        const title = host?.querySelector<HTMLElement>('.ds-sheet-title, .ds-detail-title');
        if (!title) return;
        // Each row's sheet starts at its title, also when Preact reuses the title or the button
        // that had the focus. A detail may ask for the focus on its own first action instead.
        if (focusClaim.current) return;
        title.tabIndex = -1;
        title.focus({ preventScroll: true });
      });
      return;
    }
    const key = focusRowKey.current;
    if (!key) return;
    focusRowKey.current = null;
    requestAnimationFrame(() => {
      const row = [...document.querySelectorAll<HTMLElement>('[data-turn-key]')].find((x) => x.dataset.turnKey === key);
      if (row) { row.focus(); return; }
      // The row is gone (the last card of a flow was decided): the group that held it takes the focus.
      const group = document.querySelector<HTMLElement>('[data-turn-group="waiting"]');
      group?.focus();
    });
  }, [sheet, selectedKey]);

  // Another project: what was open belonged to the last place. The Asistente closes it too; coming
  // back from it does not close the row the person has just opened. The first render changes nothing.
  const shownProject = useRef(project?.id);
  useEffect(() => {
    if (shownProject.current === project?.id) return;
    shownProject.current = project?.id;
    setSheet(null);
    setSelectedKey(null);
  }, [project?.id]);
  useEffect(() => {
    if (!guide) return;
    setSheet(null);
    setSelectedKey(null);
  }, [guide]);

  const rows = buildTurnRows(scope);
  const { model, delegated, waitingEntries, seeEntriesList, laterEntriesList, notices, laterSessions, laterRuns, laterDocs } = rows;

  // The row the person chose never hides under «Ver N más»: its block opens.
  const hides = (list: TurnEntry[]) => list.slice(SHOWN_ROWS).some((x) => x.key === selectedKey);
  const seeShown = seeOpen || hides(seeEntriesList) ? seeEntriesList : seeEntriesList.slice(0, SHOWN_ROWS);
  const laterShown = laterOpen || hides(laterEntriesList) ? laterEntriesList : laterEntriesList.slice(0, SHOWN_ROWS);
  // J/K go through what is on screen.
  const turnNav = [...waitingEntries, ...seeShown, ...laterShown];
  const letters = lettersOn();
  // The row the keys act on: only one the person chose. Entering the Bandeja marks none (J or K
  // takes the first).
  const kbdRawIdx = turnNav.findIndex((x) => x.key === selectedKey);
  const kbdCurrent = letters && kbdRawIdx !== -1 ? turnNav[kbdRawIdx] : undefined;
  // The keys read the latest render, even before their effect is registered again (a test frame, a
  // signal that lands between two events).
  const navRef = useRef({ turnNav, selectedKey, guide });
  navRef.current = { turnNav, selectedKey, guide };
  const nextWaiting = useNextWaiting(waitingEntries, selectedKey);

  const activateTurnEntry = (entry: TurnEntry, alone = false) => {
    if (guide) {
      go('your-turn', undefined, undefined, project ? { project: project.id } : undefined);
    }
    focusClaim.current = false;
    cameAlone.current = alone;
    if (!alone) nextWaiting.chosen();
    setOpenBlock(entry.block);
    setSelectedKey(entry.key);
    if (entry.target.kind === 'session') {
      setSheet({ kind: 'session', sessionId: entry.target.sessionId, askId: entry.target.askId });
      return;
    }
    if (entry.target.kind === 'outside') {
      setSheet({ kind: 'outside', outsideId: entry.target.outsideId });
      return;
    }
    if (entry.target.kind === 'flow-cards') {
      setSheet({ kind: 'flow-cards', cards: entry.target.cards });
      return;
    }
    if (entry.target.kind === 'mail-send') {
      setSheet({ kind: 'mail-send', ask: entry.target.ask });
      return;
    }
    if (entry.target.kind === 'app') {
      setSheet({ kind: 'app', row: entry.target.row });
      return;
    }
    setSheet({ kind: 'detail', item: entry.target.detail });
  };

  /**
   * The row `key` is done with. One that waited gives way to the next that waits, and to «Hoy» when
   * none is left; what was to see, or set aside, goes back to «Hoy». A sheet that is no longer the
   * open one (its answer came back late) changes nothing.
   */
  const finish = (key: string | null) => {
    if (navRef.current.selectedKey !== key) return;
    const next = key !== null && openBlock === 'waiting' ? nextWaiting.take(key) : undefined;
    if (next) activateTurnEntry(next, true);
    else closeSheet();
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;

  const openDelegated = (sessionId: string) => {
    focusClaim.current = false;
    cameAlone.current = false;
    nextWaiting.chosen();
    setSelectedKey(null);
    setSheet({ kind: 'session', sessionId });
  };

  // What is scheduled, for «lo que viene» when Te toca is empty (routinesFor() drops the routines
  // when the module is off). The list itself lives in Automatizar › Rutinas.
  const routineEntries = entries(
    routinesFor(routinesView.value),
    sessions.value,
    now.value,
    shownCloud.value.routines,
  );

  // Global ⌘J / Ctrl+J shortcut for `✦ Asistente` welcome view
  useEffect(() => {
    const onGuideKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.altKey || e.shiftKey) return;
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'j') return;
      if (hasBlockingOverlay()) return;
      e.preventDefault();
      openGuide();
    };
    window.addEventListener('keydown', onGuideKey);
    return () => window.removeEventListener('keydown', onGuideKey);
  }, []);

  // Keyboard triage shortcuts (J/K/A/D/1-9) — ONLY when `lettersOn()` and NOT in input/textarea/select/contenteditable or overlay
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { turnNav, selectedKey, guide } = navRef.current;
      if (e.defaultPrevented) return;
      if (hasBlockingOverlay()) return;
      if (!lettersOn() || isTypingEvent(e) || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      if (guide || turnNav.length === 0) return;

      const k = e.key.toLowerCase();
      // Enter on a button or a link is that control's: the row's or the sheet's own action.
      if (k === 'enter' && e.target instanceof HTMLElement && e.target.closest('button, a')) return;
      const rawIdx = turnNav.findIndex((x) => x.key === selectedKey);
      const idx = rawIdx === -1 ? 0 : rawIdx;
      // With no row chosen, only J and K act (they take the first): A, D, Intro and the numbers
      // never answer a row the person has not chosen.
      const cur = rawIdx === -1 && k !== 'j' && k !== 'k' ? undefined : turnNav[idx];
      if (!cur) return;

      if (k === 'j') {
        e.preventDefault();
        const next = rawIdx === -1 ? turnNav[0] : turnNav[Math.min(idx + 1, turnNav.length - 1)];
        if (next) activateTurnEntry(next);
        return;
      }
      if (k === 'k') {
        e.preventDefault();
        const prev = rawIdx === -1 ? turnNav[0] : turnNav[Math.max(idx - 1, 0)];
        if (prev) activateTurnEntry(prev);
        return;
      }
      if (k === 'enter') {
        e.preventDefault();
        activateTurnEntry(cur);
        return;
      }
      const ask = cur.askCard;
      if (ask && k === 'a') {
        e.preventDefault();
        answerShortcut(ask.session.id, ask.ask, 'allow', () => finishRef.current(cur.key));
        return;
      }
      if (ask && k === 'd') {
        e.preventDefault();
        answerShortcut(ask.session.id, ask.ask, 'deny', () => finishRef.current(cur.key));
        return;
      }
      if (ask && /^[0-9]$/.test(k)) {
        const root = document.querySelector(`[data-ask="${ask.ask.id}"]`);
        const target =
          k === '0'
            ? root?.querySelector<HTMLInputElement>('[data-other="0"]')
            : root?.querySelector<HTMLButtonElement>(`[data-key="${k}"]`);
        if (!target) return;
        e.preventDefault();
        if (k === '0') target.focus();
        else target.click();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const openGuide = () => {
    setSheet(null);
    setSelectedKey(null);
    go('your-turn', undefined, undefined, { ...(project ? { project: project.id } : {}), guide: '1' });
  };

  /**
   * «Listo con todas» of «Para ver» (spec 6): every finished turn seen, every routine's runs seen and
   * every new file done, in one gesture, with Deshacer. What fails is left as it was.
   */
  const seeAllDone = async () => {
    const entries = model.see;
    const turns = (
      await Promise.all(entries.flatMap((e) => (e.card ? [e.card.session.id] : [])).map((id) =>
        api.markSeen(id).then((r) => ({ id, before: r.before }), () => null),
      ))
    ).filter((x): x is { id: string; before: number | null } => !!x);
    const runIds = entries.flatMap((e) => (e.run ? [e.run, ...(e.others ?? [])] : [])).map((r) => r.id);
    const runsDone = (await Promise.all(runIds.map((id) => api.runSeen(id, true).then(() => id, () => null)))).filter((x): x is string => !!x);
    const docIds = entries.flatMap((e) => e.shown.map((s) => s.row.id));
    const before = docIds.length ? await moveDeliverables({ ids: docIds }, 'done').catch(() => []) : [];
    const n = entries.length;
    if (turns.length || runsDone.length || before.length) {
      showToast(tr('yourTurn.seeAllDoneToast', { n }), async () => {
        for (const x of turns) await api.restoreSeen(x.id, x.before);
        for (const id of runsDone) await api.runSeen(id, false);
        await restoreDeliverables(before);
      });
    }
  };

  const laterAllDone = async () => {
    let entriesMap: Record<string, number> = {};
    if (laterSessions.length) {
      if (!scope) {
        entriesMap = (await api.unansweredDoneAll().catch(failedToast))?.entries ?? {};
      } else {
        const done = await Promise.all(laterSessions.map(async (s) => {
          const r = await api.unansweredDone(s.id).catch(() => null);
          return r && r.before !== null ? ([s.id, r.before] as const) : null;
        }));
        entriesMap = Object.fromEntries(done.filter((x): x is readonly [string, number] => x !== null));
      }
    }
    const out = (
      await Promise.all(
        laterRuns.map((run) => api.runLater(run.id, false).then(() => run.id, () => null)),
      )
    ).filter((x): x is string => !!x);
    const before = laterDocs.length
      ? await moveDeliverables({ ids: laterDocs.map((x) => x.id) }, 'done').catch(() => [])
      : [];
    const moved = new Set(before.map((x) => x.id));
    const chatsSet = new Set(laterSessions.map((s) => s.id));
    const alone = new Set(
      laterDocs
        .filter((d) => moved.has(d.id) && !(d.sessionId && chatsSet.has(d.sessionId)))
        .map((d) => d.sessionId ?? d.id),
    );
    const n = Object.keys(entriesMap).length + out.length + alone.size;
    if (n) {
      showToast(tr('yourTurn.laterAllToast', { n }), async () => {
        if (Object.keys(entriesMap).length) await api.unansweredRestore(entriesMap);
        for (const id of out) {
          await api.runSeen(id, false);
          await api.runLater(id, true);
        }
        await restoreDeliverables(before);
      });
    }
  };

  // Nothing waiting or to see: what works and what comes next (spec 5.4); filtered, only what waits there.
  const nothing = waitingEntries.length === 0 && seeEntriesList.length === 0;
  // A phone has one pane: with few rows, «Hoy» goes under them instead of leaving the screen empty.
  const phoneCover = isMobile && !scope && waitingEntries.length + seeEntriesList.length + laterEntriesList.length <= PHONE_COVER_ROWS;
  const turnWorking = scope ? 0 : counts.value.running;
  // Proposals nobody has to answer any more: the ones of this project (or all), discarded in one click.
  const staleNow = () => staleTurnProposals(turnProposals(sessions.value)).filter((p) => !scope || p.projectPath === scope);
  const stale = staleNow().length;
  const discardStale = async () => {
    const list = staleNow();
    if (!list.length) return;
    const out = await Promise.allSettled(list.map((p) => (p.kind === 'routine' ? api.discardProposal(p.id) : api.library.discard(p.id))));
    const n = out.filter((x) => x.status === 'fulfilled').length;
    if (n) showToast(tr('yourTurn.discardStaleToast', { n }));
    await Promise.allSettled([loadRoutines(), loadLibraryProposals()]);
    // The button is gone with its group: the first row that waits takes the focus, or the group's heading.
    setTimeout(() => {
      const group = document.querySelector<HTMLElement>('[data-turn-group="waiting"]');
      const target = group?.querySelector<HTMLElement>('[data-turn-key]') ?? group ?? document.querySelector<HTMLElement>('.bt-inbox-pane .ds-col-title');
      if (!target) return;
      if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
      target.focus();
    }, 0);
  };
  // The keys, on a desktop, with the letters on and something to move through.
  const showLegend = letters && !isMobile && turnNav.length > 0;

  const resolvedSheet = (() => {
    if (!sheet) return null;
    if (sheet.kind !== 'detail') return sheet;
    if (sheet.item.kind !== 'shown-deliverables') return sheet;
    const live = selectedKey ? turnNav.find((x) => x.key === selectedKey) : undefined;
    if (live?.target.kind === 'detail' && live.target.detail.kind === 'shown-deliverables') {
      return { kind: 'detail' as const, item: live.target.detail };
    }
    return sheet;
  })();

  const open: ListOpen =
    resolvedSheet?.kind === 'session'
      ? { kind: 'session', id: resolvedSheet.sessionId }
      : resolvedSheet?.kind === 'outside'
        ? { kind: 'outside', id: resolvedSheet.outsideId }
        : null;

  const done = () => finish(selectedKey);
  const detailSlot = guide ? (
    <GuideWelcome onSessionCreated={(id) => openSession(id)} />
  ) : resolvedSheet ? (
    // One row, one sheet: nothing chosen or typed in one is kept for the next (its key). A click that
    // was for the one before does not count; going back always does.
    <div
      key={selectedKey ?? 'delegated'}
      class="bt-inbox-sheet"
      onClickCapture={(e) => {
        if (!nextWaiting.settling() || (e.target as HTMLElement).closest('.bt-inbox-sheet-back')) return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {isMobile ? (
        <Button
          variant="ghost"
          size="sm"
          icon="chevron-left"
          class="bt-mobile-back-btn bt-inbox-sheet-back"
          ariaLabel={tr('session.backToTurn')}
          onClick={closeSheet}
        >
          {tr('session.backToTurn')}
        </Button>
      ) : null}
      {resolvedSheet.kind === 'session' || resolvedSheet.kind === 'outside' ? (
        <SessionTurnDetail item={resolvedSheet} onDone={done} />
      ) : resolvedSheet.kind === 'flow-cards' ? (
        <FlowCasesDetail initial={resolvedSheet.cards} onDone={done} onClose={closeSheet} />
      ) : resolvedSheet.kind === 'mail-send' ? (
        <MailSendDetail ask={resolvedSheet.ask} onDone={done} />
      ) : resolvedSheet.kind === 'app' ? (
        // Drawn inside its app's own part (app-kit/shown.ts): one that breaks leaves the list as it is.
        // Its `done` closes it, as the app contract says; it never opens the next one.
        resolvedSheet.row.sheet(closeSheet)
      ) : (
        <SheetFocusContext.Provider value={() => { if (cameAlone.current) return false; focusClaim.current = true; return true; }}>
          <YourTurnDetail item={resolvedSheet.item} onDone={done} onClose={closeSheet} />
        </SheetFocusContext.Provider>
      )}
    </div>
  ) : (
    <TodayCover onActivate={activateTurnEntry} onOpenGuide={openGuide} />
  );

  return (
    <WorkspaceSplit
      inbox={
        <InboxList
          model={model}
          waiting={waitingEntries}
          see={seeEntriesList}
          later={laterEntriesList}
          notices={notices}
          delegated={delegated}
          seeShown={seeShown}
          laterShown={laterShown}
          selectedKey={selectedKey}
          kbdCurrent={kbdCurrent}
          open={open}
          mode={resolvedSheet ? (resolvedSheet.kind === 'detail' || resolvedSheet.kind === 'flow-cards' || resolvedSheet.kind === 'mail-send' || resolvedSheet.kind === 'app' ? 'turn-detail' : resolvedSheet.kind) : 'empty'}
          nothing={nothing}
          working={turnWorking}
          next={scope ? null : nextUp(routineEntries, now.value)}
          showLegend={showLegend}
          {...(resolvedSheet?.kind === 'flow-cards' ? { legendOutputs: Math.max(0, ...resolvedSheet.cards.map((c) => c.salidas.length)) } : {})}
          level={guide && !isMobile ? 2 : 1}
          filter={project ? { name: project.name, onRemove: () => go('your-turn') } : null}
          stale={stale}
          onDiscardStale={() => void discardStale()}
          delegatedOpen={delegatedOpen}
          onActivate={activateTurnEntry}
          onOpenSession={openDelegated}
          onSeeAllDone={() => void seeAllDone()}
          onLaterAllDone={() => void laterAllDone()}
          onMoreSee={() => setSeeOpen(true)}
          onMoreLater={() => setLaterOpen(true)}
          onToggleDelegated={() => setDelegatedOpen((v) => !v)}
          mobileSummary={isMobile && !phoneCover ? <TodaySummaryLine scope={scope} /> : null}
          mobileCover={phoneCover ? <TodayCover phone onActivate={activateTurnEntry} onOpenGuide={openGuide} /> : undefined}
        />
      }
      work={null}
      chat={detailSlot}
      workTabs={[]}
      activeWork={null}
      onSelectWork={() => {}}
      onCloseWork={() => {}}
      fullscreen={false}
      onToggleFullscreen={() => {}}
      isMobile={isMobile}
      mobilePane={resolvedSheet || guide ? 'chat' : 'inbox'}
    />
  );
}
