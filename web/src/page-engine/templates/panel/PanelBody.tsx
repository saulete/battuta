import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { BannerBar, ChartFrame, ChartGrid, EmptyNotice, FilterBar, PageTabs, type FilterBarItem } from '../../../design/primitives.tsx';
import { DesignIcon } from '../../../design/Icon.tsx';
import { PanelQuery, pageFormat, type AnyMeasure, type OriginBlock, type PanelBlock, type PanelFilter } from '../../../../../src/shared/pages/templates/panel/index.ts';
import { rangeChoices, useRange } from './range.ts';
import type { PageRecipe } from '../../../../../src/shared/pages/types.ts';
import { warningsAt } from '../../../../../src/shared/pages/validate.ts';
import { calendarWords } from '../../i18n.ts';
import { sourceLines, type SourceLine } from '../../origin.ts';
import { Problems, type ViewCtx } from '../../problems.tsx';
import { PanelBlockView, type PanelCtx } from './blocks.tsx';
import { filterNames, sourceName } from './context.ts';

/**
 * A panel in its box: its filters over every tab, its tabs (each of its source, with what it reads
 * and when), and each tab's blocks computed from its sources. A source that could not be brought up
 * to date says so in its tab and shows its last picture; the others go on. A block written wrong is
 * its warning, in its place; a tab may hold a whole page.
 */

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
type Tab = PageRecipe['tabs'][number] & { source?: string; count?: AnyMeasure };

/** «De dónde salen los datos»: each source, what it reads and says, and when. */
function OriginView({ b, lines, says, tr }: { b: OriginBlock; lines: SourceLine[]; says: Record<string, string | undefined>; tr: ViewCtx['tr'] }): VNode {
  return (
    <ChartFrame title={b.title ?? tr('pages.engine.originTitle')}>
      <ul class="pg-origin-list">
        {lines.map((l) => (
          <li key={l.id} class="pg-origin-item">
            <strong>{l.label}</strong>
            {says[l.id] ? <span>{says[l.id]}</span> : null}
            <span class="ds-meta">{l.what} · {l.when}{l.failed ? ` · ${tr('pages.engine.stale')}` : ''}{l.note ? ` · ${l.note}` : ''}</span>
          </li>
        ))}
      </ul>
    </ChartFrame>
  );
}

export function PanelBody({ recipe, at, ctx }: { recipe: PageRecipe; at: string; ctx: ViewCtx }): VNode {
  const { tr, lang } = ctx;
  const q = new PanelQuery(recipe, ctx.data);
  const period = q.period();
  const filters = (Array.isArray(recipe.filters) ? recipe.filters : []) as PanelFilter[];
  const words = calendarWords(tr);
  const [choice, setChoice] = useState<Record<string, string | null>>({});
  const [from, setFrom] = useState(1);
  const [to, setTo] = useState<number | null>(null);
  const [tab, setTab] = useState(recipe.tabs[0]?.id ?? '');
  const prefix = at ? `${at}.` : '';
  const last = period ? Number(period.last.slice(5, 7)) : 12;
  const range = useRange(recipe, q);
  const chosen = { choice, from, to: to ?? last, ...(range.period !== undefined ? { period: range.period } : {}) };
  const fmt = pageFormat(lang, typeof recipe.currency === 'string' && /^[A-Z]{3}$/.test(recipe.currency) ? recipe.currency : 'EUR');
  const lines = sourceLines({ recipe, data: ctx.data }, tr, ctx.problems);
  const labels = Object.fromEntries(filters.flatMap((f) => (f.type === 'choice' ? [[f.column, f.label ?? f.column]] : [])));
  const monthOptions = words.monthsLong.map((m, i) => ({ value: String(i + 1), label: cap(m) }));
  const hasData = q.sources.some((s) => q.q(s.id));
  const items = (f: PanelFilter, i: number): FilterBarItem[] => {
    if (f.type === 'range') return rangeChoices(range, i, tr);
    if (f.type === 'months') {
      return [
        { id: `from-${i}`, label: tr('pages.engine.from'), value: String(from), options: monthOptions, onChange: (v: string) => setFrom(Number(v)) },
        { id: `to-${i}`, label: tr('pages.engine.to'), value: String(chosen.to), options: monthOptions, onChange: (v: string) => setTo(Number(v)) },
      ];
    }
    if (f.type !== 'choice' || typeof f.column !== 'string') return [];
    return [{
      id: `c-${i}`, label: f.label ?? f.column, value: choice[f.column] ?? '',
      options: [{ value: '', label: f.all ?? tr('pages.engine.all') }, ...q.values(f.column).map((v) => ({ value: v, label: v }))],
      onChange: (v: string) => setChoice((old) => ({ ...old, [f.column]: v === '' ? null : v })),
    }];
  };
  const bar = filters.length && hasData ? (
    <FilterBar
      label={tr('pages.engine.filters')}
      filters={filters.flatMap(items)}
      notice={from > chosen.to ? tr('pages.engine.orderNotice') : range.wrongOrder ? tr('pages.engine.rangeOrder') : undefined}
    />
  ) : null;
  const tabs = (recipe.tabs as Tab[]).map((t, i) => ({ t, i })).filter(({ t }) => t && typeof t.id === 'string');
  const current = tabs.find(({ t }) => t.id === tab) ?? tabs[0];
  const tabAt = current ? `${prefix}tabs[${current.i}]` : '';
  const own = current ? warningsAt(ctx.warnings, tabAt).filter((w) => !w.at.startsWith(`${tabAt}.blocks[`) && !w.at.startsWith(`${tabAt}.page`)) : [];
  const source = typeof current?.t.source === 'string' ? current.t.source : undefined;
  const panel: PanelCtx | null = hasData ? { q, ...(source ? { tab: source } : {}), chosen, compare: recipe.compare, fmt, tr, words, problems: ctx.problems, labels } : null;
  const count = (t: Tab): number | undefined => {
    if (!t.count || !panel) return undefined;
    const v = q.value(t.count, chosen, 'current', typeof t.source === 'string' ? t.source : undefined);
    return v === null ? undefined : v;
  };
  const line = source ? lines.find((l) => l.id === source) : undefined;
  const failed = Object.keys(ctx.problems).filter((id) => q.decl(id));
  const ignored = source && panel ? q.ignoredFilters(source, chosen) : [];
  const says = Object.fromEntries(q.sources.map((s) => [s.id, s.says]));
  const Origin = (p: { b: OriginBlock }) => <OriginView b={p.b} lines={lines} says={says} tr={tr} />;
  return (
    <div class="pg-body">
      {bar}
      {tabs.length > 1 ? (
        <PageTabs
          label={tr('pages.engine.tabs')}
          value={current?.t.id ?? ''}
          options={tabs.map(({ t }) => ({ value: t.id, label: t.title, ...(count(t) !== undefined ? { count: count(t) } : {}) }))}
          onChange={setTab}
          idPrefix={`pg-tab${at.replace(/\W/g, '')}`}
          panelPrefix={`pg-panel${at.replace(/\W/g, '')}`}
        />
      ) : null}
      {current ? (
        <section class="pg-tab" role={tabs.length > 1 ? 'tabpanel' : undefined} id={`pg-panel${at.replace(/\W/g, '')}-${current.t.id}`} aria-labelledby={tabs.length > 1 ? `pg-tab${at.replace(/\W/g, '')}-${current.t.id}` : undefined}>
          <Problems title={tr('pages.engine.pageProblem')} list={own} tr={tr} />
          {line && !line.failed ? (
            <p class="pg-origin pg-tab-origin"><DesignIcon name="file-sheet" size={14} />{tr('pages.engine.sourceLine', { label: line.label, what: line.what, when: line.when })}</p>
          ) : null}
          {line && !line.failed && line.empty ? (
            <p class="ds-meta" role="status">{tr('pages.engine.sourceEmpty', { source: line.label })}</p>
          ) : null}
          {line?.failed ? (
            <BannerBar tone="amber" icon="alert" role="status">{tr('pages.engine.sourceFailed', { source: line.label, why: line.failed, when: line.when })}</BannerBar>
          ) : null}
          {!source && failed.length ? (
            <BannerBar tone="amber" icon="alert" role="status">{tr('pages.engine.sourcesFailed', { sources: failed.map((id) => sourceName({ q }, id)).join(', ') })}</BannerBar>
          ) : null}
          {ignored.length ? (
            <p class="ds-meta" role="status">{tr('pages.engine.filterIgnored', { filters: filterNames({ labels }, ignored), source: sourceName({ q }, source!) })}</p>
          ) : null}
          {current.t.page ? (
            <ctx.Nested recipe={current.t.page} at={`${tabAt}.page`} />
          ) : !panel ? (
            <EmptyNotice>{tr('pages.engine.noData')}</EmptyNotice>
          ) : (
            <ChartGrid>
              {(Array.isArray(current.t.blocks) ? current.t.blocks : []).map((b, k) => {
                const bat = `${tabAt}.blocks[${k}]`;
                const ws = warningsAt(ctx.warnings, bat);
                if (ws.length) {
                  const name = (b as { title?: unknown })?.title;
                  return <Problems key={k} title={typeof name === 'string' ? tr('pages.engine.blockProblem', { block: name }) : tr('pages.engine.blockProblemNoTitle')} list={ws} tr={tr} />;
                }
                return <PanelBlockView key={k} b={b as PanelBlock} c={panel} Origin={Origin} />;
              })}
            </ChartGrid>
          )}
        </section>
      ) : null}
    </div>
  );
}
