import type { ComponentChildren, VNode } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { SessionSummary } from '../../../../src/shared/api.ts';
import { INACTIVE_DAYS_CHOICES, INACTIVE_DAYS_DEFAULT } from '../../../../src/shared/session-archive.ts';
import type { WorktreeView } from '../../api.ts';
import { attention } from '../../attention.ts';
import { askConfirm } from '../../confirm.ts';
import { Button, Field, Input, SegmentedControl, Select, Sheet } from '../../design/primitives.tsx';
import type { LifeAction } from '../../session-life.ts';
import { aliveBelow } from '../../session-order.ts';
import { sessions, sessionsLoaded } from '../../sessions.ts';
import { useIsMobile } from '../../shell/WorkspaceSplit.tsx';
import { now, t } from '../../store.ts';
import { InactiveArchiveButton } from '../InactiveArchive.tsx';
import { batchQuestion, doBatch } from './batch.ts';
import { actionsOf, admits, countFilters, countOf, matchesFilter, named, newestFirst, type SessionFilter } from './rules.ts';
import { SelectionBar, type BatchStep } from './SelectionBar.tsx';
import { SessionRow } from './SessionRow.tsx';
import { rowButton, useKeptFocus } from './use-kept-focus.ts';
import './session-list.css';

/** How many rows are drawn at first and with each «Ver más»: some people have over a thousand. */
export const STRETCH = 100;

/** What the list shows: kept by whoever draws it (the page, in its address). */
export interface ListView { q: string; only: SessionFilter; days: number; shown: number }
export const FIRST_VIEW: ListView = { q: '', only: 'all', days: INACTIVE_DAYS_DEFAULT, shown: STRETCH };

export interface SessionListProps {
  /** Every session of the place, whatever the filter: its counts and its search are over all of them. */
  all: readonly SessionSummary[];
  view: ListView;
  onView: (patch: Partial<ListView>) => void;
  /** The search's name and placeholder. */
  searchLabel: string;
  /** Beside the search: the project's selector. */
  place?: ComponentChildren;
  /** The rows say their project: the list holds several. */
  withProject?: boolean;
  /** The project it is about: what «Archivar inactivas» is asked for. */
  projectPath?: string;
  /** What the page already knows of the working copies; a row says nothing of one that is not here. */
  worktrees: readonly WorktreeView[];
  onOpen: (s: SessionSummary) => void;
  /** Coming back from a session: the focus on its row once it is drawn. */
  backTo?: string;
}

/**
 * The one list of sessions with its search, its state filters, its rows and what is done to several
 * at once: «Todas las sesiones» of every project and of a single one.
 */
export function SessionList({ all, view, onView, searchLabel, place, withProject = false, projectPath, worktrees, onOpen, backTo }: SessionListProps): VNode {
  const tr = t.value;
  const phone = useIsMobile();
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [step, setStep] = useState<BatchStep | null>(null);
  const focusNext = useRef<string | null>(null);

  const counts = countFilters(all, view.days, now.value);
  const found = newestFirst(named(all.filter((s) => matchesFilter(s, view.only, view.days, now.value)), view.q));
  const drawn = found.slice(0, view.shown);
  const ids = drawn.map((s) => s.id);
  const left = Math.min(STRETCH, found.length - drawn.length);
  const everyone = sessions.value;
  const facts = { below: aliveBelow(everyone), att: attention(everyone, now.value), worktrees };

  // Chosen is only what is drawn: nothing is ever done to a session that is not on screen, and one
  // that leaves it (another filter, a search, deleted elsewhere) is not chosen when it comes back.
  const choosable = drawn.filter((s) => actionsOf(s).length > 0);
  const chosen = phone ? [] : choosable.filter((s) => picked.has(s.id));
  const seen = chosen.map((s) => s.id).join();
  useEffect(() => { if (picked.size !== chosen.length) setPicked(new Set(chosen.map((s) => s.id))); }, [seen, picked]);
  const choose = (id: string, on: boolean) => setPicked((was) => { const next = new Set(was); if (on) next.add(id); else next.delete(id); return next; });

  const onFocusIn = useKeptFocus(root, list, ids);
  useLayoutEffect(() => {
    if (backTo) rowButton(list.current, backTo)?.focus({ preventScroll: true });
    if (focusNext.current) { rowButton(list.current, focusNext.current)?.focus(); focusNext.current = null; }
  });

  const act = (action: LifeAction) => {
    const targets = chosen.filter((s) => admits(s, action)).map((s) => s.id);
    const run = async () => {
      setStep({ action, n: 1, of: targets.length });
      await doBatch(action, targets, (n, of) => setStep({ action, n, of }));
      setStep(null);
      setPicked(new Set());
    };
    const q = batchQuestion(action, chosen);
    if (q) askConfirm({ ...q, danger: true, onYes: run }); else void run();
  };

  const label = (key: Parameters<typeof tr>[0], of: SessionFilter) => ({ value: of, label: tr(key, { n: countOf(counts[of]) }) });
  return (
    <div class="bt-sl" ref={root} onFocusIn={onFocusIn}>
      <div class="bt-sl-find">
        <Input class="bt-sl-search" type="search" aria-label={searchLabel} placeholder={searchLabel} value={view.q} onInput={(e) => onView({ q: (e.target as HTMLInputElement).value, shown: STRETCH })} />
        {place}
      </div>
      <SegmentedControl
        label={tr('projects.allFilterLabel')}
        value={view.only}
        onChange={(only) => onView({ only, shown: STRETCH })}
        options={[
          label('projects.allFilterAll', 'all'), label('projects.allFilterOpen', 'open'), label('projects.allFilterClosed', 'closed'),
          label('projects.allFilterArchived', 'archived'), label('projects.allFilterRoutine', 'routine'), label('inactive.filter', 'inactive'),
        ]}
      />
      {view.only === 'inactive' ? (
        <div class="bt-sl-inactive">
          <Field label={tr('inactive.days')} class="bt-sl-days">
            <Select value={String(view.days)} onChange={(e) => onView({ days: Number((e.target as HTMLSelectElement).value) })}>
              {INACTIVE_DAYS_CHOICES.map((d) => <option key={d} value={d}>{tr('inactive.dayOption', { n: d })}</option>)}
            </Select>
          </Field>
          <InactiveArchiveButton projectPath={projectPath} days={view.days} variant="secondary" />
        </div>
      ) : null}
      {/* Always there, so a screen reader hears what a filter or a search leaves. */}
      <span class="sr-only" role="status">{found.length === 1 ? tr('sessions.list.foundOne') : tr('sessions.list.found', { n: countOf(found.length) })}</span>
      {step || chosen.length ? (
        <SelectionBar
          chosen={chosen} shown={choosable.length} whole={left <= 0} step={step} onAct={act}
          onAll={() => setPicked(new Set(choosable.map((s) => s.id)))} onClear={() => setPicked(new Set())}
        />
      ) : null}
      <Sheet elevated={false} padded={false}>
        <ul class="bt-sl-rows" role="list" aria-label={tr('sessions.list.rows')} tabIndex={-1} ref={list}>
          {drawn.map((s) => (
            <SessionRow key={s.id} s={s} facts={facts} withProject={withProject} phone={phone} chosen={!phone && picked.has(s.id)} onChoose={(on) => choose(s.id, on)} onOpen={() => onOpen(s)} />
          ))}
        </ul>
        {found.length === 0 ? <p class="ds-meta bt-sl-empty">{tr(all.length ? 'sessions.list.empty' : sessionsLoaded.value ? 'sessions.list.none' : 'sessions.list.loading')}</p> : null}
      </Sheet>
      {left > 0 ? (
        <Button
          class="bt-sl-more"
          ariaLabel={tr('sessions.list.moreAria', { n: countOf(left), total: countOf(found.length), shown: countOf(drawn.length) })}
          onClick={() => { focusNext.current = found[drawn.length]!.id; onView({ shown: view.shown + STRETCH }); }}
        >
          {tr('sessions.list.more', { n: countOf(left) })}
        </Button>
      ) : null}
    </div>
  );
}
