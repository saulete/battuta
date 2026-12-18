import type { AssistantId } from '../../shared/assistants.ts';
import { parseRef, refOf, CLAUDE } from '../../shared/models.ts';
import type { Settings } from '../prefs.ts';
import type { Providers } from '../providers/index.ts';
import { findModels, type ModelQuery } from './choice.ts';
import { levelRefs } from '../levels/index.ts';

/** Whether that assistant serves that model here: the same rule for the migration, the route and a loose name. */
export const assistantServesFor = (providers: Providers) => (ref: string, a: AssistantId): boolean => {
  const { provider } = parseRef(ref);
  return provider === CLAUDE ? a === 'claude-code' : providers.serves(provider, a);
};

/**
 * The loose-name lookup with the person's favourites and defaults and the cached catalog: Claude's
 * last catalog plus the active providers' lists, read on each lookup so one the catalog gains is
 * seen without a restart. No provider is asked here; an empty cache is empty.
 */
export function modelQueryFor(providers: Providers, claudeModels: () => readonly { value: string; efforts: readonly string[] }[], settings: Settings, serves: (ref: string, a: AssistantId) => boolean): (name: string, assistant?: AssistantId) => ModelQuery {
  return (name, assistant) => {
    const models = claudeModels();
    const cached = [
      ...models.map((m) => refOf(CLAUDE, m.value)),
      ...providers.views().flatMap((p) => (providers.cachedModels(p.id) ?? []).map((m) => refOf(p.id, m.id))),
    ];
    return findModels(name, assistant ?? null, {
      favorites: settings.favorites,
      defaults: settings.defaults,
      catalog: cached,
      levelRefs: levelRefs(settings),
      serves,
      levels: (ref) => {
        const { provider, model } = parseRef(ref);
        if (provider === CLAUDE) return models.find((m) => m.value === model)?.efforts ?? null;
        return providers.cachedModels(provider)?.find((m) => m.id === model)?.efforts ?? null;
      },
    });
  };
}
