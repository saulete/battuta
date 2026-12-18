import type { ProviderView, StartupCode, StartupView, StartupWarning } from '../shared/api.ts';
import { CLAUDE, parseRef } from '../shared/models.ts';
import type { AssistantId } from '../shared/assistants.ts';
import { limitHolds, limitEnd, type LimitView } from '../shared/usage.ts';
import { CLAUDE_MIN, noClaudeOnPath, type ClaudeAuth, type ResolvedClaude } from '../system/claude-cli.ts';

/**
 * The start-up state: one pure derivation from what the resolver,
 * `auth status`, providers and settings found. The same view feeds Estado, the chat notice and the
 * session chip; no raw engine text ever reaches the main line.
 */
export interface StartupInput {
  engine: ResolvedClaude;
  auth: ClaudeAuth;
  /** `account` (the CLI's own sign-in) or `key` (the Anthropic key in the secret store). PR2 sets it. */
  claudeAuth?: 'account' | 'key';
  /** The Claude key is present. Only meaningful with `claudeAuth: 'key'`. */
  claudeKey?: boolean;
  /** The default model reference; null is Claude's default. */
  defaultModel: string | null;
  providers: ProviderView[];
  server: boolean;
  secretsEnvOnly: boolean;
  terminal: boolean;
  limits: (Pick<LimitView, 'status' | 'resetsAt' | 'overageInUse'> & { type?: string; at?: number })[];
  otherEngines: string[];
  /** A container's own copy of Claude Code while it is not ready; absent elsewhere. */
  sdkDownload?: 'downloading' | 'failed';
  now?: number;
}

const READY = new Set<StartupCode>(['ready-account', 'ready-key', 'ready-provider']);
const BLOCKING = new Set<StartupCode>([
  'engine-missing', 'engine-broken', 'engine-downloading', 'engine-download-failed', 'no-credentials', 'other-engine', 'server-login', 'key-env-only',
  'claude-key', 'provider-key', 'provider-unreachable', 'model-unavailable', 'generic',
]);
/** A limit still holding, by the same rule as the queue and the routines (`limitHolds`). */
function activeLimit(limits: StartupInput['limits'], now: number): number | null {
  const held = limits.filter((l) => limitHolds(l, now));
  if (!held.length) return null;
  return Math.max(...held.map((l) => limitEnd(l, now)));
}

function sameProvider(p: ProviderView, id: string): boolean {
  return p.id === id;
}

export function deriveStartup(input: StartupInput): StartupView {
  const now = input.now ?? Date.now();
  const claudeAuth = input.claudeAuth ?? 'account';
  const warnings: StartupWarning[] = [];
  const engine = input.engine;

  const limitAt = claudeAuth === 'account' && (input.auth.provider === null || input.auth.provider === 'firstParty')
    ? activeLimit(input.limits, now)
    : null;
  if (limitAt !== null) warnings.push({ code: 'limit', at: limitAt });

  let code: StartupCode;
  let vars: Record<string, string> | undefined;
  let provider: StartupView['provider'] = null;

  if (input.sdkDownload) {
    // A container's copy of the SDK that is not there yet: sessions need it whatever
    // `claude` answers on PATH (an older copy, one installed by hand), so it decides first.
    code = input.sdkDownload === 'downloading' ? 'engine-downloading' : 'engine-download-failed';
  } else if (!engine.ok) {
    code = engine.source === null ? 'engine-missing' : 'engine-broken';
  } else {
    // Warnings about the engine: they never change the code, so the app keeps working while it says them.
    // An old install that gave way to the copy is one line, which says both.
    const old = engine.pathFailed === 'old';
    if (engine.source === 'bundled' && !old) warnings.unshift({ code: 'bundled' });
    if (engine.pathFailed === 'broken') warnings.unshift({ code: 'engine-broken' });
    if (old) warnings.unshift({ code: 'engine-old', vars: { version: engine.pathVersion ?? engine.version ?? '', min: CLAUDE_MIN }, ...(engine.source === 'bundled' ? { usingCopy: true } : {}) });
    if (claudeAuth === 'account' && !input.auth.known) warnings.push({ code: 'unknown-auth' });

    const ref = parseRef(input.defaultModel ?? '');
    if (ref.provider !== CLAUDE) {
      const p = input.providers.find((x) => sameProvider(x, ref.provider));
      if (!p) {
        code = 'model-unavailable';
        vars = { name: ref.provider, model: ref.model };
      } else {
        provider = { id: p.id, name: p.name, preset: p.preset };
        if (p.needsKey && !p.keyHint) {
          code = 'provider-key';
          vars = { name: p.name };
        } else {
          code = 'ready-provider';
          vars = { name: p.name };
        }
      }
    } else if (claudeAuth === 'key') {
      if (input.claudeKey) {
        code = 'ready-key';
      } else {
        code = 'claude-key';
      }
    } else if (input.auth.known && input.auth.loggedIn) {
      code = 'ready-account';
    } else if (input.secretsEnvOnly) {
      // On a desktop or a server: keys only come from BATTUTA_SECRET_*; a form that cannot save is a dead end.
      code = 'key-env-only';
    } else if (input.server) {
      code = 'server-login';
    } else if (noClaudeOnPath(engine) && input.otherEngines.length) {
      // No Claude Code on PATH and another engine is here: say the truth, and still block.
      code = 'other-engine';
    } else {
      code = 'no-credentials';
    }
  }

  return {
    code,
    ready: READY.has(code),
    block: BLOCKING.has(code),
    ...(vars ? { vars } : {}),
    warnings,
    engine: {
      source: engine.source, path: engine.path, version: engine.version,
      reference: CLAUDE_MIN, forced: engine.forced, needsShell: engine.needsShell,
    },
    auth: {
      known: input.auth.known,
      kind: input.auth.method === 'oauth' ? 'account' : input.auth.method,
      method: input.auth.method,
      provider: input.auth.provider,
    },
    claudeAuth,
    ...(input.claudeKey !== undefined ? { claudeKey: input.claudeKey } : {}),
    provider,
    server: input.server,
    secretsEnvOnly: input.secretsEnvOnly,
    terminal: input.terminal,
    limit: limitAt === null ? null : { resetsAt: limitAt },
  };
}

/** What says whether OpenCode can answer for this person: on, its program checked, and a model to use. */
export interface OpencodeReadiness {
  on: boolean;
  /** Its program's state; null where there is none for this system or it may not be here. */
  program: 'absent' | 'downloading' | 'ready' | 'failed' | null;
  /** Its free models on for this person. */
  freeModels: boolean;
  /** A provider that serves OpenCode and needs no key or has one. */
  keyedProvider: boolean;
}

/**
 * Claude Code not set up at all here: no program, nothing to sign in with. Only then does a
 * session asked for without an assistant go to another one; a passing block (a provider that does not
 * answer, a key that expired, the program downloading) keeps Claude Code, and its session says why.
 */
export const CLAUDE_NOT_SET_UP: ReadonlySet<StartupCode> = new Set<StartupCode>(['engine-missing', 'engine-broken', 'engine-download-failed', 'no-credentials', 'other-engine', 'server-login', 'key-env-only']);

/**
 * The assistants this person works with now, Claude Code first: Claude Code unless it is not set
 * up at all; OpenCode once it can answer. `blocked`: no session can start (Claude Code's own block,
 * with OpenCode not ready); then «Prepara Battuta» waits and Estado counts it. Claude Code's own view
 * keeps its `block` for its sessions and cloud routines.
 */
export function assistantsReady(o: { claude: Pick<StartupView, 'block' | 'code'> & { /** Turned off by the person: neither ready nor blocking. */ on?: boolean }; opencode: OpencodeReadiness }): { ready: AssistantId[]; blocked: boolean } {
  const ready: AssistantId[] = [];
  const claudeOn = o.claude.on !== false;
  if (claudeOn && !CLAUDE_NOT_SET_UP.has(o.claude.code)) ready.push('claude-code');
  const oc = o.opencode;
  const opencode = oc.on && oc.program === 'ready' && (oc.freeModels || oc.keyedProvider);
  if (opencode) ready.push('opencode');
  return { ready, blocked: (claudeOn ? o.claude.block : true) && !opencode };
}
