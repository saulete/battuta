import { signal } from '@preact/signals';
import type { ComponentChildren, VNode } from 'preact';
import { useRef } from 'preact/hooks';
import { DesignIcon } from '../design/Icon.tsx';
import { Button, ColumnSearch, GroupHead, GroupHeading, ListColumn, ListRow, ProjectAvatar } from '../design/primitives.tsx';
import { InactiveArchiveButton } from './InactiveArchive.tsx';
import { countOf } from './session-list/index.ts';
import { placeName, projects, projectsPending, sessions, sessionsWaiting, workingNow } from '../sessions.ts';
import { appOfProject } from '../app-kit/shown.ts';
import {
  FILTER_SHOWN, columnProjects, filterHits, groupName,
  type ColumnProject, type ColumnRow, type DotTone, type FilterHit,
} from '../session-column.ts';
import { go, t } from '../store.ts';

/** What is typed in «Filtrar sesiones»: for the visit, never saved. */
export const sessionsFilter = signal('');

const dot = (tone: DotTone, pulse: boolean) => (
  <span class={`bt-sc-dot bt-inbox-dot bt-inbox-dot--${tone}${pulse ? ' is-pulse' : ''}`} aria-hidden="true" />
);

/** «2 trabajando · 1 sesión te espera»: the two numbers, in the words of every other place. */
const countWords = (working: number, waiting: number): string[] => [
  ...(working > 0 ? [t.value(working === 1 ? 'sessions.room.workingOne' : 'sessions.room.workingN', { n: working })] : []),
  ...(waiting > 0 ? [t.value(waiting === 1 ? 'sessions.waitingOne' : 'sessions.waitingN', { n: waiting })] : []),
];

/** What a project's head says: what works and what waits there (a child too, maybe deep down), or its recent ones. */
function projectCount(p: ColumnProject): string {
  const tr = t.value;
  const parts = countWords(p.working, p.waiting);
  if (p.live === 0 && p.recents > 0) parts.push(tr(p.recents === 1 ? 'sessions.recentOne' : 'sessions.recentN', { n: p.recents }));
  return parts.join(' · ');
}

/** One session's row and, under it, the rows of those that answer to it, one level deeper. */
function SessionRow({ r, onOpen }: { r: ColumnRow; onOpen: OpenStop }): VNode {
  const tr = t.value;
  // Name, state, time and marks in one accessible name: the dot and the marks are drawn only, and
  // nothing rests on the colour (what waits is in bold too). It starts with what is seen, in its order
  // (name, the line below, the time: WCAG 2.5.3, axe's label-content-name-mismatch); what is only
  // drawn follows.
  const label = [
    r.name, r.sub, r.when, r.pinned ? tr('rail.pinned') : '', r.hint ?? '',
    r.auto ? tr(r.auto === 1 ? 'sessions.madeOne' : 'sessions.madeN', { n: r.auto }) : '',
    r.draft ? tr('builder.automate.unsaved') : '',
  ].filter(Boolean).join(' · ');
  const marks = r.draft || r.auto || r.pinned ? (
    // In a fixed order, each in the same box: pencil · arrows with their number · pin, the pin last.
    <span class="bt-sc-marks" aria-hidden="true">
      {r.draft ? <span class="bt-sc-mark is-draft"><DesignIcon name="pencil" size={12} /></span> : null}
      {r.auto ? <span class="bt-sc-mark is-auto"><DesignIcon name="automate" size={12} />{r.auto > 1 ? <span class="bt-sc-auto-count" data-n={r.auto} /> : null}</span> : null}
      {r.pinned ? <span class="bt-sc-mark is-pin"><DesignIcon name="pin" size={12} /></span> : null}
    </span>
  ) : undefined;
  // The time goes on the second line, at its right: the first line is all the name's, so a long one
  // reaches further before its «…».
  const subtitle = (
    <span class="bt-sc-sub">
      <span class="bt-sc-sub-text">{r.sub}</span>{' '}
      {r.when ? <span class="bt-sc-when ds-tnum">{r.when}</span> : null}
    </span>
  );
  return (
    <>
      <ListRow
        class={`bt-sc-row${r.ancestor ? ' is-ancestor' : ''}`}
        selected={r.current}
        unread={r.strong}
        leading={dot(r.tone, r.pulse)}
        title={r.name}
        badge={marks}
        subtitle={subtitle}
        ariaLabel={label}
        onClick={() => onOpen(r.kind, r.id)}
      />
      {r.kids ? (
        <ul class="bt-sc-kids" role="list" aria-label={tr('sessions.kidsList', { name: r.name })}>
          {r.kids.map((k) => <li key={k.key}><SessionRow r={k} onOpen={onOpen} /></li>)}
        </ul>
      ) : null}
    </>
  );
}

function ProjectBlock({ p, onOpen, chosen, onChoose }: { p: ColumnProject; onOpen: OpenStop; chosen: boolean; onChoose: (projectId: string | null) => void }): VNode {
  const tr = t.value;
  const count = projectCount(p);
  const avatarDot = p.waiting > 0 ? 'amber' : p.live > 0 ? 'accent' : null;
  const name = placeName(p.project);
  return (
    <section class="bt-sc-project" aria-label={name}>
      {/* The band chooses the project for the control room (again: all of them). Its sessions are
          always in sight: with no empty projects and no chevron, there is nothing to fold. Named by
          what it shows (the avatar is hidden from the ear), so the name starts with the project's,
          as seen (WCAG 2.5.3); what it does is said to the ear only. */}
      <GroupHead
        leading={<ProjectAvatar name={name} space={!!p.project.space} icon={p.project.space ? 'home' : appOfProject(p.project)?.icon} dot={avatarDot} />}
        label={name}
        hint={tr('sessions.chooseProjectEar')}
        count={count || undefined}
        pressed={chosen}
        onClick={() => onChoose(chosen ? null : p.project.id)}
      />
      <ul class="bt-sc-rows" role="list">
        {p.rows.map((r) => <li key={r.key}><SessionRow r={r} onOpen={onOpen} /></li>)}
      </ul>
      {/* The recent ones past the first few: the project's own Sesiones tab has them all. */}
      {p.more > 0 ? (
        <a
          class="ds-btn ds-btn--link ds-btn--sm bt-sc-more"
          href={`#/project/${encodeURIComponent(p.project.id)}/sessions?list=sessions`}
          aria-label={tr('sessions.moreAria', { more: tr('sessions.more', { n: p.more }), name })}
        >
          {tr('sessions.more', { n: p.more })}
        </a>
      ) : null}
    </section>
  );
}

const fieldEl = () => document.querySelector('input.bt-sc-filter') as HTMLInputElement | null;
const resultRows = () => [...document.querySelectorAll('.bt-sc-results .bt-sc-row')] as HTMLButtonElement[];
/** Empties the filter and gives the field the focus back, from the field or from a row. */
const clearToField = () => { sessionsFilter.value = ''; fieldEl()?.focus(); };

/** How a row opens its session: its address, by default; Sesiones counts the step to come back. */
export type OpenStop = (kind: 'session' | 'outside', id: string) => void;
const goTo: OpenStop = (kind, id) => go(kind, id);

/** What the filter finds, grouped by project, newest first; or why there is nothing. */
function FilterResults({ q, onOpen }: { q: string; onOpen: OpenStop }): VNode {
  const tr = t.value;
  const { shown, total } = filterHits(q);
  const groups: { path: string; rows: FilterHit[] }[] = [];
  for (const hit of shown) {
    const g = groups.find((x) => x.path === hit.group);
    if (g) g.rows.push(hit); else groups.push({ path: hit.group, rows: [hit] });
  }
  // From a row: Esc empties and goes back to the field (never to the session on screen); the arrows move.
  const onKey = (e: KeyboardEvent) => {
    const rows = resultRows();
    const i = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); clearToField(); return; }
    if (e.key === 'ArrowDown' && i >= 0 && i < rows.length - 1) { e.preventDefault(); rows[i + 1]!.focus(); }
    if (e.key === 'ArrowUp' && i >= 0) { e.preventDefault(); if (i === 0) fieldEl()?.focus(); else rows[i - 1]!.focus(); }
  };
  return (
    <div class="bt-sc-results" onKeyDown={onKey}>
      {total === 0 ? (
        <p class="ds-meta bt-sc-empty">
          {tr('sessions.filterNone')}
          {q.length >= 2 ? <> · <Button variant="link" type="button" onClick={() => go('search', encodeURIComponent(q))}>{tr('sessions.filterSearch')}</Button></> : null}
        </p>
      ) : null}
      {groups.map((g) => (
        <section key={g.path} class="bt-sc-results-group" aria-labelledby={`bt-sc-g-${g.rows[0]!.key}`}>
          <GroupHeading level={3} id={`bt-sc-g-${g.rows[0]!.key}`} label={groupName(g.path)} />
          <ul class="bt-sc-rows" role="list">
            {g.rows.map((r) => (
              <li key={r.key}>
                <ListRow
                  class="bt-sc-row"
                  selected={r.current}
                  leading={dot(r.tone, false)}
                  title={r.name}
                  badge={r.pinned ? <span class="bt-sc-marks" aria-hidden="true"><span class="bt-sc-mark is-pin"><DesignIcon name="pin" size={12} /></span></span> : undefined}
                  subtitle={r.sub}
                  ariaLabel={[r.name, r.pinned ? tr('rail.pinned') : '', r.sub].filter(Boolean).join(' · ')}
                  onClick={() => onOpen(r.kind, r.id)}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
      {FILTER_SHOWN < total ? <p class="ds-meta bt-sc-empty">{tr('sessions.filterMore')}</p> : null}
    </div>
  );
}

export interface SessionsColumnProps {
  /** 1 when the column is the screen's heading; 2 when a session beside it brings its own h1. */
  level?: 1 | 2;
  /** Above the projects (the phone shows what works there). */
  above?: ComponentChildren;
  onOpen?: OpenStop;
  /** The project chosen for the control room, if any: its head is marked. */
  chosenProject?: string | null;
  /** Its head was pressed: that project for the room, or null for all of them. */
  onChoose?: (projectId: string | null) => void;
}

const chooseByAddress = (projectId: string | null): void => go('sessions', undefined, undefined, projectId ? { project: projectId } : undefined);

/**
 * Sesiones' column (issue 189): «Filtrar sesiones», then each project with its sessions, by the rules of
 * `session-column.ts`. A row opens its session in Sesiones (`#/session/<id>`); the session on screen
 * is marked. Only projects with a session are drawn, and always with all their rows: there is no
 * chevron and nothing is folded.
 */
export function SessionsColumn({ level = 1, above, onOpen = goTo, chosenProject = null, onChoose = chooseByAddress }: SessionsColumnProps): VNode {
  const tr = t.value;
  const ref = useRef<HTMLInputElement>(null);
  const q = sessionsFilter.value.trim();
  const list = columnProjects();
  const { total } = q ? filterHits(q) : { total: 0 };
  const live = list.reduce((n, p) => n + p.live, 0);
  const summary = countWords(workingNow().count, sessionsWaiting.value.length).join(' · ');
  // Always there, so a screen reader hears each change, the first find and the emptying too.
  const said = !q ? '' : total === 0 ? tr('sessions.filterNone')
    : total > FILTER_SHOWN ? tr('sessions.filterCapped', { n: FILTER_SHOWN, total })
      : tr(total === 1 ? 'sessions.filterOne' : 'sessions.filterN', { n: total });
  const onFieldKey = (e: KeyboardEvent) => {
    // Esc is the field's: it empties it, then leaves it, and never reaches the session on screen.
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (sessionsFilter.value) sessionsFilter.value = '';
      else ref.current?.blur();
      return;
    }
    if (e.key === 'ArrowDown') {
      const first = resultRows()[0];
      if (first) { e.preventDefault(); first.focus(); }
      return;
    }
    if (e.key === 'Enter' && !e.isComposing) {
      const first = q ? filterHits(q).shown[0] : undefined;
      if (first) { e.preventDefault(); onOpen(first.kind, first.id); }
    }
  };
  return (
    <ListColumn
      as="div"
      label={tr('sessions.title')}
      class="bt-sessions-col"
      scrollClass="bt-sc-scroll"
      head={{
        title: tr('sessions.title'),
        level,
        actions: summary ? <span class="ds-meta ds-tnum bt-sc-summary">{summary}</span> : undefined,
        tools: (
          <>
            <ColumnSearch
              inputRef={ref}
              class="bt-sc-filter"
              value={sessionsFilter.value}
              placeholder={tr('sessions.filter')}
              onInput={(v) => { sessionsFilter.value = v; }}
              onKeyDown={onFieldKey}
            />
            {q ? <Button variant="ghost" size="sm" onClick={clearToField}>{tr('sessions.filterClear')}</Button> : null}
            {!q ? <InactiveArchiveButton variant="ghost" tip={tr('inactive.sessionsTip')} /> : null}
            <span class="sr-only bt-sc-filter-live" role="status" aria-live="polite">{said}</span>
          </>
        ),
        notices: sessions.value.length ? (
          <a class="ds-btn ds-btn--link ds-btn--sm bt-sc-all" href="#/sessions/all">
            {tr('sessions.list.count', { n: countOf(sessions.value.length) })}
            <DesignIcon name="chevron-right" size={14} />
          </a>
        ) : undefined,
      }}
    >
      {above}
      {q ? <FilterResults q={q} onOpen={onOpen} /> : (
        <>
          {list.length === 0 ? (
            <p class="ds-meta bt-sc-empty" role={projectsPending.value ? 'status' : undefined}>
              {projects.value.some((p) => !p.hidden) ? tr('sessions.empty') : (
                <>
                  {tr('sessions.noProjects')}{' '}
                  <Button variant="link" type="button" onClick={() => go('projects', 'add')}>{tr('shell.addProject')}</Button>
                </>
              )}
            </p>
          ) : live === 0 ? <p class="ds-meta bt-sc-empty">{tr('sessions.empty')}</p> : null}
          {list.map((p) => <ProjectBlock key={p.project.id} p={p} onOpen={onOpen} chosen={chosenProject === p.project.id} onChoose={onChoose} />)}
        </>
      )}
    </ListColumn>
  );
}
