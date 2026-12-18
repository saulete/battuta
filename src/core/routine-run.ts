import { savedAssistant, type AssistantId } from '../shared/assistants.ts';
import type { Effort, PermissionMode } from '../shared/events.ts';
import type { LevelId } from '../shared/levels.ts';
import { runModel, type Routine } from './routines.ts';

/** What a routine's AI run is launched with: the same for a real run and for a clean trial. */
export interface AiRunLaunch {
  text: string;
  readable?: { path: string; folder: boolean }[];
  /** The recipe it launches, when it does: the session keeps it for its page's deliveries. */
  recipe?: { name: string; layer: string };
}

export interface AiRunOptions {
  cwd: string;
  text: string;
  readable?: { path: string; folder: boolean }[];
  /** The recipe it launches, when it does: the session keeps it for its page's deliveries. */
  recipe?: { name: string; layer: string };
  assistant: AssistantId;
  level?: LevelId;
  permissionMode: PermissionMode;
  model?: string;
  effort?: Effort;
  routineId: string;
  name: string;
}

/**
 * The options `sessions.create` gets for a routine's AI run (spec 6): the same function for a real
 * run and for «Probar», so a trial runs exactly as the routine will. A routine without a model takes
 * its level (its type's, else Por defecto); a recipe sends its launch text and its readable files.
 */
export async function aiRunOptions(
  r: Routine,
  cwd: string,
  o: { recipeLaunch: (r: Routine, cwd: string) => Promise<AiRunLaunch>; defaultModel: (assistant: AssistantId) => string | undefined },
): Promise<AiRunOptions> {
  const launched = r.recipe !== undefined ? await o.recipeLaunch(r, cwd) : { text: r.prompt ?? r.name };
  const model = runModel(r, o.defaultModel);
  return {
    cwd,
    text: launched.text,
    ...(launched.readable ? { readable: launched.readable } : {}),
    ...(launched.recipe ? { recipe: launched.recipe } : {}),
    assistant: savedAssistant(r.assistant),
    ...(r.level ? { level: r.level } : {}),
    permissionMode: r.permissionMode ?? 'default',
    ...(model ? { model } : {}),
    ...(r.effort ? { effort: r.effort } : {}),
    routineId: r.id,
    name: r.name,
  };
}

/**
 * The same options, or the reason the run must not create a session: its assistant is not ready
 * (Claude Code not installed or signed in, OpenCode without its program or a model) or its model
 * does not fit it. A blocked run is a failed run with its reason, never a session.
 */
export async function aiRunOptionsIfReady(
  r: Routine,
  cwd: string,
  o: { recipeLaunch: (r: Routine, cwd: string) => Promise<AiRunLaunch>; defaultModel: (assistant: AssistantId) => string | undefined },
  ready: readonly AssistantId[],
  fit: (assistant: AssistantId, model: string | undefined) => string | null,
): Promise<AiRunOptions> {
  const assistant = savedAssistant(r.assistant);
  const bad = fit(assistant, r.model);
  if (bad) throw new Error(r.model ? bad : 'assistant-not-ready');
  if (!ready.includes(assistant)) throw new Error('assistant-not-ready');
  return aiRunOptions(r, cwd, o);
}

/**
 * Whether a routine a session proposes is written with the proposer's assistant: an AI routine that
 * names none, never a change (`replaces`, which keeps its routine's own), and only while that assistant
 * is on: one turned off is never written into a new routine.
 */
export function writesProposer(a: { kind?: unknown; assistant?: unknown; replaces?: unknown }, proposer: string | undefined, on: (assistant: string) => boolean): proposer is string {
  return a.kind === 'ai' && !!proposer && a.assistant === undefined && a.replaces === undefined && on(proposer);
}

/**
 * The assistant a save or a trial of a routine's change keeps when the page names none: the routine's
 * own (Claude Code for one saved without), never the first ready. `routine`: the one a routine's link
 * names; else the one a change's draft holds (its `saved.id`); else the one the proposal applied in it
 * replaces (`replaces`); null: not a change.
 */
export function changeAssistant(routine: Pick<Routine, 'assistant'> | undefined, list: readonly Routine[], saved: unknown, replaces?: string): AssistantId | null {
  const savedId = (saved as { id?: unknown } | undefined)?.id;
  const r = routine ?? list.find((x) => x.id === savedId) ?? (replaces ? list.find((x) => x.id === replaces) : undefined);
  return r ? savedAssistant(r.assistant) : null;
}
