import type { SessionLimits } from '../engine/engine.ts';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { makeT, type Lang } from '../shared/i18n/t.ts';
import { AssistantBinary, type BinaryState } from '../system/assistant-binary.ts';
import { AssistantSlots } from '../core/assistant-slots.ts';
import { SlotRegistry } from '../system/slot-registry.ts';
import { ProcessIdentity } from '../system/process-identity.ts';
import { AcpEngine, pipesLink } from '../engine/acp/acp-engine.ts';
import { OPENCODE_DESCRIPTOR } from '../engine/acp/opencode.ts';
import { allowThrough, closedAround, openChain, removeTree, sameGroup, shareOne, shareRead } from '../system/agent-folders.ts';
import { canExecuteIn } from '../system/agent-folders.ts';
import { wrapLaunched } from '../system/launched-agent.ts';
import { redactSecrets, secretsOf } from '../shared/agent-secrets.ts';
import { redactDetail } from '../shared/startup.ts';
import { OPENCODE_RELEASE } from '../system/opencode-release.ts';
import { copyRecipeFiles, RECIPE_FILES_DIR, type CopiedRecipeFiles } from '../system/recipe-files.ts';
import { assistantErasers } from './assistant-erasers.ts';
import { checkOpencodeFolders, OPENCODE_CAPS, opencodeCaps, opencodeFolderText, opencodeLaunch, opencodeProcess, ownerKey, opencodeListEnv, contextForOpencode } from '../core/opencode-launch.ts';
import type { AgentHome } from '../core/tenancy.ts';
import type { AppOptions } from '../wiring.ts';
import type { Paths } from '../system/paths.ts';
import type { Settings } from '../core/prefs.ts';
import type { Extension } from '../core/extension.ts';
import type { Principal, Tenancy } from '../core/tenancy.ts';
import type { Modules } from '../core/modules.ts';
import type { Library } from '../core/library.ts';
import type { Providers } from '../core/providers/index.ts';
import type { Usage } from '../core/usage.ts';
import type { TrialPieces } from '../core/trial-pieces.ts';
import type { FileHistory } from '../core/history.ts';
import type { ClaudeLibraryBridge } from '../core/library-bridge.ts';
import type { EventHub } from '../server/events.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { ShortRoute } from '../core/short-question.ts';
import { ShortQuestions, ShortQuestionError, runSealed } from '../core/short-question.ts';
import { attachedFile } from '../core/read-document.ts';
import { Exporter } from '../system/export/exporter.ts';
import { ExportedFiles } from '../core/exported-files.ts';
import { ensureDir, readJson, writeJsonAtomic, writeTextAtomic } from '../system/store.ts';
import { childEnv } from '../system/claude-cli.ts';
import { sessionClaudePath } from '../system/claude-cli.ts';
import { authorFromConfigOnly, globalConfigKept } from '../system/git-author.ts';
import { agentEnv, spawnAgent } from '../system/agent-process.ts';
import { writePackage, forOpencode } from '../core/library-bridge.ts';
import { parseRef, CLAUDE } from '../shared/models.ts';
import { OpencodeLevels, OpencodeModels } from '../system/opencode-models.ts';
import { appAssistants, assistantDoors } from './assistant-registry.ts';
import pkg from '../../package.json' with { type: 'json' };

export interface AssistantsDeps {
  opts: AppOptions;
  env: Record<string, string | undefined>;
  paths: Paths;
  serverHome: string;
  container: boolean;
  extension: Extension | null;
  tenancy: Tenancy;
  principal: Principal;
  listen: ReturnType<typeof import('../server/listen.ts').resolveListen>;
  settings: Settings;
  library: Library;
  modules: Modules;
  forbidden: string[];
  hub: EventHub;
  providers: Providers;
  usage: Usage;
  trialPieces: TrialPieces;
  fileHistory: FileHistory;
  libraryBridge: ClaudeLibraryBridge;
  sessionContext: (sessionId?: string) => string;
  opencodeAvailable: () => boolean;
  opencodeRelease: typeof OPENCODE_RELEASE;
  opencodePlatform: string | null;
  opencodeNow: () => ReturnType<typeof import('../core/assistant-settings.ts').opencodeView>;
  opencodeOn: () => boolean;
  freeModels: () => ReturnType<typeof import('../core/assistant-settings.ts').freeModelsView>;
  readiness: () => ReturnType<typeof import('../core/startup.ts').assistantsReady>;
  claudeOn: () => boolean;
  getLang: () => Lang;
  getSessions: () => SessionManager | null;
  onBinaryChange: () => void;
  setReadyBinary: (binary: { status: () => { state: string } } | null) => void;
  limitsChanged: () => void;
  engine: import('../engine/engine.ts').Engine;
  /** Claude Code's engine as sessions use it (the Library's bridge, Historial's hook). */
  claudeEngine: import('../engine/engine.ts').Engine;
  claude: import('../system/claude-cli.ts').ResolvedClaude;
  agentRegistry: string;
  /** Several people: the person's git variables for the session; absent for one person. */
  gitEnv?: () => Record<string, string>;
  /** Trazas (spec 5): made after these; read when a short question asks. */
  getTracing?: () => Pick<import('../core/tracing/index.ts').Tracing, 'question'> | null;
}

export async function createAssistants(d: AssistantsDeps) {
  const { opts, env, paths, serverHome, container, extension, tenancy, principal, listen, settings, library, modules, forbidden, providers, usage, trialPieces, fileHistory, libraryBridge, sessionContext } = d;
  /** The person's git variables, when several people share the server; one person keeps the global config. */
  const gitEnv = (): Record<string, string> => d.gitEnv?.() ?? {};
  // OpenCode, where it may be turned on (stage 5: whoever turns it on, the person; on a server,
  // where allowed): its program downloaded when turned on or first used, into the server's folder,
  // checked, one download for the whole server; a cap on its processes (three per person, six in all);
  // each session in its own folders, with Battuta's configuration. Set up at start where it may be, so
  // turning it on never needs a restart.
  // An extension's launcher (contract 2): when it starts assistants, OpenCode runs as
  // each person's own user. The core keeps its configuration, keys, folders and cap; the way to the
  // program and to the person's folders opens for that user (0711), everything else beside it stays
  // closed. Battuta's own data files are written owner-only (store.ts), with or without a launcher.
  const launcher = tenancy.launcher;
  const viaLauncher = d.opencodeAvailable() && typeof launcher.spawnAgent === 'function';
  // And everything else it makes from now on (folders too): the ways are the only thing others reach.
  if (viaLauncher && process.platform !== 'win32') process.umask(0o077);
  const opencodeBinary = d.opencodeAvailable() ? new AssistantBinary({
    shared: viaLauncher,
    home: serverHome, release: d.opencodeRelease, platform: d.opencodePlatform,
    fetch: opts.opencodeDownload?.fetch ?? ((u, i) => fetch(u, i)),
    // One download for the whole server: each person's process waits for the one that downloads.
    identity: new ProcessIdentity(),
    // Downloaded, failed or gone (Estado's «Descargar ahora», a session's first start): every tab hears
    // whether OpenCode is ready now.
    onChange: () => d.onBinaryChange(),
  }) : null;
  d.setReadyBinary(opencodeBinary);
  await opencodeBinary?.sweep().catch((e: unknown) => console.error('opencode sweep:', e));
  // Estado says «downloaded» after a restart without downloading anything.
  void opencodeBinary?.peek().catch(() => {});
  // The Library's copies OpenCode sessions had: each start writes its own again.
  if (opencodeBinary) await removeTree(join(paths.battutaHome, 'run', 'opencode-library')).catch(() => {});
  if (opencodeBinary) await removeTree(join(paths.battutaHome, 'assistants', 'opencode', 'config', 'battuta-skills')).catch(() => {});
  // And the context written for each: each start writes its own again.
  if (opencodeBinary) await removeTree(join(paths.battutaHome, 'run', 'opencode-context')).catch(() => {});
  if (opencodeBinary) await removeTree(join(paths.battutaHome, 'assistants', 'opencode', 'config', 'battuta-context')).catch(() => {});
  // A short question cut by a restart leaves no outside text on disk.
  await removeTree(join(paths.battutaHome, 'run', 'short')).catch(() => {});
  // The cap on OpenCode's processes, over a register every Battuta process on this server shares (one
  // per person on a server): BATTUTA_OPENCODE_MAX_PER_PERSON and _MAX_TOTAL, 10 and 12 by default; a
  // value that is not a whole number from 1 to 50, or a total under a person's cap, stops the start, as
  // a bad BATTUTA_PORT does.
  const caps = d.opencodeAvailable() ? opencodeCaps(env) : { ...OPENCODE_CAPS };
  const opencodeSlots = new AssistantSlots({ ...caps, store: new SlotRegistry({
    dir: join(serverHome, 'run', 'opencode-slots'), identity: new ProcessIdentity(),
    ...(launcher.agentAlive ? { launcherAlive: (ref: string) => launcher.agentAlive!(ref) } : {}),
    onDoubtDropped: (e) => console.error(`opencode place ${e.id}: the launcher could not say for 24 h whether its assistant lives; it no longer counts`),
  }) });
  const audit = (action: string, detail: string) => { void Promise.resolve(tenancy.audit.record({ at: Date.now(), principal: principal.id, action, detail })).catch(() => {}); };
  /** The way to the program (the server's folder down to its version) and to the person's OpenCode folders. */
  const programChain = [serverHome, join(serverHome, 'assistants'), join(serverHome, 'assistants', 'opencode')];
  const programEnd = join(serverHome, 'assistants', 'opencode', OPENCODE_RELEASE.version);
  const personBase = join(paths.battutaHome, 'assistants', 'opencode');
  const personChain = [paths.battutaHome, join(paths.battutaHome, 'assistants')];
  /**
   * Opened once, at start: what Battuta owns beside the ways is closed then. Before every start with
   * the launcher, only checked: anything beside them that opened since stops OpenCode, said in the chat
   * and in Estado (never closed again silently).
   */
  let opencodeOpen: string | null = null;
  const closedWays = async () => {
    try {
      await closedAround(programChain, new Set([...programChain.slice(1), programEnd]));
      if (typeof launcher.prepareAgentHome === 'function') await closedAround(personChain, new Set([...personChain.slice(1), personBase]));
      opencodeOpen = null;
    } catch (e) {
      opencodeOpen = /^agent-folder: (\S+)/.exec(e instanceof Error ? e.message : '')?.[1] ?? '?';
      throw e;
    }
  };
  if (viaLauncher) {
    const otherUser = typeof launcher.prepareAgentHome === 'function';
    await openChain(programChain, programEnd).then(() => (otherUser ? openChain(personChain, personBase, undefined, 0o711) : undefined)).catch((e: unknown) => {
      opencodeOpen = /^agent-folder: (\S+)/.exec(e instanceof Error ? e.message : '')?.[1] ?? '?';
      console.error('opencode ways:', e instanceof Error ? e.message : e);
    });
  }
  /** The person's user may pass through the ways (an ACL, where the system has them). */
  const allowWays = (uid?: number) => (uid === undefined ? Promise.resolve() : allowThrough([...programChain, programEnd, ...personChain, personBase], uid));
  /**
   * The person's folders prepared by the launcher (idempotent), when it runs OpenCode as their own user:
   * their group must be theirs alone (another person's group could read their `config`).
   */
  const groupsFile = join(serverHome, 'run', 'agent-groups.json');
  /** How long an extension's launcher may take to prepare or start an assistant. */
  const launcherLimitMs = opts.launcherLimitMs ?? 120_000;
  const launcherSilent = () => makeT(d.getLang())('engine.opencodeLauncherFailed', { detail: makeT(d.getLang())('engine.opencodeLauncherSilent', { minutes: String(Math.max(1, Math.round(launcherLimitMs / 60_000))) }) });
  const agentHomeNow = async (): Promise<AgentHome | null> => {
    if (!viaLauncher || typeof launcher.prepareAgentHome !== 'function') return null;
    // A launcher that never answers: given up after its limit (the session's start waits on it).
    const asked = Promise.resolve().then(() => launcher.prepareAgentHome!(principal, personBase));
    const home = await Promise.race([asked, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('launcher-silent')), launcherLimitMs).unref?.())]).catch((e: unknown) => {
      if (e instanceof Error && e.message === 'launcher-silent') throw e;
      throw Object.assign(new Error(makeT(d.getLang())('engine.opencodeLauncherFailed', { detail: (e instanceof Error ? e.message : String(e)).slice(0, 300) })), { localized: true });
    });
    if (!Number.isInteger(home?.uid) || !Number.isInteger(home?.gid)) throw new Error('agent-folder: assistants/opencode not-own');
    // Never root's: the person's assistant would run as root.
    if (home.uid === 0 || home.gid === 0) throw new Error('agent-folder: config root');
    const known: Record<string, number> = await readJson(groupsFile, z.record(z.string(), z.number()), () => ({} as Record<string, number>));
    const mine = ownerKey(paths.battutaHome);
    if (Object.entries(known).some(([k, g]) => k !== mine && g === home.gid)) throw new Error('agent-folder: config shared-group');
    if (known[mine] !== home.gid) await writeJsonAtomic(groupsFile, { ...known, [mine]: home.gid }, { mode: 0o600 });
    return home;
  };
  const myKey = ownerKey(paths.battutaHome);
  // OpenCode's own temporary folder must let programs run (it loads a library from there): a volume
  // mounted «noexec» is said in Estado, at start.
  let opencodeNoexec = false;
  if (d.opencodeAvailable()) void canExecuteIn(join(paths.battutaHome, 'assistants', 'opencode', 'tmp')).then((ok) => { opencodeNoexec = !ok; }, () => {});
  const DOWNLOAD_REASON = {
    network: 'engine.opencodeDownload.network', damaged: 'engine.opencodeDownload.damaged', disk: 'engine.opencodeDownload.disk', folder: 'engine.opencodeDownload.folder', other: 'engine.opencodeDownload.other',
  } as const;
  const opencodeEngine = opencodeBinary && opts.opencodeEngine ? opts.opencodeEngine : opencodeBinary ? fileHistory.engine(new AcpEngine({
    descriptor: OPENCODE_DESCRIPTOR, version: pkg.version,
    connect: async (o) => {
      const tr = makeT(d.getLang());
      // A start given up (the session closed, Battuta stopping) stops waiting: for the download, for a place.
      const given = new Error('cancelled');
      const abortable = <T>(p: Promise<T>): Promise<T> => (o.signal ? Promise.race([p, new Promise<never>((_, reject) => {
        if (o.signal!.aborted) reject(given);
        o.signal!.addEventListener('abort', () => reject(given), { once: true });
      })]) : p);
      // An extension's launcher that never answers: given up with the session, or after its limit.
      const silent = new Error('launcher-silent');
      const limited = <T>(p: Promise<T>): Promise<T> => abortable(Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(silent), launcherLimitMs).unref?.())]));
      // Its message is the extension's own: the keys Battuta gave it, and any mail or key it read elsewhere, never shown.
      const launcherError = (e: unknown, secrets: readonly string[]) => Object.assign(new Error(e === silent ? launcherSilent() : tr('engine.opencodeLauncherFailed', { detail: redactDetail(redactSecrets(e instanceof Error ? e.message : String(e), secrets)).slice(0, 300) })), { localized: true });
      if (opencodeBinary.status().state !== 'ready') o.notice?.(tr('engine.opencodeDownloading'));
      const command = await abortable(opts.opencodeProgram ? opts.opencodeProgram() : opencodeBinary.ensure()).catch((e: unknown) => {
        if (e === given) throw e;
        const s = opencodeBinary.status();
        const reason = s.state === 'failed' ? DOWNLOAD_REASON[s.reason] : s.state === 'unsupported' ? 'engine.opencodeDownload.unsupported' as const : 'engine.opencodeDownload.other' as const;
        throw Object.assign(new Error(tr('engine.opencodeDownloadFailed', { reason: tr(reason) })), { localized: true, cause: e });
      });
      // The server's clock is not the person's: on a server the time says it is UTC.
      const onServer = !!listen.publicOrigin || container || !!extension || !!opts.tenancy;
      const since = (ms: number) => `${new Date(ms).toLocaleTimeString(d.getLang(), { hour: '2-digit', minute: '2-digit', ...(onServer ? { timeZone: 'UTC' } : {}) })}${onServer ? ' UTC' : ''}`;
      // At the person's cap, one of their idle sessions sleeps to make room first; still capped,
      // the chat says why and the session shows which ones hold a place while it waits. A service
      // session (a short question) takes a free place or fails busy: no wait and no room made.
      const slot = o.service
        ? await opencodeSlots.tryAcquire(ownerKey(o.owner ?? paths.battutaHome))
        : await opencodeSlots.acquire(ownerKey(o.owner ?? paths.battutaHome), (w) => {
          o.placeWait?.(w);
          o.notice?.(tr(w.cap === 'person' ? 'engine.opencodeCapPerson' : 'engine.opencodeCapTotal', { running: String(w.running), limit: String(w.limit), since: since(w.since) }));
        }, o.signal, o.makeRoom ? () => o.makeRoom!() !== null : undefined);
      if (!slot) throw Object.assign(new Error('opencode-busy'), { code: 'busy' });
      // It has its place: no longer waiting, while its folders are checked and its process starts.
      o.placeWait?.(null);
      const release = () => slot.release();
      try {
        if (o.signal?.aborted) throw given;
        // Its folders again, right before its process starts: the wait may have been long. A service
        // session (a short question) has only its own temporary folders: nothing of the person's is
        // looked at, created or given to it.
        const home = o.service ? null : await abortable(agentHomeNow()).catch((e: unknown) => { throw e === given ? e : opencodeError(e); });
        if (!o.service && viaLauncher) await allowWays(home?.uid).then(closedWays).catch((e: unknown) => { throw opencodeError(e); });
        if (!o.service) await checkOpencodeFolders(o.owner ?? paths.battutaHome, home, viaLauncher).catch((e: unknown) => { throw opencodeError(e); });
        // The session's environment (its PATH, with the command line tools' fix on macOS) cut to what
        // an agent may see, plus OpenCode's own variables. Its git commits take the author only from
        // git's config, as Claude Code's do (git-author.ts): added after the cut, which drops the GIT_*.
        // Its own XDG_CONFIG_HOME would hide a ~/.config/git/config author: that file is named instead.
        const env2 = authorFromConfigOnly({ ...agentEnv(o.env, o.agentEnv), ...gitEnv(), ...(await globalConfigKept(o.env)) });
        // The keys only in the environment, with a launcher or without: a start with one anywhere
        // else (its arguments are readable by every user of the machine) is refused before it runs.
        const start = (() => {
          try { return opencodeProcess(command, { id: o.sessionId, cwd: o.cwd }, env2); }
          catch (e) {
            // Where, one of four words; never the key.
            console.error(`opencode ${o.sessionId}: not started, a key outside its environment (${String((e as { where?: unknown }).where ?? '?')})`);
            throw Object.assign(new Error(tr('engine.opencodeKeyOutside')), { localized: true });
          }
        })();
        if (viaLauncher) {
          // Started by an extension's launcher, as the person; nothing of the start ever shown or logged.
          const secrets = secretsOf(env2);
          const spec = { ...start, purpose: 'opencode' as const, ...(o.signal ? { signal: o.signal } : {}) };
          // Given up while its folders were checked: nothing starts.
          if (o.signal?.aborted) throw given;
          audit('agent.start', `opencode ${o.sessionId}`);
          const started = Promise.resolve().then(() => launcher.spawnAgent!(principal, spec));
          const h = await limited(started).catch((e: unknown) => {
            // An assistant that starts after it was given up is stopped: never left running without a place.
            void started.then((late) => { try { late.kill('SIGKILL'); } catch { /* the launcher's */ } }, () => {});
            if (e === given) throw e;
            audit('agent.end', `opencode ${o.sessionId} not started`);
            throw launcherError(e, secrets);
          });
          let a;
          try {
            a = wrapLaunched(h, { secrets, onLost: (ref) => { console.error(`opencode ${o.sessionId}: the launcher never said ${ref} ended; taken for dead`); audit('agent.lost', `opencode ${o.sessionId}`); } });
          } catch (e) { try { h.kill('SIGKILL'); } catch { /* the launcher's */ } audit('agent.end', `opencode ${o.sessionId} refused`); throw opencodeError(e); }
          await slot.attach(a.pid, a.ref);
          void a.exited.then((x) => { release(); audit('agent.end', `opencode ${o.sessionId} ${x.signal ?? `code ${x.code}`}`); }, release);
          return await pipesLink(a);
        }
        const p = await spawnAgent({ command: start.program, args: start.args, cwd: start.cwd, env: start.env, registry: d.agentRegistry, label: start.label });
        // The place lives while its OpenCode does, even if this Battuta dies before it.
        await slot.attach(p.pid);
        void p.exited.then(release, release);
        return await pipesLink(p);
      } catch (e) { release(); throw e; }
    },
  })) : null;
  /** This session's Library skills, written for it (the Library on), for OpenCode: its own copy, as Claude Code's package. */
  /** Where an OpenCode session's copy of the Library goes (one folder per session). */
  const opencodeSkillsDir = (sessionId: string): string => (viaLauncher && typeof launcher.prepareAgentHome === 'function'
    ? join(personBase, 'config', 'battuta-skills', sessionId.replace(/[^A-Za-z0-9-]/g, ''))
    : join(paths.battutaHome, 'run', 'opencode-library', sessionId.replace(/[^A-Za-z0-9-]/g, '')));
  const opencodeSkills = async (sessionId: string): Promise<string | null> => {
    if (!modules.on('library')) return null;
    // Its recipes are not skills for it: their body goes in the message that launches one.
    // A trial's session sees its draft's piece, as Claude Code's package does.
    const pieces = forOpencode(trialPieces.overlay(sessionId, await library.packageSource().catch(() => [])));
    if (!pieces.length) return null;
    // As the person's own user, OpenCode reads the copy from its `config` (the core's, of the person's
    // group): never from Battuta's own folders.
    const dir = opencodeSkillsDir(sessionId);
    await removeTree(dir);
    await writePackage(dir, '1.0.0', pieces, { forbidden, allowed: [join(paths.claudeHome, 'skills')] });
    if (viaLauncher && typeof launcher.prepareAgentHome === 'function') await shareRead(join(personBase, 'config', 'battuta-skills'));
    return join(dir, 'skills');
  };
  /**
   * Where one session's other recipe files go: its own folder, apart from the Library's copy (which is
   * written again at each start) and kept across a restart, so a recipe launched before one still finds
   * them. It goes when its session does.
   */
  const opencodeRecipeFilesDir = (sessionId: string): string => (viaLauncher && typeof launcher.prepareAgentHome === 'function'
    ? join(personBase, 'config', 'battuta-recipe-files', sessionId.replace(/[^A-Za-z0-9-]/g, ''))
    : join(paths.battutaHome, 'run', RECIPE_FILES_DIR, sessionId.replace(/[^A-Za-z0-9-]/g, '')));
  /**
   * The other files of a recipe a session launches, copied into that session's folder and, with a
   * launcher, given to the person's own user to read. What cannot be copied is said, not skipped.
   */
  const opencodeRecipeFiles = async (sessionId: string, r: { name: string; folder?: string }): Promise<CopiedRecipeFiles> => {
    if (!r.folder) return { files: [], left: [] };
    const dir = join(opencodeRecipeFilesDir(sessionId), r.name.replace(/[^A-Za-z0-9._-]/g, '-'));
    await removeTree(dir);
    const copied = await copyRecipeFiles(r.folder, dir).catch(() => ({ files: [], left: [{ name: r.name, why: 'copy' as const }] }));
    if (copied.files.length && viaLauncher && typeof launcher.prepareAgentHome === 'function') await shareRead(join(personBase, 'config', 'battuta-recipe-files'));
    return copied;
  };
  /**
   * What every Battuta session is told at start, written for an OpenCode session as a file it
   * reads as instructions; next to its Library skills (the person's own group's folder with a launcher).
   */
  const opencodeContext = async (sessionId: string): Promise<string | null> => {
    const own = viaLauncher && typeof launcher.prepareAgentHome === 'function';
    const dir = own ? join(personBase, 'config', 'battuta-context') : join(paths.battutaHome, 'run', 'opencode-context');
    try {
      await ensureDir(dir);
      const file = join(dir, `${sessionId.replace(/[^A-Za-z0-9-]/g, '')}.md`);
      await writeTextAtomic(file, `${contextForOpencode(sessionContext(sessionId))}\n`);
      // As the person's own user it reads it through its group: that folder and this file, given it.
      if (own) {
        const config = join(personBase, 'config');
        await shareOne(dir, config);
        await shareOne(file, config);
        // Not given the person's group (the core is not in it): OpenCode could not read it. Said, and the
        // session starts without it rather than with a file it cannot open.
        if (!(await sameGroup(file, config))) { console.error('opencode context: not given the person\'s group'); return null; }
      }
      return file;
    } catch (e) {
      // A disk that is full or a folder that cannot be written: the session starts, without it.
      console.error('opencode context:', e instanceof Error ? e.message : e);
      return null;
    }
  };
  /** OpenCode's program as Estado shows it: its state, the version pinned, why it failed. */
  const programView = async (st: BinaryState) => ({
    state: st.state, version: d.opencodeRelease.version, ...(st.state === 'failed' ? { reason: st.reason, at: st.at } : {}),
    ...(st.state === 'downloading' && st.total ? { received: st.received ?? 0, total: st.total } : {}),
    // The caps this process applies, and how many run on the server and of this person's.
    caps: { perPerson: opencodeSlots.perPerson, total: opencodeSlots.total },
    ...(await opencodeSlots.counts(myKey).catch(() => ({ running: 0, mine: 0 }))),
    ...(opencodeNoexec ? { noexec: true } : {}),
    // Something beside OpenCode's ways in Battuta's folders that others can read: it does not start.
    ...(opencodeOpen ? { openToOthers: opencodeOpen } : {}),
  });
  /** An OpenCode start's failure, said in the person's language. */
  const opencodeError = (e: unknown, model?: string): Error => {
    const tr = makeT(d.getLang());
    const m = e instanceof Error ? e.message : String(e);
    const code = (e as { code?: unknown }).code;
    const folder = opencodeFolderText(m, tr);
    if (m === 'launcher-silent') return Object.assign(new Error(launcherSilent()), { localized: true, cause: e });
    // Refused to keep keys safe: trying again gives the same reference, so the sentence does not offer it.
    if (m.startsWith('launcher-ref:')) return Object.assign(new Error(tr('engine.opencodeLauncherRef')), { localized: true, cause: e });
    const text = m === 'opencode-busy' ? tr('engine.opencodeBusy')
      : m.startsWith('opencode-no-model') ? tr('engine.opencodeNoModel')
      : folder ? folder
      : typeof code === 'string' ? tr(`providers.error.${code}` as never, { name: model?.split('/')[0] ?? '' })
      : m;
    // The reason stays a code for whoever calls the core (a short question tells `busy` from `no-model`).
    const reason = m === 'opencode-busy' ? 'opencode-busy' : m.startsWith('opencode-no-model') ? 'opencode-no-model' : undefined;
    const finalCode = reason ?? (typeof code === 'string' ? code : undefined);
    return Object.assign(new Error(text), { localized: true, cause: e, ...(finalCode ? { code: finalCode } : {}) });
  };
  // What Battuta attached to a session (its attachments folder, its list) is read with no card, with
  // any assistant: read_document's same exact exception and checks.
  const attachedCheck = attachedFile({ forbidden, attachmentsBase: join(paths.battutaHome, 'attachments') });
  const attachedRead = (id: string, cwd: string, path: string) => attachedCheck({ cwd, attachments: join(paths.battutaHome, 'attachments', id), readable: d.getSessions()?.readableOf(id) ?? [] }, path);
  /** What an OpenCode session starts with, its errors said in the person's language. */
  const opencodeStart = async (session: { id: string; cwd: string; model?: string | undefined; limits?: SessionLimits | undefined }, serviceRoot?: string) => {
    try {
      // A short question: its own temporary folders alone, never the person's, and no launcher
      // preparation of them (that is what a normal session needs and this one must not touch).
      if (serviceRoot) {
        await ensureDir(serviceRoot);
        return await opencodeLaunch({ personHome: paths.battutaHome, providerConfig: (id, model) => providers.opencodeLaunch(id, model), freeModels: d.freeModels, librarySkills: opencodeSkills, battutaContext: opencodeContext, agentHome: null, passableParents: false, forbidden, serviceRoot }, { ...session, service: true });
      }
      const agentHome = await agentHomeNow();
      if (viaLauncher) { await allowWays(agentHome?.uid); await closedWays(); }
      // Started by a launcher that does not say it sees Battuta's files at the same paths: no read is
      // answered without a card.
      return await opencodeLaunch({ personHome: paths.battutaHome, providerConfig: (id, model) => providers.opencodeLaunch(id, model), freeModels: d.freeModels, librarySkills: opencodeSkills, recipeFiles: opencodeRecipeFilesDir, battutaContext: opencodeContext, agentHome, passableParents: viaLauncher, forbidden, pathsUnchecked: viaLauncher && launcher.sameFileTree !== true, attachedFile: attachedRead }, session);
    } catch (e) {
      throw opencodeError(e, session.model);
    }
  };
  // A short question (spec 6): direct to a provider with a key or to a local model; otherwise a
  // sealed service session of Claude Code or OpenCode. No tools, no memory, no connectors.
  const shortRoute = async (model: string | undefined, explicit: boolean): Promise<ShortRoute> => {
    const ref = model || settings.defaults.model || null;
    if (!ref) {
      if (d.claudeOn() && d.readiness().ready.includes('claude-code')) return { assistant: 'claude-code', provider: CLAUDE, model: '' };
      // A free OpenCode model is never picked by itself: it sends the text outside.
      throw new ShortQuestionError('no-model', 'no default model');
    }
    const { provider, model: name } = parseRef(ref);
    if (provider === CLAUDE) {
      if (!d.claudeOn() || !d.readiness().ready.includes('claude-code')) throw new ShortQuestionError('no-engine', 'claude-code');
      return { assistant: 'claude-code', provider: CLAUDE, model: name };
    }
    if (provider === 'opencode') {
      // A free model is only used when the caller names it: a default one is not a choice to send
      // the text outside.
      if (!explicit) throw new ShortQuestionError('no-model', 'a free OpenCode model is never the default');
      // A sealed session of OpenCode is a process of the person's user: its temporary folder would
      // have to be theirs too, and Battuta cannot prepare one (the launcher only prepares the usual
      // folders). It fails clear instead of leaving the text half-sent.
      if (viaLauncher && typeof launcher.prepareAgentHome === 'function') throw new ShortQuestionError('no-engine', 'opencode as the person');
      if (!d.opencodeNow().on || !d.freeModels().on || !d.readiness().ready.includes('opencode')) throw new ShortQuestionError('no-engine', 'opencode');
      return { assistant: 'opencode', provider: 'opencode', model: ref };
    }
    if (!providers.has(provider)) throw new ShortQuestionError('no-model', provider);
    // A provider with no direct shape (Google) goes through OpenCode, which does speak it, when it
    // is on and ready; otherwise it fails clear instead of `unsupported`.
    if (!providers.apiOf(provider)) {
      if (!providers.serves(provider, 'opencode') || !d.opencodeNow().on || !d.readiness().ready.includes('opencode')) {
        throw new ShortQuestionError('no-engine', provider);
      }
      if (viaLauncher && typeof launcher.prepareAgentHome === 'function') throw new ShortQuestionError('no-engine', 'opencode as the person');
      return { assistant: 'opencode', provider, model: ref };
    }
    return { assistant: 'direct', provider, model: name };
  };
  const shortCwd = (id: string) => join(paths.battutaHome, 'run', 'short', id);
  const shortSealed = async (route: ShortRoute, request: { system: string; user: string; maxTokens: number; timeoutMs: number; signal?: AbortSignal }) => {
    const id = `short-${randomUUID()}`;
    const root = shortCwd(id);
    try {
      if (route.assistant === 'claude-code') {
        await ensureDir(join(root, 'work'));
        return await runSealed({
          engine: d.engine, sessionId: id, cwd: join(root, 'work'), ...(route.model ? { model: route.model } : {}),
          env: { ...childEnv(env, pkg.version, { noAgent: !!d.gitEnv }), ...gitEnv() }, claudePath: sessionClaudePath(d.claude),
          systemPrompt: request.system, prompt: request.user, assistant: 'claude-code',
          timeoutMs: request.timeoutMs, ...(request.signal ? { signal: request.signal } : {}),
          onLimit: (e) => { void usage.limit(e).then((v) => { if (v) d.limitsChanged(); }, (err: unknown) => console.error('limits:', err)); },
        });
      }
      if (!opencodeEngine) throw new ShortQuestionError('no-engine', 'opencode');
      await Promise.all(['work', 'config', 'data', 'state', 'cache', 'tmp', 'home'].map((x) => ensureDir(join(root, x))));
      let start: { env: Record<string, string>; model?: string };
      try {
        start = await opencodeStart({ id, cwd: join(root, 'work'), ...(route.model ? { model: route.model } : {}) }, root);
      } catch (e) {
        const code = (e as { code?: unknown } | null)?.code;
        if (code === 'opencode-busy' || code === 'busy') throw new ShortQuestionError('busy');
        if (code === 'opencode-no-model') throw new ShortQuestionError('no-model');
        if (code === 'no-key' || code === 'unsupported') throw new ShortQuestionError(code);
        const m = e instanceof Error ? e.message : String(e);
        throw new ShortQuestionError('provider', m.slice(0, 200));
      }
      return await runSealed({
        engine: opencodeEngine, sessionId: id, cwd: join(root, 'work'), ...(start.model ? { model: start.model } : {}),
        env: { ...childEnv(env, pkg.version, { noAgent: !!d.gitEnv }), ...gitEnv() }, agentEnv: start.env, systemPrompt: request.system,
        prompt: `${request.system}\n\n${request.user}`, assistant: 'opencode',
        timeoutMs: request.timeoutMs, ...(request.signal ? { signal: request.signal } : {}),
        onLimit: (e) => { void usage.limit(e).then((v) => { if (v) d.limitsChanged(); }, (err: unknown) => console.error('limits:', err)); },
      });
    } finally {
      await removeTree(root).catch(() => {});
    }
  };
  const shortQuestions = new ShortQuestions({
    resolve: shortRoute,
    direct: (route, request) => providers.complete(route.provider, route.model, { system: request.system, user: request.user, maxTokens: request.maxTokens, timeoutMs: request.timeoutMs, ...(request.signal ? { signal: request.signal } : {}) }),
    sealed: shortSealed,
    usage,
    flatRate: (provider) => providers.flatRate(provider),
    localProvider: (provider) => providers.local(provider),
    // Trazas (spec 5): a `chat` span per call; the tracer is made with the sessions, after this.
    trace: (o) => d.getTracing?.()?.question(o) ?? null,
    defaultModel: () => settings.defaults.model ?? null,
    limitedUntil: () => settings.claudeAuth === 'key' ? null : usage.limitedUntil(),
  });
  // «Descargar como Word / Excel» (spec 6): conversions in a worker of their own, started on the first one.
  const exporter = new Exporter(opts.exporter);
  // What export_file wrote, per person (Paths): only those may be written over with `replace` (spec 6).
  const exportedFiles = new ExportedFiles({ file: join(paths.battutaHome, 'exported-files.json') });
  await exportedFiles.load();
  // The names of OpenCode's free models as OpenCode gave them last, in the person's folder.
  const opencodeModels = new OpencodeModels(join(paths.battutaHome, 'assistants', 'opencode', 'models.json'));
  // The effort levels OpenCode gave for each model a session chose, for the page's menus.
  const opencodeLevels = new OpencodeLevels(join(paths.battutaHome, 'assistants', 'opencode', 'levels.json'));
  // The register of the assistants (spec 5): each one's switch, engine and launch, asked by its id.
  const erasers = assistantErasers({ claudeHome: paths.claudeHome, env, battutaHome: paths.battutaHome, opencodeProgram: opencodeBinary ? async () => (opts.opencodeProgram ? opts.opencodeProgram() : (() => { const st = opencodeBinary.status(); return st.state === 'ready' ? st.path : null; })()) : null });
  const assistantRegister = assistantDoors(appAssistants({ ...d, opencodeEngine, opencodeStart, serves: (p, a) => providers.serves(p, a), opencodeModels, opencodeLevels, publish: (type, data) => d.hub.publish(type, data), erasers }));
  return { launcher, viaLauncher, opencodeBinary, opencodeSlots, opencodeEngine, opencodeStart, opencodeError, opencodeSkillsDir, opencodeRecipeFilesDir, opencodeRecipeFiles, opencodeModels, opencodeLevels, assistantRegister, programView, attachedRead, shortQuestions, exporter, exportedFiles };
}
