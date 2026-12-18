import type { ChatItem, RoutineDraft } from './chat.ts';
import { EFFORTS, validModelRef } from './models.ts';
import { ASSISTANTS, type AssistantId } from './assistants.ts';
import type { LevelId } from './levels.ts';
import type { Effort, PermissionMode } from './events.ts';
import type { RecipeDraft, SkillDraft } from './api.ts';

/** What a session proposes with propose_session (spec 6): the card starts from it. */
export interface SessionDraft {
  /** The first message it starts with. */
  prompt: string;
  name?: string;
  /** Where it works; left out, Battuta chooses as for a new session (spec 6). */
  where?: 'main' | 'worktree';
  why?: string;
  /** The level it suggests (spec 6, phase 2), and a concrete model, if it names one. */
  level?: LevelId;
  /** A model the proposing session suggests; the person chooses on the card. */
  model?: string;
  /** The assistant it suggests; the card starts with it when it is ready, and the person can change it. */
  assistant?: AssistantId;
  /** The effort it suggests; the card starts with it if the model takes it. */
  effort?: Effort;
  /**
   * The permission mode it suggests; the card starts with it while Ajustes allows it, and the
   * person can change it. Never «Saltarse los permisos» from a session that is not in it.
   */
  permissionMode?: PermissionMode;
  /** A loose name with several possibilities: the card shows them and chooses none. */
  modelCandidates?: { ref: string; source: 'favorite' | 'default' | 'level' | 'catalog'; assistant?: AssistantId }[];
}

/**
 * Proposals across a restart (spec 6). A proposal's card lives in Battuta's memory, not in
 * the conversation; Claude's transcript keeps only the call to Battuta's tool. So each propose_*
 * tool answers with a fixed mark carrying the proposal's id, and Battuta writes down in the
 * session's record how each proposal ended (an id and a word, never its text). When the chat is
 * rebuilt from the transcript, each call becomes its card again: with that outcome, or still
 * waiting (the page then shows its buttons if the proposal is still in Battuta, else «lost»).
 */

export type ProposalCardKind = 'proposal' | 'skill-proposal' | 'session-proposal';
export interface ProposalOutcome { id: string; outcome: 'created' | 'saved' | 'launched' | 'discarded'; sessionId?: string }

/** How many outcomes a session keeps: the oldest go first. */
export const MAX_OUTCOMES = 50;

const TOOLS: Record<string, ProposalCardKind> = {
  mcp__battuta__propose_session: 'session-proposal',
  mcp__battuta__propose_skill: 'skill-proposal',
  mcp__battuta__propose_recipe: 'skill-proposal',
  mcp__battuta__propose_routine: 'proposal',
};

/** What each kind of card can end as. */
const ENDS: Record<ProposalCardKind, ProposalOutcome['outcome'][]> = {
  'proposal': ['created', 'discarded'],
  'skill-proposal': ['saved', 'discarded'],
  'session-proposal': ['launched', 'discarded'],
};

/** Written at the end of a propose_* tool's answer; the same in every language. */
export const proposalMark = (id: string): string => `[proposal:${id}]`;
const MARK = /\[proposal:([A-Za-z0-9_-]{1,100})\]\s*$/;

type Tool = Extract<ChatItem, { kind: 'tool' }>;

/** The card a call to Battuta's tool makes, or null for any other tool. */
export const proposalToolKind = (name: string): ProposalCardKind | null => TOOLS[name] ?? null;

/** The proposal a call made: read only from the answer of a propose_* tool of Battuta that worked. */
export function markedProposalId(t: Tool): string | null {
  if (!proposalToolKind(t.name) || !t.result || t.result.isError) return null;
  return MARK.exec(t.result.text)?.[1] ?? null;
}

/** The card's id for a call that worked: its mark, or, from an older Battuta without one, the call's own. */
export function proposalCardId(t: Tool): string | null {
  if (!proposalToolKind(t.name) || !t.result || t.result.isError) return null;
  return markedProposalId(t) ?? `old:${t.id}`;
}

/** The outcome list with this one added (its id once, the newest last), capped. */
export function withOutcome(list: readonly ProposalOutcome[], o: ProposalOutcome): ProposalOutcome[] {
  const next = [...list.filter((x) => x.id !== o.id), o];
  return next.slice(Math.max(0, next.length - MAX_OUTCOMES));
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const opt = <K extends string>(key: K, v: unknown): { [P in K]?: string } => (typeof v === 'string' && v.trim() ? { [key]: v.trim() } as { [P in K]?: string } : {});

/** The draft the card shows, from what the session sent (only for showing: the live one comes from Battuta). */
function draftOf(kind: ProposalCardKind, name: string, input: unknown): Pick<Extract<ChatItem, { kind: 'proposal' }>, 'routine'> | Pick<Extract<ChatItem, { kind: 'skill-proposal' }>, 'skill'> | Pick<Extract<ChatItem, { kind: 'session-proposal' }>, 'draft'> {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  if (kind === 'session-proposal') {
    const candidates = (Array.isArray(i.modelCandidates) ? i.modelCandidates : []).flatMap((c) => {
      if (!c || typeof c !== 'object') return [];
      const x = c as Record<string, unknown>;
      if (typeof x.ref !== 'string' || !validModelRef(x.ref) || (x.source !== 'favorite' && x.source !== 'default' && x.source !== 'catalog')) return [];
      return [{ ref: x.ref, source: x.source as 'favorite' | 'default' | 'catalog', ...(typeof x.assistant === 'string' && (ASSISTANTS as readonly string[]).includes(x.assistant) ? { assistant: x.assistant as SessionDraft['assistant'] } : {}) }];
    });
    const draft: SessionDraft = { prompt: str(i.prompt).trim(), ...opt('name', i.name), ...(i.where === 'main' || i.where === 'worktree' ? { where: i.where } : {}), ...opt('why', i.why), ...(typeof i.model === 'string' && validModelRef(i.model.trim()) ? { model: i.model.trim() } : {}), ...(typeof i.assistant === 'string' && (ASSISTANTS as readonly string[]).includes(i.assistant) ? { assistant: i.assistant as SessionDraft['assistant'] } : {}), ...(typeof i.effort === 'string' && (EFFORTS as readonly string[]).includes(i.effort) ? { effort: i.effort as SessionDraft['effort'] } : {}), ...(candidates.length ? { modelCandidates: candidates } : {}) };
    return { draft };
  }
  if (kind === 'skill-proposal') {
    const skill: SkillDraft = { name: str(i.name), description: str(i.description), instructions: str(i.instructions), replaces: false, ...opt('why', i.why) };
    if (name === 'mcp__battuta__propose_recipe') {
      const fields = (Array.isArray(i.fields) ? i.fields : [])
        .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object' && typeof (f as { id?: unknown }).id === 'string' && typeof (f as { title?: unknown }).title === 'string')
        .map((f) => ({ id: f.id as string, title: f.title as string, ...opt('description', f.description) }));
      const recipe: RecipeDraft = { ...opt('title', i.title), fields, needsFiles: i.needsFiles === true, modelMayUse: i.modelMayUse === true };
      skill.recipe = recipe;
    }
    return { skill };
  }
  const one = <T extends string>(v: unknown, of: readonly T[]): T | undefined => (of.includes(v as T) ? v as T : undefined);
  const pick = <K extends string, V>(key: K, v: V | undefined): { [P in K]?: V } => (v === undefined ? {} : { [key]: v } as { [P in K]?: V });
  const r = i.recipe && typeof i.recipe === 'object' && typeof (i.recipe as { name?: unknown }).name === 'string' ? i.recipe as RoutineDraft['recipe'] : undefined;
  const routine: RoutineDraft = {
    name: str(i.name), kind: i.kind === 'script' ? 'script' : 'ai', schedule: str(i.schedule),
    ...opt('prompt', i.prompt), ...(Array.isArray(i.command) && i.command.every((c) => typeof c === 'string') ? { command: i.command as string[] } : {}),
    ...pick('notify', one(i.notify, ['problems', 'files', 'always'] as const)), ...pick('missed', one(i.missed, ['once', 'skip'] as const)), ...opt('replaces', i.replaces),
    ...opt('model', i.model), ...pick('effort', one(i.effort, ['low', 'medium', 'high', 'xhigh', 'max'] as const)),
    ...pick('permissionMode', one(i.permissionMode, ['default', 'acceptEdits', 'auto', 'bypassPermissions'] as const)), ...pick('where', one(i.where, ['main', 'worktree'] as const)),
    ...opt('why', i.why), ...opt('tested', i.tested), ...(i.sends === true ? { sends: true } : {}), ...pick('recipe', r),
  };
  return { routine };
}

/**
 * The chat with each propose_* call that worked followed by its card, when the chat does not have
 * it yet (it was rebuilt from the transcript). `restored`: «transcript» when the call carries its
 * mark, «old» when it comes from a Battuta that did not write one (it can only say it no longer
 * waits; never for a routine, whose proposal may still wait). Only the main conversation's calls,
 * which is what the history reads.
 */
export function restoreProposalCards(items: readonly ChatItem[], outcomes: readonly ProposalOutcome[]): ChatItem[] {
  const have = new Set(items.filter((i) => i.kind === 'proposal' || i.kind === 'skill-proposal' || i.kind === 'session-proposal').map((i) => i.id));
  const ends = new Map(outcomes.map((o) => [o.id, o]));
  const out: ChatItem[] = [];
  for (const it of items) {
    out.push(it);
    if (it.kind !== 'tool' || it.parentToolUseId) continue;
    const kind = proposalToolKind(it.name);
    const id = proposalCardId(it);
    if (!kind || !id || have.has(id)) continue;
    const marked = !id.startsWith('old:');
    // A routine's proposal is kept on disk: one from an older Battuta may still wait, at the end of
    // the chat; its call stays as it was rather than a second card that says it no longer waits.
    if (!marked && kind === 'proposal') continue;
    have.add(id);
    const end = marked ? ends.get(id) : undefined;
    const known = end && ENDS[kind].includes(end.outcome) ? end : undefined;
    out.push({
      kind, id, ...draftOf(kind, it.name, it.input),
      status: known?.outcome ?? 'waiting',
      ...(known?.sessionId && kind === 'session-proposal' ? { sessionId: known.sessionId } : {}),
      restored: marked ? 'transcript' : 'old',
    } as ChatItem);
  }
  return out;
}
