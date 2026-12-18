import type { AssistantId } from '../shared/assistants.ts';
import type { Effort } from '../shared/events.ts';
import { onScale, parseRef, translateEffort, validModelRef } from '../shared/models.ts';
import type { OpencodeLevelsView } from '../system/opencode-models.ts';

/**
 * The effort levels Battuta knows a model of OpenCode's has: those its engine gave when a
 * session chose it, which win; otherwise the provider's, when its list says them. `known: false`: not
 * known (a model never chosen, a provider that does not say), so nothing is checked against it.
 * Known with no levels: the model takes no effort.
 */
export interface EffortSources {
  levels: () => Promise<OpencodeLevelsView>;
  /** The provider's list for that model: its levels and whether they are known; null when not listed. */
  providerEfforts: (provider: string, model: string) => Promise<{ known: boolean; efforts: string[] } | null>;
}

export async function opencodeEfforts(ref: string, d: EffortSources): Promise<{ known: boolean; levels: Effort[] }> {
  if (!validModelRef(ref)) return { known: false, levels: [] };
  const seen = await d.levels();
  if (ref in seen.models) {
    const levels = seen.models[ref];
    if (levels) return { known: true, levels };
    // It offered no effort for that model: known only once OpenCode gave levels for some model.
    if (seen.seen) return { known: true, levels: [] };
  }
  const { provider, model } = parseRef(ref);
  // OpenCode's own free models: only the engine says theirs.
  if (provider === 'opencode') return { known: false, levels: [] };
  const listed = await d.providerEfforts(provider, model).catch(() => null);
  return listed?.known ? { known: true, levels: onScale(listed.efforts) } : { known: false, levels: [] };
}

/**
 * The effort a routine or a proposed session of OpenCode is saved with: the level translated
 * to the model's own (as its engine would apply it), or refused when the model is known to take none.
 * Another assistant, no model or no effort, or levels not known: as given.
 */
export async function fitEffort(assistant: AssistantId | null | undefined, model: string | null | undefined, effort: Effort | null | undefined, d: EffortSources): Promise<{ effort: Effort | undefined } | { refused: true }> {
  if (assistant !== 'opencode' || !model || !effort) return { effort: effort ?? undefined };
  const { known, levels } = await opencodeEfforts(model, d);
  if (!known) return { effort };
  const fitted = translateEffort(effort, levels);
  return fitted ? { effort: fitted } : { refused: true };
}
