import type { VNode } from 'preact';
import type { ProjectView, SessionSummary } from '../../../../src/shared/api.ts';
import type { attention } from '../../attention.ts';
import { DesignIcon } from '../../design/Icon.tsx';
import { StatusBadge } from '../../design/primitives.tsx';
import { ago, placeOf } from '../../format.ts';
import { byWaitThenPin, isPinned } from '../../pins.ts';
import { rankedBy, stateDot, stateOf, stateVars, type StateFacts } from '../../session-order.ts';
import { capWaitOf, coordinatorCap } from '../../coordinator-cap.ts';
import { appState, now, openSession, t } from '../../store.ts';

export interface ProjectSessionCardProps {
  s: SessionSummary;
  p: ProjectView;
  /** Every session, to name its coordinator. */
  everyone: readonly SessionSummary[];
  below: Map<string, number>;
  att: Att;
  /** How many of the project's deliverables it showed. */
  delivered: number;
  nested?: boolean;
  responding?: number;
}

type Att = ReturnType<typeof attention>;

/** What a project's session needs for its dot, as Sesiones' column reads it (a coordinator at its cap included). */
const cardFacts = (s: SessionSummary, below: Map<string, number>, att: Att): StateFacts => ({
  liveBelow: below.get(s.id) ?? 0,
  delegatedBelow: att.below.get(s.id) ?? 0,
  delegatedTo: att.delegated.get(s.id)?.by.name ?? null,
  needsYou: s.origin === 'routine' || att.need.has(s.id),
  expired: att.expired.has(s.id),
  held: capWaitOf(s, coordinatorCap.value) !== null,
  now: now.value,
});

/** The order of the project's roots: what waits first, then the pinned ones, then the rail's order, each with its facts. */
export const rootOrder = (below: Map<string, number>, att: Att) => {
  const facts = (s: SessionSummary) => cardFacts(s, below, att);
  return byWaitThenPin<SessionSummary>(rankedBy(facts), facts);
};

/** The project's sessions that wait for the person: the amber cards, the «te esperan» figure and «Lo que espera». */
export const waitingSessions = (open: readonly SessionSummary[], below: Map<string, number>, att: Att): SessionSummary[] =>
  open.filter((s) => stateDot(s, cardFacts(s, below, att)) === 'dot-yours');

/** One session of a project's «Sesiones» panel: its dot, name, marks and the state in words. */
export function ProjectSessionCard({ s, p, everyone, below, att, delivered, nested = false, responding = 0 }: ProjectSessionCardProps): VNode {
  const tr = t.value;
  const l = appState.value?.lang ?? 'es';
  const facts = cardFacts(s, below, att);
  const v = stateOf(s, { ...facts, now: now.value });
  const dot = stateDot(s, facts);
  const word = tr(v.word, stateVars(v));
  const parent = s.parentId ? everyone.find((x) => x.id === s.parentId) : undefined;
  const parentText = parent && !nested ? tr('session.childOfShort', { name: parent.name }) : '';
  const place = placeOf(s);
  const where = place !== 'main' ? place : '';
  const n = delivered;
  const responds = responding > 0 ? tr(responding === 1 ? 'rail.respondingOne' : 'rail.respondingN', { n: responding }) : '';
  const pinned = isPinned(s.id);
  const metaParts = [dot === 'dot-yours' ? '' : word, parentText, responds, where].filter(Boolean);

  return (
    <button
      type="button"
      class={`bt-project-session-btn${nested ? '' : ' is-root'}${dot === 'dot-yours' ? ' is-waiting' : ''}`}
      onClick={() => openSession(s.id, { from: { kind: 'project', id: p.id } })}
    >
      <span class="bt-project-session-top">
        <span class={`bt-new-dot ${dot === 'dot-yours' ? 'bt-new-dot--yours' : dot === 'dot-stuck' ? 'bt-new-dot--stuck' : dot === 'dot-running' || dot === 'dot-starting' ? 'bt-new-dot--running' : dot === 'dot-orphan' ? 'bt-new-dot--orphan' : 'bt-new-dot--idle'}`} aria-hidden="true" />
        <span class="bt-project-session-name">{s.name}</span>
        {pinned ? <DesignIcon name="pin" size={12} label={tr('rail.pinned')} /> : null}
        {dot === 'dot-yours' ? <StatusBadge tone="amber">{tr('rail.state.yours')}</StatusBadge> : null}
        {n > 0 ? (
          <StatusBadge tone="green" icon="deliverables">
            {tr(n === 1 ? 'context.deliverableOne' : 'context.deliverableN', { n })}
          </StatusBadge>
        ) : null}
      </span>
      <span class="bt-project-session-sub">
        <span>{metaParts.join(' · ')}</span>
        <span class="ds-num">{ago(l, s.lastTurnAt ?? s.updatedAt, now.value)}</span>
      </span>
    </button>
  );
}
