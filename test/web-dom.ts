import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { transformSync } from 'esbuild';
import { namedAppFolders } from '../src/system/app-folders.ts';
import { addAppTexts } from '../src/shared/i18n/t.ts';
import { JSDOM } from 'jsdom';
import { beforeEach } from 'node:test';
import type { AppState, Defaults, SessionSummary } from '../src/shared/api.ts';
import type { LevelsView } from '../src/shared/levels.ts';
import type { UsageView } from '../src/shared/usage.ts';

/**
 * The page's modules and components, run in Node against a jsdom document:
 * import this file first, then the page's code with `await import(...)`.
 *
 * - The globals the page reads (`window`, `document`, `location`, `localStorage`…) come from one jsdom
 *   window that looks visible (`document.hidden` false), with stand-ins for what jsdom lacks.
 * - `.tsx` files are turned into JavaScript with esbuild as they load, with the page's own JSX
 *   settings; `.ts` files load as Node runs them.
 * - `stubModule` swaps a module of the page for test code (the code editor, which needs a layout).
 * - Module-level clocks (store.ts, usage.ts) never keep the test process alive.
 */
export const dom = new JSDOM('<!doctype html><html lang="es"><head></head><body></body></html>', { url: 'http://127.0.0.1/', pretendToBeVisual: true });
const w = dom.window as unknown as Window & typeof globalThis;

const set = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
for (const name of ['window', 'document', 'location', 'history', 'localStorage', 'sessionStorage', 'navigator', 'Node', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLAnchorElement',
  'HTMLImageElement', 'HTMLTextAreaElement', 'HTMLButtonElement', 'SVGElement', 'Text', 'DocumentFragment', 'Event', 'KeyboardEvent', 'MouseEvent', 'InputEvent', 'FocusEvent', 'CustomEvent',
  'HashChangeEvent', 'PopStateEvent', 'PointerEvent', 'NodeFilter', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'MutationObserver', 'DOMParser', 'File', 'FileList', 'Blob']) {
  if (name in w) set(name, name === 'window' ? w : (w as unknown as Record<string, unknown>)[name]);
}

class NoObserver { observe() {} unobserve() {} disconnect() {} }
w.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof w.matchMedia;
set('matchMedia', w.matchMedia);
for (const name of ['ResizeObserver', 'IntersectionObserver']) { (w as unknown as Record<string, unknown>)[name] = NoObserver; set(name, NoObserver); }
/** What `confirm()` answers next (jsdom has none). */
export const dialogs = { confirm: true, prompt: null as string | null, asked: [] as string[] };
w.confirm = (m?: string) => { dialogs.asked.push(String(m)); return dialogs.confirm; };
w.prompt = (m?: string) => { dialogs.asked.push(String(m)); return dialogs.prompt; };
set('confirm', w.confirm);
set('prompt', w.prompt);
w.scrollTo = () => {};
w.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {};

// A clock started when a module loads (the «hace 2 min» tick) must not hold the process open.
const realInterval = globalThis.setInterval;
globalThis.setInterval = ((fn: () => void, ms?: number, ...args: unknown[]) => {
  const timer = realInterval(fn, ms, ...args);
  (timer as unknown as { unref?: () => void }).unref?.();
  return timer;
}) as typeof setInterval;
// Nor a toast's 8 s left on screen when the last test ends; a test's own short waits still hold it.
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((fn: () => void, ms?: number, ...args: unknown[]) => {
  const timer = realTimeout(fn, ms, ...args);
  if ((ms ?? 0) >= 5000) (timer as unknown as { unref?: () => void }).unref?.();
  return timer;
}) as typeof setTimeout;

const stubs = new Map<string, string>();
/**
 * Loads `source` instead of a module: a package by its name ('@xterm/xterm'), or a file of the page
 * by the end of its path ('/web/src/lib/editor.ts'). Call it before the module is first imported.
 */
export function stubModule(name: string, source: string): void {
  stubs.set(name, source);
}

/** An app's doors into the page, as the build points them (scripts/web-build.ts). */
const DOORS: Record<string, string> = {
  '@battuta/app-kit/web': new URL('../web/src/app-kit/index.ts', import.meta.url).href,
  '@battuta/app-kit/page': new URL('../web/src/page-engine/kit.ts', import.meta.url).href,
};

registerHooks({
  resolve(specifier, context, next) {
    if (Object.hasOwn(DOORS, specifier)) return { url: DOORS[specifier]!, shortCircuit: true };
    const own = stubs.get(specifier);
    if (own !== undefined && !specifier.startsWith('/')) return { url: `data:text/javascript,${encodeURIComponent(own)}`, shortCircuit: true };
    // A style sheet the page imports is the bundler's business: nothing to run here.
    if (specifier.endsWith('.css')) return { url: 'data:text/javascript,export%20default%20%7B%7D', shortCircuit: true };
    const r = next(specifier, context);
    for (const [suffix, source] of stubs) {
      if (r.url.endsWith(suffix)) return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
    }
    return r;
  },
  load(url, context, next) {
    if (!url.startsWith('file:') || !url.endsWith('.tsx')) return next(url, context);
    const file = fileURLToPath(url);
    const { code } = transformSync(readFileSync(file, 'utf8'), { loader: 'tsx', jsx: 'automatic', jsxImportSource: 'preact', format: 'esm', sourcefile: file, target: 'es2022' });
    return { format: 'module', source: code, shortCircuit: true };
  },
});

/**
 * The apps the test names (`BATTUTA_APP_PATHS`, as an app's own repository runs its tests against
 * the core: test/app-kit/), as the page's build brings them in (scripts/web-build.ts): their texts as
 * this file loads (a test may draw one of their screens straight away), and their templates, views and
 * page entry when the page imports its installed apps (`web/src/apps/installed.ts`, and the box's
 * `web/src/page-engine/installed.ts`). None for the core's own tests.
 */
const installed = namedAppFolders(process.env).folders.map((folder) => ({ folder, manifest: JSON.parse(readFileSync(join(folder, 'battuta-app.json'), 'utf8')) as InstalledManifest }));
interface InstalledManifest { id: string; names: Record<'es' | 'en', string>; descriptions: Record<'es' | 'en', string>; page?: string; messages?: string; templates?: string; views?: string }
const fileUrl = (path: string) => JSON.stringify(pathToFileURL(path).href);
for (const { folder, manifest: m } of installed) {
  for (const lang of ['es', 'en'] as const) {
    const texts = m.messages ? JSON.parse(readFileSync(join(folder, m.messages, `${lang}.json`), 'utf8')) as Record<string, unknown> : {};
    addAppTexts(m.id, lang, texts, { name: m.names[lang], description: m.descriptions[lang] });
  }
}
// Their templates and views too, in the page and the box (a test may check or draw one of their pages).
// Only when an app has them: the box's templates load the page's store, which reads the address once
// as it loads, and a test sets its address after importing this file.
if (installed.some(({ manifest: m }) => m.templates && m.views)) {
  const { addAppTemplates } = await import('../web/src/page-engine/templates/index.ts');
  const { addPageTexts } = await import('../web/src/page-engine/i18n.ts');
  for (const { folder, manifest: m } of installed) {
    if (!m.templates || !m.views) continue;
    // The box's words of its views: the `pages` of each of its top-level keys (scripts/web-build.ts, pageWords).
    for (const lang of ['es', 'en'] as const) {
      const texts = m.messages ? JSON.parse(readFileSync(join(folder, m.messages, `${lang}.json`), 'utf8')) as Record<string, { pages?: unknown }> : {};
      addPageTexts(m.id, lang, Object.fromEntries(Object.entries(texts).flatMap(([k, v]) => (v?.pages === undefined ? [] : [[k, { pages: v.pages }]]))));
    }
    const { templates } = await import(pathToFileURL(join(folder, m.templates)).href) as { templates: unknown };
    const { views } = await import(pathToFileURL(join(folder, m.views)).href) as { views: unknown };
    addAppTemplates(m.id, templates, views);
  }
}
const core = (rel: string) => fileUrl(fileURLToPath(new URL(`../${rel}`, import.meta.url)));
stubModule('/web/src/apps/installed.ts', installed.map(({ folder, manifest: m }, i) => [
  ...(m.templates ? [`import { addTemplates as add${i} } from ${core('src/shared/pages/templates/index.ts')};`, `import { templates as t${i} } from ${fileUrl(join(folder, m.templates))};`, `add${i}(${JSON.stringify(m.id)}, t${i});`] : []),
  ...(m.page ? [`import ${fileUrl(join(folder, m.page))};`] : []),
].join('\n')).join('\n') || 'export {};');
stubModule('/web/src/page-engine/installed.ts', installed.map(({ folder, manifest: m }, i) => (m.templates && m.views ? [
  `import { addAppTemplates as add${i} } from ${core('web/src/page-engine/templates/index.ts')};`,
  `import { templates as t${i} } from ${fileUrl(join(folder, m.templates))};`,
  `import { views as v${i} } from ${fileUrl(join(folder, m.views))};`,
  `add${i}(${JSON.stringify(m.id)}, t${i}, v${i});`,
].join('\n') : '')).join('\n') || 'export {};');

/** Fake requests started since this file loaded: `settle` waits until they stop coming. */
let fetchStarts = 0;

/**
 * Lets the page draw: at least `rounds` event-loop turns, and then until two turns pass without a
 * new fake request. It is not a fixed wait: a chain of answers that is still running keeps it
 * going (up to `rounds + 20` turns, a safety cap, and it says so if it gets there). A request a
 * test leaves open on purpose does not hold it: only new requests count. Only requests through
 * `fakeServer` are counted; a test that replaces `globalThis.fetch` gets the minimum and two quiet
 * turns, as before.
 */
export async function settle(rounds = 10): Promise<void> {
  let last = fetchStarts;
  let quiet = 0;
  for (let i = 0; i < rounds + 20; i++) {
    await new Promise<void>((r) => setImmediate(r));
    if (i + 1 < rounds) continue;
    if (fetchStarts === last) quiet++;
    else { quiet = 0; last = fetchStarts; }
    if (quiet >= 2) return;
  }
  console.warn(`web-dom: settle reached its cap of ${rounds + 20} turns with fake requests still starting; the page may not be quiet.`);
}

/**
 * After the next animation frame and what Preact runs then (effects, a focus): Preact schedules
 * them on a frame before this is called, so they run first. A fixed wait could come too early on a
 * busy machine.
 */
export const nextFrame = (): Promise<void> => new Promise((done) => { requestAnimationFrame(() => { setTimeout(done, 0); }); });

/** Visible text of an element, spaces collapsed. */
export const text = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

/** The buttons under `root` by their visible text. */
export const buttons = (root: ParentNode): HTMLButtonElement[] => Array.from(root.querySelectorAll('button'));
export const button = (root: ParentNode, label: string): HTMLButtonElement => {
  const b = buttons(root).find((x) => text(x) === label);
  if (!b) throw new Error(`no button «${label}» in: ${buttons(root).map((x) => `«${text(x)}»`).join(' ')}`);
  return b;
};

/** One request the page made to the fake server. */
export interface Call { method: string; path: string; query: URLSearchParams; body: unknown; signal?: AbortSignal }
/** An answer: a value sent as JSON (undefined: 204), a Response as it is, or a function of the request. */
export type Routes = Record<string, unknown>;

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

/**
 * The server, as the page's `fetch` sees it: routes by `METHOD /path` (a trailing `*` matches the
 * rest of the path); anything else is a 404. Every request is recorded, so a test can say what the
 * page asked for. Nothing leaves the process.
 */
export function fakeServer(routes: Routes = {}) {
  const calls: Call[] = [];
  const server = {
    routes: { ...routes } as Routes,
    calls,
    /** The requests to `METHOD /path` (exact path), in order. */
    to: (key: string) => calls.filter((c) => `${c.method} ${c.path}` === key),
  };
  const find = (key: string) => {
    if (key in server.routes) return server.routes[key];
    const prefix = Object.keys(server.routes).filter((k) => k.endsWith('*') && key.startsWith(k.slice(0, -1))).sort((a, b) => b.length - a.length)[0];
    return prefix === undefined ? undefined : server.routes[prefix];
  };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    fetchStarts++;
    const url = new URL(String(input), location.href);
    const method = (init?.method ?? 'GET').toUpperCase();
    let body: unknown = init?.body ?? null;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { /* as sent */ } }
    const call: Call = { method, path: url.pathname, query: url.searchParams, body, ...(init?.signal ? { signal: init.signal } : {}) };
    calls.push(call);
    const route = find(`${method} ${url.pathname}`);
    if (route === undefined) return json({ error: 'not-found' }, 404);
    const out = typeof route === 'function' ? await (route as (c: Call) => unknown)(call) : route;
    if (out instanceof Response) return out;
    if (out === undefined) return new Response(null, { status: 204 });
    return json(out);
  }) as typeof fetch;
  return server;
}

/** A failed answer, as the server sends one: `{ error }` with that status. */
export const failure = (status: number, error: string, more: Record<string, unknown> = {}) => json({ error, ...more }, status);

/** A promise the test resolves when it wants (a slow answer). */
export function later<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

/** An event stream the test writes into, as the server's /api/events would. */
export function sseStream() {
  const enc = new TextEncoder();
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(c) { ctl = c; } });
  return {
    response: new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    send(event: string, data: unknown = {}, id?: number) {
      ctl.enqueue(enc.encode(`${id !== undefined ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    },
    /** Raw text, to cut a message in two. */
    raw(chunk: string) { ctl.enqueue(enc.encode(chunk)); },
    end() { ctl.close(); },
  };
}

export function stateOf(over: Partial<AppState> = {}): AppState {
  return {
    version: '0.0.0', boot: 'boot-1', page: 'page-1', seq: 0, lang: 'es', theme: 'light', notifications: 'off', ui: { sidebar: { collapsed: false, width: 250 }, context: { width: 280 } },
    checks: [], counts: { yourTurn: 0, running: 0, routines: 0 }, gate: { heldUntil: null, draining: false }, capabilities: { openLocal: true }, ...over,
  };
}

export function summaryOf(over: Partial<SessionSummary> & { id: string }): SessionSummary {
  return {
    name: over.id, cwd: '/w/demo', projectPath: '/w/demo', state: 'idle', status: 'open', assistant: 'claude-code', model: null, modelRef: null, provider: 'claude', effort: null, ultracode: false,
    costSource: null, lastTurnTokens: null, permissionMode: 'default', queue: [], lastTurnCostUsd: null, totalCostUsd: 0, lastText: null, createdAt: 1, updatedAt: 1,
    asks: [], unseen: false, unansweredSince: null, interrupted: null, cutTasks: [], cutCrons: [], orphanPid: null, closedAt: null, origin: 'battuta', handOff: 'terminal', alsoOutside: false,
    tasks: [], crons: [], routineId: null, remoteUrl: null, parentId: null, lastTurnOk: null, busySince: null, lastTurnAt: null, activity: null, worktree: null, ...over,
  };
}

/** What every load of the whole state asks for besides /api/state, answered empty: a test sets only what it looks at. */

/** The four levels as a page with no Ajustes yet: empty variants, Expert reserving Powerful. */
export const LEVELS_VIEW: LevelsView = {
  levels: [
    { id: 'fast', cost: 1, variants: { 'claude-code': { model: null, effort: 'low', ultracode: false, reservations: [] }, opencode: { model: null, effort: 'low', ultracode: false, reservations: [] } } },
    { id: 'normal', cost: 2, variants: { 'claude-code': { model: null, effort: null, ultracode: false, reservations: [] }, opencode: { model: null, effort: null, ultracode: false, reservations: [] } } },
    { id: 'advanced', cost: 3, suggestions: { 'claude-code': ['claude/opus-4-1', 'openai/gpt-sol'], opencode: ['openrouter/qwen2.5-max', 'google/gemini-neon'] }, variants: { 'claude-code': { model: null, effort: 'high', ultracode: false, reservations: [] }, opencode: { model: null, effort: 'high', ultracode: false, reservations: [] } } },
    { id: 'superior', cost: 4, variants: { 'claude-code': { model: null, effort: 'high', ultracode: false, reservations: [{ level: 'advanced' }] }, opencode: { model: null, effort: 'high', ultracode: false, reservations: [{ level: 'advanced' }] } } },
  ],
  types: { session: 'normal', proposal: 'normal', routine: 'normal', recipe: 'normal', 'mail-classify': 'fast', 'mail-reply': 'normal' },
};

export const EMPTY_STATE_ROUTES: Routes = {
  'GET /api/sessions': [],
  'GET /api/sessions/*/reads': { on: false },
  'GET /api/projects': [],
  'GET /api/routines': { routines: [], scheduled: [], proposals: [], attention: [] },
  'GET /api/session-proposals': [],
  'GET /api/coordination': {},
  'GET /api/usage': { range: 'today', from: 0, totals: { costUsd: 0, tokens: 0, turns: 0, unpriced: 0, plan: 0, untokened: 0 }, byProject: [], bySession: [], byProvider: [], byAssistant: [], choices: [], outside: { tokens: 0, sessions: 0 }, bySubagent: [], series: [], limits: [] } satisfies UsageView,
  'GET /api/cloud-routines': { routines: [], at: null, busy: false, incomplete: false },
  'GET /api/catalog': { models: [], account: null },
  'GET /api/drafts': {},
  'GET /api/defaults': { model: null, effort: null, ultracode: false, permissionMode: 'default', allowBypass: false, favorites: [], levels: LEVELS_VIEW } satisfies Defaults,
  'GET /api/levels': LEVELS_VIEW,
  'GET /api/providers': { providers: [], presets: [] },
  'GET /api/self-update': { enabled: false, phase: 'idle', target: null, last: null },
  'GET /api/external': [],
  // What Te toca shows of Entregables: nothing new.
  'GET /api/deliverables': { delivered: [], deliveredTotal: 0, suggested: [], projects: [] },
};

// Before each test of a page: no confirmation question of the one before left on screen, waiting
// or behind its pause. Before, not after: by then the test before has taken its components
// down, so whoever hears «no» is not a live tree any more.
beforeEach(async () => {
  const { resetConfirms } = await import('../web/src/confirm.ts');
  resetConfirms();
});
