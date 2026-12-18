import { CAPABILITIES, KNOWN_ASSISTANTS, can, type AssistantId, type CapabilityTable } from '../../shared/assistants.ts';
import { DEFAULT_TYPE_LEVELS, LEVELS, LEVEL_COST, LEVEL_TYPES, type LevelId, type LevelType, type LevelVariant, type LevelsView } from '../../shared/levels.ts';
import type { Settings } from '../prefs.ts';
import { normalVariant } from './resolve.ts';
import { suggestTierModels, tierFamilies } from './tiers.ts';

/** What a level offers before it is configured: no model (the assistant chooses), and its effort. */
const OPEN_VARIANT: Record<Exclude<LevelId, 'normal'>, LevelVariant> = {
  fast: { model: null, effort: 'low', ultracode: false, reservations: [] },
  advanced: { model: null, effort: 'high', ultracode: false, reservations: [] },
  superior: { model: null, effort: 'high', ultracode: false, reservations: [{ level: 'advanced' }] },
};

const canonical = (ref: string | null, f: (x: string) => string): string | null => (ref ? f(ref) : null);

/** The four levels as Ajustes shows them, every assistant with a variant (Normal from byAssistant). */
export function levelsView(settings: Settings, canonicalModel: (ref: string) => string = (x) => x, catalogs: readonly string[] = [], serves?: (ref: string, assistant: AssistantId) => boolean): LevelsView {
  const config = { defaults: settings.defaults, ...(settings.levels ? { levels: settings.levels } : {}) };
  const levels = LEVELS.map((id) => {
    const variants: Partial<Record<AssistantId, LevelVariant>> = {};
    for (const assistant of KNOWN_ASSISTANTS) {
      const base = id === 'normal'
        ? normalVariant(config, assistant)
        : settings.levels?.[id]?.[assistant]
          ? variantFromStored(id, settings, assistant)
          : OPEN_VARIANT[id];
      if (!base) continue;
      variants[assistant] = {
        ...base,
        model: canonical(base.model, canonicalModel),
        reservations: base.reservations.map((r) => (r.model ? { model: canonicalModel(r.model) } : r)),
      };
    }
    const label = settings.levels?.labels?.[id];
    const suggestions = serves
      ? Object.fromEntries(KNOWN_ASSISTANTS.map((a) => [a, suggestTierModels(id, catalogs, serves, a)]).filter(([, list]) => (list as string[]).length))
      : undefined;
    return { id, cost: LEVEL_COST[id], families: [...tierFamilies(id)], ...(suggestions && Object.keys(suggestions).length ? { suggestions } : {}), ...(label?.name ? { name: label.name } : {}), ...(label?.phrase ? { phrase: label.phrase } : {}), variants };
  });
  return { levels, types: { ...DEFAULT_TYPE_LEVELS, ...(settings.levels?.types ?? {}) } as Record<LevelType, LevelId> };
}

function variantFromStored(level: Exclude<LevelId, 'normal'>, settings: Settings, assistant: AssistantId): LevelVariant {
  const v = settings.levels![level]![assistant]!;
  return {
    model: v.model ?? null,
    effort: v.effort ?? null,
    ultracode: v.ultracode === true,
    reservations: v.reservations ?? [],
    ...(v.permissionMode ? { permissionMode: v.permissionMode } : {}),
  };
}

/** Saves one level's variant for one assistant; `null` removes it. Normal goes to byAssistant. */
export function saveLevelVariant(settings: Settings, level: LevelId, assistant: AssistantId, variant: LevelVariant | null, canonicalModel: (ref: string) => string = (x) => x, capabilities: CapabilityTable = CAPABILITIES): void {
  const model = canonical(variant?.model ?? null, canonicalModel);
  const reservations = (variant?.reservations ?? []).map((r) => (r.model ? { model: canonicalModel(r.model) } : r));
  if (level === 'normal') {
    const entries = (settings.defaults.byAssistant ??= {});
    if (!variant) {
      delete entries[assistant];
      if (settings.levels?.normal) delete settings.levels.normal[assistant];
      return;
    }
    entries[assistant] = {
      ...(entries[assistant] ?? {}),
      model,
      effort: variant.effort ?? null,
      ultracode: can(assistant, 'ultracode', capabilities) && variant.ultracode,
    };
    const extras = ((settings.levels ??= {}).normal ??= {});
    if (reservations.length || variant.permissionMode) extras[assistant] = { reservations, ...(variant.permissionMode ? { permissionMode: variant.permissionMode } : {}) };
    else delete extras[assistant];
    return;
  }
  const map = ((settings.levels ??= {})[level] ??= {});
  if (!variant) { delete map[assistant]; return; }
  map[assistant] = {
    model,
    effort: variant.effort ?? null,
    ultracode: can(assistant, 'ultracode', capabilities) && variant.ultracode,
    reservations,
    ...(variant.permissionMode ? { permissionMode: variant.permissionMode } : {}),
  };
}

/** Saves the person's own name and phrase for a level; `null` removes one and the page text returns. */
export function saveLevelLabel(settings: Settings, level: LevelId, label: { name?: string | null; phrase?: string | null }): void {
  const labels = ((settings.levels ??= {}).labels ??= {});
  const next = { ...(labels[level] ?? {}) };
  for (const k of ['name', 'phrase'] as const) {
    const v = label[k];
    if (v === null) delete next[k];
    else if (v !== undefined) next[k] = v;
  }
  if (Object.keys(next).length) labels[level] = next;
  else delete labels[level];
}

/** The type table, merged over the defaults; a value equal to the default is not written. */
export function saveLevelTypes(settings: Settings, types: Partial<Record<LevelType, LevelId>>): void {
  const next = { ...(settings.levels?.types ?? {}) };
  for (const [type, level] of Object.entries(types) as [LevelType, LevelId][]) {
    if (DEFAULT_TYPE_LEVELS[type] === level) delete next[type]; else next[type] = level;
  }
  if (Object.keys(next).length) (settings.levels ??= {}).types = next;
  else if (settings.levels) delete settings.levels.types;
}

/** Every level's model references, for find_model: the level it belongs to and who serves it. */
export function levelRefs(settings: Settings): { ref: string; level: LevelId }[] {
  const out: { ref: string; level: LevelId }[] = [];
  for (const level of LEVELS) {
    const map = settings.levels?.[level];
    for (const v of Object.values(map ?? {})) {
      if (v?.model) out.push({ ref: v.model, level });
      for (const r of v?.reservations ?? []) if (r.model) out.push({ ref: r.model, level });
    }
  }
  // The byAssistant default is already in find_model as `default`; Normal's own reserves are the extras.
  const seen = new Set<string>();
  return out.filter((x) => (seen.has(x.ref) ? false : (seen.add(x.ref), true)));
}

/** The type's level, as the view and the resolver see it. */
export function levelOfType(settings: Settings, type: LevelType): LevelId {
  return settings.levels?.types?.[type] ?? DEFAULT_TYPE_LEVELS[type];
}

/** Every known type, in the order Ajustes lists them. */
export const levelTypes = (): readonly LevelType[] => LEVEL_TYPES;
