import { useEffect, useState } from 'preact/hooks';
import { t, appState, go, openSession, routeQuery } from '../store.ts';
import { api } from '../api.ts';
import { sessions, projects, projectPathOf } from '../sessions.ts';
import { money } from '../format.ts';
import { limits } from '../usage.ts';
import { providerList } from '../models.ts';
import { dayTime } from '../routines.ts';
import { EmptyNotice, Page, SegmentedControl, Select, Sheet } from '../design/primitives.tsx';
import { TokenColumns } from '../components/TokenColumns.tsx';
import type { UsageView, UsageRange, LimitView, UsageRow } from '../../../src/shared/usage.ts';
import { ASSISTANT_NAMES } from '../../../src/shared/assistants.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import './search-usage.css';
import { officeKey } from '../modules.ts';

const tokens = (lang: string, n: number) => new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
/** The whole count, for the `title` of a compact figure: the exact number is always one hover away. */
const exact = (lang: string, n: number) => n.toLocaleString(lang);
/** An assistant's name (a product name, the same in every language); one this page does not know, as it comes. */
const assistantName = (id: string) => id === 'direct' ? t.value('usage.direct') : ((ASSISTANT_NAMES as Record<string, string>)[id] ?? id);
const pctOf = (l: LimitView) => (l.utilization === null ? null : Math.round(l.utilization * (l.utilization <= 1 ? 100 : 1)));

/** A plan limit as the mockup draws it: its name, the percentage big, a bar and when it renews. */
function Limit({ l }: { l: LimitView }) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const known = ['five_hour', 'seven_day', 'seven_day_opus'].includes(l.type) ? l.type : 'unknown';
  const pct = pctOf(l);
  return (
    <div class={`ds-sheet ds-sheet--flat panel us-stat${l.status === 'rejected' ? ' bad' : ''}`}>
      <span class="ds-meta">{tr(`usage.limitType.${known}` as Key)}</span>
      <span class="us-big ds-num">{pct !== null ? `${pct} %` : tr(`usage.limitStatus.${l.status}`)}</span>
      {pct !== null && <span class="us-meter" aria-hidden="true"><span style={{ width: `${Math.min(100, pct)}%` }} /></span>}
      {l.resetsAt !== null && <span class="ds-meta bt-us-tiny ds-num">{tr('usage.renews', { when: dayTime(lang, l.resetsAt) })}</span>}
    </div>
  );
}

/** Uso (spec 6): plan limits, then tokens and what they would cost, by day, project and session. */
export function Usage() {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  // The week, like the mockup: one day says little about the trend.
  const [range, setRange] = useState<UsageRange>('week');
  const [tokensOpen, setTokensOpen] = useState(false);
  // One project's numbers (one convention with the other screens): its id
  // in the address, `#/usage?project=<id>`, so a reload finds the same view. Resolved at render, so
  // a reloaded link filters too when the list of projects (a scan) arrives after the page.
  const wanted = routeQuery.value.get('project');
  const project = projectPathOf(wanted);
  // One assistant, one provider: in the address too, like the project.
  const assistant = routeQuery.value.get('assistant') ?? '';
  const provider = routeQuery.value.get('provider') ?? '';
  const [v, setV] = useState<UsageView | null>(null);
  useEffect(() => {
    void api.usage(range, { project: project ?? undefined, assistant: assistant || undefined, provider: provider || undefined }).then((x) => { setV(x); limits.value = x.limits; }, () => {});
  }, [range, project, assistant, provider]);
  // Choosing rewrites the address, keeping the other choices; «Todos» takes that one away.
  const choose = (patch: Record<string, string>) => go('usage', undefined, undefined, { project: wanted, assistant, provider, ...patch });
  const pick = (id: string) => choose({ project: id });
  // The selectors offer what the period has: the assistant one only with more than one (or one
  // chosen), the providers of the assistant chosen.
  const choices = v?.choices ?? [];
  const assistants = [...new Set(choices.map((c) => c.assistant))];
  // One chosen that the period does not have stays offered, so the filter still shows.
  if (assistant && !assistants.includes(assistant)) assistants.unshift(assistant);
  const several = assistants.length > 1 || !!assistant;
  const providers = [...new Set(choices.filter((c) => !assistant || c.assistant === assistant).map((c) => c.provider))].sort();
  if (provider && !providers.includes(provider)) providers.unshift(provider);
  // The plan limits are Claude Code's, on Claude's account: gone when another assistant or provider is chosen.
  // And with Claude Code turned off: its plan's limits are not shown; what was used still is.
  const claudeLimits = appState.value?.claudeCode?.on !== false && (!assistant || assistant === 'claude-code') && (!provider || provider === 'claude');
  const unpricedText = (n: number) => (n === 1 ? tr('usage.unpricedOne') : tr('usage.unpriced', { n }));
  const untokenedText = (n: number) => (n === 1 ? tr('usage.untokenedOne') : tr('usage.untokened', { n }));
  /** A row's money: a flat rate, no price known at all, or the priced part (and what it leaves out, in its title). */
  const planText = (n: number) => (n === 1 ? tr('usage.planTurnOne') : tr('usage.planTurns', { n }));
  /** What a row or the total cost, as known: a flat rate, no price known at all, or the priced part. */
  const costText = (r: Omit<UsageRow, 'key'>, flat = false): { text: string; title?: string } => {
    if (flat || (r.turns > 0 && r.plan === r.turns)) return { text: tr('cost.plan') };
    if (r.unpriced > 0 && r.unpriced + r.plan >= r.turns) return { text: tr('usage.noPrice'), ...(r.plan ? { title: planText(r.plan) } : {}) };
    const parts = [money(lang, r.costUsd), ...(r.unpriced ? [unpricedText(r.unpriced)] : []), ...(r.plan ? [`· ${planText(r.plan)}`] : [])];
    return { text: r.unpriced ? tr('usage.partPrice', { money: money(lang, r.costUsd), n: r.unpriced }) : money(lang, r.costUsd), ...(parts.length > 1 ? { title: parts.join(' ') } : {}) };
  };
  /** A row's cost cell. Its column is narrow: a flat rate takes the short words, the whole sentence in its title. */
  const cost = (r: UsageRow, flat = false) => {
    const c = costText(r, flat);
    const short = c.text === tr('cost.plan') ? { text: tr('cost.planShort'), title: c.text } : c;
    return <span class="meta num ds-num" title={short.title}>{short.text}</span>;
  };
  /** No token reported by any of its turns. */
  const noTokens = (r: Omit<UsageRow, 'key'>) => r.turns > 0 && r.untokened === r.turns;
  const dash = <><span aria-hidden="true">—</span><span class="sr-only">{tr('usage.tokensUnreported')}</span></>;
  /** A row's tokens: a dash, said, when none of its turns reported any. */
  const toks = (r: UsageRow) => (noTokens(r)
    ? <span class="meta num ds-num" title={tr('usage.tokensUnreported')}>{dash}</span>
    : <span class="meta num ds-num" title={tr('cost.tokens', { n: exact(lang, r.tokens) })}>{tokens(lang, r.tokens)}</span>);
  const sessionAssistant = (id: string) => sessions.value.find((x) => x.id === id)?.assistant;
  // The selector speaks the address's language, the project's id, and keeps one the list hides.
  const places = projects.value.filter((p) => !p.hidden);
  const hidden = wanted && project && !places.some((p) => p.id === wanted) ? projects.value.find((p) => p.id === wanted) : undefined;
  const options = hidden ? [hidden, ...places] : places;
  const name = (id: string) => sessions.value.find((s) => s.id === id)?.name ?? id.slice(0, 8);
  const sessionProject = (id: string) => { const s = sessions.value.find((x) => x.id === id); return s ? pname(s.projectPath) : ''; };
  const pname = (path: string) => projects.value.find((p) => p.path === path)?.name ?? path.split(/[\\/]/).pop() ?? path;
  const maxProject = Math.max(1, ...(v?.byProject ?? []).map((r) => r.tokens));
  const shownLimits = claudeLimits ? [...limits.value].sort((a, b) => Number(b.type === 'five_hour') - Number(a.type === 'five_hour')) : [];
  return (
    <Page
      class="bt-usage-page"
      width="wide"
      title={tr('usage.title')}
      subtitle={tr('usage.note')}
      tools={
        <div class="us-filters">
          {/* One project: a session's numbers, by day and by session, for that folder. */}
          <Select size="sm" class="us-project" aria-label={tr('usage.projectLabel')} title={tr('usage.projectLabel')} value={wanted ?? ''} onChange={(e) => pick((e.target as HTMLSelectElement).value)}>
            <option value="">{tr('usage.projectAll')}</option>
            {options.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          {several && (
            <Select size="sm" class="us-project us-assistant" aria-label={tr('usage.assistantLabel')} title={tr('usage.assistantLabel')} value={assistant} onChange={(e) => choose({ assistant: (e.target as HTMLSelectElement).value, provider: '' })}>
              <option value="">{tr('usage.assistantAll')}</option>
              {assistants.map((a) => <option key={a} value={a}>{assistantName(a)}</option>)}
            </Select>
          )}
          {/* Only with more than one assistant (one alone already had its list by provider), or with one
              chosen in the address, so a filter always shows and can be taken away. */}
          {((several && providers.length > 1) || !!provider) && (
            <Select size="sm" class="us-project us-provider" aria-label={tr('usage.providerLabel')} title={tr('usage.providerLabel')} value={provider} onChange={(e) => choose({ provider: (e.target as HTMLSelectElement).value })}>
              <option value="">{tr('usage.providerAll')}</option>
              {providers.map((p) => <option key={p} value={p}>{p}</option>)}
            </Select>
          )}
          <SegmentedControl
            label={tr('usage.rangeLabel')}
            size="sm"
            value={range}
            options={(['today', 'week', 'month'] as const).map((r) => ({
              value: r,
              label: tr(`usage.range.${r}`),
            }))}
            onChange={setRange}
          />
        </div>
      }
    >
      {/* The plan's limits are Claude Code's alone: said so, and gone with another assistant chosen. */}
      {claudeLimits && <span class="lbl bt-us-label us-limits-title">{tr('usage.limits')}</span>}
      <div class="us-stats">
        {shownLimits.map((l) => <Limit key={l.type} l={l} />)}
        {claudeLimits && shownLimits.length === 0 && <div class="ds-sheet ds-sheet--flat panel us-stat"><span class="ds-meta">{tr('usage.limitNone')}</span></div>}
        <div class="ds-sheet ds-sheet--flat panel us-stat">
          <span class="ds-meta" title={tr('yourTurn.priceHint')}>{tr('usage.cost')}</span>
          <span class="us-big ds-num" title={v ? costText(v.totals).title : undefined}>{v ? (v.totals.unpriced > 0 && v.totals.unpriced + v.totals.plan < v.totals.turns ? money(lang, v.totals.costUsd) : costText(v.totals).text) : '—'}</span>
          {v && v.totals.unpriced > 0 && v.totals.unpriced + v.totals.plan < v.totals.turns && <span class="ds-meta bt-us-tiny ds-num">{unpricedText(v.totals.unpriced)}</span>}
          {v && <span class="ds-meta bt-us-tiny ds-num">{tr('usage.turns', { n: v.totals.turns })}</span>}
        </div>
      </div>
      {v && v.totals.turns === 0 && <EmptyNotice>{tr('usage.none')}</EmptyNotice>}
      {v && (
        <Sheet class="panel us-tokens us-days" elevated={false} title={tr('usage.tokensDetails')} fold={{ open: tokensOpen, onToggle: () => setTokensOpen((o) => !o) }}>
          <div class="us-stats">
            <div class="ds-sheet ds-sheet--flat panel us-stat">
              <span class="ds-meta">{tr(`usage.tokensIn.${range}`)}</span>
              <span class="us-big ds-num" title={noTokens(v.totals) ? tr('usage.tokensUnreported') : tr('cost.tokens', { n: exact(lang, v.totals.tokens) })}>{noTokens(v.totals) ? dash : tokens(lang, v.totals.tokens)}</span>
              {v.totals.untokened > 0 && <span class="ds-meta bt-us-tiny ds-num">{untokenedText(v.totals.untokened)}</span>}
            </div>
          </div>
          {v.series.length > 1 && <TokenColumns points={v.series} kind="wide" />}
        </Sheet>
      )}
      {v && (v.bySession.length > 0 || (project === null && v.byProject.length > 0)) && (
        <div class="us-two">
          {project === null && (
            <section class="ds-sheet ds-sheet--flat panel us-list">
              <span class="lbl bt-us-label">{tr('usage.byProject')}</span>
              {v.byProject.map((r) => (
                <div key={r.key} class="us-proj">
                  <span class="ellipsis">{pname(r.key)}</span>
                  <span class="us-meter" aria-hidden="true"><span style={{ width: `${Math.round((r.tokens / maxProject) * 100)}%` }} /></span>
                  {toks(r)}
                  {cost(r)}
                </div>
              ))}
            </section>
          )}
          <section class="ds-sheet ds-sheet--flat panel us-list">
            <span class="lbl bt-us-label">{tr('usage.bySession')}</span>
            {v.bySession.slice(0, 6).map((r) => (
              <button key={r.key} type="button" class="us-ses" onClick={() => openSession(r.key)}>
                <span class="ellipsis us-ses-name" title={name(r.key)}>{name(r.key)}</span>
                <span class="ds-meta">{several && sessionAssistant(r.key) ? `${assistantName(sessionAssistant(r.key)!)} · ` : ''}{sessionProject(r.key)}</span>
                {toks(r)}
                {cost(r)}
              </button>
            ))}
            <span class="ds-meta bt-us-tiny">{tr('usage.costInChat')}</span>
          </section>
        </div>
      )}
      {v && (v.byProvider.length > 1 || v.byProvider.some((r) => r.key !== 'claude')) && (
        <section class="ds-sheet ds-sheet--flat panel us-list">
          <span class="lbl bt-us-label">{tr('usage.byProvider')}</span>
          {v.byProvider.map((r) => {
            const flat = providerList.value.find((p) => p.id === r.key)?.flatRate;
            return (
              <div key={r.key} class="us-ses static">
                <span class="ellipsis us-ses-name mono ds-mono">{r.key}/</span>
                <span class="ds-meta ds-num">{tr('usage.turns', { n: r.turns })}</span>
                {toks(r)}
                {cost(r, flat)}
              </div>
            );
          })}
        </section>
      )}
      {v && v.byAssistant.length > 1 && (
        <section class="ds-sheet ds-sheet--flat panel us-list">
          <span class="lbl bt-us-label">{tr('usage.byAssistant')}</span>
          {v.byAssistant.map((r) => (
            <div key={r.key} class="us-ses static">
              <span class="ellipsis us-ses-name">{assistantName(r.key)}</span>
              <span class="ds-meta ds-num">{tr('usage.turns', { n: r.turns })}</span>
              {toks(r)}
              {cost(r)}
            </div>
          ))}
        </section>
      )}
      {v && (v.byShort?.length ?? 0) > 0 && (
        <section class="ds-sheet ds-sheet--flat panel us-list">
          <span class="lbl bt-us-label">{tr('usage.shortQuestions')}</span>
          {(v.byShort ?? []).map((r) => (
            <div key={r.key} class="us-ses static">
              <span class="ellipsis us-ses-name mono ds-mono">{r.key}</span>
              <span class="ds-meta ds-num">{tr('usage.turns', { n: r.turns })}</span>
              {toks(r)}
              {cost(r)}
            </div>
          ))}
          <span class="ds-meta bt-us-tiny">{tr('usage.shortNote')}</span>
        </section>
      )}
      {v && v.bySubagent.length > 0 && (
        <section class="ds-sheet ds-sheet--flat panel us-list">
          {/* Claude Code's subagents and outside sessions: named so when there is another assistant. */}
          <span class="lbl bt-us-label">{several ? `${assistantName('claude-code')} · ` : ''}{tr('usage.bySubagent')}</span>
          {v.bySubagent.map((r) => (
            <div key={r.key} class="us-ses static"><span class="ellipsis us-ses-name">{r.key}</span><span class="ds-meta ds-num">{tr('usage.sessionsN', { n: r.runs })}</span><span class="meta num ds-num" title={tr('cost.tokens', { n: exact(lang, r.tokens) })}>{tokens(lang, r.tokens)}</span></div>
          ))}
          <span class="ds-meta bt-us-tiny">{tr('usage.subagentNote')}</span>
        </section>
      )}
      {v && v.outside.sessions > 0 && <p class="meta ds-num" title={tr('cost.tokens', { n: exact(lang, v.outside.tokens) })}>{several ? `${assistantName('claude-code')} · ` : ''}{tr(officeKey('usage.outside', 'usage.outsideOffice'), { tokens: tokens(lang, v.outside.tokens), n: v.outside.sessions })}</p>}
      {/* The search index could not answer, or is still being built: the outside sessions' tokens are missing. */}
      {v?.partial && <p class="ds-meta" role="status">{tr('usage.outsidePartial')}</p>}
    </Page>
  );
}
