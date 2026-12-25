import type { BattutaTool } from '../../engine/engine.ts';
import type { Route } from '../../server/http.ts';
import type { HeldLimits } from '../../shared/session-limits.ts';
import type { Lang } from '../../shared/i18n/t.ts';
import type { EngineEvent } from '../../shared/events.ts';
import { ActivityOnce, activitiesOf } from './activity.ts';
import type { AppRecord } from './record.ts';
import type { AppManifest, AppServer, AppSession } from './types.ts';

/** An app as this Battuta has it: named by the installation, and how far it got. */
export interface InstalledApp {
  manifest: AppManifest;
  /** Its folder, by its real path. */
  folder: string;
  /** `loading` until its start ends; `failed` (with why) keeps its projects closed. */
  state: 'loading' | 'ready' | 'failed';
  problem?: string;
  server?: AppServer;
  messages?: Partial<Record<Lang, Record<string, unknown>>>;
  /** Ends when its start has ended, well or not: a project of it asked about meanwhile waits for it. */
  settled?: Promise<void>;
}

/** How long a project of an app still starting waits for it before it fails closed. */
export const APP_START_WAIT_MS = 120_000;

/** A folder named for an app that was not taken, and why (Estado says it). */
export interface RefusedApp { folder: string; problem: string }

/**
 * A project an app owns while that app cannot answer for it: its sessions do not start. `why`: the app
 * is not ready (not installed, failed, still starting), it cannot read the limits now, or nobody can
 * say which app owns the project (apps.json cannot be read; `app` is then empty).
 */
export class AppUnknown extends Error {
  readonly app: string;
  readonly why: 'not-ready' | 'unreadable' | 'record';
  constructor(app: string, why: AppUnknown['why']) { super(`app-unknown:${app}:${why}`); this.app = app; this.why = why; }
}

/**
 * The apps of this installation and what each owns: one registry for every app, built in or
 * installed, so the core never knows one by name.
 */
export class AppRegistry {
  private readonly apps = new Map<string, InstalledApp>();
  readonly refused: RefusedApp[] = [];
  private readonly d: { record: AppRecord; on: (id: string) => boolean; coreTools: ReadonlySet<string> };
  constructor(d: { record: AppRecord; on: (id: string) => boolean; coreTools: ReadonlySet<string> }) { this.d = d; }

  add(app: InstalledApp): void { this.apps.set(app.manifest.id, app); }
  get(id: string): InstalledApp | undefined { return this.apps.get(id); }
  list(): InstalledApp[] { return [...this.apps.values()]; }
  refuse(folder: string, problem: string): void { this.refused.push({ folder, problem }); }

  /** The app that owns a project, by the record; undefined: none. Throws AppUnknown while the record cannot be read. */
  ownerOf(projectPath: string): string | undefined {
    try { return this.d.record.ownerOf(projectPath); } catch { throw new AppUnknown('', 'record'); }
  }

  /**
   * The limits of a project an app owns, also with the app's module off; undefined for a project no
   * app owns. One still starting is waited for (a session resumed after a restart asks before the
   * apps have started). An owner that is not installed, failed, or does not end its start in
   * APP_START_WAIT_MS fails closed if it ever held its projects to limits; so does one whose own
   * answer fails.
   */
  async limitsOf(projectPath: string): Promise<HeldLimits | null | undefined> {
    const owner = this.ownerOf(projectPath);
    if (!owner) return undefined;
    const app = this.apps.get(owner);
    if (app?.state === 'loading' && app.settled) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([app.settled, new Promise<void>((done) => { timer = setTimeout(done, APP_START_WAIT_MS); })]);
      clearTimeout(timer);
    }
    const held = this.d.record.entry(owner)?.limits ?? true;
    if (!app || app.state !== 'ready') { if (held) throw new AppUnknown(owner, 'not-ready'); return null; }
    if (!app.server?.limitsOf) return null;
    try { return await app.server.limitsOf(projectPath); } catch { throw new AppUnknown(owner, 'unreadable'); }
  }

  /** The ready app whose project this is, with its module on: its tools and note are for that session. */
  private serving(session: AppSession): InstalledApp | null {
    let owner: string | undefined;
    try { owner = this.ownerOf(session.projectPath); } catch { return null; }
    const app = owner ? this.apps.get(owner) : undefined;
    return app && app.state === 'ready' && this.d.on(owner!) ? app : null;
  }

  /**
   * Its tools for a session of a project it owns: only those it declares how far they reach, never one
   * named like a core tool, and refused once its module is turned off.
   */
  toolsFor(session: AppSession): BattutaTool[] {
    const app = this.serving(session);
    if (!app?.server?.tools) return [];
    const id = app.manifest.id;
    const declared = app.server.reach ?? {};
    return app.server.tools(session).filter((t) => declared[t.name] && !this.d.coreTools.has(t.name)).map((t) => ({
      ...t,
      run: async (args, signal, meta) => (this.d.on(id) ? t.run(args, signal, meta)
        : { text: `This app (${id}) was turned off in Ajustes › Avanzado › Módulos y aplicaciones: do not use ${t.name} now.`, isError: true as const }),
    }));
  }

  /** How far an app's tool reaches, as its app declares it. */
  reachOf(name: string): 'inside' | 'held' | undefined {
    for (const a of this.apps.values()) { const r = a.server?.reach?.[name]; if (r) return r; }
    return undefined;
  }

  /** The tools of every app that need no permission card. */
  freeTools(): string[] { return this.list().flatMap((a) => (a.server?.freeTools ?? []).filter((t) => a.server?.reach?.[t])); }

  /** What a session of a project an app owns is told at start. */
  noteFor(session: AppSession): string | null {
    const app = this.serving(session);
    try { return app?.server?.note?.(session) ?? null; } catch { return null; }
  }

  /**
   * Every app's routes, under `/api/<id>/` and for the signed-in person only; its module gates them
   * like any other (its routes are its module's). Behind the core's own, ahead of an extension's.
   */
  routes(): Route[] {
    return this.list().flatMap((a) => (a.server?.routes ?? []).map((r) => ({
      method: r.method, path: r.path, ...(r.prefix ? { prefix: true } : {}), ...(r.param ? { param: r.param } : {}),
      access: 'session' as const,
      handler: async (c) => {
        if (a.state !== 'ready') { c.res.writeHead(503, { 'content-type': 'application/json' }); c.res.end(JSON.stringify({ error: 'app-not-ready' })); return; }
        await r.handler(c);
      },
    })));
  }

  sessionGone(id: string): void {
    for (const a of this.apps.values()) { try { a.server?.sessionGone?.(id); } catch (e) { console.error(`app ${a.manifest.id}:`, e); } }
  }

  private readonly once = new ActivityOnce();

  /** Whether any app hears what its sessions do: none, and no session is looked up for an event. */
  hearsActivity(): boolean { return this.list().some((a) => a.server?.activity); }

  /** What a session did out there, to the app whose project it is (ready, its module on), each call once. */
  activity(session: AppSession, e: EngineEvent): void {
    const app = this.serving(session);
    if (!app?.server?.activity) return;
    for (const { call, a } of activitiesOf(e)) {
      if (!this.once.first(session.id, call)) continue;
      try { app.server.activity(session, a); } catch (err) { console.error(`app ${app.manifest.id} (activity):`, err); }
    }
  }
}

/**
 * Why what an app's server brings cannot be taken: a route outside `/api/<id>/` or not GET or POST,
 * or a tool that says how far it reaches, or goes without a card, under the name of a core tool (it
 * would change that tool for every session).
 */
export function routesProblem(id: string, server: AppServer, coreTools: ReadonlySet<string>): string | null {
  for (const name of [...Object.keys(server.reach ?? {}), ...(server.freeTools ?? [])]) {
    if (coreTools.has(name)) return `its tool ${name} has the name of one of Battuta's own`;
  }
  for (const r of server.routes ?? []) {
    if (r.method !== 'GET' && r.method !== 'POST') return `its route ${String(r.path)} is neither GET nor POST`;
    if (typeof r.path !== 'string' || !(r.path === `/api/${id}` || r.path.startsWith(`/api/${id}/`))) return `its route ${String(r.path)} is outside /api/${id}/`;
    if (typeof r.handler !== 'function') return `its route ${r.path} has no handler`;
  }
  for (const [name, reach] of Object.entries(server.reach ?? {})) if (reach !== 'inside' && reach !== 'held') return `its tool ${name} says neither inside nor held`;
  return null;
}
