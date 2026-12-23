import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PersonSessionLookup, Principal, Tenancy } from './tenancy.ts';
import type { DataStore } from './data-store.ts';
import type { Paths } from '../system/paths.ts';
import type { Route } from '../server/http.ts';

/**
 * The extension contract: an external module mounts on the core
 * without patching it, and the public never imports the private — the module is loaded by path,
 * once, and the core only looks at what it returns.
 */
/**
 * The contract's version (docs/spec.md, «Contrato de extensión»): it goes up when something is added
 * or taken out; nothing is removed or changed in meaning without a version that says so. 2: the launcher's
 * optional `spawnAgent`, `agentAlive` and `prepareAgentHome`. 3: the optional `dataStore`. 4:
 * `spawnAgent` also starts a local connector (`purpose: 'connector'`); an extension that declares
 * 1, 2 or 3 does not start them. 5: the `callback` route access, for an account's one fixed
 * callback; a layer that serves several people routes it by the browser's session. 6: `spawnAgent`
 * also takes `enclosed` and `enclosedNetwork`, so a launcher keeps a connector to its folder and its
 * network. 7: the optional `auth.administers`, who acts on the whole server (its settings, system
 * programs, restart and updates); without it, nobody does from the page. 8: apps (core/apps): an app
 * declares in its manifest and its server entry what it brings, and the optional `apps` names the
 * folders of the apps an extension brings, the same for every person it serves. 9: the app kit's
 * `pdf` and `pageFile`; an app or extension that declares 8 keeps working with what it had. 10: an
 * app is one row of the rail: `AppRail.subs` is no longer read and `RailSub` draws nothing, kept at
 * the page's door so that one that declares 8 or 9 keeps working.
 */
export const CONTRACT_VERSION = 10;
/** The oldest contract an extension may have been built for: what it uses is still the same. */
export const CONTRACT_OLDEST = 1;

export interface CoreContext {
  env: Record<string, string | undefined>;
  /** The core's paths, read-only: the server's home before the person's root decides the rest. */
  paths: Paths;
  /** The version of the core the module is mounted on. */
  version: string;
  /** The contract this core speaks (CONTRACT_VERSION). */
  contractVersion: number;
  /**
   * The core answers only its own person: with `auth.people`, every signed-in core route, the
   * event stream and the terminal answer 404 to a request whose person is not
   * `tenancy.identity.current()`, or is unknown (`null`) or cannot be told (`people` throws or does
   * not answer in 2 s). Without `auth` there is nobody to tell apart: every signed-in request is the
   * core's person. An extension may check it on load and refuse to mount on a core without it.
   */
  isolatesPeople: true;
}

export interface ExtensionAuth {
  /**
   * Who acts in a request, from the module's session; its presence turns off the local passkeys. It
   * must know every request it lets reach a core, also one signed in with `battuta open`'s code: a
   * request it answers `null` for (or throws on) gets nothing of the core's signed-in API.
   */
  people: PersonSessionLookup;
  /** The one-time code of `battuta open`, when the module's sign-in allows it. Default: off. */
  onePersonSignIn?: boolean;
  /**
   * Whether this person administers this Battuta (contract 7): the server's own settings (theme,
   * clone folder, coordinator's cap, notifications, whether connectors and flows reach a private
   * network), its system programs, its restart and its updates are theirs. Absent: nobody acts on
   * them from the page; the layer keeps them its own way.
   */
  administers?(person: Principal): boolean | Promise<boolean>;
}

export interface Extension {
  /** The contract it was built for; absent, 1. */
  contract?: number;
  /** The four answers: who acts, where their data lives, how a process starts, where it is audited. */
  tenancy: Tenancy;
  auth?: ExtensionAuth;
  /**
   * The person's data store (contract 3). With an extension, the core does not make its own SQLite:
   * a layer that brings several people gives its Postgres here, or leaves it out and the modules
   * that need a store say it is not available. Called once, for this core's person.
   */
  dataStore?(person: Principal, dataRoot: string): DataStore | Promise<DataStore>;
  /** Extra routes, behind the core's own: a core route always wins. */
  routes?: Route[];
  /** An opaque block mixed into `/api/state`; the core does not read it. */
  state?(ctx: CoreContext): Promise<Record<string, unknown>>;
  /**
   * The folders of the apps it brings (contract 8), absolute: added to those of `BATTUTA_APP_PATHS`.
   * The installation's, the same for every person; each person turns an app's module on or off.
   */
  apps?: string[];
  /** When Battuta stops, once; a failure is logged and does not stop the close. */
  shutdown?(): Promise<void>;
}

const ACCESS = new Set(['page', 'public', 'master', 'session', 'session-or-master', 'callback']);

/** The message of a thrown object, for the loader's errors. */
const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** What is not an extension, said in one line (fail closed: Battuta does not start). */
function check(ext: unknown, file: string): Extension {
  const bad: (what: string) => never = (what) => { throw new Error(`extension: ${file} ${what}`); };
  if (!ext || typeof ext !== 'object') bad('did not return an object');
  const e = ext as Partial<Extension>;
  const t = e.tenancy as Partial<Tenancy> | undefined;
  if (!t || typeof t !== 'object') bad('has no tenancy');
  if (typeof t.identity?.current !== 'function') bad('has no tenancy.identity.current');
  if (typeof t.data?.forPrincipal !== 'function') bad('has no tenancy.data.forPrincipal');
  if (typeof t.launcher?.launch !== 'function') bad('has no tenancy.launcher.launch');
  if (typeof t.audit?.record !== 'function') bad('has no tenancy.audit.record');
  if (e.contract !== undefined) {
    if (!Number.isInteger(e.contract)) bad('says a contract that is not a whole number');
    if (e.contract! > CONTRACT_VERSION) bad(`was built for contract ${e.contract}; this Battuta speaks contract ${CONTRACT_VERSION}: update Battuta`);
    if (e.contract! < CONTRACT_OLDEST) bad(`was built for contract ${e.contract}, which this Battuta no longer speaks: update the extension`);
  }
  // Contract 2's optional launcher methods: functions when present; starting assistants needs saying
  // whether they live (the shared cap asks it), so one without the other does not load.
  const l = t.launcher as unknown as Record<string, unknown>;
  for (const m of ['spawnAgent', 'agentAlive', 'prepareAgentHome']) if (l[m] !== undefined && typeof l[m] !== 'function') bad(`has launcher.${m} is not a function`);
  if (l.sameFileTree !== undefined && typeof l.sameFileTree !== 'boolean') bad('has a non-boolean launcher.sameFileTree');
  if (l.spawnAgent !== undefined && l.agentAlive === undefined) bad('has launcher.spawnAgent without launcher.agentAlive: the shared cap could never tell whether its assistants live');
  if (l.enclosure !== undefined) {
    const e = l.enclosure as Record<string, unknown> | null;
    if (!e || typeof e !== 'object' || typeof e.reads !== 'boolean' || typeof e.writes !== 'boolean' || typeof e.network !== 'boolean') bad('has launcher.enclosure without its three booleans');
  }
  if (e.auth !== undefined) {
    if (!e.auth || typeof e.auth !== 'object' || typeof e.auth.people !== 'function') bad('has auth without people');
    if (e.auth.onePersonSignIn !== undefined && typeof e.auth.onePersonSignIn !== 'boolean') bad('has a non-boolean auth.onePersonSignIn');
    if (e.auth.administers !== undefined && typeof e.auth.administers !== 'function') bad('has auth.administers that is not a function');
  }
  if (e.routes !== undefined) {
    if (!Array.isArray(e.routes)) bad('has routes that are not an array');
    for (const r of e.routes) {
      if (!r || typeof r !== 'object') bad('has a bad route');
      if (r.method !== 'GET' && r.method !== 'POST') bad('has a route that is neither GET nor POST');
      if (typeof r.path !== 'string' || !r.path.startsWith('/api/')) bad('has a route outside /api/: the audit covers the API, without exceptions');
      if (!ACCESS.has(r.access)) bad('has a route with an unknown access');
      if (typeof r.handler !== 'function') bad('has a route without a handler');
    }
  }
  if (e.state !== undefined && typeof e.state !== 'function') bad('has a state that is not a function');
  if (e.dataStore !== undefined && typeof e.dataStore !== 'function') bad('has a dataStore that is not a function');
  if (e.shutdown !== undefined && typeof e.shutdown !== 'function') bad('has a shutdown that is not a function');
  if (e.apps !== undefined && (!Array.isArray(e.apps) || e.apps.some((p) => typeof p !== 'string' || !isAbsolute(p)))) bad('has apps that are not absolute folder paths');
  return e as Extension;
}

/**
 * Loads the module named by `BATTUTA_EXTENSION` (a file path, absolute or relative to where Battuta
 * starts) and calls `createExtension(ctx)`; the app calls it once, at start. Fail closed: with the
 * variable set, a module that does not load or does not return the extension stops the start —
 * never the single-user app as a consolation. Without the variable, null.
 */
export async function loadExtension(ctx: CoreContext): Promise<Extension | null> {
  const named = ctx.env.BATTUTA_EXTENSION;
  if (!named) return null;
  const file = isAbsolute(named) ? named : resolve(named);
  let mod: unknown;
  try { mod = await import(pathToFileURL(file).href); } catch (e) {
    throw new Error(`extension: cannot load ${file}: ${said(e)}`);
  }
  const make = (mod as { createExtension?: unknown } | null)?.createExtension;
  if (typeof make !== 'function') throw new Error(`extension: ${file} does not export createExtension`);
  let ext: unknown;
  try { ext = await (make as (c: CoreContext) => unknown)(ctx); } catch (e) {
    throw new Error(`extension: createExtension failed: ${said(e)}`);
  }
  return check(ext, file);
}
