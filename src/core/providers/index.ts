/**
 * Providers (spec 6), behind one door: the configured providers and their presets, the model
 * catalogues, and the pure rules of a service added by hand. Everything outside this folder imports
 * from here; nothing else reaches inside.
 */
export { Providers, ProviderError, AddProviderSchema, EditProviderSchema, PROVIDER_ERROR_CODES } from './service.ts';
export type { Fetch, TestResult, ProviderAnswer, ProviderErrorCode } from './service.ts';
export { PRESETS, CUSTOM, OPENAI_CUSTOM } from './presets.ts';
export type { Preset } from './presets.ts';
export type { Catalog } from './catalogs.ts';
export { openAiAddress, opencodeProviderName } from './openai.ts';
export type { OpencodeProviderConfig } from './openai.ts';
