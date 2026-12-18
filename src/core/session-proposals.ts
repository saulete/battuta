import { z } from 'zod';
import type { BattutaTool } from '../engine/engine.ts';
import type { ChatInput } from '../shared/chat.ts';
import type { SessionDraft, SessionProposalView } from '../shared/api.ts';
import { proposalMark } from '../shared/proposal-cards.ts';
import { ASSISTANTS, savedAssistant, type AssistantId } from '../shared/assistants.ts';
import type { StoredProposal } from './proposal-store.ts';
import { EFFORTS, validModelRef, parseRef, canonicalClaudeModel, CLAUDE } from '../shared/models.ts';
import { LEVELS, type LevelId } from '../shared/levels.ts';
import { assistantFor, fitModelEffort, type ModelQuery } from './model-choice/index.ts';
import { PERMISSION_MODES } from './sessions-file.ts';
import { bypassAbove } from './team/index.ts';

/** A session that keeps proposing: its newest ones wait, the oldest go (as propose_skill). */
const MAX_PROPOSALS = 20;

/** The public shape of propose_session; `modelCandidates` is filled by Battuta after a loose name, never by the model. */
const SessionToolSchema = z.object({
  prompt: z.string().max(20_000),
  name: z.string().max(200).optional(),
  where: z.enum(['main', 'worktree']).optional(),
  why: z.string().max(500).optional(),
  /** A model or a loose name the coordinator suggests: only shown, the person chooses on the card. */
  model: z.string().max(300).optional(),
  /** The assistant it suggests; the card starts with it when it is ready. */
  assistant: z.enum(ASSISTANTS).optional(),
  /** The level it suggests (spec 6, phase 2), and the effort, fitted to the model. */
  level: z.enum(LEVELS).optional(),
  effort: z.enum(EFFORTS).optional(),
  /** The permission mode it suggests: never above the proposer's (`bypass-limit`). */
  permissionMode: z.enum(PERMISSION_MODES).optional(),
});

export const SessionArgsSchema = SessionToolSchema.extend({
  modelCandidates: z.array(z.object({ ref: z.string().max(300), source: z.enum(['favorite', 'default', 'level', 'catalog']), assistant: z.enum(ASSISTANTS).optional() })).max(50).optional(),
});

export type ProposeSessionError = 'invalid' | 'empty-prompt' | 'not-coordinator' | 'bad-model' | 'bypass-limit';

const ERRORS: Record<ProposeSessionError, string> = {
  'invalid': 'The proposal is not valid: `prompt` is text (up to 20,000 characters); `name` and `why` are short text; `where` is "main" or "worktree"; `assistant` is "claude-code" or "opencode"; `effort` is one of Battuta\'s levels; `permissionMode` is default, acceptEdits, plan, bypassPermissions or auto.',
  'empty-prompt': '`prompt` is empty: write the first message the new session starts with.',
  'not-coordinator': 'Only an open session of Battuta (not a routine\'s run) can propose a session that answers to it.',
  'bypass-limit': 'This session is not in «Bypass permissions»: it cannot suggest it for another one. Leave `permissionMode` out, or suggest a lower one.',
  'bad-model': '`model` is a model reference (`claude/<model>` or `<provider>/<model>`) or a loose name (letters, digits and . _ : @ [ ] / -), up to 160 characters; or left out.',
};

/** What every session is told (spec 6): another session for part of the work goes through the user. */
export const PROPOSE_SESSION_NOTE = 'To hand part of the work to another session that answers to this one (its answers reach you as messages), propose it with Battuta\'s tool propose_session (load it with ToolSearch "select:mcp__battuta__propose_session" if it is not loaded); the user launches it or not. Never launch sessions any other way.';

/**
 * A model reference this person can launch with, as the menus offer them: their default; one
 * of Claude's in the catalog the last session reported, by its value or the alias the menus show for
 * it (any, while no session has reported one); or one a configured provider lists (`null`: not
 * configured).
 */
export async function modelServedBy(ref: string, d: { defaultModel: string | null; claudeModels: readonly { value: string }[]; providerModels: (id: string) => Promise<string[] | null> }): Promise<boolean> {
  if (ref === d.defaultModel) return true;
  const { provider, model } = parseRef(ref);
  if (provider === CLAUDE) {
    const models = d.claudeModels;
    return !models.length || models.some((m) => m.value === model || canonicalClaudeModel(m.value, models) === model);
  }
  return (await d.providerModels(provider))?.includes(model) ?? false;
}

export interface SessionProposalsDeps {
  newId: () => string;
  now?: () => number;
  /**
   * Writes what waits to disk now, and rejects when it could not: «Lanzar» waits for the
   * proposal to be off the disk before launching, so a crash meanwhile never offers it again.
   */
  persist?: () => Promise<void>;
}

/** A proposal kept on disk could not be taken off it: nothing was launched. */
export class ProposalStoreError extends Error { constructor() { super('store-failed'); } }

/**
 * propose_session (spec 6): a session proposes another one that answers to it, and the user
 * launches it or not on its card. Kept on disk as it changes (proposal-store.ts), so a
 * restart brings it back with its card; one that does not come back (too old, its session gone, a
 * broken file) is drawn from the tool's mark as lost, and the user can ask for it again.
 */
export class SessionProposals {
  private readonly waiting = new Map<string, SessionProposalView>();
  /** Being launched now: a «Descartar» meanwhile keeps it out if the launch fails. */
  private readonly launching = new Map<string, { discarded: boolean }>();
  private readonly listeners: (() => void)[] = [];
  private readonly storedListeners: (() => void)[] = [];
  private readonly d: SessionProposalsDeps;

  constructor(d: SessionProposalsDeps) { this.d = d; }

  /** The list the page shows changed. */
  onChange(fn: () => void): void { this.listeners.push(fn); }
  /** What goes to disk changed (also when one is taken to be launched). */
  onStored(fn: () => void): void { this.storedListeners.push(fn); }
  private published(): void { for (const fn of this.listeners) fn(); }
  private storedChanged(): void { for (const fn of this.storedListeners) fn(); }
  private changed(): void { this.published(); this.storedChanged(); }

  /** What is kept on disk: every proposal still waiting. */
  stored(): StoredProposal[] {
    return [...this.waiting.values()].map((p) => ({ kind: 'session' as const, id: p.id, sessionId: p.sessionId, projectPath: p.projectPath, createdAt: p.createdAt, draft: { ...p.draft } }));
  }

  /**
   * Brings back what was kept on disk, with its id and its date, through the same checks
   * as a proposal: one a session could not have proposed is left out, as is an id already waiting.
   * Returns how many came back.
   */
  restore(entries: readonly StoredProposal[]): number {
    let n = 0;
    for (const e of entries) {
      if (e.kind !== 'session' || this.waiting.has(e.id)) continue;
      const draft = draftOf(e.draft);
      if (typeof draft === 'string') continue;
      this.waiting.set(e.id, { id: e.id, sessionId: e.sessionId, projectPath: e.projectPath, draft, createdAt: e.createdAt });
      n++;
    }
    if (n) this.changed();
    return n;
  }

  list(): SessionProposalView[] { return [...this.waiting.values()]; }

  /** A deleted proposer (or one let go): its proposals go with it. */
  dropForSession(sessionId: string): void {
    let any = false;
    for (const [id, p] of this.waiting) if (p.sessionId === sessionId) { this.waiting.delete(id); any = true; }
    if (any) this.changed();
  }
  proposal(id: string): SessionProposalView | null { return this.waiting.get(id) ?? null; }

  propose(sessionId: string, projectPath: string, args: unknown): SessionProposalView | ProposeSessionError {
    const draft = draftOf(args);
    if (typeof draft === 'string') return draft;
    const p: SessionProposalView = { id: this.d.newId(), sessionId, projectPath, draft, createdAt: this.d.now?.() ?? Date.now() };
    this.waiting.set(p.id, p);
    const mine = [...this.waiting.values()].filter((x) => x.sessionId === sessionId).sort((a, b) => a.createdAt - b.createdAt);
    for (const old of mine.slice(0, Math.max(0, mine.length - MAX_PROPOSALS))) this.waiting.delete(old.id);
    this.changed();
    return p;
  }

  /** Taken for «Lanzar»: it stops waiting only once the session is made (`launch` did not throw). */
  async accept<T>(id: string, launch: (p: SessionProposalView) => Promise<T>): Promise<{ proposal: SessionProposalView; result: T }> {
    const p = this.waiting.get(id);
    if (!p) throw new Error('not-found');
    // Taken out first: a second click meanwhile finds nothing, so one launch per proposal.
    this.waiting.delete(id);
    const state = { discarded: false };
    this.launching.set(id, state);
    try {
      // Off the disk before anything is launched: a crash after the launch never offers
      // it again. Not written: it stays waiting, here and on disk, and nothing is launched.
      if (this.d.persist) {
        try { await this.d.persist(); } catch (e) {
          console.error('proposals.json:', e);
          if (!state.discarded) this.waiting.set(id, p);
          // Tried again (it may work once the disk has room); nothing waits on it. Discarded meanwhile:
          // the page is told it no longer waits.
          this.changed();
          throw new ProposalStoreError();
        }
      } else this.storedChanged();
      const result = await launch(p);
      this.published();
      return { proposal: p, result };
    } catch (e) {
      if (e instanceof ProposalStoreError) throw e;
      if (!state.discarded) this.waiting.set(id, p);
      this.changed();
      throw e;
    } finally {
      this.launching.delete(id);
    }
  }

  discard(id: string): SessionProposalView {
    const p = this.waiting.get(id);
    if (!p) {
      const l = this.launching.get(id);
      if (l) l.discarded = true;
      throw new Error('not-found');
    }
    this.waiting.delete(id);
    this.changed();
    return p;
  }
}

/**
 * Battuta's tool propose_session (spec 6): offered to every session, since tools are fixed when the
 * process starts and a session may start coordinating halfway. The card goes in its chat.
 */
export function proposeSessionTool(
  proposals: SessionProposals,
  sessionId: string,
  who: () => { projectPath: string; open: boolean; routine: boolean; assistant?: AssistantId; permissionMode?: string } | null,
  note: (sessionId: string, input: ChatInput) => void,
  resolveModel?: (name: string, assistant?: AssistantId) => ModelQuery,
  serves?: (ref: string, assistant: AssistantId) => boolean,
): BattutaTool {
  return {
    name: 'propose_session',
    description: 'Proposes to the user a new Battuta session in this project that answers to this one: each answer it finishes reaches you as a message. The user sees it and launches it or not; nothing is launched by this call. `prompt`: the first message the new session starts with, complete enough to work alone. `name`: a short name for it. `where`: "main" (the project folder) or "worktree" (a new git worktree, so it never collides with a session working in main); leave it out to let Battuta choose as for a new session. `why`: one line on why another session. `model`: a model reference (`claude/<model>` or `<provider>/<model>`) or a loose name (`deepseek`, `opus`); a loose name is looked up in the favourites, the defaults and the cached catalog, and if several match the card shows them and chooses none. `assistant`: the assistant to suggest for it ("claude-code" or "opencode"); the card starts with it when it is ready, and the person can change it. `level`: the model level to suggest ("fast", "normal", "advanced" or "superior"); Superior is the most expensive and is never chosen by default. `effort`: the level to suggest, fitted to the model. `permissionMode`: the permission mode to suggest ("default", "acceptEdits", "plan", "bypassPermissions" or "auto"); the card starts with it and the person can change it; left out, the person\'s default. "bypassPermissions" only from a session that is in it, and only while Settings allow it (otherwise the card starts with the person\'s default and says so). The user chooses the model and the mode on the card.',
    shape: SessionToolSchema.shape,
    run: async (args) => {
      const a = SessionToolSchema.safeParse(args);
      if (!a.success) return { text: ERRORS['invalid'], isError: true };
      const w = who();
      if (!w || !w.open || w.routine) return { text: ERRORS['not-coordinator'], isError: true };
      if (bypassAbove(a.data.permissionMode, w.permissionMode ?? 'default')) return { text: ERRORS['bypass-limit'], isError: true };
      const proposer = savedAssistant(w.assistant);
      const resolved: { model?: string; assistant?: AssistantId; effort?: (typeof EFFORTS)[number]; modelCandidates?: { ref: string; source: 'favorite' | 'default' | 'level' | 'catalog'; assistant?: AssistantId }[] } = {};
      const given = a.data.model?.trim();
      if (given && validModelRef(given)) {
        if (a.data.assistant && serves && !serves(given, a.data.assistant)) return { text: `${a.data.assistant} does not serve ${given}. Ask for another model or leave the assistant out; it is not changed for another.`, isError: true };
        resolved.model = given;
        resolved.assistant = a.data.assistant;
        resolved.effort = a.data.effort;
      } else if (given) {
        if (!resolveModel) return { text: ERRORS['bad-model'], isError: true };
        const q = resolveModel(given, a.data.assistant);
        if (q.reason === 'assistant-model') return { text: `No model matching «${given}» is served by ${a.data.assistant}. Ask for another assistant or leave it out; it is not changed for another.`, isError: true };
        if (!q.candidates.length) return { text: `No model matches «${given}» in the favourites, the defaults or the cached catalog.`, isError: true };
        if (q.chosen) {
          resolved.model = q.chosen.ref;
          resolved.assistant = assistantFor(q.chosen, a.data.assistant, proposer);
          resolved.effort = a.data.effort ? fitModelEffort(a.data.effort, q.chosen.efforts) ?? undefined : undefined;
        } else {
          resolved.modelCandidates = q.candidates.map((c) => ({ ref: c.ref, source: c.source, ...(c.defaultFor ? { assistant: c.defaultFor } : c.assistants[0] ? { assistant: c.assistants[0] } : {}) }));
          resolved.assistant = a.data.assistant ?? proposer;
          resolved.effort = a.data.effort;
        }
      } else {
        resolved.assistant = a.data.assistant;
        resolved.effort = a.data.effort;
      }
      const p = proposals.propose(sessionId, w.projectPath, { ...args, ...resolved });
      if (typeof p === 'string') return { text: ERRORS[p], isError: true };
      note(sessionId, { type: 'session-proposal', id: p.id, draft: p.draft });
      return `The proposal is in front of the user, who launches it or not. Do not launch it any other way; tell the user in one line that it is waiting for their yes in Battuta. ${proposalMark(p.id)}`;
    },
  };
}

/** A session's proposal as it waits, from what the session sent (or what was kept on disk), or why not. */
function draftOf(args: unknown): SessionDraft | ProposeSessionError {
  const a = SessionArgsSchema.safeParse(args);
  if (!a.success) return 'invalid';
  const prompt = a.data.prompt.trim();
  if (!prompt) return 'empty-prompt';
  const model = a.data.model?.trim();
  const candidates = a.data.modelCandidates;
  // An exact reference is kept as it is; a loose name is resolved by the tool and becomes candidates.
  if (model && !validModelRef(model) && !candidates?.length) return 'bad-model';
  return {
    prompt,
    ...(a.data.name?.trim() ? { name: a.data.name.replace(/\s+/g, ' ').trim() } : {}),
    ...(a.data.where ? { where: a.data.where } : {}),
    ...(a.data.why?.trim() ? { why: a.data.why.trim() } : {}),
    ...(model && validModelRef(model) ? { model } : {}),
    ...(a.data.assistant ? { assistant: a.data.assistant } : {}),
    ...(a.data.level ? { level: a.data.level } : {}),
    ...(a.data.effort ? { effort: a.data.effort } : {}),
    ...(a.data.permissionMode ? { permissionMode: a.data.permissionMode } : {}),
    ...(candidates?.length ? { modelCandidates: candidates } : {}),
  };
}

/**
 * The assistant a proposed session starts with: the card's when it names one, else the one of
 * the session that proposed it; never the default of the moment, which may be another assistant.
 */
export function proposalAssistant(choice: { assistant?: AssistantId }, proposer: { assistant?: AssistantId }): AssistantId {
  return choice.assistant ?? savedAssistant(proposer.assistant);
}

/**
 * What a proposed session cannot start with, before it is made: another assistant than Claude
 * Code has no ultracode (a new worktree Battuta makes for it), and takes no model (it chooses), its own free models
 * or a provider that serves it. Claude Code's models are checked as before (`modelServedBy`), which
 * already refuses OpenCode's free models as not available.
 */
export function proposalChoiceProblem(assistant: AssistantId, choice: { model?: string; worktree?: string; ultracode?: boolean }, servesOpencode: (provider: string) => boolean): 'not-for-assistant' | 'assistant-model' | null {
  if (assistant === 'claude-code') return null;
  const provider = choice.model && validModelRef(choice.model) ? parseRef(choice.model).provider : null;
  if (choice.ultracode) return 'not-for-assistant';
  if (!choice.model) return null;
  if (!provider || provider === CLAUDE) return 'assistant-model';
  return provider === 'opencode' || servesOpencode(provider) ? null : 'assistant-model';
}
