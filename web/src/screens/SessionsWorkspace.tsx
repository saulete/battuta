import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ProjectView } from '../../../src/shared/api.ts';
import { ControlRoom, RoomStrip } from '../components/ControlRoom.tsx';
import { SessionsColumn, sessionsFilter, type OpenStop } from '../components/SessionsColumn.tsx';
import { hasBlockingOverlay, isTypingEvent } from '../list-keys.ts';
import { columnProjects, columnStops, filterHits, type ColumnStop } from '../session-column.ts';
import { originBack, type OriginBack } from '../session-origin.ts';
import { projects, sessionById } from '../sessions.ts';
import { useIsMobile } from '../shell/WorkspaceSplit.tsx';
import { go, openSession, route, routeId, routeQuery, sessionOrigin, t, tab } from '../store.ts';
import { lettersOn } from '../ui-prefs.ts';
import { openedFromTurn } from '../turn-blocks.ts';
import { SessionView, type SessionTarget } from './SessionView.tsx';
import { useSessionAutomationView } from './SessionPane.tsx';
import { sessionCanvasFor } from './automate-session.tsx';
import { FlowProposalCard } from '../components/chat/index.ts';
import { useFlowDraftCanvas } from '../components/flow-draft/index.ts';
import './workspace.css';
import './sessions-workspace.css';

/**
 * How many steps of «atrás» lead back to `#/sessions` from this entry of the history: kept in the
 * entry itself (`history.state`), so the browser's own «atrás» and «adelante» carry it. None: the
 * session was reached from elsewhere (a link, a notice, a reload), with nothing of the section behind.
 */
type Depth = { sessionsDepth?: number };
const depthOf = (): number | null => {
  const d = (history.state as Depth | null)?.sessionsDepth;
  return typeof d === 'number' && d > 0 ? d : null;
};
const setDepth = (d: number): void => {
  history.replaceState({ ...((history.state as object | null) ?? {}), sessionsDepth: d }, '', location.hash);
};

/**
 * The project chosen for the control room: `?project=<id>` on `#/sessions`, `?room=<id>` on a session
 * opened from it. Only a project the person sees; anything else is all of them.
 */
const chosenProject = (): ProjectView | null => {
  const id = route.value === 'sessions' ? routeQuery.value.get('project') : routeQuery.value.get('room');
  return id ? projects.value.find((p) => p.id === id && !p.hidden) ?? null : null;
};

/** A session opened from inside the section: its address, one more step from `#/sessions`. */
const openFromSection: OpenStop = (kind, id) => {
  if (route.value === kind && routeId.value === id) return;
  const from = route.value === 'sessions' ? 0 : depthOf();
  const room = chosenProject();
  go(kind, id, undefined, room ? { room: room.id } : undefined);
  if (from !== null) setDepth(from + 1);
};

/** «‹ Sesiones»: back through the steps taken inside the section, or the address replaced. */
const backToSessions = (): void => {
  const d = depthOf();
  const room = chosenProject();
  if (d) history.go(-d);
  else go('sessions', undefined, undefined, room ? { project: room.id } : undefined, { replace: true });
};

/** A project's head in the column: that project in the room, or all of them. */
const chooseProject = (projectId: string | null): void =>
  go('sessions', undefined, undefined, projectId ? { project: projectId } : undefined);

/** J and K walk what the column shows: the filter's finds while something is typed. */
const columnOrder = (): ColumnStop[] => {
  const q = sessionsFilter.value.trim();
  if (q) return filterHits(q).shown.map((x) => ({ kind: x.kind, id: x.id }));
  return columnStops(columnProjects());
};

/**
 * Sesiones (issue 189): the column of sessions by project at the left; at the right the control room
 * (with a project chosen, `?project=<id>`, only it) or, chosen, a session's chat. The address keeps
 * the place: `#/sessions`, `#/session/:id`, `#/outside/:id` with no origin (`?room=<id>` when opened
 * from a project's room). J and K move through the column's order.
 */
export function SessionsWorkspace(): VNode {
  const tr = t.value;
  const isMobile = useIsMobile();
  const r = route.value;
  const id = routeId.value;
  const target: SessionTarget = (r === 'session' || r === 'outside') && id ? { kind: r as 'session' | 'outside', id } : null;
  const targetKey = target ? `${target.kind}:${target.id}` : '';
  const [workOpen, setWorkOpen] = useState(false);
  const focusRow = useRef(false);
  const lastDepth = useRef<{ key: string; d: number } | null>(null);

  // Another tab of the same session is another entry of the history: it is one more step from the
  // section, so «‹ Sesiones» still lands there in one go.
  useEffect(() => {
    if (!target) { lastDepth.current = null; return; }
    const d = depthOf();
    if (d) { lastDepth.current = { key: targetKey, d }; return; }
    if (lastDepth.current?.key === targetKey) {
      const next = lastDepth.current.d + 1;
      setDepth(next);
      lastDepth.current = { key: targetKey, d: next };
    } else {
      lastDepth.current = null;
    }
  }, [targetKey, tab.value]);

  // J and K: the next or the previous session in the column's order. Never while typing, with
  // something over the page, with the letters off (Ajustes › Atajos) or with a work canvas open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || workOpen || hasBlockingOverlay()) return;
      if (!lettersOn() || isTypingEvent(e) || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const k = e.key.toLowerCase();
      if (k !== 'j' && k !== 'k') return;
      const stops = columnOrder();
      if (!stops.length) return;
      e.preventDefault();
      const i = stops.findIndex((s) => s.kind === route.value && s.id === routeId.value);
      const next = i === -1 ? stops[0]! : stops[k === 'j' ? Math.min(i + 1, stops.length - 1) : Math.max(i - 1, 0)]!;
      // The focus follows the row when it was in the column (or nowhere): it never falls to the page.
      const active = document.activeElement as HTMLElement | null;
      focusRow.current = !active || active === document.body || !!active.closest('.bt-sessions-col');
      openFromSection(next.kind, next.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [workOpen]);

  useEffect(() => {
    if (!focusRow.current) return;
    focusRow.current = false;
    document.querySelector<HTMLElement>('.bt-sessions-col .bt-sc-row[aria-current]')?.focus();
  }, [targetKey]);

  const room = chosenProject();
  // The section a session came from is its way back (4C); `from=inbox` says «‹ Te toca» (issue 317).
  // Without one, «‹ Sesiones» on a computer and on a phone.
  const from = sessionOrigin.value;
  const origin = from ? originBack(from) : null;
  const back: OriginBack = origin ?? {
    label: tr(isMobile ? 'sessions.title' : 'sessions.room.title'),
    href: room ? `#/sessions?project=${encodeURIComponent(room.id)}` : '#/sessions',
    beside: true,
    go: backToSessions,
  };
  // A session with an origin outside the Bandeja keeps 4C: no column, and «‹ origin» in its head.
  // `from=inbox` keeps Sesiones' column, as any session without an origin.
  const keepList = !origin || from?.kind === 'inbox';
  // On a phone the column is the whole screen: the room goes above it, as a strip that is swiped.
  const above = keepList && isMobile && !target ? <RoomStrip project={room} onOpen={openFromSection} /> : undefined;

  // A session opened from a routine, a recipe or a skill whose draft is that piece: its own canvas
  // (Vista · Editar) replaces the session's tabs, beside the chat (4B). It belongs to the origin.
  const openedSession = target?.kind === 'session' ? sessionById(target.id) : undefined;
  const openedView = useSessionAutomationView(openedSession);
  // «Nuevo flujo» (`from=flows`): the flow's drawing beside the chat, with the proposal's card in it once proposed.
  const flowCanvas = useFlowDraftCanvas(openedSession, from, (item) => <FlowProposalCard item={item} sessionId={openedSession?.id} column />);
  const canvas = flowCanvas ?? (openedSession && openedView && from ? sessionCanvasFor(openedSession, openedView, from) : null);

  return (
    <SessionView
      target={target}
      canvas={canvas}
      list={keepList ? () => (
        <SessionsColumn
          level={!isMobile && target ? 2 : 1}
          onOpen={openFromSection}
          above={above}
          chosenProject={route.value === 'sessions' ? room?.id ?? null : null}
          onChoose={chooseProject}
        />
      ) : undefined}
      back={target ? back : undefined}
      onOpenSession={(sid, fromTurn) => {
        // «Siguiente» is something of Te toca: it marks the chat and keeps «‹ Te toca». A link to
        // its coordinator is a lateral move, with no origin.
        if (fromTurn) {
          openedFromTurn(sid);
          openSession(sid, { from: sessionOrigin.value?.kind === 'inbox' ? sessionOrigin.value : { kind: 'inbox' } });
        } else {
          openFromSection('session', sid);
        }
      }}
      onOpenOutside={(sid) => openFromSection('outside', sid)}
      onGone={(pid) => (pid ? go('project', pid) : go('sessions', undefined, undefined, undefined, { replace: true }))}
      onBackToTurn={() => go('your-turn')}
      empty={<div class="bt-sessions-room"><ControlRoom project={room} onOpen={openFromSection} /></div>}
      onWorkOpen={setWorkOpen}
      nextKeys={false}
    />
  );
}
