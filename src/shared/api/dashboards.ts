import type { DeliverableRow } from './deliverables.ts';

/**
 * Paneles (spec 6): a page of the `dashboards` application, as its screen lists it. The page itself
 * is a deliverable of this person: `row` is its newest showing, which the reader opens.
 */
export interface DashboardItem {
  row: DeliverableRow;
  /** Its recipe's title, else the line it was handed over with. */
  title: string;
  /** The spreadsheet its recipe reads, as written there, and the workbook's sheet; null when it names none. */
  file: string | null;
  sheet: string | null;
  /** When Battuta last read that spreadsheet into it (ISO); null without data. */
  readAt: string | null;
  /** Whether that spreadsheet is still there (looked at, not read); null when it names none. */
  sourceFound: boolean | null;
}

export interface DashboardsView {
  dashboards: DashboardItem[];
}

/**
 * Where a new panel's data comes from, as far as the person knows it, in their words: a file of the
 * project (`sheet`, its file when chosen), a connected service (one of their connectors, its name on
 * screen too), or a web or API (the service, when they name it). How it is read (a connector's tool,
 * an address and its key, a program) is the session's to find and explain.
 */
export type DashboardSource =
  | { kind: 'sheet'; file?: string }
  | { kind: 'connector'; connector?: string; name?: string }
  | { kind: 'web'; service?: string };

/** «Nuevo panel»: the project, the source when the person knows it, and what they want to see. */
export interface NewDashboardInput {
  project: string;
  source?: DashboardSource;
  want?: string;
  folderTrust?: 'without';
}

/** «Cambiar este panel»: which panel (its row's id), and what to change if the person said it. */
export interface ChangeDashboardInput {
  id: string;
  want?: string;
  folderTrust?: 'without';
}

/** The spreadsheets of a project a panel can read, relative to it. */
export const DASHBOARD_SHEETS_MAX = 300;
/** What the person may write as the service of a web or API. */
export const DASHBOARD_SERVICE_MAX = 80;
/** What the person may write in «Qué quieres ver». */
export const DASHBOARD_WANT_MAX = 500;
