import type { AssistantId } from './assistants.ts';
import type { Effort, PermissionMode } from './events.ts';

/** The four levels, in the order the menus show them (spec 6, phase 2). */
export const LEVELS = ['fast', 'normal', 'advanced', 'superior'] as const;
export type LevelId = (typeof LEVELS)[number];

/** What each level costs, for the €–€€€€ mark: fixed, never edited. */
export const LEVEL_COST: Readonly<Record<LevelId, number>> = { fast: 1, normal: 2, advanced: 3, superior: 4 };

/** Every kind of piece the type table knows. Mail has two, since classifying and replying differ. */
export const LEVEL_TYPES = ['session', 'proposal', 'routine', 'recipe', 'mail-classify', 'mail-reply'] as const;
export type LevelType = (typeof LEVEL_TYPES)[number];

/** What a type uses unless the person changes it; no type uses Superior by default. */
export const DEFAULT_TYPE_LEVELS: Readonly<Record<LevelType, LevelId>> = {
  session: 'normal',
  proposal: 'normal',
  routine: 'normal',
  recipe: 'normal',
  'mail-classify': 'fast',
  'mail-reply': 'normal',
};

/** A reserve: a concrete model, or another level's variant for the same assistant. */
export interface LevelReservation { model?: string; level?: LevelId }

/** One level, as one assistant runs it. `model: null` is «the assistant chooses». */
export interface LevelVariant {
  model: string | null;
  effort: Effort | null;
  ultracode: boolean;
  reservations: LevelReservation[];
  permissionMode?: PermissionMode;
}

/** A group of model families the level is for, as the guide and Ajustes name it. */
export type TierGroup = 'anthropic' | 'openai' | 'google' | 'open';
/** The groups of the guide's table, in order; `open` is shown as «Modelos abiertos». */
export const TIER_GROUPS: readonly TierGroup[] = ['anthropic', 'openai', 'google', 'open'];
export interface TierFamily { group: TierGroup; label: string }

/** A level and the variant of each assistant that has one. */
export interface LevelView {
  id: LevelId;
  /** The person's name for it, when they renamed it; the page falls back to its text. */
  name?: string;
  /** The person's phrase for it, when they changed it. */
  phrase?: string;
  /** €–€€€€: fixed by the level. */
  cost: number;
  /** The model families the level is for; the guide explains them. */
  families?: TierFamily[];
  /** Models of this level among the configured catalogues, per assistant; the person decides. */
  suggestions?: Partial<Record<AssistantId, string[]>>;
  variants: Partial<Record<AssistantId, LevelVariant>>;
}

/** What Ajustes › Niveles reads and saves, and what the page keeps to draw its level menus. */
export interface LevelsView {
  levels: LevelView[];
  types: Record<LevelType, LevelId>;
}

/** Why an entry of a level was not used, said on the card or in the session's log. */
export interface LevelSkip { ref?: string; level?: LevelId; why: 'not-served' | 'unknown' | 'no-variant' | 'cycle' }

/** The piece being launched: a concrete model, a level, or its type's level. */
export interface LevelPiece {
  type: LevelType;
  assistant: AssistantId;
  model?: string | null;
  level?: LevelId | null;
  effort?: Effort | null;
  ultracode?: boolean | null;
  permissionMode?: PermissionMode | null;
}

/**
 * A launch resolved: the level that applies, the model it ended on, and the entries still behind
 * it. `source`: the piece's own model, the level (or one of its reserves), or no model at all (the
 * assistant chooses). `explicit`: the person named a level or a model, so a chain with nothing
 * usable is a refusal, not «let the assistant decide».
 */
export interface ResolvedLevel {
  level: LevelId;
  source: 'piece-model' | 'level' | 'assistant';
  model: string | null;
  effort: Effort | null;
  ultracode: boolean;
  permissionMode?: PermissionMode;
  /** The usable entries behind the chosen one, in order, as model references. */
  reservations: string[];
  skipped: LevelSkip[];
  usedReservation: boolean;
  fellBack?: true;
  explicit: boolean;
  reason?: 'no-model' | 'no-variant';
}
