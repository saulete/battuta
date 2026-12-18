/**
 * Battuta reading a page's sources (spec 6, «Páginas»): a file of the project (a spreadsheet, or JSON
 * by its `rows`), a tool of one of the person's connectors, a web address or a program of the project, approved once per page on one card. The only door of this
 * folder for the pages module.
 */
export { readSources, type ReadOptions, type SourcesRead, type SourceProblem } from './read.ts';
export { CALL_TIMEOUT_MS, type Approvals, type Approved, type Asked, type Earlier, type Named, type Where } from './calls.ts';
export { readConnector, type ConnectorCalls, type ConnectorError, type ConnectorRead } from './connector.ts';
export { readWeb, type WebCalls, type WebError, type WebRead } from './http.ts';
export { readScript, SCRIPT_TIMEOUT_MS, type ScriptCalls, type ScriptError, type ScriptRead } from './script.ts';
export { readSource, type SourceDeps, type SourceError } from './file.ts';
export { mapRows, pathValue, type Rows, type RowsError } from './rows.ts';
export { SHEET_LIMITS, readSheetData } from './sheet.ts';
