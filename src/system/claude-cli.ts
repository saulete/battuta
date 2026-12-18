import { createRequire } from 'node:module';
import { access, constants } from 'node:fs/promises';
import { sdkClaudeOf } from './sdk-store.ts';
import { resolvePaths } from './paths.ts';
import { homedir } from 'node:os';
import { delimiter, join, win32 } from 'node:path';
import { isBattutaSecret, isSecretVar, runFull, which, whichAll, withoutSecrets, type RunResult } from './exec.ts';
import { olderThan } from '../shared/version.ts';

/**
 * The oldest Claude Code Battuta runs on its own: the version the pinned SDK (0.3.329) ships. An
 * install at or above it is used as is; below it, the SDK's copy takes its place when there is one.
 * It only rises when a new SDK needs it, after the live tests (`scripts/smoke-live*.ts`).
 *
 * 2.1.329: the session's MCP servers reach Claude Code in its initialize request, never on its
 * command line (sdk-engine.ts), and 2.1.322–2.1.323 cannot read them there: the SDK ends such a
 * session at start, naming the version. A forced or lone older one still gets that error.
 */
export const CLAUDE_MIN = '2.1.329';

/** The result of a probe, exported for the tests' fake IO. */
export type ClaudeRun = RunResult;

const INHERITED = /^(CLAUDE|VSCODE|TMUX|TERM_PROGRAM|MCP_|ANTHROPIC|OTEL|BATTUTA_GIT_TRIED$)/;

/**
 * A copy of the environment without what a parent Claude Code, IDE or tmux leaks into children
 * (spec 2, SDK test 1), for the assistants' sessions. The SDK's env option replaces the environment,
 * so this is the full copy. Battuta's own keys (`BATTUTA_SECRET_*`, `BATTUTA_SECRETS_KEY`, `_OLD`,
 * spec 4) never reach a session; a session of another provider gets only its own key, from
 * Providers.launchEnv. System tools get withoutSecrets, which takes out more; routine scripts and the
 * terminal get personEnv, which takes out less.
 */
export function childEnv(env: Record<string, string | undefined>, appVersion: string, o: { pathPrefix?: string | null; noAgent?: boolean } = {}): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) if (!INHERITED.test(k) && !isBattutaSecret(k) && v !== undefined) out[k] = v;
  // Several people: the administrator's ssh agent, ssh command and askpass are not the person's.
  if (o.noAgent) for (const k of ['SSH_AUTH_SOCK', 'SSH_ASKPASS', 'GIT_SSH_COMMAND', 'GIT_SSH', 'GIT_ASKPASS', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete out[k];
  // macOS without the command line tools: Battuta's own git first (`GitShim`), only then.
  if (o.pathPrefix) out.PATH = out.PATH ? `${o.pathPrefix}:${out.PATH}` : o.pathPrefix;
  // Where Claude Code keeps its files is configuration, not inherited identity: Battuta and its
  // sessions must agree on it (spec 9, criterion 4).
  if (env.CLAUDE_CONFIG_DIR) out.CLAUDE_CONFIG_DIR = env.CLAUDE_CONFIG_DIR;
  out.CLAUDE_AGENT_SDK_CLIENT_APP = `battuta/${appVersion}`;
  return out;
}

/** What the process that started Battuta leaves behind (a Claude Code, an IDE, tmux): not the person's. */
const LAUNCHER_MARKS = /^(CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_SSE_PORT|CLAUDE_PROJECT_DIR|CLAUDE_ENV_FILE|CLAUDE_AGENT_SDK_.*|TMUX|TMUX_PANE|TERM_PROGRAM|TERM_PROGRAM_VERSION|VSCODE_.*|BATTUTA_GIT_TRIED)$/i;

/**
 * The environment of a routine script and the terminal: the person's own code and shell, so
 * the person's environment, their `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` included. Only Battuta's
 * keys go (`BATTUTA_SECRET_*`, `BATTUTA_SECRETS_KEY`, `_OLD`), and the marks the process that started
 * Battuta leaves (`CLAUDECODE`, `TMUX`, `VSCODE_*`…: with `CLAUDECODE`, a `claude` typed in the
 * terminal would take itself for one nested in another).
 *
 * `shared`: several people on one server (an extension). The environment is then the administrator's,
 * not each person's, so the assistants' and providers' keys set there go too, as for a system tool
 * (isSecretVar, CREDENTIAL_VARS), and so does what a session never gets (`ANTHROPIC*`, `CLAUDE*`,
 * `MCP_*`, `OTEL*`…: headers and settings that may carry credentials). With one person, on a desktop
 * or a server, they stay.
 */
export function personEnv(env: Record<string, string | undefined>, o: { pathPrefix?: string | null; shared?: boolean; noAgent?: boolean } = {}): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  const drop = o.shared ? (k: string) => isSecretVar(k) || INHERITED.test(k) : isBattutaSecret;
  for (const [k, v] of Object.entries(env)) if (!drop(k) && !LAUNCHER_MARKS.test(k) && v !== undefined) out[k] = v;
  // Several people: the administrator's ssh agent, ssh command and askpass are not the person's.
  if (o.noAgent) for (const k of ['SSH_AUTH_SOCK', 'SSH_ASKPASS', 'GIT_SSH_COMMAND', 'GIT_SSH', 'GIT_ASKPASS', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete out[k];
  if (o.pathPrefix) out.PATH = out.PATH ? `${o.pathPrefix}:${out.PATH}` : o.pathPrefix;
  return out;
}

/** Where a real executable was found, and whether it can be spawned without a shell. */
export type ClaudeSource = 'forced' | 'path' | 'bundled' | null;
export type PathFailure = 'missing' | 'broken' | 'old' | 'shim' | null;

export interface ResolvedClaude {
  source: ClaudeSource;
  /** The CLI that sessions, the bridge, routines, auth and checks use; null when there is none. */
  path: string | null;
  version: string | null;
  ok: boolean;
  /** Chosen with BATTUTA_CLAUDE_PATH: respected, never silently replaced. */
  forced: boolean;
  /** A `.cmd`/`.bat` on Windows: it needs a shell, so it is not passed to the SDK. */
  needsShell: boolean;
  /**
   * What is wrong with the PATH candidate (or the forced one): `missing`, `broken` (it did not
   * answer), `old` (it answered, below CLAUDE_MIN; still used when there is nothing better) or
   * `shim` (a Windows `.cmd`).
   */
  pathFailed: PathFailure;
  /** The PATH's own version, even when the bundled copy was chosen: the Library bridge applies its minimum to it. */
  pathVersion: string | null;
  /** The version of the copy the SDK ships; null when it was not needed, so not asked. */
  bundledVersion: string | null;
  /**
   * Every install of Claude Code found on the PATH (and the usual folders), in PATH order, with its
   * version or null when it did not answer; not another program called `claude`, nor a Windows
   * shim. Empty with a forced path: that one is the one, as chosen.
   */
  installs?: { path: string; version: string | null }[];
}

export type ClaudeAuthMethod = 'oauth' | 'key' | 'cloud' | 'none';
export interface ClaudeAuth {
  /** False only when it could not be checked (timeout, unreadable JSON). */
  known: boolean;
  loggedIn: boolean;
  method: ClaudeAuthMethod;
  /** `firstParty`, `bedrock`, `vertex`, `foundry`…; never the email or the organization. */
  provider: string | null;
}

/** The calls the resolver needs: real ones by default, a probe in tests. */
export interface ClaudeIo {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  /** Every copy on the PATH, in PATH order, once per real file. */
  whichAll(name: string, env: Record<string, string | undefined>): Promise<string[]>;
  run(file: string, args: string[], opts: { timeoutMs?: number; env?: Record<string, string | undefined>; shell?: boolean }): Promise<RunResult>;
  /** The CLI the SDK ships, by absolute path, or null on a platform it does not ship for. */
  bundled(): Promise<string | null>;
  /** Where a freshly installed CLI usually lands, so «Ya lo instalé» sees it without a restart. */
  extraDirs?: string[];
}

const VERSION_MS = 3_000;
const AUTH_MS = 3_000;

/** `2.1.316 (Claude Code)` → `2.1.316`; anything else is not a version. */
export function parseVersion(stdout: string | null | undefined): string | null {
  const m = /(\d+\.\d+\.\d+)/.exec(stdout ?? '');
  return m ? m[1]! : null;
}

const isCmd = (file: string, platform: NodeJS.Platform) => platform === 'win32' && /\.(cmd|bat)$/i.test(file);

/** The PATH with the places a fresh install lands, without repeating what is already there. */
function pathEnv(env: Record<string, string | undefined>, platform: NodeJS.Platform, extra: string[]): Record<string, string | undefined> {
  if (platform === 'win32') {
    // The native installer's folder on Windows; npm's own folder is already on the PATH it set up.
    const profile = env.USERPROFILE;
    const dirs = [...(profile ? [win32.join(profile, '.local', 'bin')] : []), ...extra];
    const key = env.Path !== undefined && env.PATH === undefined ? 'Path' : 'PATH';
    const current = (env[key] ?? '').split(';').filter(Boolean);
    const add = dirs.filter((d) => !current.some((c) => c.toLowerCase() === d.toLowerCase()));
    return add.length ? { ...env, [key]: [...current, ...add].join(';') } : env;
  }
  const home = env.HOME ?? homedir();
  const dirs = [
    '/opt/homebrew/bin', '/usr/local/bin',
    join(home, '.local/bin'), join(home, '.bun/bin'), join(home, '.volta/bin'), join(home, '.local/share/pnpm'),
    ...extra,
  ];
  const current = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  const add = dirs.filter((d) => !current.includes(d));
  return add.length ? { ...env, PATH: [...current, ...add].join(delimiter) } : env;
}

/** The platform package the SDK ships its CLI in (the same names as its optional dependencies). */
function platformPackage(platform: NodeJS.Platform, arch: string): string | null {
  if (platform === 'darwin') return `@anthropic-ai/claude-agent-sdk-${arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64'}`;
  if (platform === 'win32') return `@anthropic-ai/claude-agent-sdk-${arch === 'arm64' ? 'win32-arm64' : 'win32-x64'}`;
  if (platform === 'linux') {
    const glibc = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header?.glibcVersionRuntime;
    return `@anthropic-ai/claude-agent-sdk-${arch === 'arm64' ? 'linux-arm64' : 'linux-x64'}${glibc ? '' : '-musl'}`;
  }
  return null;
}

function defaultIo(env: Record<string, string | undefined>): ClaudeIo {
  const require = createRequire(import.meta.url);
  const platform = process.platform;
  return {
    platform,
    env,
    whichAll,
    run: (file, args, opts) => runFull(file, args, { ...opts, env: opts.env ?? withoutSecrets(env) }),
    bundled: async () => {
      // A container never carries the SDK's copy: it is the one Battuta downloaded into the
      // volume (system/sdk-store.ts), once it is there.
      if (env.BATTUTA_CONTAINER === '1') {
        const p = sdkClaudeOf(resolvePaths(env).battutaHome);
        try { await access(p, constants.X_OK); return p; } catch { return null; }
      }
      const pkg = platformPackage(platform, process.arch);
      if (!pkg) return null;
      try {
        return require.resolve(`${pkg}/claude${platform === 'win32' ? '.exe' : ''}`);
      } catch {
        // A Linux without the matching libc package: try the other one before giving up.
        if (platform === 'linux') {
          const alt = `${pkg}${pkg.endsWith('-musl') ? '' : '-musl'}`;
          try { return require.resolve(`${alt}/claude`); } catch { return null; }
        }
        return null;
      }
    },
  };
}

let cached: { key: string; value: ResolvedClaude } | null = null;

/** A recheck sees a newly installed CLI (and a new bundled copy after an update) instead of the old answer. */
export function invalidateClaude(): void {
  cached = null;
}

async function versionOf(io: ClaudeIo, path: string, env: Record<string, string | undefined>): Promise<string | null> {
  return (await probeVersion(io, path, env)).version;
}

/** The version, and whether the program says it is Claude Code (`2.1.316 (Claude Code)`). */
async function probeVersion(io: ClaudeIo, path: string, env: Record<string, string | undefined>): Promise<{ version: string | null; named: boolean }> {
  const r = await io.run(path, ['--version'], { timeoutMs: VERSION_MS, env: withoutSecrets(env), shell: isCmd(path, io.platform) });
  const version = r.code === 0 ? parseVersion(r.stdout) : null;
  return { version, named: version !== null && /claude code/i.test(r.stdout) };
}

/**
 * One resolver for the whole app (spec 3): the forced path, else the newest install on the PATH
 * (plus the usual install folders) when it meets CLAUDE_MIN, else the copy the SDK ships. A broken
 * or old PATH falls back to the copy; an old one with no copy to replace it is used and warned
 * about. The forced path is never replaced silently.
 */
export async function resolveClaude(env: Record<string, string | undefined> = process.env, io?: ClaudeIo): Promise<ResolvedClaude> {
  const cacheable = io === undefined;
  const key = `${env.BATTUTA_CLAUDE_PATH ?? ''}|${env.PATH ?? ''}|${process.platform}|${process.arch}`;
  if (cacheable && cached?.key === key) return cached.value;
  const probe = io ?? defaultIo(env);
  const remember = (value: ResolvedClaude): ResolvedClaude => {
    if (cacheable) cached = { key, value };
    return value;
  };

  // The minimum, not the SDK's copy, says what «old» is: the copy is asked only when it may run,
  // since the packages built for distribution may not carry it.
  const below = (v: string | null) => v !== null && olderThan(v, CLAUDE_MIN);

  const forced = env.BATTUTA_CLAUDE_PATH;
  if (forced) {
    const version = await versionOf(probe, forced, env);
    const ok = version !== null;
    const pathFailed = !ok ? 'broken' as const : below(version) ? 'old' as const : null;
    return remember({ source: 'forced', path: forced, version, ok, forced: true, needsShell: isCmd(forced, probe.platform), pathFailed, pathVersion: version, bundledVersion: null });
  }

  // Every install on the PATH (npm, Homebrew, the native installer…) is asked its version, and the
  // newest one is used: two installs that update on their own schedules never leave Battuta on the
  // stale one. A tie keeps the PATH order. One that says it is Claude Code beats another program
  // that happens to be called `claude`, whatever its number. A Windows `.cmd` shim is never run
  // (it needs a shell).
  const found = await probe.whichAll('claude', pathEnv(env, probe.platform, probe.extraDirs ?? []));
  const real = found.filter((p) => !isCmd(p, probe.platform));
  const answers = await Promise.all(real.map((p) => probeVersion(probe, p, env)));
  const better = (a: { version: string | null; named: boolean }, b: { version: string | null; named: boolean }) =>
    a.named !== b.named ? a.named : olderThan(b.version, a.version!);
  let best = -1;
  answers.forEach((a, i) => { if (a.version !== null && (best < 0 || better(a, answers[best]!))) best = i; });
  const installs = real.map((p, i) => ({ path: p, version: answers[i]!.version, named: answers[i]!.named }))
    .filter((x) => x.version === null || x.named).map(({ path, version }) => ({ path, version }));
  const pathVersion: string | null = best >= 0 ? answers[best]!.version : null;
  if (best >= 0 && !below(pathVersion)) {
    return remember({
      source: 'path', path: real[best]!, version: pathVersion, ok: true, forced: false,
      needsShell: false, pathFailed: null, pathVersion, bundledVersion: null, installs,
    });
  }

  const bundledPath = await probe.bundled();
  const bundledVersion = bundledPath ? await versionOf(probe, bundledPath, env) : null;
  // Below the minimum, the copy runs instead when it meets it; otherwise the old install is still
  // better than nothing, and Estado says it is old.
  if (best >= 0 && (!bundledVersion || below(bundledVersion))) {
    return remember({
      source: 'path', path: real[best]!, version: pathVersion, ok: true, forced: false,
      needsShell: false, pathFailed: 'old', pathVersion, bundledVersion, installs,
    });
  }

  // Nothing answered: a shim is the clearer reason when there is one (it may well work in a shell).
  const pathFailed: PathFailure = best >= 0 ? 'old' : found.length > real.length ? 'shim' : real.length ? 'broken' : 'missing';
  if (bundledPath && bundledVersion) {
    return remember({
      source: 'bundled', path: bundledPath, version: bundledVersion, ok: true, forced: false,
      needsShell: false, pathFailed, pathVersion, bundledVersion, installs,
    });
  }

  const first = real[0] ?? found[0] ?? null;
  return remember({
    source: first ? 'path' : null, path: first, version: null, ok: false, forced: false,
    needsShell: first ? isCmd(first, probe.platform) : false, pathFailed, pathVersion, bundledVersion, installs,
  });
}

/**
 * `auth status --json` with the environment a session will have (`childEnv`), keeping stdout even
 * when the CLI exits 1 (it does when it is logged out). Only sign-in facts are read: never the
 * email, the organization or the config folders.
 */
export async function authStatus(resolved: ResolvedClaude, env: Record<string, string | undefined>, io?: ClaudeIo): Promise<ClaudeAuth> {
  const unknown: ClaudeAuth = { known: false, loggedIn: false, method: 'none', provider: null };
  if (!resolved.ok || !resolved.path) return unknown;
  const probe = io ?? defaultIo(env);
  const r = await probe.run(resolved.path, ['auth', 'status', '--json'], { timeoutMs: AUTH_MS, env, shell: resolved.needsShell });
  if (r.code === null) return unknown;
  let parsed: unknown;
  try { parsed = JSON.parse(r.stdout); } catch { return unknown; }
  const d = parsed as Record<string, unknown> | null;
  if (!d || typeof d.loggedIn !== 'boolean') return unknown;
  const provider = typeof d.apiProvider === 'string' && d.apiProvider ? d.apiProvider : null;
  if (!d.loggedIn) return { known: true, loggedIn: false, method: 'none', provider };
  const method: ClaudeAuthMethod = provider && provider !== 'firstParty' ? 'cloud' : d.authMethod === 'api_key' ? 'key' : 'oauth';
  return { known: true, loggedIn: true, method, provider };
}

/** The SDK's copy runs because there is no Claude Code on the PATH, not because the one there is old. */
export function noClaudeOnPath(r: ResolvedClaude): boolean {
  return r.source === 'bundled' && r.pathFailed !== 'old';
}

/** The path a session gets: a Windows `.cmd` is for `--version`/auth, never for the SDK. */
export function sessionClaudePath(r: ResolvedClaude): string | undefined {
  if (!r.ok) return r.source === 'forced' ? r.path ?? undefined : undefined;
  if (r.needsShell) return undefined;
  return r.path ?? undefined;
}

/** Other engines on this machine: how the guide says «not supported yet» without guessing. */
export async function findOtherEngines(env: Record<string, string | undefined>, whichFn = which): Promise<string[]> {
  const out: string[] = [];
  for (const name of ['opencode', 'codex', 'gemini']) if (await whichFn(name, env)) out.push(name);
  return out;
}
