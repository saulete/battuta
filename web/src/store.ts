import { signal, computed } from '@preact/signals';
import type { AppState } from '../../src/shared/api.ts';
import { makeT, type T, type Lang } from '../../src/shared/i18n/t.ts';
import { originParam, parseOrigin, type SessionOrigin } from './origin.ts';
import { pageApp } from './app-kit/list.ts';

/** The core's screens. */
export type CoreRoute = 'your-turn' | 'sessions' | 'tasks' | 'mail' | 'projects' | 'project' | 'routines' | 'flows' | 'deliverables' | 'library' | 'recipes' | 'new' | 'search' | 'settings' | 'status' | 'session' | 'outside' | 'usage' | 'design';
/** A screen: the core's, or an app's (`#/<id>`, docs/spec.md, «Aplicaciones»), when the page has that app. */
export type Route = CoreRoute | (string & {});
export const ROUTES: readonly CoreRoute[] = ['your-turn', 'sessions', 'tasks', 'mail', 'projects', 'project', 'routines', 'flows', 'deliverables', 'library', 'recipes', 'new', 'search', 'settings', 'status', 'session', 'outside', 'usage', 'design'];

/** Screens that became another one: an old link (a bookmark, a note) still arrives. */
const LEGACY_SCREENS: Readonly<Record<string, Route>> = { running: 'sessions' };
/**
 * A project's old session address (`#/project/:id/sessions?session=:sid`, or `?outside=:id`) is a
 * session in Sesiones now, with the project as its origin. `LEGACY_SCREENS` only renames a screen,
 * so this one is read as an address of its own.
 */
const legacyProjectSession = (hash: string): string | null => {
  const m = /^#\/?project\/([^/?]+)\/sessions(?:\?(.*))?$/.exec(hash);
  if (!m) return null;
  const q = new URLSearchParams(m[2] ?? '');
  const session = q.get('session');
  const outside = q.get('outside');
  if (!session && !outside) return null;
  let project: string;
  try { project = decodeURIComponent(m[1]!); } catch { return null; }
  const kind = session ? 'session' : 'outside';
  return `#/${kind}/${encodeURIComponent(session ?? outside!)}?from=${encodeURIComponent(originParam({ kind: 'project', id: project }))}`;
};
/**
 * The address an old link stands for (`#/running` → `#/sessions`, with what follows `?`; a project's
 * old session → its session with the project as origin), or null when it is not an old one. The page
 * puts it in place of the old one, with no new step for «atrás».
 */
export const legacyHash = (hash: string): string | null => {
  const oldSession = legacyProjectSession(hash);
  if (oldSession) return oldSession;
  const m = /^#\/?([^/?]*)(.*)$/.exec(hash);
  const to = m ? LEGACY_SCREENS[m[1]!] : undefined;
  return to ? `#/${to}${m![2]}` : null;
};
/** An old link in the address is swapped for its new one before anything reads it. */
const replaceLegacy = (): void => {
  const to = legacyHash(location.hash);
  if (to) history.replaceState(history.state, '', to);
};
/** A page in a browser; a pure test loads this module without a window or an address. */
const browser = typeof window !== 'undefined' && typeof location !== 'undefined';
if (browser) replaceLegacy();

export const appState = signal<AppState | null>(null);
export const signedIn = signal<'unknown' | 'yes' | 'signed-out' | 'bad-code'>('unknown');
export type Connection = { kind: 'connecting' } | { kind: 'open' } | { kind: 'lost'; retryIn: number };
export const connection = signal<Connection>({ kind: 'connecting' });

/** `app`: the panel of the app whose project the session works in. */
export type Tab = 'chat' | 'app' | 'document' | 'files' | 'instructions' | 'git' | 'terminal' | 'history' | 'activity' | 'automate';
const TABS: readonly Tab[] = ['chat', 'app', 'document', 'files', 'instructions', 'git', 'terminal', 'history', 'activity', 'automate'];
const parseHash = (): { route: Route; id: string | null; tab: Tab; rest: string; query: URLSearchParams } => {
  if (!browser) return { route: 'your-turn', id: null, tab: 'chat', rest: '', query: new URLSearchParams() };
  // A `?` after the screen, its id and what follows it: a filter that belongs to the visit
  // (`#/<screen>?project=<id>`).
  const [path = '', search = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, id, asked, ...more] = path.split('/') as [CoreRoute, string | undefined, string | undefined, ...string[]];
  // `case`: a session's app panel had that name while one app came with Battuta.
  const tab = name === 'session' && asked === 'case' ? 'app' : asked as Tab | undefined;
  const t: Tab = tab && TABS.includes(tab) ? tab : 'chat';
  const query = new URLSearchParams(search);
  return ROUTES.includes(name) || pageApp(name) ? { route: name, id: id ?? null, tab: t, rest: [tab ?? '', ...more].filter(Boolean).join('/'), query } : { route: 'your-turn', id: null, tab: 'chat', rest: '', query };
};
export const route = signal<Route>(parseHash().route);
export const routeId = signal<string | null>(parseHash().id);
/** The tab of a session or project page (spec 6). */
export const tab = signal<Tab>(parseHash().tab);
/** What the address has after the id, as it is: `runs/:runId` for a cloud run (#/routines/n-:id/runs/:runId). */
export const routeRest = signal<string>(parseHash().rest);
/**
 * What the address has after `?`, after the screen and its id (`#/<screen>/<name>?project=<id>`): a
 * filter that belongs to the visit, so a reload keeps it, a link carries it and «atrás» goes back.
 */
export const routeQuery = signal<URLSearchParams>(parseHash().query);
/**
 * «Vienes de» (4C): where a session was opened from, read from `?from=`: a list of the Bandeja
 * (`inbox`) or a section outside it. Null without it, or with a value that is not one of ours:
 * Sesiones, with its column (`sessionHome`).
 */
export const sessionOrigin = computed<SessionOrigin | null>(() => parseOrigin(routeQuery.value.get('from')));

/** The Bandeja's origin, with the project its list is filtered by now (`?project=`). */
export const inboxOrigin = (): SessionOrigin => {
  const projectId = route.value === 'your-turn' ? routeQuery.value.get('project') ?? undefined : undefined;
  return { kind: 'inbox', ...(projectId ? { projectId } : {}) };
};
/**
 * A screen with work not saved (an editor) can hold the page before it moves: `leaveGuard` answers
 * whether to go. Asked before the route changes, so staying keeps the screen as it is, typed work
 * included; the address the page had comes back without a new history entry.
 */
export const leaveGuard: { current: (() => boolean) | null } = { current: null };
let shownHash = browser ? location.hash : '';
/** Set by «‹ origin»: the screen it returns to puts the keyboard on its title once it is drawn. */
let focusOnArrival = false;
export const focusArrival = (): void => { focusOnArrival = true; };
// The browser never puts back a window position of its own on «back»: there is none to keep.
if (browser && 'scrollRestoration' in history) history.scrollRestoration = 'manual';
/** The address changed (a link, «atrás», `go`): the screen follows it, unless an editor holds the page. */
const followHash = () => {
  replaceLegacy();
  if (location.hash !== shownHash && leaveGuard.current && !leaveGuard.current()) {
    history.replaceState(null, '', shownHash || '#/');
    return;
  }
  shownHash = location.hash;
  // Each screen scrolls inside its own panel (app.css, `.shell`); a window left scrolled by anything
  // would draw the next screen shifted, so a new screen always starts with the window at the top.
  if (window.scrollY || window.scrollX) window.scrollTo(0, 0);
  const p = parseHash();
  // The screens share one panel (`main .screen`): another screen, or the same one for another item,
  // starts at its top instead of the position the last one left (a session would draw shifted).
  if (p.route !== route.value || p.id !== routeId.value) {
    const panel = document.querySelector<HTMLElement>('main .screen');
    if (panel) panel.scrollTop = 0;
  }
  route.value = p.route; routeId.value = p.id; tab.value = p.tab; routeRest.value = p.rest; routeQuery.value = p.query;
  if (focusOnArrival) {
    focusOnArrival = false;
    // After the screen is drawn: its title, and the focus back where the person came from. The
    // screen may still be loading its own data (and draw its title a little later, or draw it
    // again), so it is tried for a moment, and never when the person has already moved the focus.
    let tries = 0;
    const focusTitle = () => {
      // The opened item's own title (a routine, a document, a project) when it has one; the
      // screen's h1 otherwise. The session that leaves draws its name as an h1 too: not this one.
      const title = document.querySelector<HTMLElement>('main .screen .ds-detail-title')
        ?? document.querySelector<HTMLElement>('main .screen h1')
        ?? document.querySelector<HTMLElement>('main .screen .ds-title');
      if (title && !title.closest('.bt-session-pane') && getComputedStyle(title).display !== 'none') {
        const active = document.activeElement as HTMLElement | null;
        // The mark that was pressed may still hold the focus while its screen goes away, and so may
        // the session's own title: that is no one's choice, so the title takes it; anything else is
        // the person moving on.
        const noChoice = !!active?.closest?.('.bt-session-back, .bt-mobile-back-btn, .bt-session-pane');
        if (!active || active === document.body || noChoice) {
          if (!title.hasAttribute('tabindex')) title.setAttribute('tabindex', '-1');
          title.focus({ preventScroll: true });
        } else if (active !== title) {
          return;
        }
      }
      // The screen may draw its title again as its data arrives; while nobody has taken the focus,
      // it is put back on the title (a second at most).
      if (++tries < 60) requestAnimationFrame(focusTitle);
    };
    requestAnimationFrame(focusTitle);
  }
};
if (browser) window.addEventListener('hashchange', followHash);
/** A segment of the address that may carry anything: a session, a piece's name, a query's words. */
const encodedSegment = (segment: string): string => {
  // A segment a caller already encoded (the palette's words) is encoded once, not twice.
  let plain = segment;
  try { plain = decodeURIComponent(segment); } catch { /* not encoded: as it came */ }
  return encodeURIComponent(plain);
};
type AddressParams = Record<string, string | readonly string[] | null | undefined>;
/** The `?` part of an address; a null or empty value leaves its key out, and a list repeats it. */
const queryOf = (params?: AddressParams): URLSearchParams => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) for (const one of typeof v === 'string' ? [v] : v ?? []) if (one) q.append(k, one);
  return q;
};
const addressOf = (r: Route, id: string | undefined, t: Tab | undefined, q: URLSearchParams): string => {
  const path = id ? `/${id.split('/').map(encodedSegment).join('/')}` : '';
  const tabPath = t && t !== 'chat' ? `/${t}` : '';
  const query = q.toString();
  return `#/${r}${path}${tabPath}${query ? `?${query}` : ''}`;
};
/**
 * An address of the page: the screen, what it opens (`id`; a cloud run's `n-<id>/runs/<id>` has its
 * own segments), a tab, and its filter after `?` — what picks one project out of a folder, like its
 * layer or its recipes (`#/library/<name>?project=<id>`). Every segment and value is encoded, so a
 * name with `?` or `#` cannot cut the address in two. `replace`: the address changes without a new
 * step for «atrás» (a filter being tuned is one place, not one per click).
 */
export const go = (
  r: Route,
  id?: string,
  t?: Tab,
  params?: AddressParams,
  opts: { replace?: boolean } = {},
) => {
  const q = queryOf(params);
  // «Vienes de» (4C): rewriting the tab of the same session keeps its origin, also when the tab
  // carries its own query (`doc`); opening another one does not carry it along (a lateral move goes
  // to Sesiones). `from`/`room` in `params` are an explicit choice, and a null one drops them.
  if (id && (r === 'session' || r === 'outside') && route.value === r && routeId.value === id) {
    if (params?.from === undefined) {
      const from = sessionOrigin.value;
      if (from) q.set('from', originParam(from));
    }
    // The project chosen in Sesiones' control room (issue 189), so «‹ Sesiones» comes back to it.
    // An explicit origin is another place: the room of this one is not carried with it.
    if (params?.room === undefined && params?.from === undefined) {
      const room = routeQuery.value.get('room');
      if (room && room.length <= 64 && /^[A-Za-z0-9_-]+$/.test(room)) q.set('room', room);
    }
  }
  const hash = addressOf(r, id, t, q);
  if (!opts.replace) {
    location.hash = hash;
    return;
  }
  if (hash === location.hash) return;
  // Replacing the entry fires no `hashchange`: the screen is told here.
  history.replaceState(history.state, '', hash);
  followHash();
};

/** «Ver en el chat» (Activity): the chat tab, then scroll to this item once it is drawn. */
export const chatAnchor = signal<{ sessionId: string; itemId: string } | null>(null);
/** A call whose row unfolds once the chat reaches it (the status line's «go to the running command»). */
export const revealTool = signal<{ sessionId: string; id: string } | null>(null);
export const anchorToChat = (sessionId: string, itemId: string, from?: SessionOrigin) => {
  chatAnchor.value = { sessionId, itemId };
  // The same session keeps its origin (go's rule); another one opens with `from` when the caller says it.
  go('session', sessionId, 'chat', from ? { from: originParam(from) } : undefined);
};

/**
 * One door to a session (4C): the chat of the Bandeja, or from a section outside it, saying once
 * where it comes from (`from`), so the session draws without the Bandeja's list and «‹ origin»
 * returns there. `outside`: one of the sessions of outside Battuta (`#/outside/<id>`).
 */
export const openSession = (
  id: string,
  opts: {
    tab?: Tab;
    /** `null`: open it without an origin, even if it is the same session. */
    from?: SessionOrigin | null;
    /** What the tab needs in its query (`doc`, a run). */
    params?: AddressParams;
    outside?: boolean;
    replace?: boolean;
  } = {},
): void => {
  const params: AddressParams = {
    ...opts.params,
    ...(opts.from === undefined ? {} : opts.from === null ? { from: null } : { from: originParam(opts.from) }),
  };
  go(
    opts.outside ? 'outside' : 'session',
    id,
    opts.tab,
    // No `from`: `go` keeps the origin and the room of the same session when its tab changes;
    // `null` says to drop them, so a menu that sends to Sesiones can say so.
    opts.from === undefined && !opts.params ? undefined : params,
    { replace: opts.replace },
  );
};

/**
 * The address `openSession` would open, for a link that keeps its `<a>`: the same id encoding, tab
 * and `from`. `params` carries what a tab needs in its query (`doc`, a run).
 */
export const sessionHref = (
  id: string,
  opts: { tab?: Tab; from?: SessionOrigin; outside?: boolean; params?: AddressParams } = {},
): string => {
  const params: AddressParams = { ...opts.params };
  if (opts.from) params.from = originParam(opts.from);
  return addressOf(opts.outside ? 'outside' : 'session', id, opts.tab, queryOf(params));
};

/** The address of the Bandeja, with the project it is filtered by when it has one. */
export const inboxHref = (projectId?: string): string =>
  addressOf('your-turn', undefined, undefined, queryOf(projectId ? { project: projectId } : undefined));

/** The address of Entregables with a document, and where it comes from when it has a way back. */
export const deliverablesHref = (opts: { doc?: string; from?: SessionOrigin } = {}): string =>
  addressOf('deliverables', undefined, undefined, queryOf({
    doc: opts.doc,
    from: opts.from ? originParam(opts.from) : undefined,
  }));

/** The address of a project, its tab and its own query. */
export const projectHref = (id: string, opts: { tab?: Tab; params?: AddressParams } = {}): string =>
  addressOf('project', id, opts.tab, queryOf(opts.params));

/** Battuta was updated while this tab was open: its page is not the one the server hands out now. */
export const pageUpdated = signal(false);
let loadedPage: string | null | undefined;
/**
 * Every state the page receives goes through here: the first one says which page this tab runs;
 * a later one with another page means Battuta was updated (a deploy, an update) and offers a reload.
 */
/** The page build this tab runs (the first state's `page`): what a page error report names. */
export const loadedPageBuild = (): string | null => loadedPage ?? null;

export function receiveState(s: AppState): void {
  appState.value = s;
  if (loadedPage === undefined) loadedPage = s.page;
  else if (s.page && loadedPage && s.page !== loadedPage) pageUpdated.value = true;
}

/**
 * A file to open in a tab of Ficheros, with the change that produced it when it comes
 * from the chat, and the line (and column, from 1) to go to when the chat named one (`app.ts:42`).
 * Each request is a new object, so asking again for the same file goes to it again.
 */
export interface FileRequest { path: string; change?: { before: string; after: string }; line?: number; col?: number; /** The page of Ficheros it is for (`session:<id>`); none: whichever opens. */ to?: string }
export const openFile = signal<FileRequest | null>(null);
/** Every place that opens a file goes through here: the file, in a tab of that page's Ficheros. */
export const openInFiles = (r: 'session' | 'project' | 'outside', id: string, req: FileRequest) => {
  // From the same session, its origin goes with it: a file never sends the person back to the Bandeja.
  const from = r === 'session' && route.value === 'session' && routeId.value === id ? sessionOrigin.peek() : null;
  openFile.value = { ...req, to: `${r}:${id}` };
  go(r, id, 'files', from ? { from: originParam(from) } : undefined);
};
/** A file of a project, open in that project's Ficheros (Buscar and ⌘K). */
export const openInProject = (projectId: string, path: string) => openInFiles('project', projectId, { path });

const pageLang = (): Lang => (document.documentElement.lang === 'es' ? 'es' : 'en');
export const t = computed<T>(() => makeT(appState.value?.lang ?? pageLang()));

/** A clock for «3 min» and «hace 2 min»: ticks every 20 s so those texts stay right. */
export const now = signal(Date.now());
const nowTimer = setInterval(() => { now.value = Date.now(); }, 20_000);
// A pure test loads this module without a page; its clock must not hold the test file open.
(nowTimer as unknown as { unref?: () => void }).unref?.();

/** Bumps when a folder becomes a git repository: what asked «is it git?» asks again. */
export const repoCreated = signal(0);
