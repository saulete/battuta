import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { t, appState, go, openSession, route, routeQuery } from '../store.ts';
import { api } from '../api.ts';
import { originParam, parseOrigin } from '../origin.ts';
import { projectName, projects, projectsLoaded } from '../sessions.ts';
import {
  deliverablesTick,
  deliverablesQuery,
  rememberDeliverableName,
  rowName,
  ORIGIN_FILTERS,
  KIND_FILTERS,
  type OriginFilter,
  type KindFilter,
} from '../deliverables.ts';
import { rowTime, routinesView } from '../routines.ts';
import { loadRecipes, recipesView } from '../recipes.ts';
import { discardedEntries, rowOpened, undoDiscard } from '../deliverables-turn.ts';
import { showToast } from '../toast.ts';
import { BannerBar, Button, Checkbox, EmptyPane, FilterChip, GroupHeading, IconButton, FilterPopover, Input, ListRow, MasterDetail, StatusBadge, type ColumnHeadProps } from '../design/primitives.tsx';
import { DeliverableReader, hasLiveBattutaSession } from '../components/DeliverableReader.tsx';
import { DeliverablesBack } from '../components/DeliverablesBack.tsx';
import { DeliverablesSuperseded } from '../components/DeliverablesSuperseded.tsx';
import { FileIcon } from '../components/FileIcon.tsx';
import { DELIVERABLES_PROJECTS_MAX, DELIVERED_PAGE, type DeliverableRow, type DeliverablesView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import '../components/deliverables-reader.css';
import { officeKey } from '../modules.ts';

const lang = () => appState.value?.lang ?? 'es';
const withVersions = (rows: readonly DeliverableRow[]): DeliverableRow[] => rows.flatMap((r) => [r, ...(r.versions ?? [])]);
const parentOf = (rows: readonly DeliverableRow[], row: DeliverableRow): DeliverableRow =>
  rows.find((r) => r.id === row.id || r.versions?.some((v) => v.id === row.id)) ?? row;

const ORIGIN_KEYS: Record<OriginFilter, Key> = {
  all: 'deliverables.filter.all',
  session: 'deliverables.filter.session',
  routine: 'deliverables.filter.routine',
};

const KIND_KEYS: Record<KindFilter, Key> = {
  all: 'deliverables.kind.all',
  document: 'deliverables.kind.document',
  image: 'deliverables.kind.image',
};

/** What the address says, or everything when it says nothing Entregables knows. */
const originOf = (v: string | null): OriginFilter => (v === 'session' || v === 'routine' ? v : 'all');
const kindOf = (v: string | null): KindFilter => (v === 'document' || v === 'image' ? v : 'all');
/** From this many projects to choose from (more than 8), the filter has a search box. */
const PROJECT_SEARCH_FROM = 9;
/** How many suggested documents show before «Ver los N». */
export const SUGGESTED_FIRST = 10;
/** For the search: without accents and case, so «diseno» finds «Diseño». */
const folded = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase(lang());

function rowSubtitle(row: DeliverableRow, tr: (k: Key, v?: Record<string, string | number>) => string): string {
  const origin = row.routineId
    ? row.routineName
      ? tr('deliverables.fromRoutine', { name: row.routineName })
      : tr('deliverables.routineGone')
    : row.handedOut && row.sessionName
      ? tr(row.handedOut === 'ide' ? officeKey('deliverables.fromSessionIde', 'deliverables.fromSessionIdeOffice') : 'deliverables.fromSessionTerminal', { name: row.sessionName })
      : row.sessionName
        ? tr('deliverables.fromSession', { name: row.sessionName })
        : tr('deliverables.sessionGone');
  return `${origin} · ${projectName(row.projectPath)}`;
}

function rowBadge(row: DeliverableRow, tr: (k: Key) => string): VNode | undefined {
  if (!row.exists && !row.kept) return <StatusBadge tone="amber">{tr('deliverables.gone')}</StatusBadge>;
  if (!row.open) return <StatusBadge tone="neutral">{tr('deliverables.unreachable')}</StatusBadge>;
  if (row.notKept === 'secret') return <StatusBadge tone="neutral">{tr('deliverables.notKeptSecret')}</StatusBadge>;
  if (row.notKept === 'too-big') return <StatusBadge tone="neutral">{tr('deliverables.notKeptTooBig')}</StatusBadge>;
  if (row.state === 'later') return <StatusBadge tone="neutral">{tr('deliverables.stateLater')}</StatusBadge>;
  if (row.state) return <StatusBadge tone="accent">{tr('deliverables.stateNew')}</StatusBadge>;
  return undefined;
}

/**
 * Redesigned 2-column `#/deliverables` screen: `LAYOUT.inboxW` filterable list on the left
 * and wide editorial `DeliverableReader` on the right (never mounts a 3rd chat column).
 */
export function DeliverablesScreen(): VNode {
  const tr = t.value;
  const [view, setView] = useState<DeliverablesView | null>(null);
  const [loadedWith, setLoadedWith] = useState('');
  const [failed, setFailed] = useState(false);
  const [limit, setLimit] = useState(DELIVERED_PAGE);
  const [retry, setRetry] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [selectedId, setSelectedId] = useState<string | null>(() => routeQuery.value.get('doc'));
  const [supersededRow, setSupersededRow] = useState<{ parent: DeliverableRow; version?: string } | null>(null);
  const [addressRow, setAddressRow] = useState<DeliverableRow | null>(null);
  /** The version an address named when only its id found its document. */
  const [addressVersion, setAddressVersion] = useState<string | null>(null);
  // «Ver los N» of Sugeridos pressed (back to the first ones with another filter).
  const [allSuggested, setAllSuggested] = useState(false);
  const suggestedRef = useRef<HTMLElement>(null);
  // «Ver los N» goes once pressed: the focus goes on to the first row it brought.
  const focusBrought = useRef(false);
  useEffect(() => {
    if (!allSuggested || !focusBrought.current) return;
    focusBrought.current = false;
    suggestedRef.current?.querySelectorAll<HTMLElement>('.ds-row')[SUGGESTED_FIRST]?.focus();
  }, [allSuggested]);
  const [mobilePane, setMobilePane] = useState<'list' | 'doc'>('list');
  // An address that names a document opens it, also while Entregables is already on screen (a link,
  // «atrás»): nothing opens by itself any more, so the address is the only way in besides a click.
  // Every arrival at such an address counts (the same `?doc=` again after picking another row), and
  // a phone shows the document, not the list.
  const query = routeQuery.value;
  const from = parseOrigin(query.get('from'));
  const fromValue = from ? originParam(from) : null;
  useEffect(() => {
    const doc = query.get('doc');
    if (!doc) return;
    setSelectedId(doc);
    setMobilePane('doc');
  }, [query]);

  // The filters live in the address (`?project=<id>&project=<id>&kind=…&origin=…`): a reload or a
  // link keeps them. Projects by id; one that is gone (or not known yet) filters nothing.
  const routine = query.get('routine');
  const recipeName = query.get('recipe');
  const recipeLayer = query.get('recipeLayer');
  const recipe = recipeName && recipeLayer ? { name: recipeName, layer: recipeLayer } : null;
  // The recipe's title, when the address names one: read once if the page was opened from a link.
  useEffect(() => { if (recipe && !recipesView.value) void loadRecipes().catch(() => {}); }, [recipe?.name, recipe?.layer]);
  const origin = routine || recipe ? 'all' : originOf(query.get('origin'));
  const kind = kindOf(query.get('kind'));
  const wantedIds = query.getAll('project');
  // No more than the server takes: the first ones of the address.
  const chosen = [...new Set(wantedIds)].slice(0, DELIVERABLES_PROJECTS_MAX).flatMap((id) => {
    const p = projects.value.find((x) => x.id === id);
    return p ? [p] : [];
  });
  const projectPaths = chosen.map((p) => p.path);
  const projectsKey = projectPaths.join('\n');

  // Tuning the filters replaces the address: «atrás» leaves Entregables, not one click at a time.
  const setFilters = (next: { origin?: OriginFilter; kind?: KindFilter; projects?: readonly string[] }) => {
    const o = next.origin ?? origin;
    const k = next.kind ?? kind;
    go('deliverables', undefined, undefined, {
      project: next.projects ?? wantedIds,
      kind: k !== 'all' ? k : null,
      origin: !routine && !recipe && o !== 'all' ? o : null,
      routine,
      ...(recipe ? { recipe: recipe.name, recipeLayer: recipe.layer } : {}),
      doc: selectedId,
      from: fromValue,
    }, { replace: true });
  };

  // Once the projects are known, an id none of them has (gone, or mistyped in a link) leaves the address.
  const projectsKnown = projectsLoaded.value;
  const wantedKey = wantedIds.join('\n');
  useEffect(() => {
    if (!projectsKnown || route.peek() !== 'deliverables') return;
    const kept = [...new Set(wantedIds)].filter((id) => projects.value.some((p) => p.id === id));
    if (kept.length !== wantedIds.length) setFilters({ projects: kept });
  }, [projectsKnown, wantedKey, projects.value]);

  useEffect(() => {
    setLimit(DELIVERED_PAGE);
    setSupersededRow(null);
    setAddressRow(null);
    setAddressVersion(null);
    setAllSuggested(false);
  }, [origin, projectsKey, kind, routine, recipe?.name, recipe?.layer]);

  const tick = deliverablesTick.value;
  useEffect(() => {
    let gone = false;
    const read = () =>
      void api.deliverables(deliverablesQuery(origin, projectPaths, kind, limit, true, false, false, false, routine, recipe)).then(
        (v) => {
          if (gone) return;
          setView(v);
          setLoadedWith(deliverablesQuery(origin, projectPaths, kind, undefined, true, true, false, false, routine, recipe));
          setFailed(false);
          setNow(Date.now());
        },
        () => {
          if (!gone) setFailed(true);
        },
      );
    const timer = setTimeout(read, view ? 300 : 0);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [tick, retry, origin, projectsKey, kind, limit, routine, recipe?.name, recipe?.layer]);

  const delivered = view?.delivered ?? [];
  const suggested = view?.suggested ?? [];
  const allRows = [...delivered, ...suggested];
  const found = selectedId ? withVersions(allRows).find((r) => r.id === selectedId) ?? null : null;
  const mainMatch = found ? parentOf(allRows, found) : null;
  const mainVersion = found && mainMatch && found.id !== mainMatch.id ? found.id : undefined;
  // Entering Entregables opens nothing: the reader waits for a row (or the address's `?doc=`).
  const selectedRow = mainMatch ?? supersededRow?.parent ?? addressRow ?? null;
  const initialVersionId = mainMatch ? mainVersion : supersededRow?.version ?? addressVersion ?? undefined;
  // Sugeridos shows its first ones, so a long list does not hide Superados under it; all of them
  // when asked, or once when an address names one of the others (a later reload that moves rows
  // around changes nothing by itself).
  const shownSuggested = allSuggested ? suggested : suggested.slice(0, SUGGESTED_FIRST);
  const addressDoc = query.get('doc');
  const addressSeen = useRef<string | null>(null);
  useEffect(() => {
    if (!view || !addressDoc || addressSeen.current === addressDoc) return;
    const at = view.suggested.findIndex((r) => r.id === addressDoc || r.versions?.some((v) => v.id === addressDoc));
    if (at < 0 && !view.delivered.some((r) => r.id === addressDoc || r.versions?.some((v) => v.id === addressDoc))) return;
    addressSeen.current = addressDoc;
    if (at >= SUGGESTED_FIRST) setAllSuggested(true);
  }, [view, addressDoc]);

  // An address that names a version kept from before: its row comes with the superseded ones, which
  // are read only when opened. It opens there too (a reload, a link, «atrás»).
  const triedSuperseded = useRef<string | null>(null);
  useEffect(() => {
    const doc = addressDoc;
    if (!view || !doc || mainMatch || !loadedWith || triedSuperseded.current === doc) return;
    triedSuperseded.current = doc;
    let gone = false;
    void api.deliverables(loadedWith).then(
      (v) => {
        if (gone) return;
        const r = withVersions(v.delivered).find((x) => x.id === doc);
        if (!r) return;
        const parent = parentOf(v.delivered, r);
        setSupersededRow({ parent, ...(r.id !== parent.id ? { version: r.id } : {}) });
        setMobilePane('doc');
      },
      () => {},
    );
    return () => { gone = true; };
  }, [view, addressDoc, mainMatch?.id, loadedWith]);

  // A row beyond the page (or one no filter of the address would list): one row by id, never the
  // whole list. A version here opens alone; the ones inside the page keep their document's versions.
  const triedId = useRef<string | null>(null);
  useEffect(() => {
    const doc = addressDoc;
    if (!view || !doc || mainMatch || triedId.current === doc) return;
    triedId.current = doc;
    let gone = false;
    void api.deliverables(`?id=${encodeURIComponent(doc)}&group=1`).then(
      (v) => {
        if (gone) return;
        const r = [...v.delivered, ...v.suggested].find((x) => x.id === doc || x.versions?.some((y) => y.id === doc));
        if (r) {
          setAddressRow(r);
          setAddressVersion(r.id === doc ? null : doc);
          setMobilePane('doc');
        }
      },
      () => {},
    );
    return () => { gone = true; };
  }, [view, addressDoc, mainMatch?.id]);

  useEffect(() => {
    if (!view) return;
    const isVersion = !!selectedRow?.versions?.some((v) => v.id === selectedId);
    if (!selectedRow && selectedId !== null) setSelectedId(null);
    else if (selectedRow && selectedId !== selectedRow.id && !isVersion) setSelectedId(selectedRow.id);
    // The open one went (removed, gone from the list): a phone goes back to the list, never left
    // on an empty pane with no way back.
    if (!selectedRow) setMobilePane('list');
  }, [view, selectedRow?.id, selectedId]);

  const pickRow = (r: DeliverableRow) => {
    setSupersededRow(null);
    setAddressRow(null);
    setAddressVersion(null);
    setSelectedId(r.id);
    setMobilePane('doc');
    rowOpened(r);
    rememberDeliverableName(r);
    // The document is in the address (4C): a reload, a link and «atrás» open it; another row
    // replaces the same step, as the filters do.
    go('deliverables', undefined, undefined, {
      project: wantedIds,
      kind: kind !== 'all' ? kind : null,
      origin: !routine && !recipe && origin !== 'all' ? origin : null,
      routine,
      ...(recipe ? { recipe: recipe.name, recipeLayer: recipe.layer } : {}),
      doc: r.id,
      from: fromValue,
    }, { replace: true });
  };

  /** A version it keeps from before: its own document, also in the address. */
  const pickSuperseded = (r: DeliverableRow) => {
    setSupersededRow({ parent: r });
    setAddressRow(null);
    setAddressVersion(null);
    setSelectedId(r.id);
    setMobilePane('doc');
    rememberDeliverableName(r);
    go('deliverables', undefined, undefined, {
      project: wantedIds,
      kind: kind !== 'all' ? kind : null,
      origin: !routine && !recipe && origin !== 'all' ? origin : null,
      routine,
      ...(recipe ? { recipe: recipe.name, recipeLayer: recipe.layer } : {}),
      doc: r.id,
      from: fromValue,
    }, { replace: true });
  };

  const removeRow = async (row: DeliverableRow) => {
    const name = rowName(row);
    let ids: string[];
    try {
      ids = discardedEntries(await api.removeDeliverable(row.id, true));
    } catch (e) {
      showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
      return;
    }
    deliverablesTick.value++;
    const versions = (row.versions ?? []).filter((v) => v.path === row.path).length;
    if (!ids.length) {
      showToast(tr('deliverables.removedRow', { name }));
      return;
    }
    showToast(
      tr(versions ? 'deliverables.removedDocument' : 'deliverables.removed', { name, n: versions + 1 }),
      async () => {
        await undoDiscard(ids, row);
        deliverablesTick.value++;
      },
    );
  };

  const deliveredTotal = view?.deliveredTotal ?? 0;
  const places = view?.projects ?? [];
  const left = Math.max(0, deliveredTotal - limit);
  const filtered = origin !== 'all' || chosen.length > 0 || kind !== 'all' || routine !== null || recipe !== null;
  const routineName = routine
    ? routinesView.value.routines.find((r) => r.id === routine)?.name ??
      delivered.find((r) => r.routineId === routine)?.routineName ??
      null
    : null;
  const recipeTitle = recipe
    ? recipesView.value?.recipes.find((r) => r.name === recipe.name && r.layer === recipe.layer)?.title ??
      delivered.find((r) => r.recipe?.name === recipe.name && r.recipe.layer === recipe.layer)?.recipe?.name ??
      null
    : null;
  // Only projects with deliverables (the server's list, from everything before filtering), and the
  // chosen ones even when they have none now.
  const known = places.flatMap((path) => {
    const p = projects.value.find((x) => x.path === path);
    return p ? [{ id: p.id, name: p.name }] : [];
  });
  const choices = [...known, ...chosen.filter((c) => !known.some((k) => k.id === c.id)).map((c) => ({ id: c.id, name: c.name }))];
  const chosenIds = chosen.map((p) => p.id);
  const toggleProject = (id: string) => {
    if (chosenIds.includes(id)) setFilters({ projects: chosenIds.filter((x) => x !== id) });
    else if (chosenIds.length < DELIVERABLES_PROJECTS_MAX) setFilters({ projects: [...chosenIds, id] });
  };
  const names = chosen.map((p) => p.name);
  const projectsChip =
    names.length > 2
      ? tr('deliverables.projectsMore', { names: names.slice(0, 2).join(', '), n: names.length - 2 })
      : names.join(', ');
  const filterCount = (kind !== 'all' ? 1 : 0) + (chosen.length ? 1 : 0);
  const showFilters = !!view && (places.length > 0 || filtered);

  const liveSession = selectedRow ? hasLiveBattutaSession(selectedRow) : false;

  // The common column head: «Entregables», its filters at the right, the origin as underlined tabs,
  // the filters on as chips, and what the list needs to say (a routine's filter, a failed refresh).
  const head: ColumnHeadProps = {
    title: tr('deliverables.title'),
    actions: failed || showFilters ? (
      <>
        {failed ? (
          <Button size="sm" onClick={() => setRetry((x) => x + 1)}>
            {tr('deliverables.retry')}
          </Button>
        ) : null}
        {showFilters ? (
          <FilterPopover
            label={tr('deliverables.filters')}
            count={filterCount}
            clearLabel={tr('deliverables.filtersClear')}
            closeLabel={tr('deliverables.filtersClose')}
            onClear={() => setFilters({ kind: 'all', projects: [] })}
          >
            <fieldset class="ds-filter-group">
              <legend>{tr('deliverables.kindLabel')}</legend>
              {KIND_FILTERS.map((f) => (
                <label key={f} class="ds-filter-option">
                  <input
                    type="radio"
                    name="bt-deliv-kind"
                    checked={kind === f}
                    onChange={() => setFilters({ kind: f })}
                  />
                  <span>{tr(KIND_KEYS[f])}</span>
                </label>
              ))}
            </fieldset>
            {choices.length > 1 || chosen.length > 0 ? (
              <ProjectChoices choices={choices} chosen={chosenIds} onToggle={toggleProject} />
            ) : null}
          </FilterPopover>
        ) : null}
      </>
    ) : undefined,
    // A routine's deliveries are all a routine's: no origin to choose, which would only leave an empty list. The same for a recipe's.
    views: showFilters && !routine && !recipe
      ? {
          class: 'bt-deliv-origin-tabs',
          label: tr('deliverables.filterLabel'),
          value: origin,
          options: ORIGIN_FILTERS.map((f) => ({ value: f, label: tr(ORIGIN_KEYS[f]) })),
          onChange: (o: string) => setFilters({ origin: o as OriginFilter }),
        }
      : undefined,
    chips: filterCount > 0 ? (
      <>
        {kind !== 'all' ? (
          <FilterChip
            label={tr(KIND_KEYS[kind])}
            removeLabel={tr('deliverables.chipRemove', { name: tr(KIND_KEYS[kind]) })}
            onRemove={() => setFilters({ kind: 'all' })}
          />
        ) : null}
        {chosen.length ? (
          <FilterChip
            label={projectsChip}
            removeLabel={tr('deliverables.chipRemove', { name: names.join(', ') })}
            onRemove={() => setFilters({ projects: [] })}
          />
        ) : null}
      </>
    ) : undefined,
    notices: (
      <>
        <DeliverablesBack />
        {routine || recipe || (failed && view) ? (
          <>
            {routine ? (
              <BannerBar tone="neutral">
                <span>
                  {routineName
                    ? tr('deliverables.routineFilter', { name: routineName })
                    : tr('deliverables.routineFilterGone')}
                </span>{' '}
                <Button variant="link" type="button" onClick={() =>
                    go('deliverables', undefined, undefined, { project: wantedIds, kind: kind !== 'all' ? kind : null, doc: selectedId, from: fromValue, ...(recipe ? { recipe: recipe.name, recipeLayer: recipe.layer } : {}) })
                  }
                >
                  {tr('deliverables.routineFilterClear')}
                </Button>
              </BannerBar>
            ) : null}

            {recipe ? (
              <BannerBar tone="neutral">
                <span>
                  {recipeTitle
                    ? tr('deliverables.recipeFilter', { name: recipeTitle })
                    : tr('deliverables.recipeFilterGone')}
                </span>{' '}
                <Button variant="link" type="button" onClick={() =>
                    go('deliverables', undefined, undefined, { project: wantedIds, kind: kind !== 'all' ? kind : null, doc: selectedId, from: fromValue })
                  }
                >
                  {tr('deliverables.routineFilterClear')}
                </Button>
              </BannerBar>
            ) : null}

            {failed && view ? <BannerBar tone="amber">{tr('deliverables.listRefreshFailed')}</BannerBar> : null}
          </>
        ) : null}
      </>
    ),
  };

  const list = (
        <>
          {!view ? (
            <p class="ds-meta bt-deliv-empty-list">{failed ? tr('files.failed', { detail: '' }) : tr('files.loading')}</p>
          ) : (
            <>
              <section aria-label={tr('deliverables.delivered', { n: deliveredTotal })}>
                <div id="dl-delivered-title" tabIndex={-1}><GroupHeading label={tr('deliverables.delivered', { n: deliveredTotal })} /></div>
                {delivered.length ? (
                  delivered.map((r) => (
                    <ListRow
                      key={r.id}
                      selected={selectedRow?.id === r.id}
                      unread={r.state === 'new' || r.state === 'glimpsed'}
                      leading={<FileIcon name={r.path} image={r.kind === 'image'} size={15} class="dl-icon" />}
                      title={rowName(r)}
                      subtitle={rowSubtitle(r, tr)}
                      meta={rowTime(lang(), r.at, now)}
                      badge={rowBadge(r, tr)}
                      onClick={() => pickRow(r)}
                    />
                  ))
                ) : (
                  <p class="ds-meta bt-deliv-empty-list">
                    {tr(filtered ? 'deliverables.filteredEmpty' : 'deliverables.deliveredEmpty')}
                  </p>
                )}
                {left > 0 ? (
                  <div class="bt-deliv-empty-list">
                    <Button size="sm" onClick={() => setLimit(limit + DELIVERED_PAGE)}>
                      {tr('deliverables.more', { n: left })}
                    </Button>
                  </div>
                ) : null}
              </section>

              <section ref={suggestedRef} aria-label={tr('deliverables.suggested', { n: suggested.length })}>
                <GroupHeading label={tr('deliverables.suggested', { n: suggested.length })} />
                {suggested.length ? (
                  shownSuggested.map((r) => (
                    <ListRow
                      key={r.id}
                      selected={selectedRow?.id === r.id}
                      leading={<FileIcon name={r.path} image={r.kind === 'image'} size={15} class="dl-icon" />}
                      title={rowName(r)}
                      subtitle={rowSubtitle(r, tr)}
                      meta={rowTime(lang(), r.at, now)}
                      badge={rowBadge(r, tr)}
                      onClick={() => pickRow(r)}
                    />
                  ))
                ) : (
                  <p class="ds-meta bt-deliv-empty-list">
                    {tr(filtered ? 'deliverables.filteredEmpty' : 'deliverables.suggestedEmpty')}
                  </p>
                )}
                {shownSuggested.length < suggested.length ? (
                  <div class="bt-deliv-empty-list">
                    <Button
                      size="sm"
                      onClick={() => {
                        focusBrought.current = true;
                        setAllSuggested(true);
                      }}
                    >
                      {tr('deliverables.suggestedAll', { n: suggested.length })}
                    </Button>
                  </div>
                ) : null}
              </section>

              <DeliverablesSuperseded
                total={view.supersededTotal ?? 0}
                query={loadedWith}
                now={now}
                onSelect={pickSuperseded}
              />
            </>
          )}
        </>
  );

  // The reader brings its own bar and desk: a bare detail. On a phone its bar holds the way back.
  return (
    <MasterDetail
      class="bt-deliv-screen"
      listLabel={tr('deliverables.selectListLabel')}
      head={head}
      list={list}
      pane={mobilePane === 'doc' ? 'detail' : 'list'}
      bareDetail
      detail={!selectedRow ? (
        // No button: the Asistente is in the bar above (⌘J).
        <EmptyPane icon="deliverables" title={tr('deliverables.emptyPick')} />
      ) : (
        <DeliverableReader
          row={selectedRow}
          initialVersionId={initialVersionId}
          now={now}
          showOpenChat={liveSession}
          onOpenChat={(r) => openSession(r.sessionId!, { tab: 'document', params: { doc: r.id }, from: { kind: 'deliverables', id: r.id } })}
          onRemove={(r) => void removeRow(r)}
          headerLeading={(tight) =>
            tight ? (
              <IconButton
                icon="chevron-left"
                label={tr('deliverables.backToListLabel')}
                class="bt-deliv-mobile-back ds-md-back-target"
                onClick={() => setMobilePane('list')}
              />
            ) : (
              <Button
                variant="ghost"
                size="sm"
                class="bt-deliv-mobile-back ds-md-back-target"
                onClick={() => setMobilePane('list')}
              >
                {tr('deliverables.backToList')}
              </Button>
            )
          }
        />
      )}
    />
  );
}

/** «Proyecto» in the filters: a box per project, with a search box when there are many. */
function ProjectChoices({
  choices,
  chosen,
  onToggle,
}: {
  choices: readonly { id: string; name: string }[];
  chosen: readonly string[];
  onToggle: (id: string) => void;
}): VNode {
  const tr = t.value;
  const [search, setSearch] = useState('');
  const words = folded(search.trim());
  const shown = words ? choices.filter((p) => folded(p.name).includes(words)) : choices;
  // As many as the server takes: the rest cannot be ticked until one is unticked.
  const full = chosen.length >= DELIVERABLES_PROJECTS_MAX;
  return (
    <fieldset class="ds-filter-group">
      <legend>{tr('deliverables.projectLabel')}</legend>
      {choices.length >= PROJECT_SEARCH_FROM ? (
        <Input
          type="search"
          class="ds-filter-search"
          aria-label={tr('deliverables.projectSearch')}
          placeholder={tr('deliverables.projectSearch')}
          value={search}
          onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
        />
      ) : null}
      {full ? <p class="ds-meta">{tr('deliverables.projectCap', { n: DELIVERABLES_PROJECTS_MAX })}</p> : null}
      {shown.map((p) => {
        const on = chosen.includes(p.id);
        return (
          <label key={p.id} class="ds-filter-option">
            <Checkbox checked={on} disabled={full && !on} onChange={() => onToggle(p.id)} />
            <span title={p.name}>{p.name}</span>
          </label>
        );
      })}
      {!shown.length ? <p class="ds-meta">{tr('deliverables.projectNone')}</p> : null}
    </fieldset>
  );
}
