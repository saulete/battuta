import { dirname, join } from 'node:path';
import { z } from 'zod';
import pkg from '../../package.json' with { type: 'json' };
import { readJson, writeJsonAtomic } from '../system/store.ts';
import { writeSettings } from '../core/settings-file.ts';
import { readTextCapped, listFolders } from '../system/library-files.ts';
import { runChecks, type Check } from '../system/checks.ts';
import { assistantsReady, deriveStartup, type OpencodeReadiness } from '../core/startup.ts';
import { LEGACY_ASSISTANT, type AssistantId } from '../shared/assistants.ts';
import { isMusl, platformKey } from '../system/download-place.ts';
import { OPENCODE_RELEASE } from '../system/opencode-release.ts';
import { SdkEngine, type Sdk } from '../engine/sdk-engine.ts';
import { SdkStore, sdkClaudeOf, type SdkState } from '../system/sdk-store.ts';
import { hasNetwork } from '../system/net-online.ts';
import { Providers } from '../core/providers/index.ts';
import { AssistantSettings, claudeCodeView, freeModelsView, opencodeView } from '../core/assistant-settings.ts';
import { FakeEngine, type FakeDisk, type FakeScript } from '../engine/fake.ts';
import { Usage } from '../core/usage.ts';
import type { CloudRoutines } from '../core/cloud.ts';
import { Drafts } from '../core/drafts.ts';
import type { Catalog } from '../shared/api.ts';
import { writeWithFolder } from '../system/fsinfo.ts';
import { canonicalClaudeModel, canonicalRef, parseRef, CLAUDE } from '../shared/models.ts';
import { modelServedBy } from '../core/session-proposals.ts';
import { migrateDefaultsAtStart } from '../core/levels/migrate.ts';
import { assistantServesFor, modelQueryFor } from '../core/model-choice/index.ts';
import { Levels, type LevelsDeps } from '../core/levels/index.ts';
import { noClaudeOnPath, resolveClaude, sessionClaudePath, childEnv, authStatus, findOtherEngines, invalidateClaude, type ResolvedClaude } from '../system/claude-cli.ts';
import type { EventHub } from '../server/events.ts';
import type { Settings } from '../core/prefs.ts';
import type { Secrets } from '../system/secrets.ts';
import type { AppOptions } from '../wiring.ts';
import type { Boot } from './boot.ts';
import type { Door } from './door.ts';
import type { PersonGit } from './person-git.ts';

export type EngineDeps = Pick<Boot, 'env' | 'container' | 'extension' | 'paths' | 'serverHome' | 'selfRoot'> & {
  opts: AppOptions;
  listen: Door['listen'];
  hub: EventHub;
  settings: Settings;
  settingsFile: string;
  secrets: Secrets;
  /** A restore was applied on this start. */
  restored: boolean;
  /** The checks' box: a recheck writes it, and the start-up reads it. */
  checks: { get(): Check[]; set(next: Check[]): void };
  personGit: PersonGit;
  personChecks: Parameters<typeof runChecks>[2];
  /** Tests and the demo: a fake engine, and no probing of the host's real CLI. */
  fakeEngine: boolean;
  /** The CLI resolved at start, and the stand-in the fake engine uses. */
  resolved: ResolvedClaude;
  syntheticClaude: ResolvedClaude;
};

/**
 * The engine and the start-up (spec 3, 6): the providers, each person's assistant settings, Uso, the
 * drafts, the container's copy of the SDK, the levels, the start-up state and its rechecks, the
 * catalog of models, and the engine sessions run on. What later phases write is read and written
 * through the getters and setters of the object it returns, so every part sees the value of now.
 */
export async function createEngine(d: EngineDeps) {
  const { env, container, extension, paths, serverHome, selfRoot } = d;
  const { opts, listen, hub, settings, settingsFile, secrets, checks, personGit, personChecks, fakeEngine, resolved: claude, syntheticClaude } = d;
  // OpenCode: turned on by each person in Ajustes, where it may be. On a server only when
  // whoever runs it allows it (BATTUTA_OPENCODE=allow); never on a system its release has no program for.
  const opencodeRelease = opts.opencodeDownload?.release ?? OPENCODE_RELEASE;
  const opencodePlatform = opts.opencodeDownload ? opts.opencodeDownload.platform : platformKey(process.platform, process.arch, isMusl());
  const opencodeSupported = !!opencodePlatform && !!opencodeRelease.assets[opencodePlatform];
  const isServer = () => !!listen.publicOrigin || container || !!extension || !!opts.tenancy;
  const opencodeNow = () => opencodeView({ server: isServer(), env, supported: opencodeSupported, chosen: assistantSettings.opencodeOn });
  /** It may be turned on here: its program, its engine and what the launcher needs exist from the start. */
  const opencodeAvailable = () => opencodeView({ server: isServer(), env, supported: opencodeSupported, chosen: true }).allowed;
  const opencodeOn = () => opencodeNow().on;
  const providers = new Providers({ home: paths.battutaHome, secrets, online: hasNetwork, opencode: () => opencodeOn(), version: pkg.version, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  await providers.load({ restored: d.restored });
  // Each person's own choices about other assistants (OpenCode's free models), in their data folder.
  const assistantSettings = new AssistantSettings(join(paths.battutaHome, 'assistant-settings.json'));
  await assistantSettings.load();
  const assistantServes = assistantServesFor(providers);
  // The old global default becomes each assistant's own (spec 6, phase 1); the old field stays as the fallback.
  await migrateDefaultsAtStart(settings, assistantServes, () => writeSettings(settingsFile, settings));
  // A server is any install that is not one person's computer: a container, a public address, or
  // several people through an extension.
  const freeModels = () => freeModelsView({ server: isServer(), env, chosen: assistantSettings.freeModels });
  // Uso (spec 6): Battuta's turns and the plan limits.
  const usage = new Usage(paths.battutaHome);
  await usage.load();
  /** Whether a plan limit held at the last look: its end lets what it held go (spec 6). */
  let limitWas = usage.limitedUntil() !== null;
  const drafts = new Drafts(paths.battutaHome);
  await drafts.load();
  // The start-up state: one view for Estado, the chat, the session chip
  // and routines. `claudeAuth: key` means the Anthropic key in the secret store, not a provider.
  const claudeAuth = (): 'account' | 'key' => settings.claudeAuth;
  let claudeKeyPresent = (await secrets.get('claude.key').catch(() => null)) !== null;
  let resolvedClaude = claude;
  let cloudRoutinesRef: CloudRoutines | null = null;
  let authInfo = fakeEngine && !env.BATTUTA_CLAUDE_PATH
    ? { known: true, loggedIn: true, method: 'oauth' as const, provider: 'firstParty' }
    : await authStatus(claude, childEnv(env, pkg.version));
  let otherEngines = fakeEngine ? [] : noClaudeOnPath(claude) ? await findOtherEngines(env) : [];
  // A container's copy of the Agent SDK and its Claude Code: not in the image, downloaded
  // from the npm registry into the volume, once per installation (the server's folder, not a
  // person's), and kept there. Elsewhere the SDK installed with Battuta is used, as always.
  let onSdkChange: (s: SdkState) => void = () => {};
  const sdkStore = container && !opts.engine && env.BATTUTA_ENGINE !== 'fake'
    ? new SdkStore({ home: serverHome, appRoot: selfRoot, platform: process.platform, arch: process.arch, fetch: (u, i) => fetch(u, i), onChange: (s) => onSdkChange(s) })
    : null;
  // That copy's Claude Code for the terminal and the sessions' shells, last on their PATH. Only
  // Battuta's own processes get it: root's PATH (the container's start) never has a folder its
  // unprivileged user can write.
  if (sdkStore) {
    const bin = dirname(sdkClaudeOf(serverHome));
    const parts = (env.PATH ?? '').split(':').filter(Boolean);
    if (!parts.includes(bin)) env.PATH = [...parts, bin].join(':');
  }
  /** Not ready yet: being looked at or downloaded (never tried counts as that), or it failed. */
  const sdkDownload = (): 'downloading' | 'failed' | undefined => {
    const s = sdkStore?.status();
    if (!s || s.state === 'ready') return undefined;
    return s.state === 'downloading' || s.at === 0 ? 'downloading' : 'failed';
  };
  await sdkStore?.peek();
  /** The levels (spec 6, phase 2): the resolution of every launch and each assistant's default model. */
  const levelDeps: LevelsDeps = { settings, save: () => writeSettings(settingsFile, settings), serves: assistantServes };
  const levels = new Levels(levelDeps);
  const defaultModelFor = (assistant: AssistantId, level: import('../shared/levels.ts').LevelId = 'normal'): string | undefined => levels.modelFor(level, assistant);
  /**
   * Claude Code's start-up looks at the default only when Claude Code serves it: one of OpenCode's, or of a
   * provider that is gone, is not used (Ajustes › Modelos says so) and never blocks it.
   */
  const startupDefault = (): string | null => defaultModelFor('claude-code') ?? null;
  const startupFor = (engine: typeof claude, auth: typeof authInfo, others: string[]) => deriveStartup({
    sdkDownload: sdkDownload(),
    engine, auth, claudeAuth: claudeAuth(), claudeKey: claudeKeyPresent,
    defaultModel: startupDefault(),
    providers: providers.views(),
    server: !!listen.publicOrigin || container,
    secretsEnvOnly: checks.get().find((c) => c.id === 'secrets')?.detail === 'env',
    terminal: checks.get().find((c) => c.id === 'terminal')?.ok === true,
    limits: usage.currentLimits(),
    otherEngines: others,
  });
  let startup = startupFor(claude, authInfo, otherEngines);
  /**
   * Which assistants can work now and whether the start-up is blocked: blocked only when none can.
   * OpenCode counts once on, its program checked, and with its free models or a provider that serves it.
   */
  /** OpenCode's program once it exists (made further down): until then, not there. Its changes republish. */
  let readyBinary: { status: () => { state: string } } | null = null;
  let onBinaryChange = (): void => {};
  /** OpenCode as the page keeps it, once that is made further down: a recheck sends it too. */
  let opencodeForPage: (() => object) | null = null;
  const readiness = () => {
    const st = readyBinary?.status().state as OpencodeReadiness['program'] | 'unsupported' | undefined;
    return assistantsReady({
      claude: { ...startup, on: claudeOn() },
      opencode: {
        on: opencodeOn(),
        program: st === undefined || st === 'unsupported' ? null : st,
        freeModels: freeModels().on,
        keyedProvider: providers.views().some((p) => (p.assistants ?? [LEGACY_ASSISTANT]).includes('opencode') && (!p.needsKey || !!p.keyHint)),
      },
    });
  };
  /** Claude Code for this person: their switch, on while no other assistant is. */
  const claudeView = () => claudeCodeView({ chosen: assistantSettings.claudeCodeChosen, opencodeOn: opencodeOn() });
  const claudeOn = () => claudeView().on;
  /** The adaptive step answered once an assistant can work, without showing it; true when written now. */
  const answerPrepare = async (): Promise<boolean> => {
    if (settings.prepare !== 'pending' || readiness().blocked) return false;
    settings.prepare = 'done';
    try { await writeSettings(settingsFile, settings); return true; }
    catch (e) { settings.prepare = 'pending'; console.error('settings:', e); return false; }
  };
  // Already ready: the adaptive step is answered without showing it (OpenCode's program is looked at
  // later, without delaying the start: opencodeChanged answers it then).
  if (settings.prepare === 'pending' && !startup.block && assistantSettings.claudeCodeChosen) {
    settings.prepare = 'done';
    void writeSettings(settingsFile, settings).catch((e: unknown) => console.error('settings:', e));
  }
  /** A recheck (Estado, a terminal, a provider changed) sees a new CLI and publishes the new state. One at a time. */
  let refreshQueue: Promise<void> = Promise.resolve();
  /** Checks finished so far: a session relaunching after a failure does not repeat one that already ran. */
  let engineChecks = 0;
  const refreshStartup = (): Promise<void> => {
    const next = refreshQueue.then(async () => {
      let resolved = syntheticClaude;
      if (!(fakeEngine && !env.BATTUTA_CLAUDE_PATH)) {
        invalidateClaude();
        resolved = await resolveClaude(env);
      }
      resolvedClaude = resolved;
      cloudRoutinesRef?.setClaudePath(sessionClaudePath(resolved));
      claudeKeyPresent = (await secrets.get('claude.key').catch(() => null)) !== null;
      checks.set(await runChecks(personGit.ghEnvFor(env), resolved, personChecks));
      authInfo = fakeEngine && !env.BATTUTA_CLAUDE_PATH ? authInfo : await authStatus(resolved, childEnv(env, pkg.version));
      otherEngines = fakeEngine ? [] : noClaudeOnPath(resolved) ? await findOtherEngines(env) : [];
      startup = startupFor(resolved, authInfo, otherEngines);
      // A login/install that unblocked it answers the adaptive step without showing it, here and in
      // every other tab.
      const answered = await answerPrepare();
      engineChecks++;
      hub.publish('checks', checks.get());
      // OpenCode too: a provider that serves it may have made it ready.
      hub.publish('settings', { startup, ready: readiness().ready, blocked: readiness().blocked, ...(opencodeForPage ? { opencode: opencodeForPage() } : {}), ...(answered ? { prepare: false } : {}) });
    });
    refreshQueue = next.catch(() => {});
    return next;
  };
  /**
   * Before a session relaunches after a failed or warned launch: Claude Code's `--version`s only,
   * and the whole check (auth, git, publishing to every tab) only when the answer changed. Sessions
   * waking together share one.
   */
  let pendingRecheck: Promise<void> | null = null;
  const recheckEngine = (): Promise<void> => pendingRecheck ??= (async () => {
    if (fakeEngine && !env.BATTUTA_CLAUDE_PATH) return;
    const before = resolvedClaude;
    invalidateClaude();
    const now = await resolveClaude(env);
    const same = now.ok === before.ok && now.path === before.path && now.version === before.version
      && now.pathFailed === before.pathFailed && now.pathVersion === before.pathVersion && now.bundledVersion === before.bundledVersion
      // Another install appearing or going: Estado says it. By path only: one that answers
      // only now and then does not refresh every tab on each look.
      && (now.installs ?? []).map((x) => x.path).join('\n') === (before.installs ?? []).map((x) => x.path).join('\n');
    if (same) engineChecks++;
    else await refreshStartup();
  })().finally(() => { pendingRecheck = null; });
  // Each change of the copy (downloading, ready, failed) re-resolves Claude Code and tells every tab.
  onSdkChange = () => { void refreshStartup().catch(() => {}); };
  sdkStore?.start();
  // Models and sign-in, from the last process that started; kept for when none runs (spec 6).
  // The account keeps where it signs in, never the email, the organization or the plan.
  const catalogFile = `${paths.battutaHome}/catalog.json`;
  const CatalogSchema = z.object({
    models: z.array(z.object({ value: z.string(), displayName: z.string(), description: z.string(), efforts: z.array(z.string()), auto: z.boolean().optional() })).max(50),
    account: z.object({
      email: z.string().nullable().optional(),
      organization: z.string().nullable().optional(),
      subscriptionType: z.string().nullable().optional(),
      apiKeySource: z.string().nullable(),
      apiProvider: z.string().nullable(),
    }).nullable(),
  });
  const rawCatalog = await readJson(catalogFile, CatalogSchema, () => ({ models: [], account: null }));
  const cleanAccount = (a: z.infer<typeof CatalogSchema>['account']): Omit<Catalog, 'commands'>['account'] => a
    ? { apiKeySource: a.apiKeySource, apiProvider: a.apiProvider }
    : null;
  let catalog: Omit<Catalog, 'commands'> = { models: rawCatalog.models, account: cleanAccount(rawCatalog.account) };
  // The catalog is here: the levels can tell a model that exists from one that was removed, and fit its effort.
  levelDeps.known = (ref: string, assistant: AssistantId) => { const { provider, model } = parseRef(ref); if (provider === CLAUDE) return assistant === 'claude-code' && (!catalog.models.length || catalog.models.some((m) => m.value === model || canonicalClaudeModel(m.value, catalog.models) === model)); const cached = providers.cachedModels(provider); return !cached || cached.some((m) => m.id === model); };
  levelDeps.levelsOf = (ref: string) => { const { provider, model } = parseRef(ref); return provider === CLAUDE ? catalog.models.find((m) => m.value === model)?.efforts ?? null : providers.cachedModels(provider)?.find((m) => m.id === model)?.efforts ?? null; };
  const levelCatalogs = () => [...catalog.models.map((m) => `claude/${m.value}`), ...providers.views().flatMap((p) => (providers.cachedModels(p.id) ?? []).map((m) => `${p.id}/${m.id}`))];
  levelDeps.catalogs = levelCatalogs;
  const modelQuery = modelQueryFor(providers, () => catalog.models, settings, assistantServes);
  // A file from an earlier version kept the email, the organization or the plan: rewritten without them.
  if (rawCatalog.account && (rawCatalog.account.email !== undefined || rawCatalog.account.organization !== undefined || rawCatalog.account.subscriptionType !== undefined)) {
    void writeJsonAtomic(catalogFile, catalog).catch((e: unknown) => console.error('catalog.json:', e));
  }
  const onCatalog = (c: Catalog) => {
    const next = { models: c.models, account: c.account };
    if (JSON.stringify(next) === JSON.stringify(catalog)) return;
    catalog = next;
    hub.publish('catalog', catalog);
    void writeJsonAtomic(catalogFile, catalog).catch((e: unknown) => console.error('catalog.json:', e));
  };
  /**
   * A model reference this person can launch with: their default; one of Claude's in the
   * catalog the last session reported (any, while none has reported one yet); or one a configured
   * provider lists.
   */
  const modelServed = (ref: string): Promise<boolean> => modelServedBy(ref, {
    // Claude Code's checks: the default counts only when Claude Code serves it, as for its start-up.
    defaultModel: startupDefault(), claudeModels: catalog.models,
    providerModels: async (id) => (providers.has(id) && providers.servesClaude(id) ? (await providers.models(id).catch(() => [])).map((m) => m.id) : null),
  });
  // BATTUTA_FAKE_SCRIPT: scripted turns for demos (scripts/demo.ts); only with the fake engine.
  const demoDisk: FakeDisk = {
    write: (path, bytes) => writeWithFolder(path, bytes),
    readText: (path, max) => readTextCapped(path, max),
    listFolders: (path) => listFolders(path),
  };
  const engine = opts.engine ?? (env.BATTUTA_ENGINE === 'fake'
    ? new FakeEngine(env.BATTUTA_FAKE_SCRIPT ? await readJson(env.BATTUTA_FAKE_SCRIPT, z.object({ turns: z.record(z.string(), z.array(z.any())), folderModels: z.record(z.string(), z.string()).optional() }), () => ({ turns: {} })) as FakeScript : null, demoDisk)
    : new SdkEngine(sdkStore ? async () => (await sdkStore.load()) as Sdk : undefined));
  return {
    opencodeRelease, opencodePlatform, opencodeSupported, isServer, providers, assistantSettings, assistantServes, freeModels,
    usage, drafts, claudeAuth, sdkStore, levels, defaultModelFor, startupFor, readiness, claudeView, answerPrepare,
    refreshStartup, recheckEngine, levelCatalogs, modelQuery, onCatalog, modelServed, engine,
    /** A model reference as the one that answers (an alias as its model), to compare it with a project's limits. */
    canonModel: (ref: string): string => canonicalRef(ref, catalog.models),
    /** Each assistant's switch as this person has it: they go together, as the assistants take them. */
    switches: { opencodeNow, opencodeAvailable, opencodeOn, claudeOn },
    // Written here and by later phases: the plan limits, a route, the assistants and the app's state.
    get startup() { return startup; }, set startup(next) { startup = next; },
    get limitWas() { return limitWas; }, set limitWas(next) { limitWas = next; },
    /** The Anthropic key is in the secret store (`claudeKey` in the start-up and in the route's answer). */
    get claudeKey() { return claudeKeyPresent; }, set claudeKey(next) { claudeKeyPresent = next; },
    set readyBinary(next: { status: () => { state: string } } | null) { readyBinary = next; },
    set cloudRoutinesRef(next: CloudRoutines | null) { cloudRoutinesRef = next; },
    get onBinaryChange() { return onBinaryChange; }, set onBinaryChange(next) { onBinaryChange = next; },
    set opencodeForPage(next: (() => object) | null) { opencodeForPage = next; },
    // Written only here, read later.
    get authInfo() { return authInfo; }, get resolvedClaude() { return resolvedClaude; }, get otherEngines() { return otherEngines; },
    get catalog() { return catalog; }, get engineChecks() { return engineChecks; },
  };
}
