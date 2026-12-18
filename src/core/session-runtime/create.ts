/**
 * A new session (spec 5 and 6): the checks before anything is made (stopping, its coordinator, its
 * assistant, the level it is launched with, forbidden places, a folder and, for a worktree, git),
 * Battuta's own worktree made last and undone if a later check refuses, and its first message on
 * its way. Also a session that waits for its first message, the chat's row of what is changed, a
 * waiting session dropped whole, and Battuta's own lines in a chat.
 */
import { isAbsolute, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { nameFrom } from '../../shared/session-name.ts';
import type { Effort, PermissionMode } from '../../shared/events.ts';
import type { ChatInput } from '../../shared/chat.ts';
import { withOutcome } from '../../shared/proposal-cards.ts';
import { isDirectory } from '../../system/fsinfo.ts';
import { mainCheckout } from '../../system/git.ts';
import type { SessionRecord } from '../sessions-file.ts';
import { DEFAULT_ASSISTANT, type AssistantId } from '../../shared/assistants.ts';
import type { LevelId, LevelType } from '../../shared/levels.ts';
import { blank, storedRef, type SessionIo } from './core.ts';
import { SessionError } from './deps.ts';
import { limitsModelFor } from './project-limits.ts';
import { modelAllowed } from '../../shared/session-limits.ts';
import { coordinatorError, coordinatorState } from './parent.ts';
import type { SessionProcess } from './process.ts';

/** What creating a session uses of the session manager. */
export type CreateIo = Pick<SessionIo, 'd' | 'now' | 'live' | 'seen' | 'unanswered' | 'assistants' | 'save' | 'saveSoon' | 'saveSeen' | 'apply' | 'publishSummary' | 'ensureHandle' | 'writeOut'>;

/** What a new session is made with. */
export interface CreateOpts { cwd: string; text: string; permissionMode: PermissionMode; /** Claude Code unless said. */ assistant?: AssistantId; /** The level it is launched with (spec 6, phase 2), and the kind of piece. */ level?: LevelId; levelType?: LevelType; model?: string; effort?: Effort; ultracode?: boolean; worktree?: string; /** An existing worktree Battuta validated: cwd is its folder, this is its name. */ existingWorktree?: string; routineId?: string; /** The run of that routine it is (routines.json's Run.id), for its traces. */ routineRunId?: string; name?: string; parentId?: string; /** The turn of the coordinator that created it, for its first trace to link to. */ spawnedIn?: { traceId: string; spanId: string }; readable?: { path: string; folder: boolean }[]; /** A trial's mark: the session whose draft it runs and the trial's id. */ automation?: NonNullable<SessionRecord['automation']>; /** The coordinator's name, when the first message is its own (a proposed session). */ from?: string; /** Runs before the first turn goes out, with its folder ready (4B: the draft of what the session will create; «Nuevo flujo»: the flows already there, kept in its record). */ beforeFirstTurn?: (id: string) => Promise<void | Pick<SessionRecord, 'flowsAtStart' | 'flowDraft'>>; /** The recipe it was launched from (4B): its runs are listed on that recipe's page. */ recipe?: { name: string; layer: string }; /** What its box gets back if it never starts: the person's words, without the phrase of the kind. */ draftText?: string; /** Its first message has Battuta's context after the person's words (withBattutaContext). */ battutaContext?: true }

/**
 * Adds something of Battuta's own to a session's chat (a proposal and its outcome). How a
 * proposal ended is also written down, so its card says it after a restart.
 */
export function note(io: Pick<SessionIo, 'live' | 'apply' | 'saveSoon'>, id: string, input: ChatInput): void {
  const l = io.live.get(id);
  if (!l) return;
  io.apply(l, input);
  if (input.type === 'proposal-done' || input.type === 'skill-proposal-done' || input.type === 'session-proposal-done') {
    const sessionId = input.type === 'session-proposal-done' ? input.sessionId : undefined;
    l.record.proposalOutcomes = withOutcome(l.record.proposalOutcomes ?? [], { id: input.id, outcome: input.outcome, ...(sessionId ? { sessionId } : {}) });
    void io.saveSoon();
  }
}

export class SessionCreator {
  private readonly io: CreateIo;
  /** The process of each session: `stopping` and the forbidden places. */
  private readonly process: SessionProcess;

  constructor(io: CreateIo, process: SessionProcess) {
    this.io = io;
    this.process = process;
  }

  async create(opts: CreateOpts): Promise<string> {
    if (this.process.stopping || this.io.d.closedToNew?.()) throw new SessionError('stopping');
    // «Responde a» (spec 6): what setParent asks of a coordinator, now and, whole, after the awaits.
    if (opts.parentId) {
      const early = opts.routineId ? 'routine-run' : coordinatorState(this.io, opts.parentId);
      if (early) throw new SessionError(early);
    }
    if (!opts.text.trim()) throw new SessionError('empty-message');
    // An assistant only when it is on here, and never with what it cannot do (ultracode, by its capability;
    // a worktree it would create itself).
    // Not named (a page from before, a proposal, the API): the first assistant ready, Claude Code
    // when it is, so nothing changes for whoever uses it.
    const assistant = opts.assistant ?? this.io.d.defaultAssistant?.() ?? DEFAULT_ASSISTANT;
    if (!this.io.assistants.ready(assistant)) throw new SessionError('assistant-unavailable');
    // Named by the person (a model or a level), not Ajustes' default: a project's limits never swap it unasked.
    let explicit = !!opts.model;
    const resolved = this.io.d.resolveLaunch?.({ type: opts.levelType ?? (opts.routineId ? 'routine' : opts.recipe ? 'recipe' : opts.parentId ? 'proposal' : 'session'), assistant, model: opts.model ?? null, level: opts.level ?? null, effort: opts.effort ?? null, ultracode: opts.ultracode ?? null, permissionMode: opts.permissionMode });
    if (resolved) {
      if (resolved.reason === 'no-model' && resolved.explicit && resolved.skipped.length) throw new SessionError('model-unavailable');
      explicit = resolved.explicit;
      opts.model = resolved.model ?? undefined;
      opts.effort = resolved.effort ?? undefined;
      opts.ultracode = this.io.assistants.able(assistant, 'ultracode') && (resolved.ultracode || opts.ultracode === true);
      opts.level = resolved.level;
    }
    // A new worktree: Battuta makes it first (newWorktree), for any assistant, and the session starts
    // already inside. Without that way (a manager built without it, as in some tests: the app always
    // has it), every assistant is refused, never started in the project's folder instead, nor left to
    // make its own.
    if (opts.worktree && opts.existingWorktree) throw new SessionError('bad-folder');
    const battutaWorktree = !!opts.worktree && !!this.io.d.newWorktree;
    if ((opts.ultracode && !this.io.assistants.able(assistant, 'ultracode')) || (opts.worktree && !battutaWorktree)) throw new SessionError('not-for-assistant');
    if (!isAbsolute(opts.cwd)) throw new SessionError('bad-folder');
    // In or under a forbidden place, as given or through its links: never a session there.
    if (await this.process.inForbidden(opts.cwd)) throw new SessionError('forbidden');
    if (!(await isDirectory(opts.cwd))) throw new SessionError('bad-folder');
    // A worktree needs git: in a plain folder the session works in it (spec 6), never a launch that fails.
    if (opts.worktree && !(await mainCheckout(resolve(opts.cwd)))) throw new SessionError('not-a-repo');
    const id = this.io.d.newId();
    const at = this.io.now();
    const projectPath = this.io.d.projectOf ? await this.io.d.projectOf(resolve(opts.cwd)) : resolve(opts.cwd);
    // Its repository's main folder too: a worktree outside of a repository that lives in one.
    if (projectPath !== resolve(opts.cwd) && await this.process.inForbidden(projectPath)) throw new SessionError('forbidden');
    // A session of a project with limits: only with a model they allow, its assistant's; never pretended.
    // Ajustes' default gives way to the first they allow; a model the person named is kept or refused.
    const limits = (await this.io.d.projectLimits?.(projectPath)) ?? null;
    const fromDefault = !!limits?.models && !explicit;
    opts.model = limitsModelFor(this.io, assistant, limits, fromDefault ? undefined : opts.model);
    // The default's effort was for its own model.
    if (fromDefault) opts.effort = undefined;
    const record: SessionRecord = {
      id, projectPath, cwd: resolve(opts.cwd), name: nameFrom(opts.text), nameSource: 'first-message', assistant,
      permissionMode: opts.permissionMode, status: 'open', origin: 'battuta', totalCostUsd: 0, createdAt: at, updatedAt: at,
      peerMarked: true,
    };
    // A trial's mark goes before the first summary: the page never sees it as a normal session.
    if (opts.automation) record.automation = opts.automation;
    if (opts.battutaContext) record.battutaContext = true;
    // A model saved with a variant the provider answers 404 to is kept as its family alias.
    if (opts.model) record.model = storedRef(this.io, opts.model);
    if (opts.level) record.level = opts.level;
    // Its reserve keeps only what the limits allow.
    const chain = (resolved?.reservations ?? []).filter((m) => modelAllowed(m, limits?.models ?? null, (r) => storedRef(this.io, r)));
    if (chain.length) record.modelChain = chain;
    if (opts.effort) record.effort = opts.effort;
    if (opts.ultracode) record.ultracode = true;
    if (opts.worktree) record.worktree = opts.worktree;
    else if (opts.existingWorktree) record.worktree = opts.existingWorktree;
    // A routine's run (spec 6): an automatic session hanging from its routine.
    if (opts.routineId) { record.routineId = opts.routineId; record.origin = 'routine'; }
    if (opts.routineRunId) record.routineRunId = opts.routineRunId;
    // The recipe it was launched from (4B): its runs are listed on that recipe's page.
    if (opts.recipe) record.recipe = { name: opts.recipe.name, layer: opts.recipe.layer };
    if (opts.name) record.name = nameFrom(opts.name);
    // What Battuta attached to it, as absolute paths (read_document reads them); at most 50.
    const readable = (opts.readable ?? []).filter((x) => isAbsolute(x.path)).slice(0, 50).map((x) => ({ path: resolve(x.path), folder: x.folder }));
    if (readable.length) record.readable = readable;
    // Battuta's own worktree, after everything that can refuse first: the session works in it from
    // its first launch (its assistant is never asked to make one, nor let move there).
    const made = battutaWorktree ? await this.io.d.newWorktree!(record.cwd, opts.worktree!) : null;
    if (made) record.cwd = resolve(made.cwd);
    try {
      // Looked at again after the awaits above; from here it counts as working at once.
      if (this.process.stopping || this.io.d.closedToNew?.()) throw new SessionError('stopping');
      if (!this.io.assistants.ready(assistant)) throw new SessionError('assistant-unavailable');
      // The coordinator may have closed, started closing or gone outside meanwhile. Its project may be
      // another one: the new session still works in its own.
      const late = opts.parentId ? coordinatorError(this.io, record, opts.parentId) : null;
      if (late) throw new SessionError(late);
    } catch (e) {
      // Not made after all: neither is its worktree.
      if (made) await made.undo().catch((err: unknown) => console.error(`new session: its worktree ${record.cwd} was not undone: ${err instanceof Error ? err.message : String(err)}`));
      throw e;
    }
    if (opts.parentId) { record.parentId = opts.parentId; record.origin = 'child'; }
    // The turn that asked for it, as a link of its first trace (a span link: a parent cannot cross traces).
    if (opts.parentId && opts.spawnedIn) record.spawnedIn = opts.spawnedIn;
    const l = blank(record, 'starting', at);
    l.historyLoaded = true;
    // A new conversation: its record starts with it.
    l.logState = 'ok';
    this.io.live.set(id, l);
    if (resolved?.notice) note(this.io, id, { type: 'notice', text: resolved.notice });
    await this.io.save();
    this.io.publishSummary(l);
    // What the session is going to create exists before its first turn (4B): the assistant's proposal
    // lands in it. If it cannot be made, the turn is not spent: the error goes to the page.
    const kept = opts.beforeFirstTurn ? await opts.beforeFirstTurn(id) : undefined;
    if (kept?.flowsAtStart) { record.flowsAtStart = kept.flowsAtStart; await this.io.save(); }
    if (kept?.flowDraft) { record.flowDraft = kept.flowDraft; await this.io.save(); }
    void this.io.ensureHandle(l, false).then(
      (h) => {
        // Closed or archived while it was starting: the first message goes back to its box, never lost.
        if (l.ending || l.record.status !== 'open') { this.io.d.onDraft?.(id, opts.draftText ?? opts.text); return; }
        this.io.writeOut(l, h, opts.text, opts.from);
      },
      // It never started (a forbidden place, a provider without its key, any failure): the first
      // message goes back to its box, never lost.
      () => { this.io.d.onDraft?.(id, opts.draftText ?? opts.text); },
    );
    return id;
  }

  /**
   * A session of the person's that waits for its first message (spec 6, «Editar» of a routine, recipe
   * or skill that has no session of its own): it is listed and opened as any other, with nothing
   * started and nothing spent; the person's first message starts its assistant (`unstarted`). The same
   * checks as a new session, without a first message.
   */
  async createWaiting(opts: { cwd: string; permissionMode: PermissionMode; assistant?: AssistantId; name: string; battutaContext?: true; flowDraft?: { name?: string } }): Promise<string> {
    if (this.process.stopping || this.io.d.closedToNew?.()) throw new SessionError('stopping');
    // No assistant needs to be ready: nothing starts now, the form can be edited and saved without one,
    // and a first message to an assistant that is off says where it is turned on, as in any session.
    const assistant = opts.assistant ?? this.io.d.defaultAssistant?.() ?? DEFAULT_ASSISTANT;
    if (!isAbsolute(opts.cwd)) throw new SessionError('bad-folder');
    if (await this.process.inForbidden(opts.cwd)) throw new SessionError('forbidden');
    if (!(await isDirectory(opts.cwd))) throw new SessionError('bad-folder');
    const id = this.io.d.newId();
    const at = this.io.now();
    const projectPath = this.io.d.projectOf ? await this.io.d.projectOf(resolve(opts.cwd)) : resolve(opts.cwd);
    if (projectPath !== resolve(opts.cwd) && await this.process.inForbidden(projectPath)) throw new SessionError('forbidden');
    if (this.process.stopping || this.io.d.closedToNew?.()) throw new SessionError('stopping');
    // The model a new session of this assistant gets (its default in Ajustes, by level), chosen now as
    // `create` does: its first message starts it with that model, and an assistant that needs one
    // (OpenCode) never starts without it.
    const resolved = this.io.d.resolveLaunch?.({ type: 'session', assistant, model: null, level: null, effort: null, ultracode: null, permissionMode: opts.permissionMode });
    // A project held to a list of models: Ajustes' default gives way to the first it allows, as in
    // `create`. None it can run, or its limits unknown: its first message says why.
    const limits = await (this.io.d.projectLimits?.(projectPath) ?? Promise.resolve(null)).catch(() => null);
    let held: string | undefined;
    if (limits?.models) { try { held = limitsModelFor(this.io, assistant, limits, undefined); } catch { /* said at its launch */ } }
    const record: SessionRecord = {
      id, projectPath, cwd: resolve(opts.cwd), name: nameFrom(opts.name), nameSource: 'first-message', assistant,
      permissionMode: opts.permissionMode, status: 'open', origin: 'battuta', totalCostUsd: 0, createdAt: at, updatedAt: at,
      peerMarked: true, unstarted: true, ...(opts.battutaContext ? { battutaContext: true as const } : {}), ...(opts.flowDraft ? { flowDraft: opts.flowDraft } : {}),
    };
    if (held) {
      // The default's level and effort were for its own model; its reserve keeps only what is allowed.
      record.model = storedRef(this.io, held);
      const chain = (resolved?.reservations ?? []).filter((m) => modelAllowed(m, limits!.models, (r) => storedRef(this.io, r)));
      if (chain.length) record.modelChain = chain;
    } else {
      if (resolved?.model) record.model = storedRef(this.io, resolved.model);
      if (resolved?.model && resolved.level) record.level = resolved.level;
      if (resolved?.model && resolved.reservations.length) record.modelChain = resolved.reservations;
      if (resolved?.effort) record.effort = resolved.effort;
    }
    if (resolved?.ultracode && this.io.assistants.able(assistant, 'ultracode')) record.ultracode = true;
    const l = blank(record, 'idle', at);
    l.historyLoaded = true;
    l.logState = 'ok';
    this.io.live.set(id, l);
    await this.io.save();
    this.io.publishSummary(l);
    return id;
  }

  /**
   * The chat's row of what is being changed («Cambiar X»), without spending a turn. While the session
   * waits for its first message it is also kept in its record, so a restart shows it again (a Claude
   * Code session has no transcript yet).
   */
  noteChangeRow(id: string, text: string): void {
    const l = this.io.live.get(id);
    if (!l) return;
    const row = { id: randomUUID(), text: text.slice(0, 2000) };
    this.io.apply(l, { type: 'local-user', id: row.id, text: row.text, delivered: true });
    if (l.record.unstarted) {
      l.record.waitingRow = row;
      void this.io.saveSoon();
    }
  }

  /**
   * A session that still waits for its first message and holds nothing of the person's (no message
   * sent or queued, nothing typed in its box) goes, whole: nothing to keep, so not to the trash.
   * Anything else stays as it is. Whether it went.
   */
  async dropWaiting(id: string, o: { waitMs?: number } = {}): Promise<boolean> {
    const l = this.io.live.get(id);
    if (!l || !l.record.unstarted) return false;
    // A close still finishing is waited for a moment (`waitMs`); anything else busy keeps it.
    // A real clock: the sessions' own (`now`) may stand still in a test.
    const until = Date.now() + (o.waitMs ?? 0);
    while ((l.closing || l.ending) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    if (this.io.live.get(id) !== l || !l.record.unstarted || l.record.tried) return false;
    // Anything in its chat besides the row of what is changed (an error that says why it did not
    // start, a message of the person's) keeps it too.
    const row = l.record.waitingRow?.id;
    if (l.items.some((it) => !(it.kind === 'user' && it.id === row))) return false;
    if (l.handle || l.launching || l.closing || l.ending || l.removing) return false;
    if (l.queue.length > 0 || (this.io.d.draftOf?.(id) ?? '').trim()) return false;
    this.io.live.delete(id);
    this.io.seen.delete(id);
    this.io.unanswered.delete(id);
    await this.io.d.chatLog?.remove(id).catch(() => {});
    await this.io.save();
    await this.io.saveSeen();
    this.io.d.publish('session-removed', { id });
    return true;
  }
}
