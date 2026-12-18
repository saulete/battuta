import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { BarTable, ChartFrame, ColumnSearch, EmptyNotice } from '../../../design/primitives.tsx';
import { change, compareOf, comparedBy, daysBetween, type RowsBlock, type TableBlock } from '../../../../../src/shared/pages/templates/panel/index.ts';
import type { Cell } from '../../../../../src/shared/pages/types.ts';
import { plural } from '../../../../../src/shared/plural.ts';
import { scoped } from '../../../../../src/shared/pages/templates/panel/chart-data.ts';
import { dayText, formatOf, keyLabel, shown, type PanelCtx } from './context.ts';

/**
 * The tables of a panel: one of figures by the values of a column (each column of its own source,
 * joined by that value), compared when it says so; and one of rows as they are (the overdue
 * invoices), searchable.
 */

export function TableBlockView({ b, c: outer }: { b: TableBlock; c: PanelCtx }): VNode {
  const cmp = compareOf(b.compare, undefined, outer.compare);
  const c = { ...outer, chosen: comparedBy(scoped(outer.chosen, b.period), cmp) };
  const tr = c.tr;
  const first = b.measures[0]!;
  const firstFormat = formatOf(first.measure, first.format);
  const groups = c.q.byColumn(first.measure, b.column, c.chosen, 'current', c.tab).slice(0, b.limit ?? 50);
  const before = cmp ? new Map(c.q.byColumn(first.measure, b.column, c.chosen, 'previous', c.tab).map((g) => [g.key, g.value])) : null;
  // A comparison said by its kind: what the first figure was, and how much it changed. A `true` alone, its column as always.
  const both = !!cmp?.said;
  const total = groups.reduce((t, g) => t + g.value, 0);
  const values = b.measures.map((m, i) => groups.map((g) => (i === 0 ? g.value : c.q.valueAt(m.measure, b.column, g.key, c.chosen, 'current', c.tab))));
  const max = values.map((vs) => Math.max(0, ...vs.map((v) => v ?? 0)));
  const columns = 1 + b.measures.length + (b.share ? 1 : 0) + (before ? (both ? 2 : 1) : 0);
  const year = c.q.periodOf(first.measure, c.tab)?.year ?? 1;
  // Up to three columns it shares a row with a chart; more take the whole row, so none is cut.
  const frame = { title: b.title, subtitle: b.subtitle, note: b.note, span: b.span ?? (columns > 3 ? 'wide' : 'half') } as const;
  if (!groups.length) return <ChartFrame {...frame}><EmptyNotice status>{tr('pages.engine.noData')}</EmptyNotice></ChartFrame>;
  return (
    <ChartFrame {...frame}>
      <BarTable
        caption={b.title}
        columns={[
          { title: b.column },
          ...b.measures.map((m) => ({ title: m.label, align: 'end' as const })),
          ...(b.share ? [{ title: tr('pages.engine.share'), align: 'end' as const }] : []),
          ...(before && both ? [{ title: tr('pages.engine.beforeColumn'), align: 'end' as const }, { title: tr('pages.engine.changePercent'), align: 'end' as const }] : []),
          ...(before && !both ? [{ title: tr('pages.engine.changeColumn', { year: year - 1 }), align: 'end' as const }] : []),
        ]}
        rows={groups.map((g, r) => [
          keyLabel(c, g.key),
          ...b.measures.map((m, i) => {
            const v = values[i]![r] ?? null;
            const f = formatOf(m.measure, m.format);
            return m.bar && v !== null && max[i]! > 0 ? { text: c.fmt.value(v, f), bar: v / max[i]! } : shown(c, v, f);
          }),
          ...(b.share ? [total > 0 ? c.fmt.share(g.value / total) : tr('pages.engine.noValue')] : []),
          ...(before && both ? [shown(c, before.get(g.key) ?? null, firstFormat)] : []),
          ...(before ? [(() => { const d = change(g.value, before.get(g.key) ?? null); return d === null ? tr('pages.engine.noValue') : c.fmt.change(d); })()] : []),
        ])}
        show={b.show ?? 8}
        moreLabel={(n) => plural(tr, 'pages.engine.moreRowsOne', 'pages.engine.moreRows', { n })}
      />
    </ChartFrame>
  );
}

/** Text compared without case or accents: what a search finds. */
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function RowsBlockView({ b, c: outer }: { b: RowsBlock; c: PanelCtx }): VNode {
  const c = { ...outer, chosen: scoped(outer.chosen, b.period) };
  const tr = c.tr;
  const [query, setQuery] = useState('');
  const probe = { op: 'count' as const, ...(b.source ? { source: b.source } : {}), ...(b.where ? { where: b.where } : {}) };
  const id = c.q.sourceOf(probe, c.tab);
  const q = c.q.q(id);
  const today = id ? c.q.today(id) : '';
  const at = (col: string) => q?.columnIndex(col) ?? -1;
  const age = (r: readonly Cell[], col: string): number | null => {
    const v = r[at(col)];
    return typeof v === 'string' ? Math.max(0, daysBetween(v, today)) : null;
  };
  let rows = c.q.listed(probe, c.chosen, c.tab);
  if (b.sort) {
    const key = (r: readonly Cell[]): number | string => (b.sort!.age ? age(r, b.sort!.age) ?? -1 : (r[at(b.sort!.column ?? '')] ?? '') as number | string);
    rows = [...rows].sort((x, y) => {
      const [kx, ky] = [key(x), key(y)];
      const d = typeof kx === 'number' && typeof ky === 'number' ? kx - ky : String(kx).localeCompare(String(ky));
      return b.sort!.desc ? -d : d;
    });
  }
  const cell = (r: readonly Cell[], col: RowsBlock['columns'][number]): string => {
    if (col.age) { const d = age(r, col.age); return d === null ? tr('pages.engine.noValue') : String(d); }
    const v = r[at(col.column!)];
    if (v === null || v === undefined || v === '') return tr('pages.engine.noValue');
    if (col.format === 'date' && typeof v === 'string') return dayText(c, v);
    if (typeof v === 'number' && col.format !== 'text') return c.fmt.value(v, col.format === 'date' ? undefined : col.format);
    return String(v);
  };
  const table = rows.map((r) => b.columns.map((col) => cell(r, col)));
  const found = query.trim() ? table.filter((r) => r.some((x) => plain(x).includes(plain(query.trim())))) : table;
  const frame = { title: b.title, subtitle: b.subtitle, note: b.note, span: b.span ?? 'wide' } as const;
  if (!table.length) return <ChartFrame {...frame}><EmptyNotice status>{tr('pages.engine.noData')}</EmptyNotice></ChartFrame>;
  return (
    <ChartFrame {...frame}>
      {b.search ? (
        <div class="pg-rows-tools">
          <ColumnSearch value={query} placeholder={tr('pages.engine.search')} onInput={setQuery} />
          <span class="ds-meta" role="status">{plural(tr, 'pages.engine.rowsCountOne', 'pages.engine.rowsCount', { n: found.length })}</span>
        </div>
      ) : null}
      {found.length ? (
        <BarTable
          class="pg-rows-table"
          caption={b.title}
          columns={b.columns.map((col) => ({ title: col.label, align: col.age || (col.format && !['date', 'text'].includes(col.format)) ? 'end' as const : 'start' as const }))}
          rows={found}
          show={b.show ?? 12}
          moreLabel={(n) => plural(tr, 'pages.engine.moreRowsOne', 'pages.engine.moreRows', { n })}
        />
      ) : <EmptyNotice status>{tr('pages.engine.noData')}</EmptyNotice>}
    </ChartFrame>
  );
}
