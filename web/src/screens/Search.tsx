import { Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { t, appState, openSession, routeId, openInProject, now } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { sessions, projects, railProjects } from '../sessions.ts';
import { Snippet } from '../components/Snippet.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { BannerBar, Button, ColumnSearch, EmptyNotice, Page, PopoverMenu, SegmentedControl } from '../design/primitives.tsx';
import { ago } from '../format.ts';
import { isOn } from '../modules.ts';
import { splitPath } from '../file-paths.ts';
import { NAMED_KINDS, useNamed, type NamedKind } from '../named.ts';
import type { SearchHit, ProjectView, DocHit } from '../../../src/shared/api.ts';
import './search-usage.css';

type Kind = 'all' | NamedKind | SearchHit['kind'] | 'documents' | 'files';
type Status = 'all' | 'open' | 'closed' | 'archived';
type When = 'any' | 'today' | 'week' | 'month';
const KINDS: Kind[] = ['all', ...NAMED_KINDS, 'battuta', 'outside', 'automatic', 'documents', 'files'];
const WHENS: When[] = ['any', 'today', 'week', 'month'];
const STATUSES: Status[] = ['all', 'open', 'closed', 'archived'];
/** How many projects «Ficheros» looks in when none is chosen: the active ones of the rail. */
const FILE_PROJECTS = 6;
/** How many deliverables «by name» asks for. */
const NAMED_LIMIT = 50;
const isNamed = (k: Kind): k is NamedKind => (NAMED_KINDS as readonly Kind[]).includes(k);

interface FileHit { project: ProjectView; path: string }

function since(w: When, at: number): number {
  if (w === 'any') return 0;
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  if (w === 'week') d.setDate(d.getDate() - 6);
  if (w === 'month') d.setDate(d.getDate() - 29);
  return d.getTime();
}

function decodeQuery(raw: string | null): string {
  try {
    return decodeURIComponent(raw ?? '');
  } catch {
    return '';
  }
}

/**
 * Buscar (spec 6): tasks, routines, recipes and deliverables by name, every conversation, inside the projects' documents (Documental) and the
 * projects' files by name, with filters by project, time, kind and state.
 */
export function Search() {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  // #/search/<words> lands with them typed (links, the palette and `battuta open --to search/…`).
  const [q, setQ] = useState(() => decodeQuery(routeId.value));
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => { searchRef.current?.focus(); }, []);
  const prevRouteId = useRef(routeId.value);
  useEffect(() => {
    if (prevRouteId.current !== routeId.value) {
      prevRouteId.current = routeId.value;
      setQ(decodeQuery(routeId.value));
    }
  }, [routeId.value]);

  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [docs, setDocs] = useState<DocHit[]>([]);
  const [files, setFiles] = useState<FileHit[]>([]);
  const [project, setProject] = useState('');
  const [kind, setKind] = useState<Kind>('all');
  const [status, setStatus] = useState<Status>('all');
  const [whenF, setWhen] = useState<When>('any');
  const [menu, setMenu] = useState<'project' | 'when' | 'status' | null>(null);
  // The conversations' search could not answer (its worker failed or is starting again).
  const [failed, setFailed] = useState(false);
  // The index has not ended a whole pass yet (its first, or made again for a new schema): the oldest may be missing.
  const [indexing, setIndexing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const docsOn = isOn('documents');
  useEffect(() => {
    const ac = new AbortController();
    const timer = setTimeout(() => {
      if (q.trim().length < 2) { setHits(null); setDocs([]); setFiles([]); setFailed(false); setIndexing(false); return; }
      void api.search(q, 200, ac.signal).then((r) => { setFailed(false); setIndexing(r.indexing); setHits(r.hits); }, (e: unknown) => {
        if (!ac.signal.aborted && e instanceof ApiError && e.status === 503) { setFailed(true); setHits([]); }
        // Dropped for a newer search of another tab (409): asked again, so no stale results stay.
        else if (!ac.signal.aborted && e instanceof ApiError && e.status === 409) setAttempt((n) => n + 1);
      });
      // Inside the documents: only with Documental on.
      if (docsOn) void api.searchDocuments(q, 100, ac.signal).then(setDocs, () => setDocs([]));
      else setDocs([]);
      // Files by name: the chosen project, or the active ones (spec 6).
      const where = project ? projects.value.filter((p) => p.path === project) : railProjects.value.filter((p) => p.exists).slice(0, FILE_PROJECTS);
      void Promise.all(where.map((p) => api.find(p.id, q.trim(), ac.signal).then((f) => f.files.map((path) => ({ project: p, path })), () => [] as FileHit[])))
        .then((all) => setFiles(all.flat()), () => {});
    }, 200);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [q, project, docsOn, attempt]);
  const from = since(whenF, now.value);
  const base = (hits ?? []).filter((h) => (!project || h.projectPath === project) && (status === 'all' || h.status === status) && h.at >= from);
  // A document has no state of its own: like a file, it follows the project and the time.
  const baseDocs = docsOn ? docs.filter((d) => (!project || d.projectPath === project) && d.at >= from) : [];
  // By name, first and at once: nothing of the server's search holds it. With a time, only what has one.
  const named = useNamed(q.trim().length < 2 ? '' : q, { limit: NAMED_LIMIT, project, old: true }).filter((x) => !from || (x.at !== null && x.at >= from));
  const count = (k: Kind) => (isNamed(k) ? named.filter((x) => x.kind === k).length : k === 'files' ? files.length : k === 'documents' ? baseDocs.length : k === 'all' ? named.length + base.length + baseDocs.length + files.length : base.filter((h) => h.kind === k).length);
  const shown = kind === 'files' || kind === 'documents' || isNamed(kind) ? [] : base.filter((h) => kind === 'all' || h.kind === kind);
  const shownDocs = kind === 'all' || kind === 'documents' ? baseDocs : [];
  const shownNamed = kind === 'all' ? named : named.filter((x) => x.kind === kind);
  const shownFiles = kind === 'all' || kind === 'files' ? files : [];
  const open = (h: SearchHit) => openSession(h.sessionId, { outside: !sessions.value.some((s) => s.id === h.sessionId) });
  const projectName = (path: string | null) => projects.value.find((p) => p.path === path)?.name ?? path ?? '';
  const visible = projects.value.filter((p) => !p.hidden);
  const check = (on: boolean) => (on ? <DesignIcon name="check" size={13} /> : null);
  const nothing = hits !== null && !failed && shownNamed.length === 0 && shown.length === 0 && shownDocs.length === 0 && shownFiles.length === 0;
  const kinds = KINDS.filter((k) => k !== 'documents' || docsOn);
  const visibleKinds = kinds.filter((k) => k === 'all' || k === kind || (hits === null && !isNamed(k)) || count(k) > 0);
  const deniedDocs = (appState.value?.unreadable?.folders ?? []).filter((f) => f.by.includes('documents') && (!project || f.path === project)).map((f) => f.path);
  const projectLabel = tr('search.projectPill', { name: project ? projectName(project) : tr('search.allLower') });
  const whenLabel = tr('search.whenPill', { when: tr(`search.when.${whenF}`) });
  const statusLabel = tr('search.statusPill', { status: tr(`search.statusLower.${status}`) });

  return (
    <Page
      class="bt-search-page"
      width="narrow"
      title={tr('search.title')}
      tools={
        <>
          <label class="search-box bt-search-box">
            <DesignIcon name="search" size={16} class="search-icon" />
            <span class="visually-hidden">{tr('search.title')}</span>
            <ColumnSearch inputRef={searchRef} value={q} placeholder={tr(docsOn ? 'search.placeholderDocs' : 'search.placeholder')} onInput={setQ} />
          </label>
          <div class="search-filters bt-search-filters">
            <PopoverMenu
              open={menu === 'project'}
              onClose={() => setMenu(null)}
              label={projectLabel}
              trigger={
                <Button
                  size="sm"
                  iconRight="chevron-down"
                  active={!!project}
                  ariaHaspopup="menu"
                  ariaExpanded={menu === 'project'}
                  onClick={() => setMenu(menu === 'project' ? null : 'project')}
                >
                  {projectLabel}
                </Button>
              }
            >
              <button type="button" role="menuitemradio" aria-checked={!project} class="menu-item bt-search-menu-item" onClick={() => { setProject(''); setMenu(null); }}>
                <span class="grow">{tr('search.allProjects')}</span>{check(!project)}
              </button>
              {visible.map((p) => (
                <button key={p.id} type="button" role="menuitemradio" aria-checked={project === p.path} class="menu-item bt-search-menu-item" onClick={() => { setProject(p.path); setMenu(null); }}>
                  <span class="grow">{p.name}</span>{check(project === p.path)}
                </button>
              ))}
            </PopoverMenu>
            <PopoverMenu
              open={menu === 'when'}
              onClose={() => setMenu(null)}
              label={whenLabel}
              trigger={
                <Button
                  size="sm"
                  iconRight="chevron-down"
                  active={whenF !== 'any'}
                  ariaHaspopup="menu"
                  ariaExpanded={menu === 'when'}
                  onClick={() => setMenu(menu === 'when' ? null : 'when')}
                >
                  {whenLabel}
                </Button>
              }
            >
              {WHENS.map((w) => (
                <button key={w} type="button" role="menuitemradio" aria-checked={whenF === w} class="menu-item bt-search-menu-item" onClick={() => { setWhen(w); setMenu(null); }}>
                  <span class="grow">{tr(`search.when.${w}`)}</span>{check(whenF === w)}
                </button>
              ))}
            </PopoverMenu>
            <PopoverMenu
              open={menu === 'status'}
              onClose={() => setMenu(null)}
              label={statusLabel}
              trigger={
                <Button
                  size="sm"
                  iconRight="chevron-down"
                  active={status !== 'all'}
                  ariaHaspopup="menu"
                  ariaExpanded={menu === 'status'}
                  onClick={() => setMenu(menu === 'status' ? null : 'status')}
                >
                  {statusLabel}
                </Button>
              }
            >
              {STATUSES.map((s) => (
                <button key={s} type="button" role="menuitemradio" aria-checked={status === s} class="menu-item bt-search-menu-item" onClick={() => { setStatus(s); setMenu(null); }}>
                  <span class="grow">{tr(`search.status.${s}`)}</span>{check(status === s)}
                </button>
              ))}
            </PopoverMenu>
          </div>
          <SegmentedControl
            label={tr('search.kindLabel')}
            size="sm"
            class="bt-search-kinds ds-num"
            value={kind}
            options={visibleKinds.map((k) => {
              const name = tr(isNamed(k) ? `search.${k}` : k === 'files' ? 'search.files' : k === 'documents' ? 'search.documents' : `search.kind.${k}`);
              return {
                value: k,
                label: hits !== null ? `${name} · ${count(k)}` : name,
              };
            })}
            onChange={setKind}
          />
        </>
      }
    >
      {hits === null && !named.length && <p class="ds-meta">{tr('search.hint')}</p>}
      {indexing && !failed && hits !== null && (
        <BannerBar tone="accent" icon="search">
          {tr('search.indexing')}
        </BannerBar>
      )}
      {failed && (
        <BannerBar
          tone="red"
          icon="alert"
          class="rt-banner"
          action={
            <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>
              {tr('search.retry')}
            </Button>
          }
        >
          {tr('search.unavailable')}
        </BannerBar>
      )}
      {/* Documents of a folder the system does not let Battuta read: said, never a silent «nothing». */}
      {hits !== null && docsOn && (kind === 'all' || kind === 'documents') && deniedDocs.length > 0 && (
        <p class="ds-banner ds-banner--amber search-note" role="note">{tr(appState.value?.unreadable?.mac ? 'search.unreadableMac' : 'search.unreadable', { paths: deniedDocs.join(', ') })}</p>
      )}
      {nothing && <EmptyNotice>{tr('search.none')}</EmptyNotice>}
      {(hits !== null || named.length > 0) && !nothing && (
        <div class="search-results bt-search-results">
          {NAMED_KINDS.map((k) => ({ k, items: shownNamed.filter((x) => x.kind === k) })).filter((g) => g.items.length > 0).map((g) => (
            <Fragment key={g.k}>
              {kind === 'all' && <h2 class="search-group bt-search-group">{tr(`search.${g.k}`)}</h2>}
              {g.items.map((x) => (
                <button key={x.key} type="button" class="panel search-row bt-search-row" onClick={x.open}>
                  <span class="search-line">
                    <span class="search-title">{x.name}</span>
                    <span class="meta">{x.note}</span>
                    <span class="spacer" />
                    {x.at !== null && <span class="meta ds-num">{ago(lang, x.at, now.value)}</span>}
                  </span>
                </button>
              ))}
            </Fragment>
          ))}
          {shown.length > 0 && shownNamed.length > 0 && <h2 class="search-group bt-search-group">{tr('search.conversations')}</h2>}
          {shown.map((h) => (
            <button key={h.sessionId} type="button" class="panel search-row bt-search-row" onClick={() => open(h)}>
              <span class="search-line">
                <span class="search-title">{h.name}</span>
                <span class="meta ds-num">{[projectName(h.projectPath), tr(h.role === 'user' ? 'search.yourMessage' : 'search.claudeMessage'), ...(h.kind !== 'battuta' ? [tr(`search.kind.${h.kind}`)] : []), ...(h.status === 'archived' ? [tr('search.archivedOne')] : h.status === 'closed' ? [tr('search.closedOne')] : []), ...(h.hits > 1 ? [tr('search.hits', { n: h.hits })] : [])].filter(Boolean).join(' · ')}</span>
                <span class="spacer" />
                <span class="meta ds-num">{ago(lang, h.at, now.value)}</span>
              </span>
              <span class="search-snippet"><Snippet text={h.snippet} /></span>
            </button>
          ))}
          {/* Documental: its own group, after the conversations; it opens the file in Ficheros. */}
          {shownDocs.length > 0 && kind === 'all' && <h2 class="search-group bt-search-group">{tr('search.documents')}</h2>}
          {shownDocs.map((d) => (
            <button key={`${d.projectId}:${d.path}`} type="button" class="panel search-row search-doc bt-search-row" onClick={() => openInProject(d.projectId, d.path)}>
              <span class="search-line">
                <span class="search-title">{d.name}</span>
                <span class="meta ds-num">{[projectName(d.projectPath), splitPath(d.path).dir, ...(d.hits > 1 ? [tr('search.passages', { n: d.hits })] : [])].filter(Boolean).join(' · ')}</span>
                <span class="spacer" />
                <span class="meta ds-num">{ago(lang, d.at, now.value)}</span>
              </span>
              {/* Plain text: only the marks become <mark>; never read as Markdown or HTML. */}
              <span class="search-snippet"><Snippet text={d.snippet} /></span>
            </button>
          ))}
          {shownFiles.map((f) => (
            <button key={`${f.project.id}:${f.path}`} type="button" class="panel search-row bt-search-row" onClick={() => openInProject(f.project.id, f.path)}>
              <span class="search-line">
                <span class="search-title mono ds-mono">{f.path}</span>
                <span class="meta">{f.project.name} · {tr('search.file')}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </Page>
  );
}
