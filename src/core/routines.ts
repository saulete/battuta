import { join } from 'node:path';
import { LEGACY_ASSISTANT, savedAssistant, type AssistantId } from '../shared/assistants.ts';
import type { LevelId } from '../shared/levels.ts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../system/store.ts';
import { parseCron, lastDue, nextRun } from '../shared/cron.ts';
import { isClaudeRef } from '../shared/models.ts';
import { RUN_FILES_MAX, type RunFile } from './run-results.ts';
import { NOTIFY, RunSchema, notifyFromDisk, notifyToDisk, proposalFromDisk, type Run } from './run-schema.ts';
export { NOTIFY, type Notify, type Run } from './run-schema.ts';
import { RunGoing, dueOutcome, mayMove, runsInWindow, type RunsWindow } from './routine-rules.ts';
export { RunGoing, dueOutcome } from './routine-rules.ts';
import { AcceptChoiceSchema, DraftSchema, NEW_ROUTINE_NOTIFY, PageChoiceSchema, PageDraftSchema, ProposalSchema, RoutineSchema, RunChoiceSchema, type PageDraft, type Proposal, type Routine, type RoutineMode, type RunChoice } from './routine-schema.ts';
export { AcceptChoiceSchema, DraftSchema, NEW_ROUTINE_NOTIFY, PageChoiceSchema, PageDraftSchema, ROUTINE_MODES, ROUTINE_NOTIFY_NOTE, RunChoiceSchema, routineRecipe, type PageDraft, type Proposal, type Routine, type RoutineMode, type RunChoice } from './routine-schema.ts';
import { MAX_ATTEMPTS, ScheduledSchema, SEND_TIMEOUT_MS, type Scheduled } from './routine-scheduled.ts';
import { approvedCode, codeCard, codeRefusal, rebound, scriptCode, type CodeView } from './routine-code.ts';
export { MAX_ATTEMPTS, SEND_TIMEOUT_MS, type Scheduled } from './routine-scheduled.ts';

const FileSchema = z.object({ version: z.literal(1), routines: z.array(z.unknown()).default([]), runs: z.array(z.unknown()).default([]), scheduled: z.array(z.unknown()).default([]), proposals: z.array(z.unknown()).default([]), broken: z.array(z.unknown()).default([]), damaged: z.object({ copy: z.string().max(4096), at: z.number() }).optional() });

/** «Crear» of a flow: the version already kept, and the id the routine takes (its version's rows name it). */
export interface FlowAccept { id: string; flow: NonNullable<Routine['flow']> }

/** What the look at a finished run gets: its folder, its window and what it printed or said. */
export interface RunLookInput { routine: Routine; run: Run; cwd: string; start: number; end: number; logPath?: string; message?: string }
export interface RunLookResult { files: RunFile[]; partial: boolean; said?: string }

export interface RoutineDeps {
  home: string;
  now?: () => number;
  /** Starts a session for an AI run in `cwd`; returns its id. */
  runAi: (r: Routine, runId: string, cwd: string) => Promise<string>;
  /** Runs a flow routine's run with this id over its stored version (wiring/flow-routines.ts); resolves when it ends or stays open. */
  runFlow?: (r: Routine, runId: string) => Promise<{ status: 'ok' | 'failed' | 'interrupted'; error?: string }>;
  /** Runs a script (no shell) in `cwd`, its output to a log; resolves when it ends. */
  runScript: (r: Routine, runId: string, cwd: string) => Promise<{ exitCode: number | null; logPath: string; durationMs: number; error?: string }>;
  /** A new worktree of the routine's project for one run (spec 6 «Dónde»); returns its folder. */
  newWorktree?: (r: Routine, runId: string) => Promise<string>;
  /** A script's run in a worktree ended: the usual rule of a closed worktree (spec 6). */
  afterWorktree?: (r: Routine, path: string) => Promise<void>;
  /** The mode a proposal without one gets: Auto if the model and the plan allow it, else Manual. */
  defaultMode?: (model: string | undefined) => RoutineMode;
  /** «Saltarse los permisos» is allowed in Ajustes (spec 6). */
  allowBypass?: () => boolean;
  /** What a finished run said and left; without it, runs keep only their status. */
  results?: (x: RunLookInput) => Promise<RunLookResult>;
  /** Sends a scheduled message to its session (resuming a closed one); throws on failure. */
  send: (sessionId: string, text: string) => Promise<void>;
  /** How long a scheduled message's send may take before it counts as failed (`SEND_TIMEOUT_MS`; tests). */
  sendTimeoutMs?: number;
  publish: (type: string, data: unknown) => void;
  /** Until when the plan limit holds (spec 6): AI runs and scheduled messages of Claude wait for it. */
  limitedUntil?: () => number | null;
  /**
   * Whether a session spends the Claude plan (spec 6): a scheduled message for another provider's
   * session does not wait for the limit. Without it, every session counts as Claude's.
   */
  isClaudeSession?: (sessionId: string) => boolean;
  /** The default model of each assistant, which a template without a model runs with: whether the plan limit holds it. */
  defaultModel?: DefaultModelOf;
  /** Nothing new may start (before a deploy or while stopping): what is due waits. */
  closedToNew?: () => boolean;
  /**
   * The Rutinas module is on. Off, no routine starts, as if paused (nothing missed is
   * run on turning it on again); scheduled messages still go, they are the chat's.
   */
  enabled?: () => boolean;
  /** A script's code as it is in `cwd` (program-code.ts `commandPrint`): bound when made, checked before each run. */
  codeOf?: (r: Routine, cwd: string) => Promise<CodeView | { error: string }>;
  /**
   * A routine with a recipe, before each AI run: checked against the recipe's form as it
   * is now. Something to say (a required field missing, an unknown recipe) and the run does not start.
   */
  check?: (r: Routine) => Promise<{ error: string; missing?: string[] } | null>;
  /**
   * Whether that model can run with that assistant: an error code when not (a model only
   * another assistant uses; OpenCode with no model), null when it can. Checked when a routine is made
   * and when its assistant or model change.
   */
  runFits?: (assistant: AssistantId, model: string | undefined) => string | null;
  /** That assistant is off in this Battuta: its runs do not start, and never with Claude Code instead. */
  assistantOff?: (assistant: AssistantId) => boolean;
  /**
   * The project, or its repository's main folder, is in or under a forbidden place (spec 6):
   * never saved as a routine's. A routine saved before this check stays, and its runs fail there.
   */
  placeForbidden?: (projectPath: string) => Promise<boolean>;
}

/** The default model each assistant takes now (Ajustes › Modelos), when it serves it; else its own (undefined). */
export type DefaultModelOf = (assistant: AssistantId, level?: LevelId) => string | undefined;

/** The model an AI run goes with: its own, or its level's (its type's, else Por defecto). */
export const runModel = (r: Pick<Routine, 'model' | 'template' | 'assistant' | 'level'>, defaultModel?: DefaultModelOf): string | undefined =>
  r.model ?? defaultModel?.(savedAssistant(r.assistant), r.level);

/**
 * Whether a routine's run spends the Claude plan, so its limit holds it (spec 6): an AI run Claude Code
 * starts with a Claude model (none is Claude's default). OpenCode never does, even without a model (its
 * free ones), nor a template whose default is another provider's.
 */
export const spendsClaudePlan = (r: Pick<Routine, 'kind' | 'model' | 'template' | 'assistant' | 'level'>, defaultModel?: DefaultModelOf): boolean =>
  r.kind === 'ai' && savedAssistant(r.assistant) === 'claude-code' && isClaudeRef(runModel(r, defaultModel));

/** How many runs each routine keeps (the oldest go first); Rutinas shows the last 20. */
export const RUNS_KEPT = 50;

export class Routines {
  private routines: Routine[] = [];
  private runs: Run[] = [];
  private scheduled: Scheduled[] = [];
  private proposals: Proposal[] = [];
  private broken: unknown[] = [];
  private damaged: { copy: string; at: number } | undefined;
  private lostAtStart = false;
  private readonly file: string;
  private readonly d: RoutineDeps;
  private saving: Promise<void> = Promise.resolve();
  private ticking = false;
  /** Since when ticks found Battuta closed to new work; null when open. */
  private heldSince: number | null = null;

  constructor(d: RoutineDeps) {
    this.d = d;
    this.file = join(d.home, 'routines.json');
  }

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  /**
   * Reads routines.json. Returns whether it was clean: readable and with no entry set aside now.
   * A caller that cleans up builder sessions on the strength of this list must not do it on a file
   * that lost routines (the sessions of those routines would look orphaned).
   */
  async load(): Promise<boolean> {
    let unreadable = false;
    this.lostAtStart = false;
    const kept: { copy?: string } = {};
    const f = await readJson(this.file, FileSchema, () => ({ version: 1 as const, routines: [], runs: [], scheduled: [], proposals: [], broken: [] }), { onBroken: (c) => { unreadable = true; kept.copy = c; } });
    // An entry that no longer fits is kept aside in the file, never dropped.
    this.broken = f.broken.slice(-200);
    // A copy from more than seven days ago is no longer a reason to distrust this list.
    this.damaged = f.damaged && Date.now() - f.damaged.at <= 7 * 864e5 ? f.damaged : undefined;
    let newBroken = false;
    const keep = <T>(schema: z.ZodType<T>, xs: unknown[], kind: string) => xs.flatMap((x) => { const r = schema.safeParse(x); if (!r.success) { this.broken.push({ kind, entry: x }); newBroken = true; } return r.success ? [r.data] : []; });
    this.routines = keep(RoutineSchema, f.routines.map(notifyFromDisk), 'routine');
    this.runs = keep(RunSchema, f.runs, 'run');
    this.scheduled = keep(ScheduledSchema, f.scheduled, 'scheduled');
    this.proposals = keep(ProposalSchema, f.proposals.map(proposalFromDisk), 'proposal');
    // What an older version set aside because it did not know a value (a routine or a proposal with
    // «si deja algo nuevo», before it was written as an older version reads it) comes back once it
    // fits; never twice.
    const aside = this.broken.length;
    this.broken = this.broken.filter((b) => {
      const { kind, entry } = (b ?? {}) as { kind?: unknown; entry?: unknown };
      const found = kind === 'routine' ? { schema: RoutineSchema, list: this.routines as { id: string }[], x: notifyFromDisk(entry) }
        : kind === 'run' ? { schema: RunSchema, list: this.runs as { id: string }[], x: entry }
        : kind === 'proposal' ? { schema: ProposalSchema, list: this.proposals as { id: string }[], x: proposalFromDisk(entry) }
        : null;
      const r = found?.schema.safeParse(found.x);
      if (!found || !r?.success) return true;
      if (found.list.some((x) => x.id === r.data.id)) return true;
      found.list.push(r.data as never);
      return false;
    });
    // Runs that ended before each kept its routine's setting: the one they ended under is the one the
    // routine has now, so a later change does not bring them up.
    for (const run of this.runs) if (!run.notify && run.status !== 'running' && run.status !== 'asked') { const n = this.routines.find((r) => r.id === run.routineId)?.notify; if (n) run.notify = n; }
    // A longer list from a version that kept more is cut, never set aside as broken.
    for (const r of this.runs) if (r.files && r.files.length > RUN_FILES_MAX) r.files = r.files.slice(0, RUN_FILES_MAX);
    // Battuta stopped while one was being sent: it may or may not have gone. Tried again, as one
    // more attempt: a message twice can be seen, a lost one cannot.
    for (const s of this.scheduled) if (s.sending) { delete s.sending; s.attempts += 1; s.lastError = 'interrupted'; }
    // Battuta stopped while a script ran: it was killed with it.
    // A flow's run is taken up at start instead (wiring/flow-routines.ts), and ends then.
    for (const r of this.runs) if (r.status === 'running' && !r.sessionId && this.routines.find((x) => x.id === r.routineId)?.kind !== 'flow') { r.status = 'failed'; r.error = 'interrupted'; }
    if (kept.copy) {
      // Written down so the next start knows too: a lost file must not make routines' sessions look
      // orphaned.
      this.damaged = { copy: kept.copy, at: Date.now() };
      this.lostAtStart = true;
    }
    // Written at once: what came back is no longer kept aside, and a new one stays written.
    if (this.broken.length < aside || newBroken || kept.copy) await this.changed();
    // Anything still set aside — now or by an earlier start — means this list may be missing a
    // routine: a cleanup on it would take that routine's session for an orphan.
    return !unreadable && !this.damaged && this.broken.length === 0;
  }

  /** The file itself could not be read at this start: its routines are unknown until a newer one reads it. */
  fileLostAtStart(): boolean {
    return this.lostAtStart;
  }

  /** The ids of the routines kept aside, now or by an earlier start: one of them may still exist. */
  keptAsideRoutineIds(): Set<string> {
    const ids = new Set<string>();
    for (const b of this.broken) {
      const e = b as { kind?: unknown; entry?: { id?: unknown } } | null;
      if (e?.kind === 'routine' && typeof e.entry?.id === 'string') ids.add(e.entry.id);
    }
    return ids;
  }

  /** routines.json was set aside whole on a recent start: none of its absences proves anything. */
  isDamaged(): boolean {
    return !!this.damaged;
  }

  /** Whether anything makes an absence untrustworthy: entries kept aside or a lost file, while fresh. */
  hasRoutinesAside(): boolean {
    return !!this.damaged || this.keptAsideRoutineIds().size > 0;
  }

  /**
   * After a restart, an AI run whose session is no longer working ended without a result: failed,
   * so it does not stay «running» for ever. `working` says whether that session still works.
   */
  async reconcile(working: (sessionId: string) => boolean): Promise<void> {
    let changed = false;
    for (const r of this.runs) {
      if ((r.status === 'running' || r.status === 'asked') && r.sessionId && !working(r.sessionId)) { r.status = 'failed'; r.error = 'interrupted'; this.skipsSeen(r.routineId, r.id); changed = true; }
    }
    if (changed) await this.changed();
  }

  view() {
    const now = this.now();
    return {
      // Worked out here, on the clock the routines run by: a page in another time zone would get them wrong.
      // `upcoming` is when it would run if it were not paused (the hour a paused row shows).
      // What its code was approved by stays here (codeCard): its files' prints are no tab's.
      routines: this.routines.map(({ code: _code, codeSeen: _seen, ...r }) => { const upcoming = nextRun(r.schedule, now); return { ...r, next: r.paused ? null : upcoming, upcoming, runs: this.runs.filter((x) => x.routineId === r.id).slice(-20) }; }),
      scheduled: [...this.scheduled].sort((a, b) => a.at - b.at),
      proposals: this.proposals.map((p) => ({ ...p, first: nextRun(p.draft.schedule, now) })),
      /** Runs that go to Te toca (spec 6 «Al terminar»). */
      attention: this.runs.filter((x) => !x.seen && !x.later && (x.status === 'failed' || x.status === 'asked' || x.status === 'skipped' || (x.status === 'ok' && this.wantsOk(x)))),
      /** Runs set aside in Te toca's «Para luego», newest first. */
      later: this.runs.filter((x) => !x.seen && x.later).sort((a, b) => b.at - a.at),
    };
  }

  /**
   * Whether a run that went fine goes to Te toca: by the setting it ended under (`run.notify`), «always»,
   * or «si deja algo nuevo» with something left.
   */
  private wantsOk(run: Run): boolean {
    const n = run.notify ?? this.routines.find((r) => r.id === run.routineId)?.notify;
    return n === 'always' || (n === 'files' && !!run.files?.length);
  }

  /** The setting a run ends under, kept with it. */
  private ended(run: Run): void {
    const n = this.routines.find((r) => r.id === run.routineId)?.notify;
    if (n) run.notify = n;
  }

  async add(input: Omit<Routine, 'id' | 'createdAt' | 'lastCheck' | 'paused' | 'rev'> & { paused?: boolean }, id: string = randomUUID()): Promise<Routine> {
    if (await this.d.placeForbidden?.(input.projectPath)) throw new Error('forbidden');
    return this.insert(input, id);
  }

  /** A new routine, its place already looked at. */
  private async insert(input: Omit<Routine, 'id' | 'createdAt' | 'lastCheck' | 'paused' | 'rev'> & { paused?: boolean }, id: string = randomUUID()): Promise<Routine> {
    const r = RoutineSchema.parse({ ...input, id, createdAt: this.now(), lastCheck: this.now() });
    if (r.kind === 'script') r.code = await scriptCode(this.d.codeOf, r, this.now());
    this.routines.push(r);
    await this.changed();
    return r;
  }

  /** An assistant and a model that go together, or the error that says why not. */
  private mustFit(assistant: AssistantId | undefined, model: string | undefined): void {
    const bad = this.d.runFits?.(savedAssistant(assistant), model);
    if (bad) throw new Error(bad);
  }

  async update(id: string, change: Partial<Pick<Routine, 'name' | 'kind' | 'prompt' | 'command' | 'schedule' | 'missed' | 'notify' | 'paused' | 'recipe' | 'flow' | 'projectPath'>> & { level?: Routine['level'] | null; model?: string | null; effort?: Routine['effort'] | null; permissionMode?: RoutineMode | null; where?: 'main' | 'worktree'; assistant?: AssistantId | null; rev?: number }, o: { approve?: boolean } = {}): Promise<void> {
    // Another project (spec 6): looked at before the version, which nothing awaited may come between.
    // Only an accepted proposal (`approve`) binds its code there; a move by hand binds nothing (routine-code.ts).
    if (change.projectPath !== undefined) await mayMove(this.routines.find((r) => r.id === id), change.projectPath, this.d.placeForbidden);
    const i = this.routines.findIndex((r) => r.id === id); if (i < 0) throw new Error('not-found');
    // The version the caller read, checked here, synchronously and right before the write: no other
    // change can slip between the check and the save (a proposal's or a small setting's has none).
    if (change.rev !== undefined && change.rev !== (this.routines[i]!.rev ?? 0)) throw new Error('rev-changed');
    const { rev: _rev, ...patch } = change;
    if (patch.permissionMode === 'bypassPermissions' && this.routines[i]!.permissionMode !== 'bypassPermissions' && !this.d.allowBypass?.()) throw new Error('bypass-off');
    // Resuming does not run what was missed while paused.
    const resumed = this.routines[i]!.paused && patch.paused === false;
    const next: Record<string, unknown> = { ...this.routines[i], ...patch, ...(resumed ? { lastCheck: this.now() } : {}) };
    // null clears a choice: Claude Code's default model, the model's own effort; Claude Code is no assistant written.
    for (const k of ['level', 'model', 'effort', 'assistant', 'permissionMode'] as const) if (next[k] === null) delete next[k];
    if (next.assistant === LEGACY_ASSISTANT) delete next.assistant;
    if (next.kind === 'ai' && ('assistant' in patch || 'model' in patch)) this.mustFit(next.assistant as AssistantId | undefined, next.model as string | undefined);
    // One more version at every change, small or from the tab: a save that read an older one is refused.
    next.rev = (this.routines[i]!.rev ?? 0) + 1;
    // A new command, or a routine that becomes a script, is bound to its code as it is now; else it keeps its approval (routine-code.ts).
    const before = this.routines[i]!;
    const r = this.routines[i] = RoutineSchema.parse(next);
    await rebound(this.d.codeOf, before, r, this.now(), o.approve);
    await this.changed();
  }

  /** The card of a script's code: what «Permitir» would bind and which files changed (routine-code.ts). */
  async codeCard(id: string) { const r = this.routines.find((x) => x.id === id); if (r?.kind !== 'script') throw new Error('not-found'); return codeCard(this.d.codeOf, r); }

  /** «Permitir» on the card of a script whose code changed: its code as the card showed it (`print`). */
  async approveCode(id: string, print: string): Promise<void> {
    const r = this.routines.find((x) => x.id === id);
    if (!r) throw new Error('not-found');
    r.code = await approvedCode(this.d.codeOf, r, print, this.now());
    await this.changed();
  }

  /** Eliminar: returns the routine, for Deshacer (spec 8). */
  async remove(id: string): Promise<Routine | null> {
    const r = this.routines.find((x) => x.id === id) ?? null;
    this.routines = this.routines.filter((x) => x.id !== id);
    await this.changed();
    return r;
  }

  async restore(r: Routine): Promise<void> {
    if (!this.routines.some((x) => x.id === r.id)) this.routines.push({ ...r, lastCheck: this.now() });
    await this.changed();
  }

  /**
   * «Lanzar ahora». With a run of it still going (running or waiting for an answer), refused unless
   * `force`: two tabs or a double click do not start two by mistake.
   */
  async runNow(id: string, force = false): Promise<Run> {
    const r = this.routines.find((x) => x.id === id);
    if (!r) throw new Error('not-found');
    if (this.d.closedToNew?.()) throw new Error('stopping');
    const going = this.going(r.id);
    if (going && !force) throw new RunGoing(going);
    return this.start(r, false);
  }

  /** The routine's latest run that is still going (running, or waiting for the user), if any. */
  private going(routineId: string): Run | undefined {
    return this.runs.findLast((x) => x.routineId === routineId && (x.status === 'running' || x.status === 'asked'));
  }

  /**
   * Due while its last run still goes: not started. One row per streak, its counter
   * growing, instead of a run (and a card) every minute.
   */
  private skip(r: Routine, going: Run): void {
    const now = this.now();
    const last = this.runs.findLast((x) => x.routineId === r.id);
    if (last?.status === 'skipped' && last.skippedFor === going.id) { last.skipped = (last.skipped ?? 1) + 1; last.lastSkipAt = now; return; }
    // Unseen: the streak shows once in Te toca (a run that asked and was set aside blocks it), and
    // later skips only count.
    this.runs.push({ id: randomUUID(), routineId: r.id, at: now, status: 'skipped', recovered: false, seen: false, skipped: 1, lastSkipAt: now, skippedFor: going.id, ...(going.sessionId ? { skippedSession: going.sessionId } : {}) });
    this.trimRuns(r.id);
  }

  /** The run an AI session is (the latest, for a session reopened by hand). */
  runOfSession(sessionId: string): Run | undefined {
    return this.runs.findLast((x) => x.sessionId === sessionId);
  }

  /**
   * «Para luego» of a run in «Para ver» (one that went fine); `false` is «Ya está»: out, and seen.
   * What waits for the person (failed, asking, skipped) is not set aside.
   */
  async setLater(runId: string, later: boolean): Promise<void> {
    const run = this.runs.find((x) => x.id === runId);
    if (!run) throw new Error('not-found');
    if (later && run.status !== 'ok') throw new Error('waits');
    if (later) run.later = true;
    else { delete run.later; run.seen = true; }
    await this.changed();
  }

  async markSeen(runId: string, seen: boolean): Promise<void> {
    const run = this.runs.find((x) => x.id === runId);
    if (run) { run.seen = seen; await this.changed(); }
  }

  /** «Arreglarla»: the run remembers the session that looks at it; a run still going has no fix. */
  async fixRun(id: string, sessionId: string): Promise<void> {
    const run = this.runs.find((x) => x.id === id);
    if (!run) throw new Error('not-found');
    if (run.status !== 'ok' && run.status !== 'failed') throw new Error('not-fixable');
    run.fix = { sessionId, at: this.now() };
    await this.changed();
  }

  /** An AI run's session changed: its run follows it (asked, finished, failed). */
  async onSession(sessionId: string, s: { asks: number; finished: boolean; ok: boolean | null; unseen: boolean; ended?: boolean; lastText?: string | null; /** Why it could not start, when known (its model gone). */ failed?: 'model-gone' }): Promise<void> {
    const run = this.runs.findLast((x) => x.sessionId === sessionId && (x.status === 'running' || x.status === 'asked' || !x.seen));
    if (!run) return;
    // Opening the run's chat, or «Listo» on its card, is seeing the run.
    if ((run.status === 'ok' || run.status === 'failed') && !s.unseen && !s.asks) {
      if (!run.seen) { run.seen = true; await this.changed(); }
      return;
    }
    if (run.status === 'ok' || run.status === 'failed') return;
    // Closed or deleted without a result (it could not start, or it was closed while asking): failed.
    const next = s.asks > 0 ? 'asked' : s.finished ? (s.ok === false ? 'failed' : 'ok') : s.ended ? 'failed' : 'running';
    if (next === run.status) return;
    run.status = next;
    // It ended: the card of the streak it held back goes (it said «la anterior sigue esperando»).
    if (next === 'ok' || next === 'failed') { this.skipsSeen(run.routineId, run.id); this.ended(run); }
    if (next === 'failed' && s.ok !== false) run.error = s.failed ?? 'ended';
    if (next !== 'running' && next !== 'asked') run.durationMs = this.now() - run.at;
    await this.changed();
    // It ended: what it said (its last message) and left, looked at once.
    if (next === 'ok' || next === 'failed') {
      const r = this.routines.find((x) => x.id === run.routineId);
      if (!r) return;
      const p = this.look(r, run, run.worktree ?? run.projectPath ?? r.projectPath, { message: s.lastText ?? undefined }).then((ok) => (ok ? this.changed() : undefined)).finally(() => this.looking.delete(sessionId));
      this.looking.set(sessionId, p);
      await p;
    }
  }

  private readonly looking = new Map<string, Promise<void>>();
  /** Waits for the look at an AI run's end, if one is under way (a worktree run closes after it). */
  async looked(sessionId: string): Promise<void> {
    await this.looking.get(sessionId);
  }

  /** «Lo que dijo y lo que dejó»: never fails the run, whatever the folder holds. */
  private async look(r: Routine, run: Run, cwd: string, x: { logPath?: string; message?: string }): Promise<boolean> {
    if (!this.d.results) return false;
    try {
      const got = await this.d.results({ routine: r, run, cwd, start: run.windowStart ?? run.at, end: this.now(), ...x });
      if (got.files.length) run.files = got.files.slice(0, RUN_FILES_MAX);
      if (got.partial) run.filesPartial = true;
      if (got.said) run.said = got.said.slice(0, 2000);
      return true;
    } catch (e) {
      console.error('run results:', e);
      return false;
    }
  }

  // — scheduled messages —

  async schedule(sessionId: string, text: string, at: number): Promise<Scheduled> {
    const s = ScheduledSchema.parse({ id: randomUUID(), sessionId, text, at, createdAt: this.now(), attempts: 0 });
    this.scheduled.push(s);
    await this.changed();
    return s;
  }

  async editScheduled(id: string, change: { text?: string; at?: number }): Promise<void> {
    const s = this.scheduled.find((x) => x.id === id);
    if (!s) throw new Error('not-found');
    if (s.sending) throw new Error('sending');
    Object.assign(s, ScheduledSchema.partial().parse(change), { attempts: 0, lastError: undefined });
    await this.changed();
  }

  async cancelScheduled(id: string): Promise<Scheduled | null> {
    const s = this.scheduled.find((x) => x.id === id) ?? null;
    // Already going: cancelling would not stop it, so it is refused and the page says so.
    if (s?.sending) throw new Error('sending');
    this.scheduled = this.scheduled.filter((x) => x.id !== id);
    await this.changed();
    return s;
  }

  async restoreScheduled(s: Scheduled): Promise<void> {
    if (!this.scheduled.some((x) => x.id === s.id)) this.scheduled.push(s);
    await this.changed();
  }

  /**
   * «Enviar ahora»: answered as soon as it is going out, not when it arrives; a send
   * that fails or does not come back in time says so in its row, as one sent by the clock.
   */
  async sendScheduledNow(id: string): Promise<void> {
    const s = this.scheduled.find((x) => x.id === id);
    if (!s) throw new Error('not-found');
    // A send past its time limit still under way counts as going out: not sent again meanwhile.
    if (s.sending || this.lateSends.has(s.id)) throw new Error('sending');
    this.track(this.deliver(s));
  }

  /** Scheduled messages being sent now, by the clock or by «Enviar ahora». */
  private readonly delivering = new Set<Promise<void>>();
  /**
   * Sends that did not come back within their time limit and are still under way, by scheduled
   * message. Until one settles, or a second time limit passes, that message is not
   * sent again: a retry alongside it could resume a closed session twice at once.
   */
  private readonly lateSends = new Map<string, Promise<void>>();
  /** Waits for the scheduled messages being sent now (tests). */
  async delivered(): Promise<void> {
    while (this.delivering.size) await Promise.all([...this.delivering]);
  }

  private track(delivery: Promise<void>): void {
    const p: Promise<void> = delivery.catch((e: unknown) => console.error('scheduled message:', e)).finally(() => this.delivering.delete(p));
    this.delivering.add(p);
  }

  /**
   * Sends one scheduled message once: marked «sending» and saved before the send; gone
   * when sent; back with one more attempt when it fails or does not come back in time. A
   * deleted session takes it with it.
   */
  private async deliver(s: Scheduled): Promise<void> {
    s.sending = true;
    await this.changed();
    const limit = this.d.sendTimeoutMs ?? SEND_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sending = Promise.resolve().then(() => this.d.send(s.sessionId, s.text));
    try {
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), limit);
        timer.unref?.();
      });
      await Promise.race([sending, late]);
      this.scheduled = this.scheduled.filter((x) => x.id !== s.id);
    } catch (e) {
      delete s.sending;
      if (e instanceof Error && e.message === 'not-found') this.scheduled = this.scheduled.filter((x) => x.id !== s.id);
      else { s.attempts += 1; s.lastError = e instanceof Error ? e.message : String(e); }
      if (e instanceof Error && e.message === 'timeout') this.waitForLate(s, sending, limit);
    } finally {
      clearTimeout(timer);
    }
    await this.changed();
  }

  /**
   * The send past its time limit is not cancelled (the engine has no way to): it is kept until it
   * settles, or until a second time limit passes, and the message is not sent again meanwhile. If
   * it gets there after all and the message is as it was (not edited, not going out again), it is
   * done: no duplicate. Otherwise a second copy can still go out: a duplicate can be seen, a loss
   * cannot.
   */
  private waitForLate(s: Scheduled, sending: Promise<void>, limit: number): void {
    const text = s.text;
    let forget: ReturnType<typeof setTimeout> | undefined;
    const settled: Promise<void> = sending.then(async () => {
      if (this.lateSends.get(s.id) !== settled) return;
      const now = this.scheduled.find((x) => x.id === s.id);
      if (now && !now.sending && now.text === text && now.lastError === 'timeout') {
        this.scheduled = this.scheduled.filter((x) => x.id !== s.id);
        await this.changed();
      }
    }, () => {}).finally(() => {
      clearTimeout(forget);
      if (this.lateSends.get(s.id) === settled) this.lateSends.delete(s.id);
    });
    forget = setTimeout(() => { if (this.lateSends.get(s.id) === settled) this.lateSends.delete(s.id); }, limit);
    forget.unref?.();
    this.lateSends.set(s.id, settled);
  }

  /** Scheduled messages of a session go with it when it is deleted (spec 6). */
  /** A proposal from a session (`propose_routine`): checked here, nothing created until accepted. */
  /**
   * Everything a proposal is checked by, without keeping it (spec 6): the builder's chat uses the same
   * checks before it writes the draft into its link, where nothing goes to the routines' proposals.
   */
  async checkDraft(projectPath: string, input: unknown): Promise<z.infer<typeof DraftSchema> | string> {
    const p = DraftSchema.safeParse(input);
    if (!p.success) return 'invalid';
    const d = p.data;
    if (!parseCron(d.schedule)) return 'bad-schedule';
    if (d.kind === 'ai' && !d.prompt?.trim() && !d.recipe) return 'needs-prompt';
    if (d.kind === 'script' && d.recipe) return 'invalid';
    if (d.kind === 'script' && !d.command?.length) return 'needs-command';
    // A flow: its folder, and nothing of the other kinds (it runs its stored copy, in main).
    if ((d.kind === 'flow') !== (d.flujo !== undefined)) return d.kind === 'flow' ? 'needs-flow' : 'invalid';
    if (d.kind === 'flow' && (d.prompt || d.command || d.recipe || d.where === 'worktree' || d.projectPath)) return 'invalid'; else if (d.projectPath && !d.replaces) return 'move-needs-routine';
    if (d.permissionMode === 'bypassPermissions' && !this.d.allowBypass?.()) return 'bypass-off';
    // A session changes only a routine of its own project.
    const target = d.replaces ? this.routines.find((r) => r.id === d.replaces && r.projectPath === projectPath) : undefined;
    if (d.replaces && !target) return 'unknown-routine';
    // A routine with steps changes only into another flow, and a flow never takes an AI or script routine's
    // place through a change: that is `converts`, which leaves the old one paused and can be undone.
    if (target && (target.kind === 'flow') !== (d.kind === 'flow')) return d.kind === 'flow' ? 'flow-replaces' : 'replaces-flow';
    // Never a routine in a forbidden place: the session is told now, not at «Crear».
    if (await this.d.placeForbidden?.(projectPath) || (d.projectPath && await this.d.placeForbidden?.(d.projectPath))) return 'forbidden';
    return d;
  }

  async propose(sessionId: string, projectPath: string, input: unknown, flow?: Pick<Proposal, 'cwd' | 'flowPrint'>): Promise<Proposal | string> {
    const checked = await this.checkDraft(projectPath, input);
    if (typeof checked === 'string') return checked;
    const d = checked;
    const x: Proposal = { id: randomUUID(), sessionId, projectPath, draft: d, createdAt: this.now(), ...flow };
    this.proposals = [...this.proposals.filter((o) => o.sessionId !== sessionId || o.draft.name !== d.name), x].slice(-50);
    await this.changed();
    return x;
  }

  /**
   * Battuta is closed to new work, or was at the clock's last look: what fell due goes
   * when it opens, on time (never «recuperada» nor skipped). Read only, for the calendar.
   */
  held(): boolean {
    return this.heldSince !== null || !!this.d.closedToNew?.();
  }

  run(id: string): Run | undefined {
    return this.runs.find((x) => x.id === id);
  }

  /**
   * Read only, for the calendar: the runs of [from, to) (a skipped streak counts while
   * it lasts), and for each routine how many runs it keeps and the oldest one, so the page can say
   * how far back its history goes. Nothing is changed or stored.
   */
  runsBetween(from: number, to: number): RunsWindow {
    return runsInWindow(this.runs, from, to);
  }

  proposal(id: string): Proposal | undefined {
    return this.proposals.find((x) => x.id === id);
  }

  /**
   * How the runs of a proposal will work, with what the user changed on the card (`choice`; null
   * clears a model or an effort): a script only has «where»; an AI routine without a mode gets the
   * default (Auto if the model and the plan allow it, else Manual).
   */
  /**
   * The name, schedule and text a proposal runs with: the card's when it changed them, else the
   * proposal's. A text only where there is one (an AI proposal without a recipe), and never blank.
   */
  edited(d: z.infer<typeof DraftSchema>, choice: Pick<z.infer<typeof RunChoiceSchema>, 'name' | 'schedule' | 'prompt'> = {}): { name: string; schedule: string; prompt: string | undefined } {
    if (choice.prompt !== undefined) {
      if (d.kind !== 'ai' || d.recipe) throw new Error('no-prompt');
      if (!choice.prompt.trim()) throw new Error('empty-prompt');
    }
    return { name: choice.name ?? d.name, schedule: choice.schedule ?? d.schedule, prompt: d.kind === 'ai' ? (choice.prompt?.trim() ?? d.prompt) : undefined };
  }

  settingsOf(p: Proposal, choice: z.infer<typeof RunChoiceSchema> = {}): RunChoice {
    const d = p.draft;
    const pick = <K extends 'model' | 'effort'>(k: K) => (choice[k] === null ? undefined : choice[k] ?? d[k]);
    const where = choice.where ?? d.where ?? 'main';
    if (d.kind !== 'ai') return { where: d.kind === 'flow' ? 'main' : where };
    const model = pick('model');
    const level = choice.level === null ? undefined : choice.level ?? d.level;
    const permissionMode = choice.permissionMode ?? d.permissionMode ?? this.d.defaultMode?.(model) ?? 'default';
    const effort = pick('effort');
    // The card's choice; untouched, what the proposal says (a change keeps its routine's assistant).
    const assistant = choice.assistant === null ? undefined : choice.assistant ?? d.assistant;
    return { ...(assistant && assistant !== LEGACY_ASSISTANT ? { assistant } : {}), ...(level ? { level } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), permissionMode, where };
  }

  /** «Crear»: the proposal becomes a routine of the session's project, run as the card says. */
  async accept(id: string, choice: z.infer<typeof AcceptChoiceSchema> = {}, flow?: FlowAccept): Promise<Routine> {
    const p = this.proposal(id);
    if (!p) throw new Error('not-found');
    // Taken out before anything is awaited: a second «Crear» meanwhile (a double click, another tab)
    // finds it gone. Whatever refuses it from here puts it back on its card.
    this.proposals = this.proposals.filter((x) => x.id !== id);
    try {
      return await this.acceptDraft(p, choice, undefined, flow);
    } catch (e) {
      if (!this.proposals.some((x) => x.id === p.id)) this.proposals.push(p);
      throw e;
    }
  }

  /**
   * The same «Crear» over a proposal in hand, without touching the list: the page's builder save
   * passes the proposal it built from the form (or the one it keeps), and nothing is left behind.
   */
  async acceptDraft(p: Proposal, choice: z.infer<typeof AcceptChoiceSchema> = {}, rev?: number, flow?: FlowAccept): Promise<Routine> {
    const d = p.draft;
    // A flow is created only with its version already kept (wiring/flow-routines.ts, publish.ts).
    if ((d.kind === 'flow') !== !!flow) throw new Error('flow-version');
    const parsed = AcceptChoiceSchema.parse(choice);
    const e = this.edited(d, parsed);
    const run = this.settingsOf(p, parsed);
    // A change neither the card nor the proposal says the assistant of keeps the routine's own.
    const replaced = d.replaces ? this.routines.find((r) => r.id === d.replaces) : undefined;
    const assistant = run.assistant ?? (parsed.assistant === undefined && d.assistant === undefined ? replaced?.assistant : undefined);
    this.mayRun(d.kind, run, assistant);
    // The recipe's values as filled on the card; what the card did not send stays as proposed.
    const recipe = d.recipe ? { ...d.recipe, ...(parsed.recipe ?? {}) } : undefined;
    // Looked at again on «Crear»: in a forbidden place it is refused.
    if (await Promise.resolve(this.d.placeForbidden?.(p.projectPath))) throw new Error('forbidden');
    const old = d.replaces ? this.routines.find((r) => r.id === d.replaces) : undefined;
    // The routine it changes was removed since it was proposed: refused, never a new one in its place.
    // A move only as a change of a routine: one stored without `replaces` (an older version's) makes nothing.
    if ((d.replaces || d.projectPath) && !old) throw new Error('not-found');
    if (old) {
      // What the new version does not say goes back to what routines ran with before (Manual, main).
      await this.update(old.id, { ...(d.projectPath && d.projectPath !== old.projectPath ? { projectPath: d.projectPath } : {}), flow: flow?.flow, assistant: assistant ?? null, name: e.name, schedule: e.schedule, recipe, prompt: e.prompt, command: d.kind === 'script' ? d.command : undefined, notify: parsed.notify ?? d.notify ?? old.notify, missed: parsed.missed ?? d.missed ?? old.missed, kind: d.kind, level: run.level ?? null, model: run.model ?? null, effort: run.effort ?? null, ...(run.permissionMode ? { permissionMode: run.permissionMode } : {}), where: run.where ?? 'main', ...(rev !== undefined ? { rev } : {}) }, { approve: true });
      if (d.kind === 'script') await this.update(old.id, { permissionMode: null, ...(rev !== undefined ? { rev: rev + 1 } : {}) });
      return this.routines.find((r) => r.id === old.id)!;
    }
    return this.insert({ ...(flow ? { flow: flow.flow } : {}), name: e.name, kind: d.kind, schedule: e.schedule, prompt: e.prompt, command: d.kind === 'script' ? d.command : undefined, projectPath: p.projectPath, notify: parsed.notify ?? d.notify ?? NEW_ROUTINE_NOTIFY, missed: parsed.missed ?? d.missed ?? 'once', ...run, ...(recipe ? { recipe } : {}) }, flow?.id);
  }

  /**
   * Whether a routine may run as chosen: «Saltarse los permisos» only if Ajustes allows it, a model of
   * its assistant, and that assistant on (after the model's check, so a pair that does not
   * go together says so first). The same for «Crear» on a card and from the page.
   */
  private mayRun(kind: Routine['kind'], run: RunChoice, assistant: AssistantId | undefined): void {
    if (run.permissionMode === 'bypassPermissions' && !this.d.allowBypass?.()) throw new Error('bypass-off');
    if (kind !== 'ai') return;
    this.mustFit(assistant, run.model);
    if (run.assistant && this.d.assistantOff?.(run.assistant)) throw new Error('assistant-off');
  }

  /**
   * «Nueva rutina» (spec 6): an AI routine made from the page, with the checks of «Crear» on a card.
   * Its place, recipe and project are looked at by the caller first (the wiring's checkRoutinePlace).
   */
  async create(draft: PageDraft, choice: z.infer<typeof PageChoiceSchema> = {}): Promise<Routine> {
    const d = PageDraftSchema.parse(draft);
    const parsed = PageChoiceSchema.parse(choice);
    const run = this.settingsOf({ id: 'page', sessionId: '', projectPath: d.projectPath, createdAt: this.now(), draft: { name: d.name, kind: 'ai', schedule: d.schedule, ...(d.prompt ? { prompt: d.prompt } : {}), ...(d.recipe ? { recipe: d.recipe } : {}) } }, parsed);
    this.mayRun('ai', run, run.assistant);
    if (await this.d.placeForbidden?.(d.projectPath)) throw new Error('forbidden');
    return this.insert({ name: d.name, kind: 'ai', schedule: d.schedule, ...(d.prompt ? { prompt: d.prompt } : {}), ...(d.recipe ? { recipe: d.recipe } : {}), projectPath: d.projectPath, notify: parsed.notify ?? NEW_ROUTINE_NOTIFY, missed: parsed.missed ?? 'once', ...run });
  }

  async discard(id: string): Promise<Proposal> {
    const p = this.proposal(id);
    if (!p) throw new Error('not-found');
    this.proposals = this.proposals.filter((x) => x.id !== id);
    await this.changed();
    return p;
  }

  async dropForSession(sessionId: string): Promise<number> {
    const before = this.scheduled.length;
    this.scheduled = this.scheduled.filter((x) => x.sessionId !== sessionId);
    const hadProposals = this.proposals.some((x) => x.sessionId === sessionId);
    this.proposals = this.proposals.filter((x) => x.sessionId !== sessionId);
    let runs = false;
    for (const r of this.runs) if (r.sessionId === sessionId && (r.status === 'running' || r.status === 'asked')) { r.status = 'failed'; r.error = 'ended'; r.seen = true; this.skipsSeen(r.routineId, r.id); runs = true; }
    if (this.scheduled.length !== before || hadProposals || runs) await this.changed();
    return before - this.scheduled.length;
  }

  /** Every 30 s: what is due goes. A routine missed while asleep runs once, marked «recuperada», or is skipped. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    // Closed to new work: nothing is marked as looked at. What became due goes when it
    // opens again, as on time (Battuta never slept, so not «recuperada» nor skipped); after a
    // restart instead, as a missed run with its routine's «missed» rule.
    if (this.d.closedToNew?.()) { this.heldSince ??= this.now(); return; }
    this.ticking = true;
    const starts: Promise<unknown>[] = [];
    try {
      const now = this.now();
      const wasHeld = this.heldSince !== null;
      this.heldSince = null;
      const limited = !!this.d.limitedUntil?.();
      // The plan limit is Claude's (spec 6): a message for another provider's session still goes.
      const holds = (sessionId: string) => limited && (this.d.isClaudeSession?.(sessionId) ?? true);
      for (const s of this.scheduled.filter((x) => x.at <= now && x.attempts < MAX_ATTEMPTS && !holds(x.sessionId))) {
        // Sent, cancelled, postponed, being sent by «Enviar ahora» meanwhile or its send
        // past the time limit still under way: not now.
        if (s.sending || this.lateSends.has(s.id) || !this.scheduled.includes(s) || s.at > now || s.attempts >= MAX_ATTEMPTS) continue;
        // Not waited for: a send that hangs never keeps the routines below from starting; its
        // «sending» mark keeps the next ticks from sending it again. A deleted session takes its
        // scheduled message with it; anything else tries again, a few times.
        this.track(this.deliver(s));
      }
      const off = this.d.enabled ? !this.d.enabled() : false;
      for (const r of this.routines) {
        // Under the plan limit a run that spends Claude's plan waits: it is due when the limit ends (once,
        // «recuperada», or skipped). OpenCode's, or another provider's model, is not held (spec 6).
        if (limited && !r.paused && spendsClaudePlan(r, this.d.defaultModel)) continue;
        const last = lastDue(r.schedule, r.lastCheck, now);
        r.lastCheck = now;
        if (r.paused || off || last === null) continue;
        const outcome = dueOutcome(r.missed, last, now, wasHeld);
        if (outcome === 'skip') continue;
        const going = this.going(r.id);
        if (going) { this.skip(r, going); continue; }
        // Not waited for here: a slow start (a big worktree) never holds the clock, so the routines due
        // after it start at their time, not late («recuperada») nor skipped. Its run is written before
        // `start` first waits, so a tick meanwhile finds it going and does not start it again.
        starts.push(this.start(r, outcome === 'recovered').catch((e: unknown) => console.error('routine start:', e)));
      }
      await this.changed();
    } finally {
      this.ticking = false;
    }
    // The clock never waits for it; who awaits a tick (tests) gets the starts it launched.
    await Promise.all(starts);
  }

  /** The skipped rows of a routine (those held back by `forRun`, or all) leave Te toca: what they said is over. */
  private skipsSeen(routineId: string, forRun?: string): void {
    for (const x of this.runs) if (x.routineId === routineId && x.status === 'skipped' && !x.seen && (forRun === undefined || x.skippedFor === forRun)) x.seen = true;
  }

  private async start(r: Routine, recovered: boolean): Promise<Run> {
    // A new run: no skipped row of it says the one before still waits any longer.
    this.skipsSeen(r.id);
    const run: Run = { id: randomUUID(), routineId: r.id, at: this.now(), status: 'running', recovered, seen: false, projectPath: r.projectPath };
    this.runs.push(run);
    this.trimRuns(r.id);
    await this.changed();
    const fail = (e: unknown) => { run.status = 'failed'; run.error = e instanceof Error ? e.message : String(e); return undefined; };
    // Skipping permissions needs the setting at every run, not only when it was created (spec 6).
    if (r.kind === 'ai' && r.permissionMode === 'bypassPermissions' && !this.d.allowBypass?.()) {
      fail(new Error('bypass-off'));
      await this.changed();
      return run;
    }
    // Its assistant off in this Battuta (Claude Code turned off too): it does not start, and never with
    // another one instead.
    if (r.kind === 'ai' && this.d.assistantOff?.(savedAssistant(r.assistant))) {
      fail(new Error('assistant-off'));
      await this.changed();
      return run;
    }
    // A recipe's run: its values against the form as it is now, before anything is made.
    const problem: { error: string; missing?: string[] } | null = r.kind === 'ai' && r.recipe !== undefined && this.d.check
      ? await this.d.check(r).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }))
      : null;
    if (problem) {
      fail(new Error(problem.error));
      // Within RunSchema's limits, so the run is never set aside on the next load.
      if (problem.missing?.length) run.missing = problem.missing.slice(0, 50).map((m) => m.slice(0, 200));
      await this.changed();
      return run;
    }
    // «Dónde: un worktree nuevo en cada ejecución»: made before the run, the main checkout untouched.
    let cwd = r.projectPath;
    if (r.where === 'worktree') {
      const path = this.d.newWorktree ? await this.d.newWorktree(r, run.id).catch(fail) : fail(new Error('no-worktree'));
      if (!path) { await this.changed(); return run; }
      run.worktree = path;
      cwd = path;
      run.windowStart = this.now();
    }
    if (r.kind === 'flow') {
      // Its run keeps this run's id in the data store; it ends here when the flow's run ends.
      void (this.d.runFlow ? this.d.runFlow(r, run.id) : Promise.reject(new Error('no-flows'))).then((x) => this.endFlowRun(run.id, x), (e: unknown) => this.endFlowRun(run.id, { status: 'failed', error: e instanceof Error ? e.message : String(e) }));
    } else if (r.kind === 'ai') {
      run.sessionId = await this.d.runAi(r, run.id, cwd).catch(fail);
    } else {
      // It runs only the code the person approved, as it is where it runs (routine-code.ts); else it fails and says why.
      void codeRefusal(this.d.codeOf, r, cwd).then((refused) => (refused ? Promise.reject(new Error(refused)) : this.d.runScript(r, run.id, cwd)))
        .then(async (x) => {
          run.exitCode = x.exitCode; run.logPath = x.logPath; run.durationMs = x.durationMs;
          run.status = x.exitCode === 0 ? 'ok' : 'failed';
          this.skipsSeen(r.id, run.id);
          this.ended(run);
          if (x.error) run.error = x.error;
          // Its status shows at once; the look may take a moment (a big folder).
          await this.changed();
          // Before the worktree's rule, which may take its folder to the trash.
          await this.look(r, run, cwd, { logPath: x.logPath });
        }, fail)
        .then(async () => { if (run.worktree) await this.d.afterWorktree?.(r, run.worktree).catch(() => {}); })
        .then(() => this.changed());
    }
    await this.changed();
    return run;
  }

  /** A flow's run ended (or could not start); one Battuta's closing left open stays running until a start takes it up. */
  async endFlowRun(runId: string, x: { status: 'ok' | 'failed' | 'interrupted'; error?: string }): Promise<void> {
    const run = this.runs.find((r) => r.id === runId);
    if (!run || run.status !== 'running' || x.status === 'interrupted') return;
    run.status = x.status;
    if (x.error) run.error = x.error.slice(0, 2000);
    run.durationMs = this.now() - run.at;
    this.skipsSeen(run.routineId, run.id);
    this.ended(run);
    await this.changed();
  }

  /**
   * A flow's run after a click that failed or stopped (a step after the click): a row of its own in the
   * routine's runs, failed and unseen, so it shows and asks for attention. A click's run that went
   * well leaves no row: sixty cards decided one by one are not sixty runs. A run of that id already
   * there is not added again.
   */
  async flowClickFailed(routineId: string, runId: string, error: string): Promise<void> {
    if (this.routines.some((r) => r.id === routineId) && !this.runs.some((r) => r.id === runId)) { this.runs.push({ id: runId, routineId, at: this.now(), status: 'running', recovered: false, seen: false }); this.trimRuns(routineId); }
    await this.endFlowRun(runId, { status: 'failed', error });
  }

  private trimRuns(routineId: string): void {
    const mine = this.runs.filter((x) => x.routineId === routineId);
    // What waits in «Para luego» is never cut: nothing leaves it but «Ya está».
    if (mine.length > RUNS_KEPT) { const drop = new Set(mine.filter((x) => !x.later || x.seen).slice(0, mine.length - RUNS_KEPT).map((x) => x.id)); this.runs = this.runs.filter((x) => !drop.has(x.id)); }
  }

  flush(): Promise<void> {
    return this.saving;
  }

  private changed(): Promise<void> {
    this.d.publish('routines', this.view());
    const data = { version: 1, routines: this.routines.map(notifyToDisk), runs: this.runs, scheduled: this.scheduled, proposals: this.proposals.map((p) => ({ ...p, draft: notifyToDisk(p.draft) })), broken: this.broken, ...(this.damaged ? { damaged: this.damaged } : {}) };
    this.saving = this.saving.then(() => writeJsonAtomic(this.file, data)).catch((e: unknown) => console.error('routines.json:', e));
    return this.saving;
  }
}