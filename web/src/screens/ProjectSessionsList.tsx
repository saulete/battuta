import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { ExternalView, ProjectView, SessionSummary } from '../../../src/shared/api.ts';
import { attention, stateFacts } from '../attention.ts';
import { sessionSub } from '../components/ProjectSessions.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { ColumnSearch, GroupHeading, ListRow } from '../design/primitives.tsx';
import { ago } from '../format.ts';
import { isPinned, pinsOf } from '../pins.ts';
import { aliveBelow, lastActivity, rank, waitsForUser } from '../session-order.ts';
import { outsideWord, toneOf, type DotTone } from '../session-column.ts';
import { sessions } from '../sessions.ts';
import { appState, now, openSession, t } from '../store.ts';
import { norm } from '../text-match.ts';
import './project-sessions-list.css';

const lang = () => appState.value?.lang ?? 'es';

function Dot({ tone, pulse = false }: { tone: DotTone; pulse?: boolean }): VNode {
  return <span class={`bt-sc-dot bt-inbox-dot bt-inbox-dot--${tone}${pulse ? ' is-pulse' : ''}`} aria-hidden="true" />;
}

type Below = ReturnType<typeof aliveBelow>;
type Att = ReturnType<typeof attention>;

/** One of the project's sessions, with the row Sesiones and the project's summary already use. */
function SessionRow({ s, p, below, att }: { s: SessionSummary; p: ProjectView; below: Below; att: Att }): VNode {
  const tr = t.value;
  const { sub, dot } = sessionSub(s, sessions.value, below, att);
  const pinned = isPinned(s.id);
  return (
    <ListRow
      key={s.id}
      class="bt-sc-row"
      unread={dot === 'dot-yours'}
      leading={<Dot tone={toneOf(dot)} pulse={dot === 'dot-running' || dot === 'dot-starting'} />}
      title={s.name}
      subtitle={sub}
      meta={ago(lang(), lastActivity(s), now.value)}
      trailing={pinned ? <DesignIcon name="pin" size={12} label={tr('rail.pinned')} /> : undefined}
      onClick={() => openSession(s.id, { from: { kind: 'project', id: p.id } })}
    />
  );
}

function OutsideRow({ x, p }: { x: ExternalView; p: ProjectView }): VNode {
  const tr = t.value;
  const waiting = x.status === 'waiting';
  return (
    <ListRow
      key={x.id}
      class="bt-sc-row"
      unread={waiting}
      leading={<Dot tone={waiting ? 'amber' : x.status === 'busy' ? 'accent' : 'neutral'} pulse={x.status === 'busy'} />}
      title={x.name ?? x.id.slice(0, 8)}
      subtitle={tr(outsideWord(x))}
      meta={ago(lang(), x.lastActivity, now.value)}
      onClick={() => openSession(x.id, { outside: true, from: { kind: 'project', id: p.id } })}
    />
  );
}

export interface ProjectSessionsListProps {
  p: ProjectView;
  /** Every Battuta session of the project, routine runs included. */
  list: readonly SessionSummary[];
  /** The routine runs that belong to «Automáticas». */
  runs: readonly SessionSummary[];
  /** The person's live outside sessions in this project (an IDE, a terminal). */
  outside: readonly ExternalView[];
  /** Outside sessions marked automatic, as the project loads them. */
  automatic: readonly ExternalView[];
  /** The project's «Automáticas · N», which may count older ones not loaded. */
  automaticTotal: number;
}

type OpenRow =
  | { kind: 'session'; s: SessionSummary; at: number; wait: boolean; pin: number; rank: number }
  | { kind: 'outside'; x: ExternalView; at: number; wait: boolean; pin: number; rank: number };

/**
 * Proyecto › Sesiones (issue 318): one filterable list of the project's sessions, with its closed
 * ones, the person's live outside sessions and the automatic group, every row opening the session
 * in Sesiones with the project as its origin. The rows and the state line are the ones Sesiones and
 * the project's summary use.
 */
export function ProjectSessionsList({ p, list, runs, outside, automatic, automaticTotal }: ProjectSessionsListProps): VNode {
  const tr = t.value;
  const [q, setQ] = useState('');
  const [autoOpen, setAutoOpen] = useState(false);
  const n = norm(q.trim());
  const matches = (name: string) => !n || norm(name).includes(n);
  // Once for every row: the state line of a session needs what lives below it and what it delegates.
  const below = aliveBelow(sessions.value);
  const att = attention(sessions.value, now.value);
  const pinAt = (s: SessionSummary) => {
    const i = pinsOf().indexOf(s.id);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };

  const ordinary = list.filter((s) => !runs.includes(s));
  const openRows: OpenRow[] = [
    ...ordinary
      .filter((s) => s.status === 'open' && matches(s.name))
      .map((s) => ({ s, f: { ...stateFacts(s, below, att), now: now.value } }))
      .map(({ s, f }) => ({ kind: 'session' as const, s, at: lastActivity(s), wait: waitsForUser(s, f), pin: pinAt(s), rank: rank(s, f) })),
    ...outside
      .filter((x) => x.alive && matches(x.name ?? x.id))
      .map((x) => ({ kind: 'outside' as const, x, at: x.lastActivity, wait: x.status === 'waiting', pin: Number.MAX_SAFE_INTEGER, rank: x.status === 'busy' ? 2 : 4 })),
  ].sort((a, b) =>
    a.wait !== b.wait ? (a.wait ? -1 : 1)
      : a.pin !== b.pin ? a.pin - b.pin
        : a.rank !== b.rank ? a.rank - b.rank
          : b.at - a.at,
  );
  // The project's Sesiones view never showed archived sessions; they stay in «Todas las sesiones».
  const closed = ordinary
    .filter((s) => s.status === 'closed' && matches(s.name))
    .sort((a, b) => (b.closedAt ?? b.updatedAt) - (a.closedAt ?? a.updatedAt));
  const autoSessions = [
    ...runs.filter((s) => matches(s.name)).map((s) => ({ kind: 'session' as const, at: lastActivity(s), s })),
    ...automatic.filter((x) => matches(x.name ?? x.id)).map((x) => ({ kind: 'outside' as const, at: x.lastActivity, x })),
  ].sort((a, b) => b.at - a.at);
  const autoCount = n ? autoSessions.length : automaticTotal;
  const showAuto = autoOpen || !!n;
  const empty = openRows.length === 0 && closed.length === 0 && autoCount === 0;

  return (
    <div class="bt-project-sessions">
      <ColumnSearch value={q} placeholder={tr('projects.sessionsSearch', { name: p.name })} onInput={setQ} />
      <div class="bt-project-sessions-scroll">
        {openRows.length > 0 ? (
          <section class="bt-inbox-group" aria-label={tr('projects.allFilterOpen', { n: openRows.length })}>
            <GroupHeading label={tr('projects.allFilterOpen', { n: openRows.length })} />
            {openRows.map((x) => x.kind === 'session'
              ? <SessionRow key={x.s.id} s={x.s} p={p} below={below} att={att} />
              : <OutsideRow key={x.x.id} x={x.x} p={p} />)}
          </section>
        ) : null}
        {closed.length > 0 ? (
          <section class="bt-inbox-group" aria-label={tr('projects.allFilterClosed', { n: closed.length })}>
            <GroupHeading label={tr('projects.allFilterClosed', { n: closed.length })} />
            {closed.map((s) => <SessionRow key={s.id} s={s} p={p} below={below} att={att} />)}
          </section>
        ) : null}
        {autoCount > 0 || autoSessions.length > 0 ? (
          <section class="bt-inbox-group" aria-label={tr('rail.automaticN', { n: autoCount })}>
            <ListRow
              class="bt-sc-row"
              leading={<DesignIcon name={showAuto ? 'chevron-down' : 'chevron-right'} size={14} />}
              title={<button type="button" class="bt-row-title-btn" aria-expanded={showAuto} onClick={() => setAutoOpen(!autoOpen)}>{tr('rail.automaticN', { n: autoCount })}</button>}
              subtitle={tr('projects.autoSub')}
            />
            {showAuto ? autoSessions.map((x) => x.kind === 'session'
              ? <SessionRow key={x.s.id} s={x.s} p={p} below={below} att={att} />
              : <OutsideRow key={x.x.id} x={x.x} p={p} />) : null}
          </section>
        ) : null}
        {empty ? <p class="ds-meta bt-project-sessions-empty">{tr(n ? 'projects.sessionsNoMatch' : 'projects.sessionsEmpty')}</p> : null}
      </div>
    </div>
  );
}
