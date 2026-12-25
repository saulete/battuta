import { dirname, isAbsolute, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage } from 'node:http';
import { CONTRACT_VERSION, loadExtension, type CoreContext, type Extension } from '../core/extension.ts';
import { DataStoreError, guardDataStore, type DataStore, type DataStoreErrorCode } from '../core/data-store.ts';
import { SqliteDataStore } from '../system/data-store-sqlite.ts';
import { defaultsHome, resolvePaths, type Paths } from '../system/paths.ts';
import { readPackaged } from '../system/packaged.ts';
import { startState } from '../system/self-update.ts';
import { fileExists } from '../system/store.ts';
import { applyPendingRestore, dropStaging, purgeRestoreAsides } from '../system/restore-apply.ts';
import { forbiddenPlace, foldCase, inside } from '../system/changed-files.ts';
import { realSpellingNow } from '../system/fsinfo.ts';
import { appForbidden } from '../system/files.ts';
import { notifyNative } from '../system/notify.ts';
import { singleUserTenancy } from '../system/single-user.ts';
import type { InstallKind } from '../shared/api.ts';
import { KEY_RULES } from '../core/key-destinations.ts';
import type { Principal, Tenancy } from '../core/tenancy.ts';
import pkg from '../../package.json' with { type: 'json' };
import type { AppOptions } from '../wiring.ts';

/** How long the door of a signed-in route waits for the extension to say who asks. */
const PEOPLE_WAIT_MS = 2000;

export interface Boot {
  env: Record<string, string | undefined>;
  container: boolean;
  selfRoot: string;
  packaged: Awaited<ReturnType<typeof readPackaged>>;
  install: InstallKind;
  selfStart: Awaited<ReturnType<typeof startState>> | null;
  basePaths: Paths;
  core: CoreContext;
  extension: Extension | null;
  tenancy: Tenancy;
  principal: Principal;
  ownsRequest: (req: IncomingMessage) => Promise<boolean>;
  /** Whether this core's person administers the server (contract 7): the one person; with several, whom the layer says, else nobody. */
  administers: () => Promise<boolean>;
  peopleOf: (req: IncomingMessage) => Promise<Principal | null>;
  madeHome: string;
  paths: Paths;
  serverHome: string;
  restored: Awaited<ReturnType<typeof applyPendingRestore>>;
  dataStore: DataStore | null;
  dataStoreError: DataStoreErrorCode | null;
  storeSnapshot: (to: string) => Promise<boolean>;
  /** Whether the store has data to read: false only for a person's own SQLite whose file is not made yet. */
  storeMade: () => Promise<boolean>;
  notifyPerson: (title: string, body: string) => void;
}

/** The start's identity and roots: who acts, where their data lives, and the store it may use. */
export async function bootApp(opts: AppOptions = {}): Promise<Boot> {
  const env = opts.env ?? process.env;
  // Actualizar Battuta: the checkout is the folder this code runs from.
  // BATTUTA_SELF_CHECKOUT points it at another one, only for the demo's screenshots. The commit this
  // process runs is taken first thing: a `git pull` by hand later must not pass for what runs.
  const container = env.BATTUTA_CONTAINER === '1';
  const selfRoot = opts.selfUpdate?.checkout ?? env.BATTUTA_SELF_CHECKOUT ?? fileURLToPath(new URL('../..', import.meta.url));
  // The app is not a checkout: no git on its own folder at start (on a Mac without the command
  // line tools that would open the system's offer every time), and its version is in packaged.json.
  const packaged = container ? null : await readPackaged(selfRoot);
  const install: InstallKind = container ? 'container' : packaged ? 'app' : 'source';
  const selfStart = install !== 'source' ? null : await startState(selfRoot, opts.selfUpdate?.startTimeoutMs, opts.selfUpdate?.git);
  // The four questions: one person by default, an extension if
  // BATTUTA_EXTENSION names one (loaded once, fail closed: a broken module stops the start). Where
  // that person's data lives is where the person's stores live; for the one person it is
  // BATTUTA_HOME, as it always was.
  const basePaths = resolvePaths(env);
  const core: CoreContext = { env, paths: basePaths, version: pkg.version, contractVersion: CONTRACT_VERSION, isolatesPeople: true };
  const extension = await loadExtension(core);
  const tenancy = opts.tenancy ?? extension?.tenancy ?? singleUserTenancy(basePaths.battutaHome, env);
  const principal = tenancy.identity.current();
  /**
   * The request comes from this Battuta's own person: always, without a multi-user extension; with
   * one, its sign-in says who. Another person acts on none of its restart nor its proposals (404).
   */
  const ownsRequest = async (req: IncomingMessage): Promise<boolean> => {
    if (!extension?.auth) return true;
    try { return (await peopleOf(req))?.id === principal.id; } catch { return false; }
  };
  // The core answers only its own person (isolatesPeople), so its principal is who asks.
  const administers = async (): Promise<boolean> => {
    if (!extension && !opts.tenancy) return true;
    const says = extension?.auth?.administers;
    if (!says) return false;
    try { return (await says(principal)) === true; } catch { return false; }
  };
  /**
   * The extension's answer to who signs a request, asked once per request: the audit, the door of
   * every signed-in route and a route's own check get the same answer. One that does not come
   * in 2 s is nobody (closed), so a hung sign-in cannot hang the request.
   */
  const asked = new WeakMap<IncomingMessage, Promise<Principal | null>>();
  const peopleOf = (req: IncomingMessage): Promise<Principal | null> => {
    let p = asked.get(req);
    if (!p) {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), PEOPLE_WAIT_MS); timer.unref(); });
      p = Promise.race([Promise.resolve().then(() => extension!.auth!.people(req)), late]).finally(() => clearTimeout(timer));
      asked.set(req, p);
    }
    return p;
  };
  const dataRoot = tenancy.data.forPrincipal(principal);
  // An extension's root is a place of its own: absolute and
  // normalized, and with its links and case resolved, it neither falls inside the user's home or
  // Claude's folder nor contains either — `..data` is inside, and a link or a case-free disk does
  // not hide it. The single user's is ~/.battuta, inside their home by design, so this holds the
  // root an extension hands over, not the built-in one.
  if (opts.tenancy || extension) {
    if (!isAbsolute(dataRoot) || normalize(dataRoot) !== dataRoot) throw new Error(`tenancy: the data root is not an absolute, normalized path: ${dataRoot}`);
    const [root, ...homes] = await Promise.all([dataRoot, basePaths.userHome, basePaths.claudeHome].map((p) => realSpellingNow(p, { strict: true })));
    const r = foldCase(root!);
    for (const h of homes) {
      const f = foldCase(h);
      if (inside(r, f) || inside(f, r)) throw new Error(`tenancy: the data root is inside or contains ${h}: ${dataRoot}`);
    }
    // The layout is <people>/<id>: the folder that groups the
    // people is forbidden to Ficheros, so it must not contain the user's home, Claude's folder or
    // the clones' folder, nor be the filesystem root itself.
    if (dataRoot !== basePaths.battutaHome) {
      const people = dirname(dataRoot);
      if (dirname(people) === people) throw new Error(`tenancy: the person's root cannot be directly under the filesystem root: ${dataRoot}`);
      const [peopleReal, ...tooBroad] = await Promise.all([people, basePaths.userHome, basePaths.claudeHome, basePaths.cloneDir].map((p) => realSpellingNow(p, { strict: true })));
      const p = foldCase(peopleReal!);
      for (const x of tooBroad) {
        if (inside(foldCase(x!), p)) throw new Error(`tenancy: the folder of the people (${people}) contains ${x}; the layout is <people>/<id>, with that folder outside the user's home, Claude's folder and the clones' folder`);
      }
    }
  }
  // What Battuta makes by default (Mi Espacio, the demo, «Clonar»): next to a data folder of its own
  // (a test instance), else in the home folder; with an extension, always each person's home.
  const madeHome = defaultsHome(env, basePaths, !opts.tenancy && !extension);
  const paths: Paths = { ...basePaths, battutaHome: dataRoot, ...(env.BATTUTA_CLONE_DIR ? {} : { cloneDir: join(madeHome, 'Projects') }) };
  // The server's own folder: token, lock, passkeys, secrets,
  // settings and the update's files stay here; only the person's data goes in `paths.battutaHome`.
  const serverHome = basePaths.battutaHome;
  // A restore confirmed before this start: applied before anything reads the person's data,
  // or finished if a stop cut it short. What was there goes to `trash/restore-<date>/`.
  const restored = await applyPendingRestore({
    dataHome: paths.battutaHome, claudeHome: paths.claudeHome, withSettings: paths.battutaHome === serverHome, keyRules: KEY_RULES,
    mayWrite: async (p) => !(await forbiddenPlace(p, appForbidden({ home: paths.userHome, claudeHome: paths.claudeHome, battutaHome: paths.battutaHome, serverHome, env }))),
  })
    .catch((e: unknown) => { console.error('restore: could not apply:', e instanceof Error ? e.message : e); return null; });
  await dropStaging(paths.battutaHome).catch(() => {});
  void purgeRestoreAsides(paths.battutaHome).catch(() => {});
  // The data store (spec 6). One person: SQLite in their folder, started on first use. With an
  // extension, only the store it brings (Postgres); without one, none: a layer of several people
  // must not fall back to one SQLite per person. No module asking for it means no process and no file.
  const storeFile = join(paths.battutaHome, 'store.sqlite');
  let dataStore: DataStore | null = null;
  let dataStoreError: DataStoreErrorCode | null = null;
  if (extension) {
    if (extension.dataStore) {
      const answer = Promise.resolve().then(() => extension.dataStore!(principal, paths.battutaHome));
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DataStoreError('timeout', 'the extension store did not answer')), opts.dataStoreWaitMs ?? 10_000);
        timer.unref?.();
      });
      try {
        const inner = await Promise.race([answer, late]);
        if (inner.kind !== 'postgres') throw new Error('not-postgres');
        dataStore = guardDataStore(inner, principal);
      } catch (e) {
        // The layer's store is down, is not the one a layer brings, or never answers: Battuta starts
        // without it, and the modules that need it say so. One that arrives after the wait is closed.
        if (e instanceof DataStoreError && e.code === 'timeout') void answer.then((s) => s.close()).catch(() => {});
        dataStoreError = e instanceof DataStoreError ? e.code : 'unavailable';
        console.error(`data store: the extension's store is not available (${dataStoreError})`);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  } else {
    dataStore = guardDataStore(opts.testDataStore?.() ?? new SqliteDataStore({ file: storeFile }), principal);
  }
  const storeSnapshot = async (to: string): Promise<boolean> => {
    if (dataStore?.backups === 'core' && dataStore.snapshot) return dataStore.snapshot(to);
    if (!(await fileExists(storeFile))) return false;
    // A file from before, with no store mounted now: the same engine copies it, and the rebuild
    // spaces still stay out of the copy.
    const one = new SqliteDataStore({ file: storeFile, idleMs: 0, timeoutMs: 120_000 });
    try { return await one.snapshot(to); } finally { await one.close(); }
  };
  // The person's own SQLite starts on first use: before its file is made, it holds nothing to read
  // (asking would make the file and start its process). Another store (a layer's, a test's) is there.
  const ownSqlite = !extension && !opts.testDataStore;
  const storeMade = async (): Promise<boolean> => !ownSqlite || fileExists(storeFile);
  /** A message from the operating system when no tab is open (spec 6), started as this person. */
  const notifyPerson = (title: string, body: string) => notifyNative(title, body, { launch: (c) => tenancy.launcher.launch(principal, c) });
  return {
    env, container, selfRoot, packaged, install, selfStart, basePaths, core, extension, tenancy, principal,
    ownsRequest, administers, peopleOf, madeHome, paths, serverHome, restored, dataStore, dataStoreError, storeSnapshot, storeMade, notifyPerson,
  };
}
