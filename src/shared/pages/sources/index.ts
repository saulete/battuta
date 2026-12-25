/**
 * The sources of a page (spec 6, «Páginas»): what a recipe may declare, how it is checked against
 * the rows Battuta read, the dates a connector's call carries, and how a page from before sources is read as one. The only door of this
 * folder; reading a source is Battuta's (`src/core/pages/sources/`).
 */
export { LEGACY_SOURCE, MAX_AGE, MAX_PAGES, SECRET_REF, SOURCE_KINDS, VAT, callsOut, hasSources, maxAgeOf, scriptSecretsOf, secretsOf, sourceData, sourcesOf, type ConnectorCall, type ScriptRun, type HttpPages, type HttpRequest, type RowsMap, type SourceDecl, type SourceKind, type Unit } from './declare.ts';
export { badPlaceholders, fillDates, sameDay } from './dates.ts';
export { MAX_SOURCES, checkColumn, checkSources } from './check.ts';
export { SOURCE_LIMITS, dayFirstFor, isoDate, numberOf, numericDate, realDay, typed, type DateOrder, type Typed } from './typed.ts';
