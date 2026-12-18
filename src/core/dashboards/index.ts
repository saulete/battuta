/**
 * «Paneles» (spec 6): the only door of the dashboards module for code outside this folder. Its
 * list is this person's delivered pages whose template belongs to Paneles (`list.ts`); «Nuevo panel»
 * opens a session whose first message Battuta writes (`start.ts`), offering the project's
 * spreadsheets (`sheets.ts`). The pages themselves are made, kept and drawn by `src/core/pages/`.
 */
export { DashboardList, summarize, type DashboardListDeps, type PageCopyOf } from './list.ts';
export { changeDashboardText, newDashboardText } from './start.ts';
export { isSheetPath, sheetChoices } from './sheets.ts';
