import type { AssistantId } from '../../shared/assistants.ts';
import type { Effort, PermissionMode } from '../../shared/events.ts';
import type { LevelId, LevelPiece, LevelType, LevelVariant, LevelsView, ResolvedLevel } from '../../shared/levels.ts';
import type { Settings } from '../prefs.ts';
import { resolveLevel, type LevelsDefaults, type LevelSolveDeps } from './resolve.ts';
import { levelOfType, levelsView, saveLevelLabel, saveLevelTypes, saveLevelVariant } from './store.ts';

export interface LevelsDeps extends LevelSolveDeps {
  /** The person's settings, changed in place; `save` writes settings.json. */
  settings: Settings;
  save: () => Promise<void>;
  canonicalModel?: (ref: string) => string;
  /** The references of the configured catalogues, for the level's suggestions (Claude's and the providers'). */
  catalogs?: () => readonly string[];
}

/** One variant as Ajustes saves it: `null` removes it. */
export interface LevelVariantPatch {
  level: LevelId;
  assistant: AssistantId;
  variant: (Omit<LevelVariant, 'permissionMode'> & { permissionMode?: PermissionMode | null }) | null;
}
export type LevelsPatch = { types: Partial<Record<LevelType, LevelId>> } | LevelVariantPatch | { level: LevelId; label: { name?: string | null; phrase?: string | null } };

export interface LevelsResolveResult extends ResolvedLevel {
  /** What the chat says when a reserve had to be used: null when the first entry was the one. */
  notice: string | null;
}

/**
 * The house of the levels (spec 6, phase 2): the view Ajustes reads, the save, and the resolution a
 * launch asks for. Everything outside this folder goes through here, as with the mail's service.
 */
export class Levels {
  private readonly d: LevelsDeps;
  constructor(d: LevelsDeps) { this.d = d; }

  /** What Ajustes › Niveles and the card's menus read. */
  view(): LevelsView {
    return levelsView(this.d.settings, this.d.canonicalModel, this.d.catalogs?.() ?? [], this.d.serves);
  }

  async save(patch: LevelsPatch): Promise<LevelsView> {
    if ('types' in patch) saveLevelTypes(this.d.settings, patch.types);
    else if ('label' in patch) saveLevelLabel(this.d.settings, patch.level, patch.label);
    else saveLevelVariant(this.d.settings, patch.level, patch.assistant, patch.variant as LevelVariant | null, this.d.canonicalModel);
    await this.d.save();
    return this.view();
  }

  /** The levels' resolution order for this piece, with the chain that stays behind the chosen model. */
  resolve(piece: LevelPiece, t: (k: 'levels.usedReserve' | 'levels.usedLevel', v?: Record<string, string>) => string = defaultText): LevelsResolveResult {
    const config = { defaults: this.d.settings.defaults as LevelsDefaults, ...(this.d.settings.levels ? { levels: this.d.settings.levels } : {}) };
    const r = resolveLevel(piece, config, this.d);
    return { ...r, notice: this.noticeOf(r, t) };
  }

  /** The model a level takes for an assistant here, or undefined: for routines and the start-up. */
  modelFor(level: LevelId, assistant: AssistantId): string | undefined {
    const r = this.resolve({ type: 'session', assistant, level });
    return r.source === 'assistant' ? undefined : r.model ?? undefined;
  }

  /** The default level's model, what a new session starts with when it names none. */
  defaultModelFor(assistant: AssistantId): string | undefined {
    return this.modelFor('normal', assistant);
  }

  levelOf(type: LevelType): LevelId {
    return levelOfType(this.d.settings, type);
  }

  private noticeOf(r: ResolvedLevel, t: (k: 'levels.usedReserve' | 'levels.usedLevel', v?: Record<string, string>) => string): string | null {
    if (r.usedReservation && r.model) return t('levels.usedReserve', { model: r.model });
    if (r.fellBack) return t('levels.usedLevel', { level: r.level });
    return null;
  }
}

const defaultText = (k: 'levels.usedReserve' | 'levels.usedLevel', v: Record<string, string> = {}): string =>
  k === 'levels.usedReserve' ? `Se usa ${v.model ?? ''}: la entrada anterior no está disponible.` : `El nivel ${v.level ?? ''} no tiene variante para este asistente; se usa Normal.`;
