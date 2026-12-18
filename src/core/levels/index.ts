/**
 * Levels (spec 6, phase 2): the four presets, their variants per assistant, the type table and the
 * resolution order. This is the folder's only door: outside it, nothing else is imported.
 */
export type { LevelsDeps, LevelsPatch, LevelsResolveResult, LevelVariantPatch } from './service.ts';
export type { LevelSolveDeps, LevelsConfig, LevelsDefaults } from './resolve.ts';
export { resolveLevel } from './resolve.ts';
export { Levels } from './service.ts';
export { TurnReserve } from './reserve.ts';
export { isEffectful } from './effects.ts';
export { levelsView, saveLevelVariant, saveLevelTypes, levelOfType, levelRefs } from './store.ts';
export type { StoredLevels, StoredVariant } from './schema.ts';
