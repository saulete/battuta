import type { ValueFormat } from './rules.ts';

/**
 * How a page writes its figures in the language of whoever reads it: «35.000 €», «12,8 %», «60 mil €»
 * on an axis. A figure and its sign never part: the space before «%» or «€» does not break.
 */

export interface PageFormat {
  value: (n: number, f?: ValueFormat) => string;
  /** Shorter, for an axis («60 mil €»). */
  axis: (n: number, f?: ValueFormat) => string;
  /** A change against another period, with its sign («+16,2 %»). */
  change: (share: number) => string;
  /** A part of a whole («40 %»). */
  share: (part: number) => string;
}

const nbsp = (s: string) => s.replace(/ (?=[%€$£])|(?<=\d) (?=\S)/g, ' ');

export function pageFormat(lang: string, currency = 'EUR'): PageFormat {
  // Thousands grouped always, also in four figures («4.136 €»), as the rest of the page writes them.
  const g = { useGrouping: 'always' } as unknown as Intl.NumberFormatOptions;
  const money0 = new Intl.NumberFormat(lang, { style: 'currency', currency, maximumFractionDigits: 0, ...g });
  const money2 = new Intl.NumberFormat(lang, { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2, ...g });
  const int = new Intl.NumberFormat(lang, { maximumFractionDigits: 0, ...g });
  const dec = new Intl.NumberFormat(lang, { minimumFractionDigits: 1, maximumFractionDigits: 2, ...g });
  const pct = new Intl.NumberFormat(lang, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const pct0 = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 0 });
  const signed = new Intl.NumberFormat(lang, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero' });
  const compact = new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 1 });
  const compactMoney = new Intl.NumberFormat(lang, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 });
  const signed0 = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' });
  const value = (n: number, f: ValueFormat = 'number') => nbsp(
    f === 'change' ? signed.format(n)
      : f === 'money' ? (Math.abs(n) < 100 && !Number.isInteger(n) ? money2 : money0).format(n)
      : f === 'percent' ? pct.format(n)
        : f === 'decimal' ? dec.format(n)
          : Number.isInteger(n) || Math.abs(n) >= 100 ? int.format(n) : dec.format(n),
  );
  const axis = (n: number, f: ValueFormat = 'number') => nbsp(
    f === 'percent' ? pct0.format(n)
      : f === 'change' ? signed0.format(n)
      : Math.abs(n) < 10_000 ? value(n, f === 'money' && Number.isInteger(n) ? 'money' : f)
        : f === 'money' ? compactMoney.format(n) : compact.format(n),
  );
  return { value, axis, change: (s) => nbsp(signed.format(s)), share: (s) => nbsp(pct0.format(s)) };
}
