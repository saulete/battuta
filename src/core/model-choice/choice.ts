import { ASSISTANTS, type AssistantId } from '../../shared/assistants.ts';
import type { Effort } from '../../shared/events.ts';
import { parseRef, translateEffort } from '../../shared/models.ts';

/** Where a model a session named came from (spec 6, phase 1): a favourite, a default, a level, or a cached catalogue. */
export type ModelSource = 'favorite' | 'default' | 'level' | 'catalog';
export interface ModelCandidate { ref: string; source: ModelSource; assistants: AssistantId[]; defaultFor?: AssistantId; level?: string; efforts?: readonly string[] }
export interface ModelQuery {
  candidates: ModelCandidate[];
  /** The one to use without asking; null when the card has to show the candidates and choose none. */
  chosen: ModelCandidate | null;
  reason?: 'assistant-model' | 'ambiguous' | 'none';
}

export interface ModelQueryDeps {
  favorites: readonly string[];
  defaults: { model?: string; byAssistant?: Partial<Record<AssistantId, { model?: string | null }>> };
  /** References from the cached catalogue: Claude's last catalog and the active providers'. */
  catalog: readonly string[];
  /** The models the levels name, with the level each belongs to (spec 6, phase 2). */
  levelRefs?: readonly { ref: string; level: string }[];
  serves: (ref: string, assistant: AssistantId) => boolean;
  /** The levels the model takes, when known. */
  levels?: (ref: string) => readonly string[] | null;
}

const matches = (ref: string, needle: string): boolean =>
  ref.toLowerCase().includes(needle) || parseRef(ref).model.toLowerCase().includes(needle);

/**
 * A loose name ("deepseek") as a model: favourites and defaults first, one of them if it is also a
 * default; then, only when neither has it, the cached catalogue, where the card always asks. An
 * assistant that does not serve the result is said, never swapped for another.
 */
export function findModels(name: string, assistant: AssistantId | null, d: ModelQueryDeps): ModelQuery {
  const needle = name.trim().toLowerCase();
  const map = new Map<string, ModelCandidate>();
  const add = (ref: string, source: ModelSource, defaultFor?: AssistantId, level?: string): void => {
    if (!needle || !matches(ref, needle)) return;
    const assistants = ASSISTANTS.filter((a) => d.serves(ref, a));
    const efforts = d.levels?.(ref) ?? undefined;
    const prev = map.get(ref);
    if (!prev) map.set(ref, { ref, source, assistants, ...(defaultFor ? { defaultFor } : {}), ...(level ? { level } : {}), ...(efforts ? { efforts } : {}) });
    else {
      if (source === 'default') { prev.source = 'default'; if (level) prev.level = level; }
      else if (source === 'level' && prev.source === 'catalog') { prev.source = 'level'; prev.level = level; }
      if (defaultFor) prev.defaultFor = defaultFor;
      prev.assistants = assistants;
      if (efforts) prev.efforts = efforts;
    }
  };
  for (const ref of d.favorites) add(ref, 'favorite');
  if (d.defaults.model) add(d.defaults.model, 'default');
  for (const [a, e] of Object.entries(d.defaults.byAssistant ?? {})) if (e?.model) add(e.model, 'default', a as AssistantId);
  for (const x of d.levelRefs ?? []) add(x.ref, 'level', undefined, x.level);

  let candidates = [...map.values()];
  const before = candidates.length;
  if (assistant) candidates = candidates.filter((c) => c.assistants.includes(assistant));
  if (candidates.length) {
    const defaults = candidates.filter((c) => c.source === 'default');
    const chosen = candidates.length === 1 ? candidates[0]! : defaults.length === 1 ? defaults[0]! : null;
    return { candidates, chosen, ...(chosen ? {} : { reason: 'ambiguous' as const }) };
  }
  if (before) return { candidates: [], chosen: null, reason: 'assistant-model' };

  for (const ref of d.catalog) add(ref, 'catalog');
  candidates = [...map.values()];
  if (assistant) candidates = candidates.filter((c) => c.assistants.includes(assistant));
  return { candidates, chosen: null, ...(candidates.length ? { reason: 'ambiguous' as const } : { reason: 'none' as const }) };
}

/** The assistant a chosen candidate starts with: the one asked, its default's, the proposer's, or its own first. */
export function assistantFor(candidate: ModelCandidate, requested: AssistantId | undefined, proposer: AssistantId): AssistantId {
  if (requested) return requested;
  if (candidate.defaultFor) return candidate.defaultFor;
  if (candidate.assistants.includes(proposer)) return proposer;
  return candidate.assistants[0] ?? proposer;
}

/** The effort asked, as the model takes it (the nearest level); null when the model takes none. */
export function fitModelEffort(effort: Effort, levels: readonly string[] | undefined): Effort | null {
  return levels ? translateEffort(effort, levels) : effort;
}
