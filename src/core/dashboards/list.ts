import type { DashboardItem, DeliverableRow } from '../../shared/api.ts';
import { isObj } from '../../shared/pages/check.ts';
import type { PageApp } from '../../shared/pages/template.ts';
import { appOfTemplate } from '../../shared/pages/templates/index.ts';
import { isPagePath } from '../../shared/pages/types.ts';

/**
 * Paneles' list (spec 6): this person's delivered pages whose template belongs to `dashboards`, by
 * what their newest kept copy says. A copy never changes under its hash, so each one is read once;
 * whether its spreadsheet is still there is looked at on each list, without reading it.
 */

/** A row's kept copy: its content's hash and its bytes; null when nothing was kept of it. */
export type PageCopyOf = (row: DeliverableRow) => { sha256: string; read: () => Promise<Uint8Array | null> } | null;

export interface DashboardListDeps {
  /** This person's delivered documents, one row per document: its newest showing. */
  rows: () => Promise<DeliverableRow[]>;
  copy: PageCopyOf;
  /** Whether the spreadsheet a page names is still there, with show_file's rules from where the page was made. */
  sourceThere: (row: DeliverableRow, file: string) => Promise<boolean>;
}

interface Summary { app: PageApp; title: string; file: string | null; sheet: string | null; readAt: string | null }

/** Copies summed up, by hash; far above anyone's panels, so it is only a bound. */
const CACHE_MAX = 2000;

/** What a page file says of itself; null when it is not a page of a known application. */
export function summarize(bytes: Uint8Array): Summary | null {
  let page: unknown;
  try { page = JSON.parse(new TextDecoder().decode(bytes)); } catch { return null; }
  if (!isObj(page) || !isObj(page.recipe)) return null;
  const app = appOfTemplate(page.recipe.template);
  if (!app) return null;
  const src = isObj(page.recipe.source) ? page.recipe.source : null;
  const read = isObj(page.data) && isObj(page.data.sheet) && isObj(page.data.sheet.source) ? page.data.sheet.source : null;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  // A panel of several sources is as fresh as the oldest of them; it names no one spreadsheet.
  const many = isObj(page.data) && isObj(page.data.sources) ? Object.values(page.data.sources) : null;
  const oldest = many?.map((x) => (isObj(x) && isObj(x.origin) ? text(x.origin.readAt) : null)).filter((x) => x !== null).sort()[0] ?? null;
  return {
    app,
    title: text(page.recipe.title) ?? '',
    file: text(src?.file),
    sheet: text(src?.sheet),
    readAt: many ? oldest : text(read?.readAt),
  };
}

export class DashboardList {
  private readonly d: DashboardListDeps;
  private readonly cache = new Map<string, Summary | null>();

  constructor(d: DashboardListDeps) {
    this.d = d;
  }

  async list(): Promise<DashboardItem[]> {
    const rows = (await this.d.rows()).filter((r) => r.marked && r.open && isPagePath(r.path));
    const items = await Promise.all(rows.map(async (row): Promise<DashboardItem | null> => {
      const s = await this.summaryOf(row);
      if (!s || s.app !== 'dashboards') return null;
      const sourceFound = s.file ? await this.d.sourceThere(row, s.file).catch(() => false) : null;
      return { row, title: s.title || row.caption || row.rel, file: s.file, sheet: s.sheet, readAt: s.readAt, sourceFound };
    }));
    return items.filter((x) => x !== null);
  }

  private async summaryOf(row: DeliverableRow): Promise<Summary | null> {
    const copy = this.d.copy(row);
    if (!copy) return null;
    if (this.cache.has(copy.sha256)) return this.cache.get(copy.sha256)!;
    const bytes = await copy.read().catch(() => null);
    // Not read now (a disk that failed): asked again next time, never remembered as no page.
    if (!bytes) return null;
    const s = summarize(bytes);
    if (this.cache.size >= CACHE_MAX) this.cache.clear();
    this.cache.set(copy.sha256, s);
    return s;
  }
}
