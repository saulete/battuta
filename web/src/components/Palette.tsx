import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { signal } from '@preact/signals';
import { t, go, openSession, route, routeId, openInFiles, openInProject, appState, now } from '../store.ts';
import { Button, Dialog } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { matchesName, norm } from '../text-match.ts';
import { placeName, sessions, projects } from '../sessions.ts';
import { aliveBelow, stateOf, stateVars } from '../session-order.ts';
import { attention, stateFacts, type Delegation } from '../attention.ts';
import { Snippet } from './Snippet.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { ago } from '../format.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { askClose, canClose } from '../close.ts';
import type { DocHit, SearchHit, SessionSummary } from '../../../src/shared/api.ts';
import { openMail } from '../mail.ts';
import { isOn } from '../modules.ts';
import { openNewSession, projectInFront } from '../new-session.ts';
import { DESTINATIONS, destinationOn, type Destination } from '../shell/destinations.ts';
import { splitPath, shortDir } from '../file-paths.ts';
import { loadTabs, tabsScope } from '../lib/file-tabs.ts';
import { appName, shownApps } from '../app-kit/shown.ts';
import { NAMED_KINDS, useNamed, type NamedKind } from '../named.ts';

/** ⌘K (spec 6). Open from anywhere; Ctrl+K outside the Mac. */
export const paletteOpen = signal(false);
/**
 * ⌘P (Ctrl+P outside the Mac) opens it on files only («Abrir rápido»): those of the
 * folder on screen (a session's, a project's), and with nothing typed, the files open in its tabs.
 * Only where there is a Ficheros; elsewhere ⌘P is still the browser's «Imprimir».
 */
export const paletteMode = signal<'all' | 'files'>('all');

/** The page of Ficheros the user is in: a session's, a project's or an outside session's. */
export function filesHere(): { r: 'session' | 'project' | 'outside'; id: string } | null {
  const r = route.value;
  return routeId.value && (r === 'session' || r === 'project' || r === 'outside') ? { r: r as 'session' | 'project' | 'outside', id: routeId.value } : null;
}

/** `stay`: running it keeps the palette open (try the search again). */
interface Row { key: string; group: Key; label: ComponentChildren; sub?: string; tag?: Key; run: () => void; stay?: boolean }

/** Always on top, as in the mockup: what starts something new. */
const STARTS: [Key, () => void][] = [['palette.newSession', openNewSession]];
type DestinationId = keyof typeof DESTINATIONS;
/** The palette's own order; the route, the module and an old name come from the shared destinations. */
const GOTO: readonly [Key, DestinationId][] = [
  ['palette.goYourTurn', 'inbox'], ['palette.goSessions', 'sessions'], ['palette.goAllSessions', 'allSessions'], ['palette.goMail', 'mail'], ['palette.goTasks', 'tasks'], ['palette.goProjects', 'projects'],
  ['palette.goRoutines', 'routines'], ['palette.goDeliverables', 'deliverables'], ['palette.goLibrary', 'library'], ['palette.goRecipes', 'recipes'], ['palette.goUsage', 'usage'], ['palette.goSearch', 'search'], ['palette.goSettings', 'settings'], ['palette.goStatus', 'status'],
];
const destinationOf = (id: DestinationId): Destination => DESTINATIONS[id];
/** How many of each kind found by its name, and the word at their right. */
const SHOWN_NAMED = 4;
const NAMED_TAGS: Record<NamedKind, Key> = { tasks: 'palette.tagTask', routines: 'palette.tagRoutine', recipes: 'palette.tagRecipe', deliverables: 'palette.tagDeliverable' };
/** How many conversation matches the palette shows; the rest are in Buscar. */
const SHOWN_HITS = 4;
/**
 * How many documents it shows, how many it asks for (the server drops the hits of
 * projects it no longer knows from twice that, so a few more keep three for the palette), and how
 * long it waits before asking and before leaving the group out.
 */
const SHOWN_DOCS = 3;
const ASKED_DOCS = 10;
const DOCS_WAIT_MS = 200;
const DOCS_GIVE_UP_MS = 5000;

/** «tienda · te toca»: where a session is and what it is doing. */
function sessionSub(s: SessionSummary, below: Map<string, number>, att: Delegation): string {
  const tr = t.value;
  const known = projects.value.find((x) => x.path === s.projectPath);
  const p = known ? placeName(known) : '';
  if (s.status === 'closed') return [p, tr('palette.closed')].filter(Boolean).join(' · ');
  const v = stateOf(s, { ...stateFacts(s, below, att), now: now.value });
  return [p, tr(v.word, stateVars(v))].filter(Boolean).join(' · ');
}

export function Palette() {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const [q, setQ] = useState('');
  // The selected row by its key, so rows that arrive later never slide another one under it.
  const [sel, setSel] = useState<string | null>(null);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [found, setFound] = useState<{ files: string[]; branches: string[] }>({ files: [], branches: [] });
  // The conversations' search could not answer (its worker failed or is starting again).
  const [failed, setFailed] = useState(false);
  const [indexing, setIndexing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // With the text they answer: shown only while the box still says it.
  const [docs, setDocs] = useState<{ q: string; list: DocHit[] }>({ q: '', list: [] });
  const input = useRef<HTMLInputElement>(null);
  const pid = projectInFront();
  const below = aliveBelow(sessions.value);
  const att = attention(sessions.value, now.value);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // ⌘K on the Mac (Ctrl+K stays the text fields' own there); Ctrl+K elsewhere.
      const mod = navigator.platform.startsWith('Mac') ? e.metaKey : e.ctrlKey;
      if (!mod || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      const want = key === 'k' ? 'all' : key === 'p' && filesHere() ? 'files' : null;
      if (!want) return;
      e.preventDefault();
      // The same keys again close it; the other one switches to its own.
      if (paletteOpen.value && paletteMode.value === want) { paletteOpen.value = false; paletteMode.value = 'all'; return; }
      paletteMode.value = want;
      paletteOpen.value = true;
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const here = paletteMode.value === 'files' ? filesHere() : null;
  // ⌘P: the files of the folder on screen, as its Ficheros finds them.
  const [inFolder, setInFolder] = useState<string[]>([]);
  useEffect(() => { if (paletteOpen.value) { setQ(''); setSel(null); setHits([]); setDocs({ q: '', list: [] }); setFound({ files: [], branches: [] }); setInFolder([]); setTimeout(() => input.current?.focus(), 0); } }, [paletteOpen.value, paletteMode.value]);
  useEffect(() => {
    if (!paletteOpen.value || !here || !q.trim()) { setInFolder([]); return; }
    const ac = new AbortController();
    const timer = setTimeout(() => void api.panel.find(here.r, here.id, q.trim(), ac.signal).then(setInFolder, () => {}), 120);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [q, here?.r, here?.id, paletteOpen.value]);
  const docsOn = isOn('documents') && !here;
  // Inside the documents, on its own: after a pause in the typing, the one before
  // cancelled; slow or failing, its group is left out and the rest of the palette is as it was.
  const qt = q.trim();
  useEffect(() => {
    if (!paletteOpen.value || !docsOn || qt.length < 2) return;
    const ac = new AbortController();
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      // Past the wait it is cancelled, and as cancelled its answer is never shown.
      giveUp = setTimeout(() => ac.abort(), DOCS_GIVE_UP_MS);
      void api.searchDocuments(qt, ASKED_DOCS, ac.signal)
        .then((r) => { if (!ac.signal.aborted) setDocs({ q: qt, list: r }); }, () => { if (!ac.signal.aborted) setDocs({ q: qt, list: [] }); })
        .finally(() => clearTimeout(giveUp));
    }, DOCS_WAIT_MS);
    return () => { clearTimeout(timer); clearTimeout(giveUp); ac.abort(); };
  }, [qt, paletteOpen.value, docsOn]);
  const shownDocs = docsOn && docs.q === qt ? docs.list.slice(0, SHOWN_DOCS) : [];
  const byName = useNamed(q, { on: paletteOpen.value && !here, limit: SHOWN_NAMED });
  // The text of the conversations and the project's files, a moment after typing stops.
  useEffect(() => {
    if (!paletteOpen.value || here) return;
    const ac = new AbortController();
    const timer = setTimeout(() => {
      if (q.trim().length >= 2) {
        void api.search(q, 50, ac.signal).then((r) => { setFailed(false); setIndexing(r.indexing); setHits(r.hits); }, (e: unknown) => {
          if (!ac.signal.aborted && e instanceof ApiError && e.status === 503) { setFailed(true); setHits([]); }
          // Dropped for a newer search of another tab (409): asked again, so no stale results stay.
          else if (!ac.signal.aborted && e instanceof ApiError && e.status === 409) setAttempt((n) => n + 1);
        });
      } else { setHits([]); setFailed(false); setIndexing(false); }
      if (pid && q.trim()) void api.find(pid, q, ac.signal).then(setFound, () => {});
      else setFound({ files: [], branches: [] });
    }, 160);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [q, pid, paletteOpen.value, attempt, !!here]);

  if (!paletteOpen.value) return null;
  // Emptied on closing too, so opening it again never shows the last search for a moment.
  const close = () => { paletteOpen.value = false; paletteMode.value = 'all'; setQ(''); setDocs({ q: '', list: [] }); };
  const n = norm(q.trim());
  const match = (s: string) => !n || norm(s).includes(n);
  const called = (s: string) => !n || matchesName(s, n);
  // A project's file: in the session's Ficheros when the user is in one of that project, else the project's.
  const openHere = (projectId: string, path: string) => {
    if (route.value === 'session' && routeId.value && pid === projectId) openInFiles('session', routeId.value, { path });
    else openInProject(projectId, path);
  };
  const projectName = (path: string | null) => projects.value.find((p) => p.path === path)?.name ?? '';
  /** A file of ⌘P: its name, and its folder below, shortened from the start. */
  const fileRow = (group: Key, f: string): Row => {
    const { dir, name } = splitPath(f);
    return { key: `${group}-${f}`, group, label: name, ...(dir ? { sub: shortDir(dir, 3) } : {}), tag: 'palette.tagFile', run: () => { if (here) openInFiles(here.r, here.id, { path: f }); } };
  };
  const fileRows: Row[] = !here ? [] : q.trim()
    ? inFolder.slice(0, 30).map((f) => fileRow('palette.files', f))
    : loadTabs(tabsScope(here.r, here.id)).paths.map((f) => fileRow('palette.openFiles', f));
  const starts = STARTS.map(([k, run]): Row => ({ key: `a-${k}`, group: 'palette.actions', label: tr(k), run }));
  const startsNamed = STARTS.some(([k]) => match(tr(k)));
  // What is named so goes first, of any kind; then what holds the words inside.
  const rows: Row[] = here ? fileRows : [
    ...(startsNamed ? starts : []),
    // «Cerrar Battuta», where it may close from; found by its name.
    ...(canClose() && n && match(tr('close.button')) ? [{ key: 'a-close', group: 'palette.actions' as Key, label: tr('close.button'), run: () => void askClose() }] : []),
    // A module that is off is not offered; a screen is still found by an old name.
    ...(n ? GOTO.filter(([k, id]) => match(tr(k)) || (!!destinationOf(id).also && match(tr(destinationOf(id).also!)))) : GOTO)
      .filter(([, id]) => destinationOn(destinationOf(id)))
      .map(([k, id]): Row => ({ key: `a-${id}`, group: 'palette.actions', label: tr(k), run: () => (id === 'mail' ? openMail() : go(destinationOf(id).route, destinationOf(id).id)) })),
    // Each app the page shows, by its name.
    ...shownApps().map((a) => ({ a, label: tr('palette.goApp', { name: appName(a) }) })).filter(({ label }) => !n || match(label))
      .map(({ a, label }): Row => ({ key: `a-app-${a.id}`, group: 'palette.actions', label, run: () => go(a.id) })),
    ...sessions.value.filter((s) => s.status !== 'archived' && called(s.name)).slice(0, n ? 6 : 4).map((s): Row => ({ key: `s-${s.id}`, group: 'palette.sessions', label: s.name, sub: sessionSub(s, below, att), tag: 'palette.tagSession', run: () => openSession(s.id) })),
    // An app's project is its app's, never Proyectos'.
    ...projects.value.filter((p) => !p.hidden && !p.app && called(p.name)).slice(0, n ? 5 : 3).map((p): Row => ({ key: `p-${p.id}`, group: 'palette.projects', label: p.name, sub: p.path, tag: 'palette.tagProject', run: () => go('project', p.id) })),
    ...NAMED_KINDS.flatMap((kind) => byName.filter((x) => x.kind === kind).slice(0, SHOWN_NAMED).map((x): Row => ({ key: x.key, group: `palette.${kind}`, label: x.name, ...(x.note ? { sub: x.note } : {}), tag: NAMED_TAGS[kind], run: x.open }))),
    ...found.files.slice(0, 6).map((f): Row => ({ key: `f-${f}`, group: 'palette.files', label: f, sub: pid ? projectName(projects.value.find((p) => p.id === pid)?.path ?? null) : undefined, tag: 'palette.tagFile', run: () => { if (pid) openHere(pid, f); } })),
    ...found.branches.slice(0, 4).map((b): Row => ({ key: `b-${b}`, group: 'palette.branches', label: b, tag: 'palette.tagBranch', run: () => { if (pid) go('project', pid, 'git'); } })),
    ...(failed && q.trim().length >= 2 ? [{ key: 'h-failed', group: 'palette.text' as Key, label: `${tr('search.unavailable')} · ${tr('search.retry')}`, run: () => setAttempt((x) => x + 1), stay: true }] : []),
    // Still on the index's first pass: what it finds may lack the oldest conversations; it says so.
    ...(indexing && !failed && q.trim().length >= 2 ? [{ key: 'h-indexing', group: 'palette.text' as Key, label: tr('search.indexing'), run: () => {}, stay: true }] : []),
    ...hits.slice(0, SHOWN_HITS).map((h): Row => ({
      key: `h-${h.sessionId}`, group: 'palette.text', label: <Snippet text={`…${h.snippet.replace(/[\s.…]+$/, '')}…`} />, sub: [h.name, ago(lang, h.at)].join(' · '), tag: 'palette.tagMessage',
      run: () => openSession(h.sessionId, { outside: h.kind !== 'battuta' && !sessions.value.some((s) => s.id === h.sessionId) }),
    })),
    // Last: it comes on its own time, so arriving it does not move the rows above under the selection.
    ...shownDocs.map((d): Row => ({
      key: `d-${d.projectId}:${d.path}`, group: 'palette.documents', label: <Snippet text={d.snippet} />, sub: [d.name, projectName(d.projectPath), splitPath(d.path).dir].filter(Boolean).join(' · '), tag: 'palette.tagDocument',
      run: () => openHere(d.projectId, d.path),
    })),
  ];
  // Always, with two letters or more: Buscar, with its filters, the conversations and the documents.
  const all = qt.length >= 2 && !here ? { key: 'all', group: 'palette.text' as Key, label: tr('palette.searchAll', { q: qt }), run: () => go('search', encodeURIComponent(qt)) } : null;
  // The ways on when nothing found is it: a new session (first when it is named so) and Buscar.
  const ways: Row[] = here ? [] : [...(startsNamed ? [] : starts), ...(all ? [all] : [])];
  const list: Row[] = [...rows, ...ways];
  const at = Math.max(0, sel === null ? 0 : list.findIndex((r) => r.key === sel));
  const pick = (r: Row | undefined) => { if (!r) return; if (!r.stay) close(); r.run(); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setSel(list[Math.min(at + 1, list.length - 1)]?.key ?? null); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(list[Math.max(at - 1, 0)]?.key ?? null); }
    else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); pick(list[at]); }
  };
  let last: Key | null = null;
  return (
    <Dialog
      headless
      class="palette"
      title={tr(here ? 'palette.filesLabel' : 'palette.label')}
      onClose={close}
    >
        <div class="palette-head">
          <DesignIcon name="search" size={16} class="palette-icon" />
          <label class="palette-field">
            <span class="visually-hidden">{tr(here ? 'palette.filesLabel' : 'palette.label')}</span>
            <input ref={input} class="palette-input" value={q} placeholder={tr(here ? 'palette.filesPlaceholder' : 'palette.placeholder')} role="combobox" aria-expanded="true" aria-controls="palette-list"
              aria-activedescendant={list[at] ? `pal-${at}` : undefined} onInput={(e) => { setQ((e.target as HTMLInputElement).value); setSel(null); }} onKeyDown={onKey} />
          </label>
          <Button variant="ghost" size="sm" class="palette-esc" type="button" onClick={close}>{tr('palette.esc')}</Button>
        </div>
        <ul id="palette-list" class="palette-list" role="listbox">
          {list.map((r, i) => {
            const isAll = r === all;
            const isWay = ways.includes(r);
            const head = !isWay && r.group !== last ? <li key={`g-${r.group}`} class="palette-group" role="presentation">{tr(r.group)}</li> : null;
            if (!isWay) last = r.group;
            return [head, (
              <li key={r.key} id={`pal-${i}`} role="option" aria-selected={i === at} class={`palette-row${i === at ? ' on' : ''}${isWay ? ' way' : ''}${isAll ? ' all' : ''}`} onMouseMove={() => setSel(r.key)} onClick={() => pick(r)}>
                <span class="palette-text">
                  <span class="palette-label">{r.label}</span>
                  {r.sub && <span class="meta ds-meta palette-sub">{r.sub}</span>}
                </span>
                {r.tag && <span class="meta ds-meta palette-tag">{tr(r.tag)}</span>}
              </li>
            )];
          })}
          {n && !all && !here && !rows.length && <li class="meta ds-meta palette-empty">{tr('palette.empty')}</li>}
          {here && n && !rows.length && <li class="meta ds-meta palette-empty">{tr('palette.filesNone')}</li>}
        </ul>
        <div class="meta ds-meta palette-keys"><span>{tr('palette.keyMove')}</span><span>{tr('palette.keyOpen')}</span>{!here && <span>{tr(docsOn ? 'palette.keyInsideDocs' : 'palette.keyInside')}</span>}</div>
    </Dialog>
  );
}
