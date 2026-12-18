import { DASHBOARD_SHEETS_MAX } from '../../shared/api.ts';

/** The spreadsheets a panel reads (create_page's `source.file`), by a name with something before its extension. */
const SHEET = /(^|\/)[^/]+\.(xlsx|xlsm|csv|tsv)$/i;
export const isSheetPath = (path: string): boolean => SHEET.test(path);

/** Of a project's files (as Ficheros lists them), the spreadsheets, sorted, up to a cap. */
export function sheetChoices(files: readonly string[]): string[] {
  return files.filter(isSheetPath).sort((a, b) => a.localeCompare(b)).slice(0, DASHBOARD_SHEETS_MAX);
}
