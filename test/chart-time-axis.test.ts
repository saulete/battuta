import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { periodLabel, periodTicks, timeWords, TIME_WORD_KEYS, type TimeGrain } from '../web/src/design/charts/time-axis.ts';
import { textWidth } from '../web/src/design/charts/scale.ts';

/** The words as the page box reads them: `pages.chart.*` of each language. */
const words = (lang: 'es' | 'en') => {
  const dict = JSON.parse(readFileSync(`src/shared/i18n/messages/${lang}/pages.json`, 'utf8')).pages.chart as Record<string, string>;
  return timeWords((k) => dict[k]!);
};
const es = words('es');
const en = words('en');

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
/** `n` days up to 15 Nov 2026, as a panel groups them. */
const daysTo = (n: number) => Array.from({ length: n }, (_, i) => isoDay(Date.UTC(2026, 10, 15) - (n - 1 - i) * 864e5));

describe('periodLabel', () => {
  it('writes each grain short for the axis, in Spanish and in English', () => {
    const cases: [TimeGrain, string, string, string][] = [
      ['day', '2026-11-15', '15 nov', 'Nov 15'],
      ['week', '2026-W46', 'sem 46', 'wk 46'],
      ['month', '2026-11', 'nov 26', 'Nov 26'],
      ['quarter', '2026-Q4', 'T4 26', 'Q4 26'],
      ['year', '2026', '2026', '2026'],
      ['hour', '2026-11-15T14', '14 h', '14:00'],
    ];
    for (const [grain, key, s, e] of cases) {
      assert.equal(periodLabel(key, grain, es), s, `${grain} es`);
      assert.equal(periodLabel(key, grain, en), e, `${grain} en`);
    }
  });

  it('writes it whole for the tip and the table', () => {
    assert.equal(periodLabel('2026-11-15', 'day', es, true), '15 nov 2026');
    assert.equal(periodLabel('2026-11-15', 'day', en, true), 'Nov 15, 2026');
    assert.equal(periodLabel('2026-W46', 'week', es, true), 'semana 46 de 2026');
    assert.equal(periodLabel('2026-11', 'month', es, true), 'noviembre 2026');
    assert.equal(periodLabel('2026-Q4', 'quarter', en, true), 'Q4 2026');
    assert.equal(periodLabel('2026-11-15T09', 'hour', es, true), '15 nov 2026, 9 h');
  });

  it('writes a key it cannot read as it came', () => {
    assert.equal(periodLabel('Canal web', 'day', es), 'Canal web');
    assert.equal(periodLabel('2026-13', 'month', es), '2026-13');
  });
});

describe('periodTicks', () => {
  /** Labels written never touch: each with its gap inside the room it has. */
  const spaced = (keys: string[], at: number[], labels: string[], width: number) => {
    const slot = width / keys.length;
    for (let k = 1; k < at.length; k++) {
      const room = (at[k]! - at[k - 1]!) * slot;
      assert.ok(room >= (textWidth(labels[k]!) + textWidth(labels[k - 1]!)) / 2 + 8, `${labels[k - 1]} · ${labels[k]} in ${room.toFixed(1)} px`);
    }
  };
  // The plot of a chart on a phone of 390 px (the sheet's padding and the value axis taken), and on a desktop sheet.
  const PHONE = 290;
  const DESK = 1180;

  it('7 days: every day on a desktop, every other day on a phone', () => {
    const keys = daysTo(7);
    assert.deepEqual(periodTicks(keys, 'day', es, DESK).at, [0, 1, 2, 3, 4, 5, 6]);
    const phone = periodTicks(keys, 'day', es, PHONE);
    assert.ok(phone.at.length >= 3, phone.labels.join(' '));
    spaced(keys, phone.at, phone.labels, PHONE);
  });

  it('30 days: Mondays on a phone, every other day on a desktop', () => {
    const keys = daysTo(30);
    const phone = periodTicks(keys, 'day', es, PHONE);
    assert.ok(phone.at.length >= 4 && phone.at.length <= 7, phone.labels.join(' '));
    assert.ok(phone.at.every((i) => new Date(`${keys[i]}T00:00:00Z`).getUTCDay() === 1), 'on Mondays');
    spaced(keys, phone.at, phone.labels, PHONE);
    const desk = periodTicks(keys, 'day', es, DESK);
    assert.ok(desk.at.length >= 10, desk.labels.join(' '));
    spaced(keys, desk.at, desk.labels, DESK);
  });

  it('90 days: the 1st and the 15th (or the months) on a phone, Mondays on a desktop', () => {
    const keys = daysTo(90);
    const phone = periodTicks(keys, 'day', es, PHONE);
    assert.ok(phone.at.every((i) => ['01', '15'].includes(keys[i]!.slice(8))), phone.labels.join(' '));
    assert.ok(phone.at.length >= 3, phone.labels.join(' '));
    spaced(keys, phone.at, phone.labels, PHONE);
    const desk = periodTicks(keys, 'day', es, DESK);
    assert.ok(desk.at.every((i) => new Date(`${keys[i]}T00:00:00Z`).getUTCDay() === 1), 'on Mondays');
    assert.ok(desk.at.length >= 10 && desk.at.length <= 14, desk.labels.join(' '));
    spaced(keys, desk.at, desk.labels, DESK);
  });

  it('365 days: months, named as months, every other one on a phone', () => {
    const keys = daysTo(365);
    const desk = periodTicks(keys, 'day', es, DESK);
    assert.equal(desk.at.length, 12, desk.labels.join(' '));
    assert.ok(desk.at.every((i) => keys[i]!.endsWith('-01')));
    assert.ok(desk.labels.includes('ene 26') && desk.labels.includes('nov 26'), desk.labels.join(' '));
    const phone = periodTicks(keys, 'day', es, PHONE);
    assert.ok(phone.at.length >= 3 && phone.at.length <= 6, phone.labels.join(' '));
    spaced(keys, phone.at, phone.labels, PHONE);
  });

  it('hours: on round hours, fewer as they crowd', () => {
    const keys = Array.from({ length: 48 }, (_, i) => `2026-11-${14 + Math.floor(i / 24)}T${String(i % 24).padStart(2, '0')}`);
    const desk = periodTicks(keys.slice(0, 24), 'hour', es, DESK);
    assert.ok(desk.at.length >= 8, desk.labels.join(' '));
    assert.ok(desk.labels.includes('0 h') && desk.labels.includes('12 h'), desk.labels.join(' '));
    const phone = periodTicks(keys, 'hour', es, PHONE);
    assert.ok(phone.at.length >= 2 && phone.at.length <= 8, phone.labels.join(' '));
    spaced(keys, phone.at, phone.labels, PHONE);
  });

  it('months, quarters, weeks and years thin out on round places', () => {
    const months = Array.from({ length: 36 }, (_, i) => `${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`);
    const m = periodTicks(months, 'month', es, PHONE);
    assert.ok(m.at.every((i) => (Number(months[i]!.slice(5)) - 1) % 3 === 0), m.labels.join(' '));
    const quarters = Array.from({ length: 12 }, (_, i) => `${2024 + Math.floor(i / 4)}-Q${(i % 4) + 1}`);
    assert.equal(periodTicks(quarters, 'quarter', en, DESK).at.length, 12);
    const weeks = Array.from({ length: 52 }, (_, i) => `2026-W${String(i + 1).padStart(2, '0')}`);
    const w = periodTicks(weeks, 'week', es, PHONE);
    spaced(weeks, w.at, w.labels, PHONE);
    assert.equal(w.at[0], 0);
    const years = Array.from({ length: 30 }, (_, i) => String(2000 + i));
    const y = periodTicks(years, 'year', es, PHONE);
    assert.ok(y.labels.every((l) => Number(l) % 5 === 0), y.labels.join(' '));
  });

  it('nothing to label is nothing; keys it cannot read thin out by place', () => {
    assert.deepEqual(periodTicks([], 'day', es, PHONE), { at: [], labels: [] });
    const odd = Array.from({ length: 60 }, (_, i) => `x${i}`);
    const t = periodTicks(odd, 'day', es, PHONE);
    assert.ok(t.at.length > 0 && t.at.length < 60);
    spaced(odd, t.at, t.labels, PHONE);
  });

  it('every word a grain needs is in both languages', () => {
    for (const lang of ['es', 'en'] as const) {
      const dict = JSON.parse(readFileSync(`src/shared/i18n/messages/${lang}/pages.json`, 'utf8')).pages.chart as Record<string, string>;
      for (const k of TIME_WORD_KEYS) assert.ok(dict[k], `${lang}: pages.chart.${k}`);
    }
  });
});
