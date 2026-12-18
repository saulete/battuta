import { knownTimeZone } from '../../../src/shared/pages/check.ts';
import { sourceData, sourcesOf } from '../../../src/shared/pages/sources/index.ts';
import type { PageFile, SourceData } from '../../../src/shared/pages/types.ts';
import { calendarWords, type PageKey, type Tr } from './i18n.ts';

/**
 * Where a page's data comes from and when, in the page's zone: a file's own time, or when Battuta
 * read it. What the header, each tab and the «De dónde salen los datos» block say.
 */

export const pageZone = (page: Pick<PageFile, 'recipe'>): string | undefined =>
  typeof page.recipe.time_zone === 'string' && knownTimeZone(page.recipe.time_zone) ? page.recipe.time_zone : undefined;

/** Day, month and time where the page is, in the page's own words for the month. */
export function whenText(iso: string, tr: Tr, zone?: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(zone ? { timeZone: zone } : {}) })
    .formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  return tr('pages.engine.when', { day: Number(parts.day), month: calendarWords(tr).months[Number(parts.month) - 1] ?? '', year: parts.year ?? '', time: `${parts.hour}:${parts.minute}` });
}

/** The moment a source's data is of: a file's own time; anything else, when Battuta read it. */
export const dataMoment = (d: SourceData): string => d.origin.modified ?? d.origin.readAt;

/** What a source read: its file (and sheet), its connector, its web address or its program. */
export function whatText(d: SourceData, tr: Tr): string {
  if (d.origin.kind === 'connector') return tr('pages.engine.sourceWhatConnector', { connector: d.origin.connector ?? '' });
  if (d.origin.kind === 'http') return tr('pages.engine.sourceWhatWeb', { host: d.origin.host ?? '' });
  if (d.origin.kind === 'script') return tr('pages.engine.sourceWhatScript', { program: d.origin.program ?? '' });
  const file = (d.origin.file ?? '').split('/').pop() ?? '';
  return d.origin.sheet ? tr('pages.engine.sourceWhatSheet', { file, sheet: d.origin.sheet }) : tr('pages.engine.sourceWhat', { file });
}

/** Why a source could not be brought up to date, in plain words. */
export const whyText = (error: string, tr: Tr): string => {
  const said = tr(`pages.problem.${error}` as PageKey);
  return said === `pages.problem.${error}` ? tr('pages.problem.other') : said;
};

/** `empty`: it was read and brought no rows (a period with no data), which is no failure. `note`: how it read dates that did not say their order. */
export interface SourceLine { id: string; label: string; what: string; when: string; failed?: string; empty?: true; note?: string }

/** «Fechas de «fecha» leídas como día/mes»: the order Battuta took for dates that did not tell it. */
export function dateOrderText(d: SourceData, tr: Tr): string | null {
  const said = (['dmy', 'mdy'] as const).flatMap((order) => {
    const columns = (d.dateOrder ?? []).filter((x) => x.order === order).map((x) => x.column);
    return columns.length ? [tr(order === 'dmy' ? 'pages.engine.dateOrderDmy' : 'pages.engine.dateOrderMdy', { columns: columns.join('», «') })] : [];
  });
  return said.length ? said.join('; ') : null;
}

/** One line per source of a page: its name, what it read and when; and why it failed, if it did. */
export function sourceLines(page: Pick<PageFile, 'recipe' | 'data'>, tr: Tr, problems: Record<string, { error: string }> = {}): SourceLine[] {
  const zone = pageZone(page);
  return sourcesOf(page.recipe).flatMap((s) => {
    const d = sourceData(page.data, s.id);
    if (!d) return [];
    const label = [s.label, s.system].filter(Boolean).join(' · ') || s.id;
    const p = problems[s.id];
    const note = dateOrderText(d, tr);
    return [{ id: s.id, label, what: whatText(d, tr), when: whenText(dataMoment(d), tr, zone), ...(p ? { failed: whyText(p.error, tr) } : {}), ...(d.rows.length ? {} : { empty: true as const }), ...(note ? { note } : {}) }];
  });
}
