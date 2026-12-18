/**
 * Model choice (spec 6, phase 1): a loose name as the models it may mean, and the assistant that
 * serves each one. This is the folder's only door: outside it, nothing else is imported.
 */
export type { ModelCandidate, ModelQuery, ModelQueryDeps, ModelSource } from './choice.ts';
export { assistantFor, findModels, fitModelEffort } from './choice.ts';
export { assistantServesFor, modelQueryFor } from './query.ts';
export { findModelTool } from './tool.ts';
