import { CAPABILITIES, can, type AssistantId, type CapabilityTable } from '../../shared/assistants.ts';
import type { Effort, PermissionMode } from '../../shared/events.ts';
import { DEFAULT_TYPE_LEVELS, type LevelId, type LevelPiece, type LevelSkip, type LevelVariant, type ResolvedLevel } from '../../shared/levels.ts';
import { translateEffort } from '../../shared/models.ts';
import type { StoredLevels, StoredVariant } from './schema.ts';

/** What the resolver reads of the person's defaults: the fallback of Normal, as phase 1 left it. */
export interface LevelsDefaults {
  model?: string;
  effort?: Effort;
  ultracode?: boolean;
  byAssistant?: Partial<Record<AssistantId, { model?: string | null; effort?: Effort | null; ultracode?: boolean }>>;
}

export interface LevelsConfig {
  defaults: LevelsDefaults;
  levels?: StoredLevels;
}

/** What the resolver needs to know about this installation, never about a page. */
export interface LevelSolveDeps {
  /** That assistant serves that model here (the provider is configured and says so). */
  serves: (ref: string, assistant: AssistantId) => boolean;
  /** The model is in the assistant's catalogue or the provider's cached list; unknown counts as yes. */
  known?: (ref: string, assistant: AssistantId) => boolean;
  /** The effort levels the model accepts, when known. */
  levelsOf?: (ref: string) => readonly string[] | null;
}

interface Candidate { ref: string; effort: Effort | null; ultracode: boolean; permissionMode?: PermissionMode; level: LevelId }

const fitEffort = (effort: Effort | null, ref: string | null, d: LevelSolveDeps): Effort | null => {
  if (!effort || !ref) return effort;
  const levels = d.levelsOf?.(ref);
  return levels ? translateEffort(effort, levels) : effort;
};

/** Normal reads `defaults.byAssistant`; `levels.normal` only adds reserves and permissions. */
export function normalVariant(config: LevelsConfig, assistant: AssistantId): LevelVariant | null {
  const by = config.defaults.byAssistant?.[assistant];
  const extra = config.levels?.normal?.[assistant];
  const model = by?.model !== undefined ? by.model : extra?.model !== undefined ? extra.model : config.defaults.model;
  const effort = by?.effort !== undefined ? by.effort : extra?.effort !== undefined ? extra.effort : config.defaults.effort;
  const ultracode = by ? by.ultracode === true : extra?.ultracode !== undefined ? extra.ultracode : config.defaults.ultracode === true;
  return {
    model: model ?? null,
    effort: effort ?? null,
    ultracode,
    reservations: extra?.reservations ?? [],
    ...(extra?.permissionMode ? { permissionMode: extra.permissionMode } : {}),
  };
}

function variantFor(level: LevelId, assistant: AssistantId, config: LevelsConfig): LevelVariant | null {
  if (level === 'normal') return normalVariant(config, assistant);
  const v: StoredVariant | undefined = config.levels?.[level]?.[assistant];
  if (!v) return null;
  return {
    model: v.model ?? null,
    effort: v.effort ?? null,
    ultracode: v.ultracode === true,
    reservations: v.reservations ?? [],
    ...(v.permissionMode ? { permissionMode: v.permissionMode } : {}),
  };
}

/** The entries of a level in order: its model, then each reserve; a reserve of a level expands in place. */
function collect(level: LevelId, assistant: AssistantId, config: LevelsConfig, stack: LevelId[], out: Candidate[], skipped: LevelSkip[]): void {
  if (stack.includes(level) || stack.length > 4) { skipped.push({ level, why: 'cycle' }); return; }
  const variant = variantFor(level, assistant, config);
  if (!variant) { skipped.push({ level, why: 'no-variant' }); return; }
  if (variant.model) out.push({ ref: variant.model, effort: variant.effort, ultracode: variant.ultracode, ...(variant.permissionMode ? { permissionMode: variant.permissionMode } : {}), level });
  const next = [...stack, level];
  for (const r of variant.reservations) {
    if (r.model) out.push({ ref: r.model, effort: variant.effort, ultracode: variant.ultracode, ...(variant.permissionMode ? { permissionMode: variant.permissionMode } : {}), level });
    else if (r.level) collect(r.level, assistant, config, next, out, skipped);
  }
}

const whyOf = (ref: string, assistant: AssistantId, d: LevelSolveDeps): LevelSkip['why'] | null => {
  if (!d.serves(ref, assistant)) return 'not-served';
  if (d.known && !d.known(ref, assistant)) return 'unknown';
  return null;
};

/** A unique list, in order: an entry named twice is one entry. */
const once = (list: string[]): string[] => [...new Set(list)];

/**
 * The levels' resolution order, without a page or a disk: the piece's model, the piece's level, its type's level
 * and Normal; inside the level, the first entry that assistant serves and the person has
 * configured, then the rest as reserve. Superior reserves Avanzado.
 */
export function resolveLevel(piece: LevelPiece, config: LevelsConfig, d: LevelSolveDeps, capabilities: CapabilityTable = CAPABILITIES): ResolvedLevel {
  const chosenLevel = piece.level ?? config.levels?.types?.[piece.type] ?? DEFAULT_TYPE_LEVELS[piece.type] ?? 'normal';
  const candidates: Candidate[] = [];
  const skipped: LevelSkip[] = [];
  collect(chosenLevel, piece.assistant, config, [], candidates, skipped);
  let level = chosenLevel;
  let fellBack: true | undefined;
  if (chosenLevel !== 'normal' && !variantFor(chosenLevel, piece.assistant, config)) {
    fellBack = true;
    collect('normal', piece.assistant, config, [], candidates, skipped);
  }
  // A model named twice is one entry; the first place decides what it does.
  const seen = new Set<string>();
  const ordered = candidates.filter((c) => (seen.has(c.ref) ? false : (seen.add(c.ref), true)));
  const usable: Candidate[] = [];
  const unusable: LevelSkip[] = [];
  for (const c of ordered) {
    const why = whyOf(c.ref, piece.assistant, d);
    if (why) unusable.push({ ref: c.ref, why }); else usable.push(c);
  }
  const allSkipped = [...skipped, ...unusable];
  const baseVariant = variantFor(level, piece.assistant, config);
  const explicit = !!piece.model || (!!piece.level && piece.level !== 'normal');

  if (piece.model) {
    const why = whyOf(piece.model, piece.assistant, d);
    if (!why) {
      const same = ordered.find((c) => c.ref === piece.model);
      const effort = piece.effort !== undefined && piece.effort !== null ? piece.effort : same?.effort ?? baseVariant?.effort ?? null;
      return {
        level, source: 'piece-model', model: piece.model,
        effort: fitEffort(effort, piece.model, d),
        ultracode: can(piece.assistant, 'ultracode', capabilities) && (piece.ultracode ?? same?.ultracode ?? baseVariant?.ultracode ?? false),
        ...((piece.permissionMode ?? same?.permissionMode ?? baseVariant?.permissionMode) ? { permissionMode: (piece.permissionMode ?? same?.permissionMode ?? baseVariant!.permissionMode)! } : {}),
        reservations: once(usable.filter((c) => c.ref !== piece.model).map((c) => c.ref)),
        skipped: allSkipped, usedReservation: false, ...(fellBack ? { fellBack } : {}), explicit,
      };
    }
    allSkipped.unshift({ ref: piece.model, why });
  }

  const chosen = usable[0];
  if (!chosen) {
    return {
      level, source: 'assistant', model: null,
      effort: piece.effort ?? baseVariant?.effort ?? null,
      ultracode: can(piece.assistant, 'ultracode', capabilities) && (piece.ultracode ?? baseVariant?.ultracode ?? false),
      ...((piece.permissionMode ?? baseVariant?.permissionMode) ? { permissionMode: (piece.permissionMode ?? baseVariant!.permissionMode)! } : {}),
      reservations: [], skipped: allSkipped, usedReservation: false,
      ...(fellBack ? { fellBack } : {}), explicit,
      reason: fellBack ? 'no-variant' : 'no-model',
    };
  }
  const own = baseVariant?.model === chosen.ref && chosen.level === level;
  const effort = piece.effort !== undefined && piece.effort !== null ? piece.effort : chosen.effort ?? baseVariant?.effort ?? null;
  return {
    level, source: 'level', model: chosen.ref,
    effort: fitEffort(effort, chosen.ref, d),
    ultracode: can(piece.assistant, 'ultracode', capabilities) && (piece.ultracode ?? chosen.ultracode ?? baseVariant?.ultracode ?? false),
    ...((piece.permissionMode ?? chosen.permissionMode ?? baseVariant?.permissionMode) ? { permissionMode: (piece.permissionMode ?? chosen.permissionMode ?? baseVariant!.permissionMode)! } : {}),
    reservations: once(usable.slice(1).map((c) => c.ref)),
    skipped: allSkipped, usedReservation: !own, ...(fellBack ? { fellBack } : {}), explicit,
  };
}
