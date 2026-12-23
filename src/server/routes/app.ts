import { z } from 'zod';
import type { IncomingMessage } from 'node:http';
import { HttpError, sendEmpty, sendJson, type Route } from '../http.ts';
import type { EventHub } from '../events.ts';
import { isSameMachine, carriesMaster, type AuthConfig } from '../auth.ts';
import type { Listen } from '../listen.ts';
import { UiPrefsPatchSchema, PinOpSchema, MAX_PINS, type parseBrandConfig, type Settings, type UiFile } from '../../core/prefs.ts';
import type { CoreContext, Extension } from '../../core/extension.ts';
import type { Modules } from '../../core/modules.ts';
import type { SessionManager } from '../../core/sessions.ts';
import type { Usage } from '../../core/usage.ts';
import type { Fetch } from '../../core/providers/index.ts';
import type { AppState, InstallKind, StartupView, UiPrefs } from '../../shared/api.ts';
import type { Lang } from '../../shared/i18n/t.ts';
import type { Check } from '../../system/checks.ts';
import type { SdkStore } from '../../system/sdk-store.ts';
import type { Secrets } from '../../system/secrets.ts';
import { rotateToken } from '../../system/token.ts';
import { writeJsonAtomic } from '../../system/store.ts';
import { writeSettings } from '../../core/settings-file.ts';

export interface AppRouteDeps {
  /** The page's whole state (wiring/app-state.ts), the language a request reads, and the browser's kept. */
  state: () => AppState;
  langFor: (req: IncomingMessage) => Lang;
  keepBrowserLang: (req: IncomingMessage) => Promise<void>;
  /** The extension and what it is given: its opaque block goes first in /api/state. */
  extension: Extension | null;
  core: CoreContext;
  modules: Pick<Modules, 'view'>;
  /** The door's settings (whose token rotating replaces) and where Battuta listens. */
  auth: AuthConfig;
  listen: Pick<Listen, 'publicOrigin'>;
  /** «Cerrar Battuta» may be asked from this request (wiring/door.ts). */
  canClose: (req: IncomingMessage) => boolean;
  container: boolean;
  install: InstallKind;
  appVersion: string | null;
  /** The person's ui.json and the view of it the page gets; a brand may lock the skin. */
  page: { readonly file: string; ui: UiFile; view: () => UiPrefs };
  brand: ReturnType<typeof parseBrandConfig>;
  sessions: () => Pick<SessionManager, 'view'> | null;
  /** The server's settings, changed in place, and the file they are written to. */
  settings: Settings;
  settingsFile: string;
  /** Estado's checks, in their box, and the start-up; the engine's `claudeKey` is written here too. */
  checks: { get(): Check[] };
  enginePhase: { readonly startup: StartupView; claudeKey: boolean };
  refreshStartup: () => Promise<void>;
  /** A container's copy of the SDK, or null elsewhere. */
  sdkStore: Pick<SdkStore, 'status' | 'retry'> | null;
  secrets: Pick<Secrets, 'get' | 'set'>;
  usage: Pick<Usage, 'currentLimits'>;
  /** The fetch the key's test uses: the tests' stand-in, or the global one. */
  fetch: () => Fetch | undefined;
  /** The server's home, where the token lives; the app object takes the new one. */
  serverHome: string;
  setAppToken: (token: string) => void;
  onShutdown: () => void;
  hub: Pick<EventHub, 'publish'>;
}

/**
 * The app's own routes (spec 6): its state, the page's blocks and pins, Estado's checks, «Prepara
 * Battuta», how Claude's sessions enter, rotating the token and stopping Battuta.
 */
export function appRoutes(d: AppRouteDeps): Route[] {
  const { state, langFor, keepBrowserLang, extension, core, modules, auth, listen, canClose, container, install, page, brand, settings, settingsFile, checks, enginePhase, refreshStartup, sdkStore, secrets, usage, serverHome, hub } = d;
  return [
    {
      // The extension's opaque block goes first, so the core's own keys always win (contract).
      method: 'GET', path: '/api/state', access: 'session',
      handler: async ({ req, res }) => {
        await keepBrowserLang(req);
        let extra: Record<string, unknown> = {};
        // The block may be async, a plain object or throw: never the page's 500.
        if (extension?.state) extra = await Promise.resolve().then(() => extension.state!(core)).catch((e: unknown) => { console.error('extension state:', e); return {}; });
        sendJson(res, 200, { ...extra, ...state(), lang: langFor(req), modules: modules.view(), capabilities: { openLocal: isSameMachine({ method: 'GET', headers: req.headers, remoteAddress: req.socket.remoteAddress }, auth), close: canClose(req), server: !!listen.publicOrigin || container, platform: process.platform, install, appVersion: d.appVersion } });
      },
    },
    {
      method: 'POST', path: '/api/ui', access: 'session',
      handler: async ({ res, body }) => {
        // One block at a time: the rail, the panel's width, its folds and the shortcuts save apart, and none drops the others.
        const next = await body(UiPrefsPatchSchema);
        if (next.skin !== undefined && brand?.lockedSkin) {
          sendJson(res, 403, { error: 'skin-locked' });
          return;
        }
        // Tareas is one block saved field by field: an older page's view, a filter or an order alone
        // keeps what this person already has.
        page.ui = { ...page.ui, version: 1, sidebar: next.sidebar ?? page.ui.sidebar, context: next.context ?? page.ui.context, folds: next.folds ?? page.ui.folds, keys: next.keys ?? page.ui.keys, recents: next.recents ?? page.ui.recents, files: next.files ?? page.ui.files, skin: next.skin ?? page.ui.skin, gitOfferDismissed: next.gitOfferDismissed ?? page.ui.gitOfferDismissed, projectFolds: next.projectFolds ?? page.ui.projectFolds, sessionFolds: next.sessionFolds ?? page.ui.sessionFolds, tasks: next.tasks ? { view: next.tasks.view ?? page.ui.tasks.view, filters: next.tasks.filters ?? page.ui.tasks.filters, order: next.tasks.order ?? page.ui.tasks.order } : page.ui.tasks, ...(next.firstSteps ? { firstSteps: next.firstSteps } : {}) };
        await writeJsonAtomic(page.file, page.ui);
        hub.publish('ui', page.view());
        sendEmpty(res, 204);
      },
    },
    {
      // Pins, one at a time and applied to what is saved: a page with an old list never writes it
      // back. Only an open session of the person's own, not a routine's run; at most 50.
      method: 'POST', path: '/api/ui/pins', access: 'session',
      handler: async ({ res, body }) => {
        const { op, id } = await body(PinOpSchema);
        if (op === 'unpin') {
          if (page.ui.pins.includes(id)) { page.ui = { ...page.ui, pins: page.ui.pins.filter((x) => x !== id) }; await writeJsonAtomic(page.file, page.ui); hub.publish('ui', page.view()); }
          return sendEmpty(res, 204);
        }
        if (page.ui.pins.includes(id)) return sendEmpty(res, 204);
        const v = d.sessions()?.view(id)?.summary;
        if (!v) return sendJson(res, 404, { error: 'no-session' });
        if (v.status !== 'open' || v.origin === 'routine') return sendJson(res, 409, { error: 'not-pinnable' });
        if (page.ui.pins.length >= MAX_PINS) return sendJson(res, 409, { error: 'too-many' });
        page.ui = { ...page.ui, pins: [...page.ui.pins, id] };
        await writeJsonAtomic(page.file, page.ui);
        hub.publish('ui', page.view());
        sendEmpty(res, 204);
      },
    },
    {
      method: 'POST', path: '/api/checks', access: 'session',
      handler: async ({ res }) => {
        // «Comprobar otra vez» with the container's copy missing: try the download now (it answers
        // at once while one is under way; the state comes to every tab when it ends).
        if (sdkStore && sdkStore.status().state === 'missing') void sdkStore.retry();
        await refreshStartup();
        sendJson(res, 200, { checks: checks.get(), startup: enginePhase.startup });
      },
    },
    {
      // «Prepara Battuta»: done or «Ahora no»; never asked again either way.
      method: 'POST', path: '/api/prepare', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(z.object({ action: z.enum(['done', 'skipped']) }));
        const before = settings.prepare;
        settings.prepare = b.action;
        try { await writeSettings(settingsFile, settings); } catch (e) { settings.prepare = before; throw e; }
        hub.publish('settings', { prepare: false });
        sendJson(res, 200, { prepare: false });
      },
    },
    {
      // How Claude's sessions enter: the account, or the Anthropic key in the secret store.
      method: 'POST', path: '/api/claude-auth', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(z.object({ mode: z.enum(['account', 'key']), key: z.string().min(1).max(1024).optional() }));
        if (b.mode === 'key') {
          const key = b.key?.trim();
          if (key) {
            try { await secrets.set('claude.key', key); } catch (e) {
              const code = (e as { code?: string }).code;
              throw new HttpError(503, code === 'read-only' ? 'secrets-env-only' : 'secrets');
            }
            enginePhase.claudeKey = true;
          } else if (!enginePhase.claudeKey) throw new HttpError(400, 'no-key');
        }
        settings.claudeAuth = b.mode;
        await writeSettings(settingsFile, settings);
        await refreshStartup();
        // The plan's banner is Claude's plan: an API key has none.
        hub.publish('limits', settings.claudeAuth === 'key' ? [] : usage.currentLimits());
        sendJson(res, 200, { startup: enginePhase.startup, claudeKey: enginePhase.claudeKey });
      },
    },
    {
      // «Probar» the key: one small call, only when the user asks. The key never leaves the server.
      method: 'POST', path: '/api/claude-auth/test', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(z.object({ key: z.string().min(1).max(1024).optional() }));
        const provided = b.key?.trim();
        let stored: string | null = null;
        if (!provided) {
          try { stored = await secrets.get('claude.key'); } catch { sendJson(res, 200, { ok: false, error: 'secrets' }); return; }
        }
        const key = provided || stored;
        if (!key) { sendJson(res, 200, { ok: false, error: 'no-key' }); return; }
        const f = d.fetch() ?? (globalThis.fetch as unknown as Fetch);
        try {
          const r = await f('https://api.anthropic.com/v1/models', {
            headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', accept: 'application/json' },
            signal: AbortSignal.timeout(8000),
          });
          // A key was written: 401 or 403 refuses it; any other answer (busy, down) says nothing about it.
          sendJson(res, 200, r.ok ? { ok: true } : { ok: false, error: r.status === 401 || r.status === 403 ? 'rejected' : 'unreachable' });
        } catch { sendJson(res, 200, { ok: false, error: 'unreachable' }); }
      },
    },
    {
      // Rotating voids every page session at once (they are signed with the token).
      method: 'POST', path: '/api/rotate-token', access: 'master',
      handler: async ({ res }) => {
        auth.token = await rotateToken(serverHome);
        d.setAppToken(auth.token);
        auth.watch?.recheck();
        sendEmpty(res, 204);
      },
    },
    {
      method: 'POST', path: '/api/shutdown', access: 'session-or-master',
      // `battuta stop` (the master token) stops at once; from a page, only where it may close.
      handler: ({ req, res }) => {
        if (!carriesMaster({ method: req.method ?? 'POST', headers: req.headers }, auth) && !canClose(req)) throw new HttpError(403, 'not-local');
        sendEmpty(res, 202);
        setImmediate(() => d.onShutdown());
      },
    },
  ];
}
