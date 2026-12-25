import { useState } from 'preact/hooks';
import { officeKey } from '../modules.ts';
import type { ProjectView, SessionSummary } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import type { WorktreeView } from '../api.ts';
import { attention } from '../attention.ts';
import { shownPlace } from '../place.ts';
import { capWaitOf, coordinatorCap } from '../coordinator-cap.ts';
import { aliveBelow, STATE_WORDS, stateDot, stateOf, stateVars } from '../session-order.ts';
import { appState, now, openSession, t } from '../store.ts';
import { Page } from '../design/primitives.tsx';
import { countOf, FIRST_VIEW, SessionList } from './session-list/index.ts';

const lang = () => appState.value?.lang ?? 'es';

/** «el jueves» within the week, «el 20 oct» before (closed sessions). */
function dayName(at: number): string {
  const recent = now.value - at < 6 * 864e5;
  return new Intl.DateTimeFormat(lang(), recent ? { weekday: 'long' } : { day: 'numeric', month: 'short' }).format(at).replace(/\.$/, '');
}

/** A Battuta session's line: «te toca · en worktree-x», «ociosa · responde a y», «cerrada el jueves». */
export function sessionSub(s: SessionSummary, all: SessionSummary[], below = aliveBelow(all), att = attention(all, now.value)): { sub: string; dot: string } {
  const tr = t.value;
  const where = shownPlace(s) ? tr(officeKey('projects.in', 'projects.inOffice'), { place: shownPlace(s) }) : '';
  const coordinator = s.parentId ? all.find((x) => x.id === s.parentId) : undefined;
  const tail = coordinator ? tr('projects.childOf', { name: coordinator.name }) : where;
  // A launch that ran without its folder's settings says so outside the chat too (spec 6): never only in a tooltip.
  const trust = s.withoutSettings ? ` · ${tr('folderTrust.routineMark')}` : '';
  const facts = {
    liveBelow: below.get(s.id) ?? 0,
    delegatedBelow: att.below.get(s.id) ?? 0,
    delegatedTo: att.delegated.get(s.id)?.by.name ?? null,
    needsYou: s.origin === 'routine' || att.need.has(s.id),
    expired: att.expired.has(s.id),
    held: capWaitOf(s, coordinatorCap.value) !== null,
    now: now.value,
  };
  const view = stateOf(s, facts);
  // A routine's run: «ejecución de hoy · te toca» (mockup), or «· acabando fuera» with its own dot.
  if (s.origin === 'routine' && s.status === 'open') {
    const run = new Date(s.createdAt).toDateString() === new Date(now.value).toDateString() ? tr('projects.runToday') : tr('projects.runOf', { day: dayName(s.createdAt) });
    const dot = stateDot(s, facts);
    const word = dot === 'dot-stuck' ? ` · ${tr(view.word, stateVars(view))}` : dot === 'dot-yours' || dot === 'dot-see' || dot === 'dot-orphan' ? ` · ${tr(STATE_WORDS[dot])}` : '';
    return { sub: `${run}${word}${trust}`, dot };
  }
  if (view.dot === 'dot-closed') return { sub: `${tr('projects.closedOn', { day: dayName(s.closedAt ?? s.updatedAt) })}${trust}`, dot: view.dot };
  if (view.dot === 'dot-yours') {
    const what: Key = s.asks[0]?.ask === 'plan' ? 'projects.state.plan' : !s.asks.length && s.unseen ? (s.lastTurnDenied ? 'projects.state.denied' : s.lastTurnRefused ? 'projects.state.refused' : s.lastTurnOk === false ? 'projects.state.failed' : 'projects.state.finished') : 'rail.state.yours';
    return { sub: `${tr(what)} · ${tail}${trust}`, dot: view.dot };
  }
  if (view.dot === 'dot-see') {
    // A finished turn to look at: «para ver», and why it ended when it was not a plain finish.
    const why: Key | null = s.lastTurnDenied ? 'projects.state.denied' : s.lastTurnRefused ? 'projects.state.refused' : null;
    return { sub: [tr(view.word), why ? tr(why) : '', tail].filter(Boolean).join(' · ') + trust, dot: view.dot };
  }
  // A project's page says «acabando fuera de Battuta» in full; the rest, as the rail, with its number.
  const args = stateVars(view);
  return { sub: `${tr(view.dot === 'dot-orphan' ? 'running.orphanMeta' : view.word, args)} · ${tail}${trust}`, dot: view.dot };
}

/**
 * «Todas las sesiones» of a project: every session ever worked there, whatever its state, newest
 * first, in the same list as every project's (`#/sessions/all`).
 */
export function AllSessionsView({ p, list, worktrees = [], onBack }: { p: ProjectView; list: SessionSummary[]; worktrees?: readonly WorktreeView[]; onBack: () => void }) {
  const tr = t.value;
  const [view, setView] = useState(FIRST_VIEW);
  return (
    <Page
      width="narrow"
      class="bt-project-all-sessions"
      back={{ label: p.name, href: `#/project/${encodeURIComponent(p.id)}`, onClick: (e) => { e.preventDefault(); onBack(); } }}
      title={tr('projects.allTitle', { n: countOf(list.length) })}
      subtitle={tr('projects.allHint')}
    >
      <SessionList
        all={list}
        view={view}
        onView={(patch) => setView((was) => ({ ...was, ...patch }))}
        searchLabel={tr('projects.allSearch', { name: p.name })}
        projectPath={p.path}
        worktrees={worktrees}
        onOpen={(s) => openSession(s.id, { from: { kind: 'project', id: p.id } })}
      />
    </Page>
  );
}
