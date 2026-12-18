import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../src/wiring.ts';
import { writeAppsStamp } from '../../scripts/web-build.ts';
import { writeBuildStamp } from '../../src/system/build-stamp.ts';
import { FakeEngine } from '../../src/engine/fake.ts';
import type { Tenancy } from '../../src/core/tenancy.ts';

import { until } from '../until.ts';

export { until, FakeEngine };

/**
 * The test kit an app's own repository uses against the core it is pinned to (docs/spec.md,
 * «Aplicaciones»): a Battuta with the fake engine and its own folders under `dir`, the apps named
 * installed (`BATTUTA_APP_PATHS`), their modules on, signed in. Nothing of the machine is read.
 */
export interface CoreOptions {
  /** The apps' folders, absolute. */
  apps?: string[];
  /** Modules to turn on besides the profile's (each app's id, usually). */
  modulesOn?: string[];
  /** More environment (BATTUTA_LANG, …). */
  env?: Record<string, string | undefined>;
  /** The people of a shared Battuta, each with their own data under the same folders. */
  tenancy?: Tenancy;
  /** Another start on the same folders (a restart): the data folder as the last one left it. */
  again?: boolean;
  /** The page served was built without the apps (nobody built it again after installing them). */
  pageWithoutApps?: boolean;
}

const CORE = fileURLToPath(new URL('../..', import.meta.url));

export async function startCore(dir: string, o: CoreOptions = {}) {
  const home = join(dir, 'home');
  const claude = join(dir, 'claude');
  const clones = join(await realpath(dir), 'proyectos');
  const web = join(dir, 'web');
  for (const d of [home, claude, clones, web]) await mkdir(d, { recursive: true });
  if (!o.again && o.modulesOn?.length) {
    await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, modules: { profile: 'development', overrides: Object.fromEntries(o.modulesOn.map((id) => [id, true])) } }));
  }
  const engine = new FakeEngine();
  const env = { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, BATTUTA_CLONE_DIR: clones, PATH: process.env.PATH, ...(o.apps?.length ? { BATTUTA_APP_PATHS: o.apps.join(delimiter) } : {}), ...o.env };
  // The page served has the apps' screens as their folders have them: its stamp says so (the bundle
  // itself is not needed here).
  if (o.pageWithoutApps) await writeBuildStamp(CORE, web);
  else if (o.apps?.length) await writeAppsStamp(CORE, web, env);
  const app = await createApp({ env, port: 0, webRoot: web, engine, ...(o.tenancy ? { tenancy: o.tenancy } : {}) });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  // Each app's own start ends (ready or failed) before the test goes on: until then its routes say so.
  await until(async () => {
    const s = (await (await get('/api/state')).json()) as { apps?: { installed: { state: string }[] } };
    return (s.apps?.installed ?? []).every((a) => a.state !== 'loading');
  }, 'the apps started');
  /** The tools a session was started with, as the engine got them (both assistants get the same). */
  const toolsOf = (sessionId: string) => engine.sessions.find((s) => s.opts.sessionId === sessionId)?.opts.tools ?? [];
  return { app, engine, base, home, clones, get, post, toolsOf, close: () => app.close() };
}

export type Core = Awaited<ReturnType<typeof startCore>>;
