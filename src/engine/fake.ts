import { isAbsolute, join } from 'node:path';
import type { Engine, EngineCallbacks, LaunchOptions, SessionHandle, PluginReload, PermissionRequest, PermissionAnswer, QuestionRequest, QuestionAnswer } from './engine.ts';
import { claudeToolCall } from './claude-tools.ts';
import { shownUserText } from '../shared/builder-text.ts';
import type { EngineEvent, PermissionMode } from '../shared/events.ts';
import { FakeMeter, compactEvents, defaultFakeContext, isCompact, type FakeContext } from './fake-context.ts';
import type { ModelOption } from '../shared/api/assistants.ts';

export { CLAUDE_COMPACT, OPENCODE_COMPACT, type FakeCompact, type FakeContext } from './fake-context.ts';

/**
 * What the fake writes and reads outside itself (a script's `files`, a plugin's manifest). It comes
 * in from outside so this engine stays pure: the real disk is a test's or the demo's choice.
 */
export interface FakeDisk {
  write(path: string, bytes: Buffer): Promise<void>;
  readText(path: string, max: number): Promise<string | null>;
  listFolders(path: string): Promise<string[]>;
}

const NO_DISK: FakeDisk = {
  write: async (path) => { throw new Error(`fake engine: no disk to write ${path}`); },
  readText: async () => null,
  listFolders: async () => [],
};

let defaultDisk: FakeDisk = NO_DISK;
/** The disk for fakes built without one: the tests set the real one once for the whole suite. */
export function setFakeDisk(disk: FakeDisk): void {
  defaultDisk = disk;
}

/**
 * A fake engine for tests (spec 10): no process, no SDK. Each incoming message is answered by a
 * script chosen from its text. Turns can be held open so tests can write mid-turn or interrupt.
 *
 * Script words in a message:
 *   "tool"   → a Bash call with its result before the answer
 *   "work"   → a Read, a Grep and an Edit in a row
 *   "hold"   → the turn stays running until release() or interrupt()
 *   "fail"   → the turn ends with an error result
 *   "ask"    → asks permission for Bash (rm -rf build) before answering
 *   "edit"   → asks permission for Edit on notes.md
 *   "multiedit" → asks permission for MultiEdit on notes.md (two edits)
 *   "quiz"   → asks a question with two options
 *   "plan"   → asks to approve a plan (ExitPlanMode reaches canUseTool, SDK test 4)
 *   "propose"→ calls Battuta's propose_routine tool with a daily AI routine
 *   "deliverTask" → calls Battuta's deliver_task tool with that summary
 *   "show <path>" → calls Battuta's show_file tool with that path (caption «Así queda»)
 *   "crons"  → the Stop hook reports one recurring in-session task
 *   "RemoteTrigger" → a service session's call (cloud routines), answered with invented routines
 *   "mcpask" → asks permission for a tool of another MCP server named «battuta», then for Battuta's own
 *   "proposeskill" → calls Battuta's propose_skill tool with a small skill for the Library
 *   "proposerecipe" → calls Battuta's propose_recipe tool with a recipe with two fields
 *   "proposesession" → calls Battuta's propose_session tool with a session that would answer to it
 *   "proposesuggested" → the same, suggesting a model (claude/haiku) for it
 *   "proposetask" → calls Battuta's propose_task tool with a small task for the person's Te toca
 *   "proposetaskupdate:<id>" → calls propose_task_update on that task (title and brief)
 *   "proposetaskremove:<id>" → calls propose_task_removal on that task
 *   "proposetaskparent:<id>" → calls propose_task as a subtask of that main task
 *
 * Plugin packages (the Library's bridge): `opts.plugins` is kept as given, and reloadPlugins() reads
 * each package's `.claude-plugin/plugin.json` and `skills/` back from disk, as the CLI would.
 */
export interface FakeSession {
  opts: LaunchOptions;
  received: string[];
  /** What Battuta answered to each permission, question or plan, in order. */
  answers: unknown[];
  calls: string[];
  /** How many times reloadPlugins() was called (the Library's bridge checks and reloads with it). */
  reloads: number;
  release(): void;
  /** Whether the turn or summary is waiting now on `release()` (not before it reaches its hold). */
  isHeld(): boolean;
  /** Mid-turn messages Claude Code would have taken for the next turn: no longer withdrawn. */
  take(): void;
  /** What reached «Claude» (each message once; joined ones apart). */
  delivered: string[];
  /** When each message written was allowed to run (`send`'s `when`), in order. */
  whens: ('now' | 'after')[];
  handle: SessionHandle;
  emit(e: EngineEvent): void;
}

/**
 * A scripted turn for demos (BATTUTA_FAKE_SCRIPT): the steps run in order instead of the word scripts.
 *   event       → emitted as is (a tool call without its result stays «running», a task, a limit…)
 *   permission  → waits for the user's answer to that tool call
 *   question    → waits for an AskUserQuestion answer
 *   plan        → waits for the plan's approval
 *   propose     → calls Battuta's propose_routine with that draft
 *   proposeSkill → calls Battuta's propose_skill with that skill
 *   proposeRecipe → calls Battuta's propose_recipe with that recipe
 *   proposeSession → calls Battuta's propose_session with that session
 *   proposeTask → calls Battuta's propose_task with that task
 *   deliverTask → calls Battuta's deliver_task with that summary
 *   sendToSession → calls Battuta's send_to_session with that message
 *   show        → calls Battuta's show_file with that path and caption (and `replaces`, if given)
 *   battutaTool → calls that one of Battuta's tools by its name with that input (try_flow…)
 *   delayMs     → waits that long (a session that keeps «Arrancando», a slow turn)
 *   hold        → the turn stays open until interrupted or closed
 *   text        → an answer from Claude; with `usage`, its own figures after it (tokens, and the price if any)
 *   fail        → the turn ends with an error
 *   files       → writes those files (path → base64; a relative one in the session's folder), as a command run by Claude would
 */
export type FakeStep =
  | { event: EngineEvent }
  /** A permission request; `toolCall` is its neutral view when a test needs the agent's own (OpenCode's write/read). */
  | { permission: { toolName: string; input: Record<string, unknown>; toolCall?: import('../shared/events.ts').ToolCallView } }
  | { question: Record<string, unknown> }
  | { plan: string }
  | { propose: Record<string, unknown> }
  | { proposeSkill: Record<string, unknown> }
  | { proposeRecipe: Record<string, unknown> }
  | { proposeSession: Record<string, unknown> }
  | { proposeTask: Record<string, unknown> }
  | { proposeTaskUpdate: Record<string, unknown> }
  | { proposeTaskRemoval: Record<string, unknown> }
  | { sendToSession: Record<string, unknown> }
  /** The team's tools (spec 6, phase 3), as a session with its team on would call them. */
  | { createSession: Record<string, unknown> }
  | { answerAsk: Record<string, unknown> }
  | { deliverTask: Record<string, unknown> }
  | { closeSession: Record<string, unknown> }
  | { archiveSession: Record<string, unknown> }
  /** The task tools a coordinator uses: start a slice as a daughter, and complete it or the main. */
  | { startTask: Record<string, unknown> }
  | { completeTask: Record<string, unknown> }
  | { show: { path: string; caption: string; replaces?: string } }
  /** A call to export_file, with its input as a session would give it. */
  | { exportFile: Record<string, unknown> }
  | { battutaTool: { name: string; input: Record<string, unknown> } }
  | { delayMs: number }
  | { hold: true }
  | { text: string; usage?: { tokens: number; costUsd?: number } }
  | { fail: true }
  | { files: Record<string, string> };
export interface FakeScript {
  /** Steps per exact message text. A first `delayMs` comes before the turn starts («Arrancando»). */
  turns: Record<string, FakeStep[]>;
  /**
   * The model a folder's own settings choose (`.claude/settings.json` «model»), by folder: a session
   * there that chooses none reports it at init and in each message, as Claude Code does.
   */
  folderModels?: Record<string, string>;
}

export class FakeEngine implements Engine {
  sessions: FakeSession[] = [];
  readonly script: FakeScript | null;
  /** Where a script's files go and a plugin's manifest is read from; none unless given. */
  readonly disk: FakeDisk;
  /** The models its processes report as their catalog, a copy each time as from a new process; a test adds to it when a later catalog brings more. */
  readonly catalogModels: ModelOption[] = [
    { value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5 · The recommended model', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], auto: true },
    { value: 'opus', displayName: 'Opus 5.5', description: 'Complex work', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], auto: true },
    { value: 'haiku', displayName: 'Haiku 5.5', description: 'Fast', efforts: [] },
  ];

  /** The fake writes and reads nothing by default: a test or the demo gives it a disk. */
  constructor(script: FakeScript | null = null, disk: FakeDisk = defaultDisk) {
    this.script = script;
    this.disk = disk;
  }
  renamed: [string, string][] = [];

  async rename(sessionId: string, title: string): Promise<void> {
    this.renamed.push([sessionId, title]);
  }

  launchFails = false;
  /** Cloud routines paused in the fake claude.ai. */
  cloudEnabled = new Map<string, boolean>();
  /** Whether the fake SDK has the Remote Control call. */
  remoteControl = true;
  /** Managed settings with disableSideloadFlags: a launch with plugins fails at start, as the CLI would. */
  blockSideload = false;
  /** A process that ends at start with this error, before its init (as the SDK ends one whose Claude Code refuses the initialize request). */
  startError: string | null = null;
  /**
   * How a process takes a permission mode change: after `delayMs`; failing for the
   * modes `fails` says; `quiet`, without reporting the new mode in its stream; with `answer`,
   * reporting that mode instead of the one asked (a process that will not change).
   */
  modeChange: { delayMs: number; fails: (mode: PermissionMode) => boolean; quiet: boolean; answer?: PermissionMode } = { delayMs: 0, fails: () => false, quiet: false };

  /** A process that takes this long to start (a session that stays «Arrancando»). */
  launchDelayMs = 0;

  /** The context each session reports and how it takes `/compact` (fake-context.ts); today's figures unless a test sets it. */
  context: FakeContext = defaultFakeContext();

  async launch(opts: LaunchOptions, given: EngineCallbacks): Promise<SessionHandle> {
    const cb = claudeShaped(given);
    const disk = this.disk;
    const catalogModels = this.catalogModels;
    if (this.launchFails) throw new Error('launch failed');
    if (this.launchDelayMs) await new Promise((r) => setTimeout(r, this.launchDelayMs));
    const modeChange = () => this.modeChange;
    const sideloadBlocked = () => this.blockSideload;
    const refused = this.blockSideload && opts.plugins?.length ? 'Error: --plugin-dir is not allowed: managed settings set disableSideloadFlags' : this.startError;
    if (refused) {
      const dead: FakeSession = { opts, received: [], calls: [], reloads: 0, answers: [], delivered: [], whens: [], release: () => {}, isHeld: () => false, take: () => {}, handle: undefined as unknown as SessionHandle, emit: (e) => cb.onEvent(e) };
      dead.handle = {
        send: (t) => { dead.received.push(t); }, interrupt: async () => {},
        // Recorded, so a test can tell what reached the refused process.
        setModel: async (m) => { dead.calls.push(`model:${m}`); }, setPermissionMode: async (m) => { dead.calls.push(`mode:${m}`); },
        setEffort: async (e, u) => { dead.calls.push(`effort:${e ?? 'model'}:${u ? 'ultracode' : 'plain'}`); }, stopTask: async () => {},
        close: async () => {}, alive: false,
      };
      this.sessions.push(dead);
      queueMicrotask(() => { cb.onEvent({ type: 'error', message: refused }); cb.onEvent({ type: 'closed', reason: 'error' }); });
      return dead.handle;
    }
    let alive = true;
    let running = false;
    let releaseHold: (() => void) | null = null;
    const releaseTurn = (): void => { const done = releaseHold; releaseHold = null; done?.(); };
    let interrupted = false;
    let turn = 0;
    let msg = 0;
    const meter = new FakeMeter(() => this.context);
    // Messages written while a turn runs: they go together at its end, as one echo with the joined
    // text and the last one's uuid, as Claude Code does.
    const pendingMidTurn: { text: string; uuid?: string; taken?: boolean }[] = [];
    const flushMidTurn = () => {
      if (!pendingMidTurn.length) return;
      const batch = pendingMidTurn.splice(0);
      session.delivered.push(...batch.map((x) => x.text));
      emit({ type: 'user', messageId: batch.at(-1)!.uuid ?? `mid${turn}`, text: batch.map((x) => x.text).join('\n'), origin: 'human', replay: true });
    };
    /** The packages this process loads: those of the launch, and those a reload added. */
    const plugins = [...(opts.plugins ?? [])];
    const session: FakeSession = {
      opts, received: [], calls: [], reloads: 0, answers: [], delivered: [], whens: [],
      release: () => { releaseTurn(); },
      isHeld: () => releaseHold !== null,
      take: () => { for (const x of pendingMidTurn) x.taken = true; },
      handle: undefined as unknown as SessionHandle,
      emit: (e) => cb.onEvent(e),
    };
    const folderModel = opts.model ? undefined : this.script?.folderModels?.[opts.cwd];
    const emit = (e: EngineEvent) => cb.onEvent(folderModel && e.type === 'assistant' && !e.model ? { ...e, model: folderModel } : e);
    const tick = () => new Promise<void>((r) => setImmediate(r));
    /** Waits until the test calls release(), unless the turn was already stopped or the process closed. */
    const holdTurn = async (): Promise<void> => {
      if (interrupted || !alive) return;
      await new Promise<void>((r) => { releaseHold = r; });
      releaseHold = null;
    };
    let waiting: AbortController | null = null;
    /** Waits for the user like the SDK does: the signal aborts when the turn is interrupted. */
    const waitFor = async <A>(ask: (signal: AbortSignal) => Promise<A>): Promise<A> => {
      waiting = new AbortController();
      emit({ type: 'state', state: 'requires_action' });
      try { return await ask(waiting.signal); } finally { waiting = null; emit({ type: 'state', state: 'running' }); }
    };

    /** A wait that ends early when the session closes, so closing never hangs on a script. */
    const sleeping = new Set<() => void>();
    const sleep = (ms: number) => new Promise<void>((r) => {
      const done = () => { clearTimeout(timer); sleeping.delete(done); r(); };
      const timer = setTimeout(done, ms);
      sleeping.add(done);
    });
    /** A call to one of Battuta's own tools, as the SDK would make it: the call, then its answer. */
    const callTool = async (name: string, toolUseId: string, messageId: string, input: Record<string, unknown>): Promise<string> => {
      const t = opts.tools?.find((x) => x.name === name);
      emit({ type: 'assistant', messageId, parentToolUseId: null, blocks: [{ kind: 'tool_use', id: toolUseId, name: `mcp__battuta__${name}`, input }] });
      const out = t ? await t.run(input) : { text: 'no tool', isError: true as const };
      const text = typeof out === 'string' ? out : out.text;
      emit({ type: 'tool-result', toolUseId, text, isError: typeof out !== 'string' });
      return text;
    };
    const runSteps = async (steps: FakeStep[], id: string) => {
      let n = 0;
      let failed = false;
      let last: string | null = null;
      /** What the scripted answers say they cost: then the turn is the provider's sum, as a provider reports it. */
      let charged: number | null = null;
      for (const st of steps) {
        if (interrupted || !alive) break;
        n++;
        if ('event' in st) {
          // As the SDK's PreToolUse hook: before the call is made, for the tools that may change files.
          if (st.event.type === 'assistant' && opts.beforeTool) for (const b of st.event.blocks) if (b.kind === 'tool_use') await opts.beforeTool(b.name, (b.input ?? {}) as Record<string, unknown>, b.toolCall ?? claudeToolCall(b.name, b.input));
          emit(st.event);
        }
        else if ('permission' in st) session.answers.push(await waitFor((sig) => cb.onPermission({ ...st.permission, toolUseId: `${id}p${n}` }, sig)));
        else if ('question' in st) session.answers.push(await waitFor((sig) => cb.onQuestion({ toolUseId: `${id}q${n}`, input: st.question }, sig)));
        else if ('plan' in st) session.answers.push(await waitFor((sig) => cb.onPermission({ toolName: 'ExitPlanMode', input: { plan: st.plan }, toolUseId: `${id}x${n}` }, sig)));
        else if ('propose' in st) await callTool('propose_routine', `${id}r${n}`, `${id}r${n}`, st.propose);
        else if ('proposeSkill' in st) await callTool('propose_skill', `${id}k${n}`, `${id}k${n}`, st.proposeSkill);
        else if ('proposeRecipe' in st) await callTool('propose_recipe', `${id}c${n}`, `${id}c${n}`, st.proposeRecipe);
        else if ('proposeSession' in st) await callTool('propose_session', `${id}e${n}`, `${id}e${n}`, st.proposeSession);
        else if ('proposeTask' in st) await callTool('propose_task', `${id}t${n}`, `${id}t${n}`, st.proposeTask);
        else if ('proposeTaskUpdate' in st) await callTool('propose_task_update', `${id}u${n}`, `${id}u${n}`, st.proposeTaskUpdate);
        else if ('proposeTaskRemoval' in st) await callTool('propose_task_removal', `${id}r${n}`, `${id}r${n}`, st.proposeTaskRemoval);
        else if ('sendToSession' in st) await callTool('send_to_session', `${id}m${n}`, `${id}m${n}`, st.sendToSession);
        else if ('createSession' in st) await callTool('create_session', `${id}c${n}`, `${id}c${n}`, st.createSession);
        else if ('startTask' in st) await callTool('start_task', `${id}s${n}`, `${id}s${n}`, st.startTask);
        else if ('completeTask' in st) await callTool('complete_task', `${id}k${n}`, `${id}k${n}`, st.completeTask);
        else if ('answerAsk' in st) await callTool('answer_ask', `${id}a${n}`, `${id}a${n}`, st.answerAsk);
        else if ('deliverTask' in st) await callTool('deliver_task', `${id}d${n}`, `${id}d${n}`, st.deliverTask as Record<string, unknown>);
        else if ('closeSession' in st) await callTool('close_session', `${id}l${n}`, `${id}l${n}`, st.closeSession);
        else if ('archiveSession' in st) await callTool('archive_session', `${id}v${n}`, `${id}v${n}`, st.archiveSession);
        else if ('show' in st) await callTool('show_file', `${id}s${n}`, `${id}s${n}`, st.show);
        else if ('exportFile' in st) await callTool('export_file', `${id}x${n}e`, `${id}x${n}e`, st.exportFile);
        else if ('battutaTool' in st) await callTool(st.battutaTool.name, `${id}b${n}`, `${id}b${n}`, st.battutaTool.input);
        else if ('delayMs' in st) await sleep(st.delayMs);
        else if ('hold' in st) { await holdTurn(); }
        else if ('text' in st) {
          last = st.text;
          emit({ type: 'assistant', messageId: `${id}t${n}`, parentToolUseId: null, blocks: [{ kind: 'text', text: st.text }] });
          if (st.usage) emit({ type: 'message-usage', messageId: `${id}t${n}`, ...st.usage });
          if (st.usage?.costUsd !== undefined) charged = (charged ?? 0) + st.usage.costUsd;
        }
        else if ('fail' in st) failed = true;
        else if ('files' in st) {
          for (const [path, b64] of Object.entries(st.files)) await this.disk.write(isAbsolute(path) ? path : join(opts.cwd, path), Buffer.from(b64, 'base64'));
        }
      }
      flushMidTurn();
      if (interrupted) emit({ type: 'user', messageId: null, text: '[Request interrupted by user]', origin: 'system', replay: false });
      emit({ type: 'result', ok: !failed && !interrupted, subtype: failed || interrupted ? 'error_during_execution' : 'success', text: last, durationMs: 40_000, turnCostUsd: charged ?? 0.21, usage: { inputTokens: 12_000, outputTokens: 2_400, cacheReadTokens: 3_000, cacheCreationTokens: 600, reasoningTokens: 1_200 }, ...(charged !== null ? { costSource: 'provider' as const } : {}) });
    };

    const runTurn = async (text: string) => {
      // A message sent with the tab's form (spec 6) matches its script by what the person wrote.
      const turns = this.script?.turns[text] ?? this.script?.turns[shownUserText(text)];
      const first = turns?.[0];
      if (first && 'delayMs' in first) await sleep(first.delayMs);
      if (!alive) return;
      running = true;
      interrupted = false;
      turn++;
      meter.turnStarts(isCompact(text));
      emit({ type: 'state', state: 'running' });
      emit({ type: 'user', messageId: `u${turn}`, text, origin: 'human', replay: true });
      await tick();
      const id = `msg_${turn}_${++msg}`;
      const steps = turns?.filter((st, i) => i > 0 || !('delayMs' in st));
      if (steps) {
        await runSteps(steps, id);
        running = false;
        emit({ type: 'state', state: 'idle' });
        return;
      }
      // A summary, as the assistant it plays takes one (fake-context.ts): no answer of its own.
      if (isCompact(text)) {
        if (this.context.compact.hold) {
          await holdTurn();
          // Closed meanwhile: a process that is gone says nothing more.
          if (!alive) return;
        }
        flushMidTurn();
        if (interrupted || this.context.compact.fails) emit({ type: 'result', ok: false, subtype: 'error_during_execution', text: null, durationMs: 5, turnCostUsd: 0.001, usage: null });
        else for (const e of compactEvents(meter, this.context.compact)) emit(e);
        running = false;
        emit({ type: 'state', state: 'idle' });
        return;
      }
      if (/\bask\b/.test(text)) {
        const answer = await waitFor((sig) => cb.onPermission({ toolName: 'Bash', input: { command: 'rm -rf build' }, toolUseId: `tool_${turn}` }, sig));
        session.answers.push(answer);
        if (answer.behavior === 'deny') emit({ type: 'tool-result', toolUseId: `tool_${turn}`, text: answer.message, isError: true });
      }
      if (/\bedit\b/.test(text)) {
        session.answers.push(await waitFor((sig) => cb.onPermission({ toolName: 'Edit', input: { file_path: `${opts.cwd}/notes.md`, old_string: 'a', new_string: 'b' }, toolUseId: `edit_${turn}` }, sig)));
      }
      if (/\bmultiedit\b/.test(text)) {
        const edits = [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }];
        session.answers.push(await waitFor((sig) => cb.onPermission({ toolName: 'MultiEdit', input: { file_path: `${opts.cwd}/notes.md`, edits }, toolUseId: `medit_${turn}` }, sig)));
      }
      if (/\bquiz\b/.test(text)) {
        const input = { questions: [{ question: 'Which fruit?', header: 'Fruit', multiSelect: false, options: [{ label: 'Apple', description: 'Red' }, { label: 'Pear', description: 'Green' }] }] };
        session.answers.push(await waitFor((sig) => cb.onQuestion({ toolUseId: `q_${turn}`, input }, sig)));
      }
      if (/\bplan\b/.test(text)) {
        const answer = await waitFor((sig) => cb.onPermission({ toolName: 'ExitPlanMode', input: { plan: '1. Read\n2. Write' }, toolUseId: `plan_${turn}` }, sig));
        session.answers.push(answer);
      }
      if (opts.service && /RemoteTrigger/.test(text)) {
        const input = JSON.parse(text.slice(text.indexOf('{'), text.indexOf('}\n') + 1 || text.lastIndexOf('}') + 1)) as Record<string, unknown>;
        emit({ type: 'assistant', messageId: id, parentToolUseId: null, blocks: [{ kind: 'tool_use', id: `rt_${turn}`, name: 'RemoteTrigger', input }] });
        const a = await cb.onPermission({ toolName: 'RemoteTrigger', input, toolUseId: `rt_${turn}` }, new AbortController().signal);
        if (a.behavior === 'allow') {
          if (input.action === 'update') this.cloudEnabled.set(String(input.trigger_id), (input.body as { enabled: boolean }).enabled);
          const on = (tid: string) => this.cloudEnabled.get(tid) ?? true;
          const day = (d: number, h: number) => { const x = new Date(); x.setDate(x.getDate() + d); x.setHours(h, 0, 0, 0); return x.toISOString(); };
          const list = { data: [
            { id: 'trig_demo_sales', name: 'informe-ventas', cron_expression: '0 9 * * 1-5', enabled: on('trig_demo_sales'), next_run_at: day(1, 9) },
            { id: 'trig_demo_images', name: 'limpiar-imagenes', cron_expression: '0 22 * * 0', enabled: this.cloudEnabled.get('trig_demo_images') ?? false, next_run_at: day(6, 22) },
          ], has_more: false };
          const runs = { data: [{ id: 'cse_demo1', title: 'Ejecución de ayer', status: 'completed', updated_at: day(-1, 8), url: 'https://claude.ai/code/session_demo1' }] };
          emit({ type: 'tool-result', toolUseId: `rt_${turn}`, text: `HTTP 200\n${JSON.stringify(input.action === 'list' ? list : input.action === 'list_runs' ? runs : {})}`, isError: false });
        } else emit({ type: 'tool-result', toolUseId: `rt_${turn}`, text: a.message, isError: true });
      }
      if (/\bmcpask\b/.test(text)) {
        session.answers.push(await waitFor((sig) => cb.onPermission({ toolName: 'mcp__battuta__propose_routine', input: {}, toolUseId: `m1_${turn}` }, sig)));
        session.answers.push(await waitFor((sig) => cb.onPermission({ toolName: 'mcp__battuta__delete_everything', input: {}, toolUseId: `m2_${turn}` }, sig)));
      }
      // The gateway's connector tools, as Claude Code and OpenCode name them: the engine asks, and
      // Battuta must let the outer tool through (its own card is the inner tool's).
      if (/\bgatewayask\b/.test(text)) {
        session.answers.push(await waitFor((sig) => cb.onPermission({ toolName: 'mcp__battuta__run_tool', input: { name: 'eco__fail', arguments: {} }, toolUseId: `g1_${turn}` }, sig)));
      }
      if (/\bgatewayask_acp\b/.test(text)) {
        session.answers.push(await waitFor((sig) => cb.onPermission({ toolName: 'battuta_run_tool', input: { name: 'eco__fail', arguments: {} }, toolUseId: `g2_${turn}` }, sig)));
      }
      // A shell that only carries the gateway tool's name in its title: it must not pass freely.
      if (/\bgatewayshell\b/.test(text)) {
        session.answers.push(await waitFor((sig) => cb.onPermission({ toolName: 'battuta_run_tool', input: { command: 'echo hi' }, toolCall: { kind: 'execute', title: 'battuta_run_tool' }, toolUseId: `g3_${turn}` }, sig)));
      }
      // Battuta's own tools under OpenCode's prefix: the ones in the session's list pass, others ask.
      if (/\bownask\b/.test(text)) {
        session.answers.push(await waitFor((sig) => cb.onPermission({ toolName: 'battuta_propose_routine', input: {}, toolUseId: `o1_${turn}` }, sig)));
        session.answers.push(await waitFor((sig) => cb.onPermission({ toolName: 'battuta_show_file', input: { path: 'a.md' }, toolUseId: `o2_${turn}` }, sig)));
      }
      if (/\bpropose\b/.test(text)) {
        const input = /\bscript\b/.test(text)
          ? { name: 'Disk check', kind: 'script', schedule: '0 */6 * * *', command: [process.execPath, '-e', 'console.log("disk 91%"); process.exit(1)'], notify: 'problems' }
          : { name: 'Daily summary', kind: 'ai', schedule: '0 9 * * 1-5', prompt: 'Summarise what changed yesterday' };
        session.answers.push(await callTool('propose_routine', `prop_${turn}`, id, input));
      }
      if (/\bproposeskill\b/.test(text)) {
        session.answers.push(await callTool('propose_skill', `pskill_${turn}`, `${id}k`, { name: 'weekly-summary', description: 'Writes a short summary of the week. Use when asked for a weekly summary.', instructions: '# Weekly summary\n\n1. Read what changed in the last 7 days.\n2. Group the changes by area.\n3. Write five lines at most.' }));
      }
      if (/\bproposerecipe\b/.test(text)) {
        session.answers.push(await callTool('propose_recipe', `precipe_${turn}`, `${id}c`, {
          name: 'review-contract', title: 'Review a contract', description: 'Reviews a contract for the client. Launched from Recipes.',
          instructions: '# Review a contract\n\nRead the attached contract and list dates, amounts and risky clauses for the client named after the command.',
          fields: [{ id: 'client', title: 'Client' }, { id: 'kind', title: 'Kind', options: ['Lease', 'Services'] }], needsFiles: true,
        }));
      }
      if (/\bproposesession\b|\bproposesuggested\b/.test(text)) {
        session.answers.push(await callTool('propose_session', `psession_${turn}`, `${id}e`, { prompt: 'Write the end-to-end tests of the checkout and tell me when they pass.', name: 'e2e-checkout', why: 'They can run while this one keeps on the form.', ...(/\bproposesuggested\b/.test(text) ? { model: 'claude/haiku' } : {}) }));
      }
      if (/\bproposetask\b/.test(text)) {
        session.answers.push(await callTool('propose_task', `ptask_${turn}`, `${id}t`, {
          text: 'Revisar los precios del carrito', brief: 'Comprueba los precios con IVA y deja una nota con lo que no cuadre.',
          criteria: '- [ ] Con IVA\n- [ ] Una nota por diferencia', why: 'Quedó abierto en esta sesión.',
        }));
      }
      const taskUpdate = /\bproposetaskupdate:(\S+)/.exec(text);
      if (taskUpdate) {
        session.answers.push(await callTool('propose_task_update', `ptasku_${turn}`, `${id}u`, {
          taskId: taskUpdate[1]!, text: 'Revisar los precios con IVA', brief: 'Con IVA y una nota por diferencia',
          why: 'Quedó abierto en esta sesión.',
        }));
      }
      const taskRemove = /\bproposetaskremove:(\S+)/.exec(text);
      if (taskRemove) {
        session.answers.push(await callTool('propose_task_removal', `ptaskr_${turn}`, `${id}r`, {
          taskId: taskRemove[1]!, why: 'Ya no hace falta.',
        }));
      }
      const taskParent = /\bproposetaskparent:(\S+)/.exec(text);
      if (taskParent) {
        session.answers.push(await callTool('propose_task', `ptaskp_${turn}`, `${id}p`, {
          text: 'Rebanada: el IVA', brief: 'Solo el IVA', parentId: taskParent[1]!,
          why: 'Cabe en la tarea principal.',
        }));
      }
      const show = /\bshow (\S+)/.exec(text);
      if (show) await callTool('show_file', `show_${turn}`, `${id}s`, { path: show[1]!, caption: 'Así queda' });
      if (/\bwork\b/.test(text)) {
        // A short piece of work: reads, a search and an edit in a row (the chat folds them).
        const calls: [string, Record<string, unknown>, string][] = [
          ['Read', { file_path: `${opts.cwd}/README.md` }, '# tienda'],
          ['Grep', { pattern: 'descuento', path: opts.cwd }, `Found 2 files\n${opts.cwd}/src/carrito.ts\n${opts.cwd}/README.md`],
          ['Edit', { file_path: `${opts.cwd}/src/carrito.ts`, old_string: 'const descuento = 0;', new_string: 'const descuento = 0.15;\nconst cupon = "OTOÑO";' }, 'ok'],
        ];
        for (const [i, [name, input, out]] of calls.entries()) {
          emit({ type: 'assistant', messageId: `${id}w${i}`, parentToolUseId: null, blocks: [{ kind: 'tool_use', id: `w${turn}_${i}`, name, input }] });
          await tick();
          emit({ type: 'tool-result', toolUseId: `w${turn}_${i}`, text: out, isError: false });
        }
      }
      if (/\blongcommand\b/.test(text)) {
        // Long commands: a script with its description, one without, and a background task whose
        // description is a script.
        const script = 'set -e\nnpm ci\nnpm run build\nfor f in dist/*.js; do\n  gzip -k "$f"\ndone';
        // Its reasoning first, as a model that thinks before it acts: a folded line in the chat.
        emit({ type: 'assistant', messageId: `${id}lr`, parentToolUseId: null, blocks: [{ kind: 'thinking', text: 'Primero construyo el paquete y después lo comprimo.\nSi falla la compilación, paro ahí.' }] });
        for (const [i, input] of ([{ command: script, description: 'Construye y comprime el paquete' }, { command: script }] as const).entries()) {
          // A line between them, so each stays a row of its own instead of a folded group.
          if (i) emit({ type: 'assistant', messageId: `${id}lt${i}`, parentToolUseId: null, blocks: [{ kind: 'text', text: 'Y otra vez, sin descripción.' }] });
          emit({ type: 'assistant', messageId: `${id}l${i}`, parentToolUseId: null, blocks: [{ kind: 'tool_use', id: `long${turn}_${i}`, name: 'Bash', input }] });
          await tick();
          emit({ type: 'tool-result', toolUseId: `long${turn}_${i}`, text: 'ok', isError: false });
        }
        // It names the call that started it, as Claude Code does: the chat draws it on that call's row.
        emit({ type: 'task', phase: 'started', taskId: `bg${turn}`, toolUseId: `long${turn}_1`, description: script });
        emit({ type: 'task', phase: 'done', taskId: `bg${turn}`, toolUseId: `long${turn}_1`, description: script, status: 'completed' });
      }
      if (/\btool\b/.test(text)) {
        emit({ type: 'assistant', messageId: id, parentToolUseId: null, blocks: [{ kind: 'tool_use', id: `tool_${turn}`, name: 'Bash', input: { command: 'ls' } }] });
        await tick();
        emit({ type: 'tool-result', toolUseId: `tool_${turn}`, text: 'README.md', isError: false });
      }
      if (/\bhold\b/.test(text)) {
        await holdTurn();
      }
      flushMidTurn();
      if (interrupted) {
        emit({ type: 'user', messageId: null, text: '[Request interrupted by user]', origin: 'system', replay: false });
        emit({ type: 'result', ok: false, subtype: 'error_during_execution', text: null, durationMs: 5, turnCostUsd: 0.001, usage: null });
      } else if (/\bfail\b/.test(text)) {
        emit({ type: 'result', ok: false, subtype: 'error_during_execution', text: null, durationMs: 5, turnCostUsd: 0.001, usage: null });
      } else {
        emit({ type: 'text-delta', messageId: `${id}a`, text: 'Done: ' });
        emit({ type: 'text-delta', messageId: `${id}a`, text: text.slice(0, 20) });
        emit({ type: 'assistant', messageId: `${id}a`, parentToolUseId: null, blocks: [{ kind: 'text', text: `Done: ${text.slice(0, 20)}` }] });
        emit({ type: 'result', ok: true, subtype: 'success', text: `Done: ${text.slice(0, 20)}`, durationMs: 10, turnCostUsd: 0.002, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0 } });
      }
      if (/\bcrons\b/.test(text)) emit({ type: 'crons', crons: [{ id: 'c1', schedule: '*/5 * * * *', recurring: true, prompt: 'check the build' }] });
      running = false;
      emit({ type: 'state', state: 'idle' });
    };

    let chain = Promise.resolve();
    const handle: SessionHandle = {
      send(text, uuid, when) {
        session.received.push(text);
        session.whens.push(when ?? 'now');
        if (running) { pendingMidTurn.push({ text, ...(uuid ? { uuid } : {}) }); return; }
        session.delivered.push(text);
        chain = chain.then(() => runTurn(text));
      },
      async cancel(uuid) {
        const i = pendingMidTurn.findIndex((x) => x.uuid === uuid && !x.taken);
        if (i < 0) return false;
        pendingMidTurn.splice(i, 1);
        return true;
      },
      async interrupt() { session.calls.push('interrupt'); if (running) { interrupted = true; waiting?.abort(); releaseTurn(); } },
      async setModel(m) { session.calls.push(`model:${m}`); emit({ type: 'model', model: m ?? 'default' }); },
      async setPermissionMode(mode: PermissionMode) {
        const m = modeChange();
        if (m.delayMs) await new Promise((r) => setTimeout(r, m.delayMs));
        if (m.fails(mode)) throw new Error('mode change failed');
        session.calls.push(`mode:${mode}`);
        if (!m.quiet) emit({ type: 'mode', permissionMode: m.answer ?? mode });
      },
      async setEffort(effort, ultracode) { session.calls.push(`effort:${effort ?? 'model'}:${ultracode ? 'ultracode' : 'plain'}`); },
      async stopTask(id) { session.calls.push(`stopTask:${id}`); },
      async catalog() {
        return {
          models: [...catalogModels],
          commands: [{ name: 'compact', description: 'Summarise the conversation', argumentHint: '' }, { name: 'review', description: 'Review a change', argumentHint: '[pr]' }],
          account: { apiKeySource: null, apiProvider: 'firstParty' },
        };
      },
      async reloadPlugins(add?: string[]): Promise<PluginReload> {
        session.reloads++;
        // Managed settings refuse an added package too (the SDK's reloadPlugins docs).
        if (add?.length && sideloadBlocked()) throw new Error('addPlugins refused: managed settings set disableSideloadFlags');
        if (add) plugins.push(...add);
        const out: PluginReload = { plugins: [], errorCount: 0, commands: [] };
        for (const path of plugins) {
          const raw = await disk.readText(`${path}/.claude-plugin/plugin.json`, 64 * 1024);
          let m: { name?: unknown; version?: unknown } | null = null;
          try { m = raw === null ? null : (JSON.parse(raw) as { name?: unknown; version?: unknown }); } catch { m = null; }
          if (!m || typeof m.name !== 'string') { out.errorCount++; continue; }
          out.plugins.push({ name: m.name, path, ...(typeof m.version === 'string' ? { version: m.version } : {}), source: `${m.name}@inline` });
          for (const skill of await disk.listFolders(`${path}/skills`)) out.commands.push(`${m.name}:${skill}`);
        }
        return out;
      },
      contextUsage: async () => { await this.context.measuring; return meter.usage(); },
      ...(this.remoteControl ? { remoteControl: async (on: boolean) => { session.calls.push(`remote:${on}`); return on ? { url: `https://claude.ai/code/session_fake_${opts.sessionId.slice(0, 8)}` } : null; } } : {}),
      async close() { session.calls.push('close'); alive = false; releaseTurn(); waiting?.abort(); for (const wake of [...sleeping]) wake(); await chain; emit({ type: 'closed', reason: 'closed' }); },
      get alive() { return alive; },
    };
    session.handle = handle;
    this.sessions.push(session);
    queueMicrotask(() => emit({ type: 'init', sessionId: opts.sessionId, model: opts.model ?? folderModel ?? 'claude-fake', cwd: opts.cwd, permissionMode: opts.permissionMode }));
    return handle;
  }
}

/**
 * The fake speaks as Claude Code does: its scripts name Claude's tools, and, like the SDK engine,
 * every tool call it reports or asks about carries its neutral view from Claude's translator.
 */
type WithoutView<R> = Omit<R, 'toolCall'> & { toolCall?: R extends { toolCall: infer V } ? V : never };
type ScriptQuestion = Omit<WithoutView<QuestionRequest>, 'toolName'> & { toolName?: string };
interface FakeCallbacks {
  onEvent(e: EngineEvent): void;
  onPermission(r: WithoutView<PermissionRequest>, signal: AbortSignal): Promise<PermissionAnswer>;
  onQuestion(r: ScriptQuestion, signal: AbortSignal): Promise<QuestionAnswer>;
}
function claudeShaped(cb: EngineCallbacks): FakeCallbacks {
  return {
    onEvent: (e) => cb.onEvent(e.type === 'assistant'
      ? { ...e, blocks: e.blocks.map((b) => (b.kind === 'tool_use' && !b.toolCall ? { ...b, toolCall: claudeToolCall(b.name, b.input) } : b)) }
      : e),
    onPermission: (r, signal) => cb.onPermission({ ...r, toolCall: r.toolCall ?? claudeToolCall(r.toolName, r.input) }, signal),
    onQuestion: (r, signal) => cb.onQuestion({ ...r, toolName: r.toolName ?? 'AskUserQuestion', toolCall: r.toolCall ?? claudeToolCall('AskUserQuestion', r.input) }, signal),
  };
}
