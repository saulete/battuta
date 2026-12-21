/**
 * «Páginas» (spec 6): the only door of the pages module for code outside this folder. A session makes
 * a page with `create_page`; Battuta keeps it as a deliverable, brings a panel's data up to date when
 * its spreadsheet changes (`refreshPage`), and draws it in the closed box of `pageFrame`. What the
 * recipe may say, and how it is checked and computed, lives in `src/shared/pages/`, shared with the box.
 */
export { createPageTool, CREATE_PAGE_NOTE, type CreatePageDeps } from './tool.ts';
export type { KeptPage } from './open.ts';
export { refreshPage, type Refreshed, type RefreshResult, type RefreshDeps, type PageRow } from './refresh.ts';
export { builtFrame, pageFrame, unbranded, type PageFrame } from './frame.ts';
export { type Approvals, type Approved, type Asked, type ConnectorCalls, type Earlier, type ScriptCalls, type WebCalls, type Where } from './sources/index.ts';
export { namedRefreshText, pageNamed, refreshNamed, routinesRefreshing, type NamedRefresh } from './named.ts';
