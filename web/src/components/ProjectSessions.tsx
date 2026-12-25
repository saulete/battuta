import { useState } from 'preact/hooks';
import { officeKey } from '../modules.ts';
import type { ProjectView, SessionSummary } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { INACTIVE_DAYS_CHOICES, INACTIVE_DAYS_DEFAULT, isInactive } from '../../../src/shared/session-archive.ts';
import { api } from '../api.ts';
import { attention } from '../attention.ts';
import { money, shortDay } from '../format.ts';
import { shownPlace } from '../place.ts';
import { capWaitOf, coordinatorCap } from '../coordinator-cap.ts';
import { aliveBelow, STATE_WORDS, stateDot, stateOf, stateVars } from '../session-order.ts';
import { sessions } from '../sessions.ts';
import { appState, now, openSession, t } from '../store.ts';
import { Button, Field, Input, Page, SegmentedControl, Select } from '../design/primitives.tsx';
import { showToast } from '../toast.ts';
import { InactiveArchiveButton } from './InactiveArchive.tsx';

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
 * «Todas las sesiones» of a project: every session ever worked there, whatever its
 * state, with a search box, a state filter and the newest first.
 */
export function AllSessionsView({ p, list, onBack }: { p: ProjectView; list: SessionSummary[]; onBack: () => void }) {
  const tr = t.value;
  const l = appState.value?.lang ?? 'es';
  const [q, setQ] = useState('');
  const [only, setOnly] = useState<'all' | 'open' | 'closed' | 'archived' | 'routine' | 'inactive'>('all');
  const [days, setDays] = useState<number>(INACTIVE_DAYS_DEFAULT);
  const below = aliveBelow(sessions.value);
  const att = attention(sessions.value, now.value);
  const stateOfRow = (s: SessionSummary) => (s.origin === 'routine' ? 'routine' : s.status);
  const inactive = list.filter((s) => isInactive(s, days, now.value));
  const shown = list
    .filter((s) => only === 'inactive' ? isInactive(s, days, now.value) : only === 'all' || stateOfRow(s) === only)
    .filter((s) => !q || s.name.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (b.lastTurnAt ?? b.updatedAt) - (a.lastTurnAt ?? a.updatedAt));
  const tabs: { key: typeof only; label: string }[] = [
    { key: 'all', label: tr('projects.allFilterAll', { n: list.length }) },
    { key: 'open', label: tr('projects.allFilterOpen', { n: list.filter((s) => stateOfRow(s) === 'open').length }) },
    { key: 'closed', label: tr('projects.allFilterClosed', { n: list.filter((s) => stateOfRow(s) === 'closed').length }) },
    { key: 'archived', label: tr('projects.allFilterArchived', { n: list.filter((s) => stateOfRow(s) === 'archived').length }) },
    { key: 'routine', label: tr('projects.allFilterRoutine', { n: list.filter((s) => stateOfRow(s) === 'routine').length }) },
    { key: 'inactive', label: tr('inactive.filter', { n: inactive.length }) },
  ];
  return (
    <Page
      width="narrow"
      class="bt-project-all-sessions"
      back={{ label: p.name, href: `#/project/${encodeURIComponent(p.id)}`, onClick: (e) => { e.preventDefault(); onBack(); } }}
      title={tr('projects.allTitle', { n: list.length })}
      subtitle={tr('projects.allHint')}
    >
      <Input class="projects-search" aria-label={tr('projects.allSearch', { name: p.name })} placeholder={tr('projects.allSearch', { name: p.name })} value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
      <SegmentedControl
        label={tr('projects.allFilterLabel')}
        value={only}
        onChange={setOnly}
        options={tabs.map((x) => ({ value: x.key, label: x.label }))}
      />
      {only === 'inactive' ? (
        <div class="bt-project-inactive">
          <Field label={tr('inactive.days')} class="bt-project-inactive-days">
            <Select value={String(days)} onChange={(e) => setDays(Number((e.target as HTMLSelectElement).value))}>
              {INACTIVE_DAYS_CHOICES.map((d) => <option key={d} value={d}>{tr('inactive.dayOption', { n: d })}</option>)}
            </Select>
          </Field>
          <InactiveArchiveButton projectPath={p.path} days={days} variant="secondary" />
        </div>
      ) : null}
      <div class="panel ps-list">
        {shown.map((s) => (
          <div key={s.id} class="ps-row">
            <button type="button" class="row-item ps-main" onClick={() => openSession(s.id, { from: { kind: 'project', id: p.id } })}>
              <span class={`dot ${s.status === 'open' ? sessionSub(s, sessions.value, below, att).dot : 'dot-closed'}`} aria-hidden="true" />
              <span class="ps-text"><span class="ps-name">{s.name}</span><span class="meta">{tr(s.origin === 'routine' ? 'projects.allRoutineOn' : 'projects.allOn', { day: shortDay(l, s.lastTurnAt ?? s.updatedAt, now.value) })}{s.lastTurnCostUsd ? ` · ${money(l, s.lastTurnCostUsd)}` : ''}</span></span>
            </button>
            {s.status !== 'open' && <Button type="button" onClick={() => void api.reopen(s.id).then(() => openSession(s.id, { from: { kind: 'project', id: p.id } }), () => showToast(tr('files.failed', { detail: '' })))}>{tr('life.reopen')}</Button>}
          </div>
        ))}
        {shown.length === 0 && <span class="meta ps-empty">{tr('projects.allEmpty')}</span>}
      </div>
    </Page>
  );
}
