import { memo } from 'preact/compat';
import { useState } from 'preact/hooks';
import { t, appState } from '../store.ts';
import { compactTokens, exactTokens, money } from '../format.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import type { TokenPoint } from '../../../src/shared/usage.ts';

type ToggleKey = 'input' | 'written' | 'read' | 'reasoning' | 'answer';

/** The three input-side counts, in stack order and colour, with the key its legend switch toggles. */
const BASE = [
  ['inputTokens', 'tkcols-in', 'usage.input', 'input'],
  ['cacheCreationTokens', 'tkcols-cw', 'usage.cacheWritten', 'written'],
  ['cacheReadTokens', 'tkcols-cr', 'usage.cacheRead', 'read'],
] as const;

/** The reasoning tokens of a point, inside its output; 0 when the provider did not report them. */
const reasoningOf = (p: TokenPoint) => p.usage?.reasoningTokens ?? 0;
/** The output that is not reasoning. Absence of the reasoning field leaves the whole output here. */
const answerOf = (p: TokenPoint) => (p.usage ? Math.max(0, p.usage.outputTokens - reasoningOf(p)) : 0);

/**
 * The token columns: one stack per turn or day, the counts in their colours, and a grey
 * block for what an older line could not split. Output is split into reasoning and answer when a
 * turn reports the reasoning field; absent, it stays whole and no empty slice is drawn.
 * `panel` is the 280 px chart under Uso; `wide` is the same chart on the Uso screen. Straight tops
 * and no gaps: at 6 px a radius eats the column and turns it into a pile of pills.
 *
 * The legend is the switch: each piece is a button with `aria-pressed`; an off piece leaves the
 * columns, the legend's value and the tooltip, and the columns rescale to the tallest visible one
 * (the head's total stays the real one and a small note says what the scale leaves out). The last
 * visible piece cannot be turned off. The state is per visit: no prefs, no settings.
 *
 * One tab stop, arrows inside it (as the file tabs): 30 columns must not put 30 stops before
 * «Contexto». One tooltip for the whole plot, as wide as its content (min 172 px, max 260) and
 * clamped to the plot's edges so it never leaves the 280 px panel; a label too long is cut with
 * «…», the number never is. Memoised: a parent state change with the same series must not redraw
 * 30 columns.
 */
function TokenColumnsInner({ points, kind }: { points: TokenPoint[]; kind: 'panel' | 'wide' }) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const [focus, setFocus] = useState(0);
  const [tip, setTip] = useState<number | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<ToggleKey>>(() => new Set());
  if (!points.length) return null;
  const sums = points.reduce((a, p) => ({
    total: a.total + p.tokens,
    input: a.input + (p.usage?.inputTokens ?? 0),
    written: a.written + (p.usage?.cacheCreationTokens ?? 0),
    read: a.read + (p.usage?.cacheReadTokens ?? 0),
    reasoning: a.reasoning + reasoningOf(p),
    answer: a.answer + answerOf(p),
    unknown: a.unknown + p.unknown,
  }), { total: 0, input: 0, written: 0, read: 0, reasoning: 0, answer: 0, unknown: 0 });
  const hasReasoning = sums.reasoning > 0;
  const outputLabel: Key = hasReasoning ? 'usage.answer' : 'usage.output';
  type LegendItem = { key: ToggleKey; cls: string; name: Key; value: number };
  const legend: LegendItem[] = [
    ...BASE.map(([field, cls, name, key]) => ({ key, cls, name, value: sums[key] })),
    ...(hasReasoning ? [{ key: 'reasoning' as const, cls: 'tkcols-rz', name: 'usage.reasoning' as const, value: sums.reasoning }] : []),
    ...(sums.answer > 0 ? [{ key: 'answer' as const, cls: 'tkcols-out', name: outputLabel, value: sums.answer }] : []),
  ].filter((i) => i.value > 0);
  const onCount = legend.filter((i) => !hidden.has(i.key)).length;
  const toggle = (key: ToggleKey) => setHidden((old) => {
    const next = new Set(old);
    if (next.has(key)) { next.delete(key); return next; }
    // The last visible piece stays: the chart would have nothing to scale.
    if (legend.filter((i) => !next.has(i.key)).length <= 1) return old;
    next.add(key); return next;
  });
  const hideValue = (p: TokenPoint) =>
    (hidden.has('input') ? p.usage?.inputTokens ?? 0 : 0) +
    (hidden.has('written') ? p.usage?.cacheCreationTokens ?? 0 : 0) +
    (hidden.has('read') ? p.usage?.cacheReadTokens ?? 0 : 0) +
    (hidden.has('reasoning') ? reasoningOf(p) : 0) +
    (hidden.has('answer') ? answerOf(p) : 0);
  const visibleTokens = (p: TokenPoint) => p.tokens - hideValue(p);
  const max = Math.max(1, ...points.map(visibleTokens));
  const when = (p: TokenPoint, i: number) => kind === 'panel'
    ? tr('usage.turnN', { n: p.turn ?? i + 1 })
    : new Date(p.at).toLocaleDateString(lang, { day: 'numeric', month: 'short' });
  /** Its money as known: the priced part, and how many turns have no known price. */
  const cost = (p: TokenPoint) => {
    const plan = p.plan ?? 0;
    const unpriced = p.unpriced ?? 0;
    if (plan > 0 && plan >= p.turns) return tr('cost.included');
    if (unpriced > 0 && unpriced + plan >= p.turns) return tr('usage.noPrice');
    if (unpriced > 0) return tr('usage.partPrice', { money: money(lang, p.costUsd), n: unpriced });
    return money(lang, p.costUsd);
  };
  /** No token reported: a turn marked so, or a day whose every turn was. */
  const noTokens = (p: TokenPoint) => !!p.unreported || (!!p.untokened && p.untokened >= p.turns);
  const untokened = (p: TokenPoint) => (p.untokened ? [p.untokened === 1 ? tr('usage.untokenedOne') : tr('usage.untokened', { n: p.untokened })] : []);
  const label = (p: TokenPoint, i: number) => {
    if (p.tokens === 0 && p.turns === 0) return `${when(p, i)}: ${tr('usage.noTurns')}`;
    // A turn whose assistant reported no tokens: said, never «0 tokens».
    if (noTokens(p)) return `${when(p, i)}: ${tr('usage.tokensUnreported')} · ${cost(p)}`;
    const rz = reasoningOf(p);
    const parts = p.usage
      ? [
        ...BASE.filter(([, , , key]) => !hidden.has(key)).map(([field, , name]) => `${tr(name)} ${exactTokens(lang, p.usage![field])}`),
        ...(!hidden.has('reasoning') && rz > 0 ? [`${tr('usage.reasoning')} ${exactTokens(lang, rz)}`] : []),
        ...(!hidden.has('answer') ? [`${tr(outputLabel)} ${exactTokens(lang, answerOf(p))}`] : []),
      ].join(', ')
      : tr('usage.noDetail');
    return [`${when(p, i)}: ${tr('cost.tokens', { n: exactTokens(lang, p.tokens) })}`, cost(p), parts, ...untokened(p)].join(' · ');
  };
  const scope = points.length === 1
    ? tr(kind === 'panel' ? 'usage.lastTurnOne' : 'usage.lastDayOne')
    : tr(kind === 'panel' ? 'usage.lastTurns' : 'usage.lastDays', { n: points.length });
  const active = Math.min(focus, points.length - 1);
  const onKey = (e: KeyboardEvent, i: number) => {
    const n = points.length;
    const to = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setFocus(to);
    const cols = (e.currentTarget as HTMLElement).parentElement?.querySelectorAll('.tkcols-col');
    const el = cols?.[to];
    if (el instanceof HTMLElement) el.focus();
  };
  const cells = (p: TokenPoint) => (
    <>
      {p.usage && BASE.map(([field, cls, , key]) => !hidden.has(key) && p.usage![field] > 0 && <span key={field} class={`tkcols-cell ${cls}`} style={{ flex: p.usage![field] }} />)}
      {!hidden.has('reasoning') && reasoningOf(p) > 0 && <span class="tkcols-cell tkcols-rz" style={{ flex: reasoningOf(p) }} />}
      {!hidden.has('answer') && answerOf(p) > 0 && <span class="tkcols-cell tkcols-out" style={{ flex: answerOf(p) }} />}
      {p.unknown > 0 && <span class="tkcols-cell tkcols-none" style={{ flex: p.unknown }} />}
    </>
  );
  const tipGrid = (p: TokenPoint) => p.usage ? (
    <span class="tkcols-tip-grid">
      {BASE.filter(([, , , key]) => !hidden.has(key)).map(([field, cls, name]) => p.usage![field] > 0 && (
        <span class="tkcols-item" key={field}><i class={`tkcols-dot ${cls}`} /><span class="tkcols-name">{tr(name)}</span> <b>{compactTokens(lang, p.usage![field])}</b></span>
      ))}
      {!hidden.has('reasoning') && reasoningOf(p) > 0 && <span class="tkcols-item"><i class="tkcols-dot tkcols-rz" /><span class="tkcols-name">{tr('usage.reasoning')}</span> <b>{compactTokens(lang, reasoningOf(p))}</b></span>}
      {!hidden.has('answer') && <span class="tkcols-item"><i class="tkcols-dot tkcols-out" /><span class="tkcols-name">{tr(outputLabel)}</span> <b>{compactTokens(lang, answerOf(p))}</b></span>}
    </span>
  ) : <span class="tkcols-tip-note">{tr(noTokens(p) ? 'usage.tokensUnreported' : 'usage.noDetail')}</span>;
  const offNames = legend.filter((i) => hidden.has(i.key)).map((i) => tr(i.name));
  const shown = tip !== null ? points[tip] : undefined;
  return (
    <div class={`tkcols${kind === 'wide' ? ' tkcols-wide' : ''}`}>
      <div class="tkcols-head">
        <span class="tkcols-title">{tr('usage.composition')}</span>
        <span class="tkcols-scope">{scope}</span>
        <span class="tkcols-total" title={tr('cost.tokens', { n: exactTokens(lang, sums.total) })}>{compactTokens(lang, sums.total)}</span>
      </div>
      <div class="tkcols-plot" role="group" aria-label={tr(kind === 'panel' ? 'usage.columnsAria' : 'usage.columnsAriaDay', { total: tr('cost.tokens', { n: exactTokens(lang, sums.total) }) })}>
        {points.map((p, i) => (
          <span
            key={`${p.at}-${i}`}
            class={`tkcols-col${p.tokens === 0 && p.turns === 0 ? ' tkcols-col-empty' : ''}`}
            style={{ height: `${(visibleTokens(p) / max) * 100}%` }}
            tabIndex={i === active ? 0 : -1}
            role="img"
            aria-label={label(p, i)}
            title={label(p, i)}
            onFocus={() => { setFocus(i); setTip(i); }}
            onBlur={() => setTip(null)}
            onMouseEnter={() => setTip(i)}
            onMouseLeave={() => setTip(null)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {cells(p)}
          </span>
        ))}
        {shown && tip !== null && (
          <span
            class="tkcols-tip on"
            style={{ left: `clamp(130px, ${((tip + 0.5) / points.length) * 100}%, calc(100% - 130px))`, width: 'max-content', minWidth: '172px', maxWidth: '260px' }}
            aria-hidden="true"
          >
            <span class="tkcols-tip-head">{when(shown, tip)}<b>{noTokens(shown) ? '—' : compactTokens(lang, shown.tokens)}</b></span>
            {shown.tokens === 0 && shown.turns === 0
              ? <span class="tkcols-tip-note">{tr('usage.noTurns')}</span>
              : <>
                {(shown.costUsd > 0 || !!shown.unpriced || !!shown.plan) && <span class="tkcols-tip-cost">{cost(shown)}</span>}
                {tipGrid(shown)}
              </>}
          </span>
        )}
      </div>
      {kind === 'wide' && <div class="tkcols-axis"><span>{when(points[0]!, 0)}</span><span>{when(points[points.length - 1]!, points.length - 1)}</span></div>}
      <div class="tkcols-legend">
        {legend.map((i) => {
          const off = hidden.has(i.key);
          const last = !off && onCount === 1;
          return (
            <button
              key={i.key}
              type="button"
              class="tkcols-item"
              aria-pressed={!off}
              aria-disabled={last || undefined}
              title={last ? tr('usage.lastPiece') : undefined}
              onClick={() => toggle(i.key)}
            >
              <i class={`tkcols-dot ${i.cls}`} />
              <span class="tkcols-name">{tr(i.name)}</span>
              {!off && <b>{compactTokens(lang, i.value)}</b>}
            </button>
          );
        })}
        {sums.unknown > 0 && <span class="tkcols-item" title={tr('cost.tokens', { n: exactTokens(lang, sums.unknown) })}><i class="tkcols-dot tkcols-none" />{tr('usage.noDetail')} <b>{compactTokens(lang, sums.unknown)}</b></span>}
      </div>
      {offNames.length > 0 && (
        <span class="tkcols-note">{tr('usage.scaleWithout', { names: new Intl.ListFormat(lang, { style: 'long', type: 'conjunction' }).format(offNames) })}</span>
      )}
    </div>
  );
}

export const TokenColumns = memo(TokenColumnsInner);
