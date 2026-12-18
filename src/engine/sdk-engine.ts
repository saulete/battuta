// Types only: the SDK itself is loaded when a session needs it, so Battuta starts without it
// (a container whose copy is still downloading); see `loadSdk` below.
import type { query, renameSession, createSdkMcpServer, tool, Options, Query, SDKUserMessage, HookCallbackMatcher, ModelInfo, SlashCommand, AccountInfo } from '@anthropic-ai/claude-agent-sdk';
import type { BeforeToolResult, Engine, EngineCallbacks, HistoryMissed, LaunchOptions, PluginReload, SendWhen, SessionHandle, SessionLimits } from './engine.ts';
import { historyNotice } from './history-notice.ts';
import { createNormalizer } from './normalize.ts';
import { CLAUDE_NETWORK_TOOLS, CLAUDE_SUBAGENT_TOOLS, CLAUDE_WORKFLOW_TOOL, claudeToolCall } from './claude-tools.ts';
import type { PermissionMode, ToolCallView } from '../shared/events.ts';
import type { Catalog } from '../shared/api.ts';

/** Hooks that wait for the user must not time out (spec 5): one week, in seconds. */
const WAIT_FOREVER_S = 7 * 24 * 60 * 60;
const CLOSE_GRACE_MS = 10_000;

/** The calls of the Agent SDK this engine uses: the real ones by default, a fake in the tests. */
export interface Sdk {
  query: typeof query;
  renameSession: typeof renameSession;
  createSdkMcpServer: typeof createSdkMcpServer;
  tool: typeof tool;
}
/**
 * The SDK installed with Battuta (desktop, a checkout): loaded the first time a session needs it.
 * A container passes its own loader (system/sdk-store.ts: the copy in the volume).
 */
export async function loadSdk(): Promise<Sdk> {
  const m = await import('@anthropic-ai/claude-agent-sdk');
  return { query: m.query, renameSession: m.renameSession, createSdkMcpServer: m.createSdkMcpServer, tool: m.tool };
}

/** Tools that may change files: Historial keeps the version before them. */
export const CHANGING_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash'];
const BEFORE_TOOL_MS = 3000;

/**
 * A hook that never decides anything: it lets Battuta keep what a tool is about to change, waits at
 * most a few seconds for it and lets the tool go on, whatever happened.
 */
export function beforeToolHook(fn: (toolName: string, input: Record<string, unknown>, toolCall?: ToolCallView) => Promise<BeforeToolResult | void>, onMissed?: (miss: HistoryMissed) => void): HookCallbackMatcher {
  return {
    matcher: CHANGING_TOOLS.join('|'),
    timeout: 10,
    hooks: [async (input) => {
      const i = input as { tool_name?: string; tool_input?: Record<string, unknown> };
      if (!i.tool_name || !CHANGING_TOOLS.includes(i.tool_name)) return {};
      let timer: NodeJS.Timeout | undefined;
      const got: { result?: BeforeToolResult } = {};
      await Promise.race([fn(i.tool_name, i.tool_input ?? {}, claudeToolCall(i.tool_name, i.tool_input ?? {})).then((r) => { got.result = r ?? undefined; }).catch(() => {}), new Promise<void>((r) => { timer = setTimeout(r, BEFORE_TOOL_MS); })]);
      clearTimeout(timer);
      const miss = got.result?.missed[0];
      if (miss) onMissed?.(miss);
      return {};
    }],
  };
}

/**
 * Claude Code's `cancel_async_message`: the Query object has it, though its public type does
 * not list it yet (SDKControlCancelAsyncMessageRequest is in the SDK's types). Without it, false: the
 * message is treated as taken. A test fails if the installed SDK loses it.
 */
export async function cancelQueued(q: unknown, uuid: string): Promise<boolean> {
  const fn = (q as { cancelAsyncMessage?: (uuid: string) => Promise<boolean> }).cancelAsyncMessage;
  if (typeof fn !== 'function') return false;
  try { return (await fn.call(q, uuid)) === true; } catch { return false; }
}

/** The input of a live query: messages are pushed as the user writes them. */
export class Inbox implements AsyncIterable<SDKUserMessage> {
  private queue: SDKUserMessage[] = [];
  private waiters: ((r: IteratorResult<SDKUserMessage>) => void)[] = [];
  private ended = false;

  push(text: string, uuid?: string, when: SendWhen = 'now'): void {
    if (this.ended) throw new Error('session input is closed');
    // «now» takes over the running turn (Claude Code stops it for this message); «later» waits for it.
    const m = { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, origin: { kind: 'human' }, priority: when === 'after' ? 'later' : 'now', ...(uuid ? { uuid } : {}) } as SDKUserMessage;
    const w = this.waiters.shift();
    if (w) w({ value: m, done: false });
    else this.queue.push(m);
  }

  /** Takes back a message the SDK has not read yet: true when it was still here. */
  take(uuid: string): boolean {
    const i = this.queue.findIndex((m) => m.uuid === uuid);
    if (i < 0) return false;
    this.queue.splice(i, 1);
    return true;
  }

  end(): void {
    this.ended = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined as never, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const m = this.queue.shift();
        if (m) return Promise.resolve({ value: m, done: false });
        if (this.ended) return Promise.resolve({ value: undefined as never, done: true });
        return new Promise((r) => this.waiters.push(r));
      },
    };
  }
}

/** The SDK's first suggested rule, as text for display only (spec 6): «Bash(npm test)». */
export const suggestionText = (s: unknown): string | undefined => {
  const first = Array.isArray(s) ? (s[0] as { rules?: { toolName: string; ruleContent?: string }[] } | undefined) : undefined;
  const rule = first?.rules?.[0];
  return rule ? (rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName) : undefined;
};

/**
 * The options of one session's query (spec 5), from its launch options alone. `onStderr` receives
 * what the process writes to stderr.
 */
export function buildOptions(opts: LaunchOptions, cb: EngineCallbacks, sdk: Pick<Sdk, 'createSdkMcpServer' | 'tool'>, onStderr: (d: string) => void): Options {
  const extraArgs: Record<string, string | null> = { 'replay-user-messages': null };
  if (opts.worktree) extraArgs.worktree = opts.worktree;
  // A service session sees no MCP server of the user's, only the tools it is given. Its system
  // prompt is its own (the short question's instructions), never the session's start context.
  if (opts.service) extraArgs['strict-mcp-config'] = null;
  // What Battuta is and how its tools are meant to be used, appended to the base instructions without
  // replacing them (live check, 4 nov: +30 tokens; the claude_code preset would add ~3,000, and a
  // programmatic SessionStart hook never fires through query()). Not for service sessions.
  // A folder not trusted: its instruction files, read by Battuta, after Battuta's own context.
  const untrusted = opts.projectSettings === false && !opts.service;
  const appended = [opts.startContext, untrusted ? opts.projectInstructions : undefined].filter(Boolean).join('\n\n');
  if (appended && !opts.service) extraArgs['append-system-prompt'] = appended;
  const env = { ...opts.env };
  // Opt-in: without it the CLI never sends session_state_changed (seen in a live smoke test).
  env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS = '1';
  if (opts.scheduledRun) env.CLAUDE_CODE_HOST_SCHEDULED_RUN = '1';

  const questionHook: HookCallbackMatcher = {
    matcher: 'AskUserQuestion',
    timeout: WAIT_FOREVER_S,
    hooks: [async (input, toolUseId, { signal }) => {
      const i = input as { tool_name?: string; tool_input?: Record<string, unknown> };
      if (i.tool_name !== 'AskUserQuestion') return {};
      const answer = await cb.onQuestion({ toolUseId: toolUseId ?? '', toolName: 'AskUserQuestion', input: i.tool_input ?? {}, toolCall: claudeToolCall('AskUserQuestion', i.tool_input ?? {}) }, signal);
      if ('deny' in answer) {
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: answer.deny } };
      }
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { ...i.tool_input, answers: answer.answers } } };
    }],
  };

  const options: Options = {
    cwd: opts.cwd,
    env,
    permissionMode: opts.permissionMode,
    // Spec 2 rule 2: the mode can change mid-session, bypass included (the user chooses it).
    allowDangerouslySkipPermissions: true,
    includePartialMessages: true,
    // A folder not trusted: none of the project's settings, which may run code.
    settingSources: opts.service ? [] : untrusted ? ['user'] : ['user', 'project', 'local'],
    ...(opts.service ? {
      tools: opts.service.tools,
      persistSession: false,
      ...(opts.service.maxTurns !== undefined ? { maxTurns: opts.service.maxTurns } : {}),
      ...(opts.service.systemPrompt ? { systemPrompt: opts.service.systemPrompt } : {}),
    } : {}),
    extraArgs,
    hooks: {
      // A service session: EVERY tool call passes Battuta's check here, before it runs. The CLI does
      // not ask permission for some tools (RemoteTrigger runs without asking: seen in a live smoke test),
      // so canUseTool alone would not guard it; a hook always runs.
      PreToolUse: opts.service ? [{ hooks: [async (input, toolUseId, { signal }) => {
        const i = input as { tool_name?: string; tool_input?: Record<string, unknown> };
        const a = await cb.onPermission({ toolName: i.tool_name ?? '', input: i.tool_input ?? {}, toolCall: claudeToolCall(i.tool_name ?? '', i.tool_input ?? {}), toolUseId }, signal);
        return a.behavior === 'allow'
          ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } }
          : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: a.message } };
      }] }] : [questionHook, ...(opts.beforeTool ? [beforeToolHook(opts.beforeTool, (miss) => cb.onEvent({ type: 'notice', text: historyNotice(opts.say, miss) }))] : [])],
      // The session's scheduled tasks are only reported here (SDK test 9).
      Stop: [{ hooks: [async (input) => {
        const crons = (input as { session_crons?: { id: string; schedule: string; recurring: boolean; prompt: string }[] }).session_crons ?? [];
        cb.onEvent({ type: 'crons', crons: crons.map((c) => ({ id: String(c.id), schedule: String(c.schedule), recurring: !!c.recurring, prompt: String(c.prompt ?? '') })) });
        return {};
      }] }],
    },
    canUseTool: async (toolName, input, o) => {
      // The session's switch «read and search without asking inside this folder»: a read or a
      // search inside passes here, with the same check as OpenCode's (real path, no secret, no
      // forbidden place). Everything else still asks, and a service session never passes.
      if (!opts.service && opts.readsInside && (toolName === 'Read' || toolName === 'Grep' || toolName === 'Glob')) {
        const search = toolName === 'Read' ? { ...input, path: input.file_path } : input;
        if (await opts.readsInside(toolName.toLowerCase(), search).catch(() => false)) return { behavior: 'allow', updatedInput: input };
      }
      const answer = await cb.onPermission({
        toolName, input, toolCall: claudeToolCall(toolName, input), toolUseId: o.toolUseID, agentId: o.agentID,
        suggestion: suggestionText(o.suggestions), title: o.title, blockedPath: o.blockedPath,
      }, o.signal);
      // Never return updatedPermissions: it would write Claude Code's settings (spec 5).
      return answer.behavior === 'allow' ? { behavior: 'allow', updatedInput: answer.updatedInput ?? input } : { behavior: 'deny', message: answer.message };
    },
    stderr: onStderr,
  };
  if (opts.tools?.length || opts.mcp) {
    // The connector gateway: one server named `battuta`, over HTTP, one address and one credential
    // per session (an HMAC of the gateway's key). Never written to any file, and never on the
    // command line: `--mcp-config` would show its header to every user of the machine (`ps`), so
    // the servers go in the initialize request, over stdin. That needs the Claude Code this SDK
    // ships or newer (CLAUDE_MIN); an older one ends the session at start, never falling back to argv.
    // A tool waiting for the person (a connector's card) may take minutes: the engine's default MCP
    // call limit is raised explicitly. Measured: 600 s inside one call, no cut.
    const mcpTimeout = 12 * 60 * 60 * 1000;
    options.mcpServers = opts.mcp
      ? { battuta: { type: 'http' as const, url: `${opts.mcp.url}/mcp/${encodeURIComponent(opts.sessionId)}`, headers: { authorization: `Bearer ${opts.mcp.keyFor(opts.sessionId)}` }, timeout: mcpTimeout } }
      : {
        battuta: sdk.createSdkMcpServer({
          name: 'battuta', timeout: mcpTimeout,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- our own shapes, checked by zod at call time
          tools: (opts.tools ?? []).map((t) => sdk.tool(t.name, t.description, t.shape as any, async (args: Record<string, unknown>) => {
            const out = await t.run(args);
            return typeof out === 'string' ? { content: [{ type: 'text' as const, text: out }] } : { content: [{ type: 'text' as const, text: out.text }], isError: true };
          }, t.readOnly ? { annotations: { readOnlyHint: true } } : undefined)),
        }),
      };
    options.mcpServersDelivery = 'initialize';
  }
  // The Library's package: by the SDK's option, one --plugin-dir each ('argv', any CLI version).
  if (opts.plugins?.length) options.plugins = opts.plugins.map((path) => ({ type: 'local' as const, path }));
  if (opts.claudePath) options.pathToClaudeCodeExecutable = opts.claudePath;
  if (opts.model) options.model = opts.model;
  if (opts.effort) options.effort = opts.effort;
  if (opts.ultracode) options.settings = { ultracode: true };
  if (opts.resume) options.resume = opts.sessionId;
  else options.sessionId = opts.sessionId;
  if (opts.limits && !opts.service) limitsInto(options, opts.limits);
  return options;
}

/**
 * A project's limits by Claude Code's own means, which hold in every mode (bypass included): only the
 * MCP servers Battuta passes (not the user's, a plugin's or a folder's); without the web, the tools
 * that reach it or run a command taken away; with one model, its subagents on it (the variable sets
 * their default, and a call that names another model is refused by a hook, which always runs).
 */
function limitsInto(options: Options, limits: SessionLimits): void {
  options.strictMcpConfig = true;
  const off: string[] = limits.web ? [] : [...CLAUDE_NETWORK_TOOLS];
  if (limits.model) {
    off.push(CLAUDE_WORKFLOW_TOOL);
    options.env = { ...options.env, CLAUDE_CODE_SUBAGENT_MODEL: limits.model };
    options.hooks = { ...options.hooks, PreToolUse: [...(options.hooks?.PreToolUse ?? []), subagentModelHook()] };
  }
  if (off.length) options.disallowedTools = off;
}

function subagentModelHook(): HookCallbackMatcher {
  return {
    matcher: CLAUDE_SUBAGENT_TOOLS.join('|'),
    hooks: [async (input) => {
      const model = (input as { tool_input?: { model?: unknown } }).tool_input?.model;
      if (model === undefined || model === null || model === '') return {};
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'This case allows only the session\'s model: call the subagent again without `model`.' } };
    }],
  };
}

/** Models, slash commands and sign-in as the process reports them: bounded, and plain strings only. */
export function catalogOf(models: ModelInfo[], commands: SlashCommand[], account: AccountInfo | null): Catalog {
  const s = (v: unknown) => (typeof v === 'string' && v ? v.slice(0, 200) : null);
  return {
    models: models.slice(0, 50).map((m) => ({ value: String(m.value), displayName: String(m.displayName ?? m.value), description: String(m.description ?? ''), efforts: (m.supportedEffortLevels ?? []).map(String), auto: !!m.supportsAutoMode })),
    commands: commands.slice(0, 500).map((c) => ({ name: String(c.name), description: String(c.description ?? ''), argumentHint: String(c.argumentHint ?? '') })),
    account: account ? { apiKeySource: s(account.apiKeySource), apiProvider: s(account.apiProvider) } : null,
  };
}

/** What a plugin reload found. Loaded or not is read here (list and error_count), never from plugins_applied. */
export function pluginReloadOf(r: Awaited<ReturnType<Query['reloadPlugins']>>): PluginReload {
  return {
    plugins: r.plugins.slice(0, 200).map((p) => ({ name: String(p.name), path: String(p.path), ...(p.version !== undefined ? { version: String(p.version) } : {}), ...(p.source !== undefined ? { source: String(p.source) } : {}) })),
    errorCount: Number(r.error_count) || 0,
    commands: r.commands.slice(0, 500).map((c) => String(c.name)),
  };
}

/** Remote Control's answer (spec 5): only a link to Claude's own site is shown to the user. */
export function remoteControlUrl(enabled: boolean, result: unknown): { url: string } | null {
  const url = (result as { session_url?: unknown } | null)?.session_url;
  return enabled && typeof url === 'string' && /^https:\/\/claude\.ai\//.test(url) ? { url } : null;
}

/** The real engine: one long-lived Agent SDK query per session (spec 5). */
export class SdkEngine implements Engine {
  private readonly loader: () => Promise<Sdk>;
  private loaded: Promise<Sdk> | null = null;
  /** The SDK's calls, or a loader of them (the real one by default, loaded on first use). */
  constructor(sdk: Sdk | (() => Promise<Sdk>) = loadSdk) {
    this.loader = typeof sdk === 'function' ? sdk : async () => sdk;
  }

  /** Loaded once; a failure (not there yet) is not kept, so the next session tries again. */
  private sdk(): Promise<Sdk> {
    return this.loaded ??= this.loader().catch((e: unknown) => { this.loaded = null; throw e; });
  }

  async rename(sessionId: string, title: string): Promise<void> {
    return (await this.sdk()).renameSession(sessionId, title);
  }

  async launch(opts: LaunchOptions, cb: EngineCallbacks): Promise<SessionHandle> {
    const inbox = new Inbox();
    const normalize = createNormalizer();
    let stderrTail = '';
    const sdk = await this.sdk();
    const options = buildOptions(opts, cb, sdk, (d) => { stderrTail = (stderrTail + d).slice(-4000); });
    const start = (): Query => sdk.query({ prompt: inbox, options });
    const busy = (e: unknown) => /\b(ENOENT|ETXTBSY)\b/.test(e instanceof Error ? e.message : String(e));
    const pause = () => new Promise<void>((r) => setTimeout(r, 150));
    let q: Query;
    try {
      q = start();
    } catch (e) {
      // The binary is being replaced (ETXTBSY) or vanished for an instant (ENOENT): one more try.
      if (!busy(e)) throw e;
      await pause();
      q = start();
    }
    let alive = true;
    const done = (async () => {
      let reason: 'ended' | 'error' = 'ended';
      try {
        let retried = false;
        let emitted = false;
        for (;;) {
          try {
            for await (const m of q) {
              emitted = true;
              for (const e of normalize(m)) cb.onEvent(e);
            }
            break;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            // Nothing was emitted: the process never started, and a half-written binary is a transient.
            if (!retried && !emitted && busy(err)) {
              retried = true;
              await pause();
              q = start();
              continue;
            }
            reason = 'error';
            // The message and the stderr are kept apart: the classifier never reads the stderr tail.
            const detail = stderrTail.trim() ? stderrTail.trim().split('\n').slice(-8).join('\n') : undefined;
            cb.onEvent({ type: 'error', message: msg, ...(detail ? { detail } : {}) });
            break;
          }
        }
      } finally {
        alive = false;
        cb.onEvent({ type: 'closed', reason });
      }
    })();

    return {
      send: (text, uuid, when) => inbox.push(text, uuid, when),
      // Not read yet: taken back here. Read: Claude Code drops it while it still waits in its queue.
      cancel: async (uuid) => inbox.take(uuid) || await cancelQueued(q, uuid),
      interrupt: async () => { await q.interrupt(); },
      setModel: (model) => q.setModel(model),
      // The SDK may answer with the mode now in effect; the engine's contract only waits for it.
      setPermissionMode: async (mode: PermissionMode) => { await q.setPermissionMode(mode); },
      // Both keys together: an effort sent alone turns ultracode off (SDK types, applyFlagSettings).
      setEffort: (effort, ultracode) => q.applyFlagSettings({ effortLevel: effort, ultracode }),
      stopTask: (taskId) => q.stopTask(taskId),
      catalog: async () => {
        const [models, commands, account] = await Promise.all([q.supportedModels().catch(() => []), q.supportedCommands().catch(() => []), q.accountInfo().catch(() => null)]);
        return catalogOf(models, commands, account);
      },
      reloadPlugins: async (add) => pluginReloadOf(await q.reloadPlugins(add?.length ? { addPlugins: add.map((path) => ({ type: 'local' as const, path })) } : undefined)),
      contextUsage: async () => {
        const c = await q.getContextUsage({ detail: 'summary' });
        return { used: c.totalTokens, max: c.maxTokens, percent: Math.round(c.percentage) };
      },
      ...(typeof (q as unknown as { enableRemoteControl?: unknown }).enableRemoteControl === 'function' ? {
        remoteControl: async (enabled: boolean, name: string) => {
          const r = await (q as unknown as { enableRemoteControl: (e: boolean, n?: string) => Promise<unknown> }).enableRemoteControl(enabled, name);
          return remoteControlUrl(enabled, r);
        },
      } : {}),
      close: async (graceMs = CLOSE_GRACE_MS) => {
        inbox.end();
        const timer = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), graceMs).unref());
        if ((await Promise.race([done.then(() => 'done' as const), timer])) === 'timeout') {
          q.close();
          await done;
        }
      },
      get alive() { return alive; },
    };
  }
}
