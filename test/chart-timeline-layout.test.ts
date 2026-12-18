import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { layoutTimeline, timelineDomain, timelineList, timelineTable, zoomWindow, type EventMark, type GroupMark, type TimelineEvent, type TimelineLayout } from '../web/src/design/charts/timeline-layout.ts';
import { LEVEL_SPAN, canPan, entitiesOf, filterVisible, goToWindow, levelOf, levelWindow, minSpanOf, panWindow } from '../web/src/design/charts/timeline-nav.ts';

const TZ = 'Europe/Madrid';
const lanes = [{ id: 'adj', label: 'Adjudicación' }, { id: 'soc', label: 'Sociedades' }, { id: 'inv', label: 'La investigación' }];
const events: TimelineEvent[] = [
  { id: 'a1', lane: 'adj', title: 'Se aprueba el pliego', when: '2025-02-10' },
  { id: 'a2', lane: 'adj', title: 'Tres ofertas', when: '2025-03' },
  { id: 'a3', lane: 'adj', title: 'Votación del consejo', when: '2025-04-02T12:28:20' },
  { id: 'a4', lane: 'adj', title: 'Se levanta la sesión', when: '2025-04-02T13:13' },
  { id: 's1', lane: 'soc', title: 'Deja la sociedad (según él)', when: '2018', disputed: true },
  { id: 's2', lane: 'soc', title: 'Deja la sociedad (según el registro)', when: '2020-06-30' },
  { id: 'i1', lane: 'inv', title: 'Se abre el caso', when: '2026-09-22T09:00:00Z' },
];
const base = { events, lanes, timeZone: TZ, lang: 'es', width: 1000 };
const ev = (l: TimelineLayout, id: string) => l.marks.find((m): m is EventMark => m.kind === 'event' && m.id === id)!;

/** Many facts on one day: more than any row can hold. */
const crowded = (n: number): TimelineEvent[] => Array.from({ length: n }, (_, i) => ({ id: `c${String(i).padStart(3, '0')}`, lane: 'adj', title: `Hecho número ${i} del mismo día`, when: '2025-04-02' }));

function boxesTouch(marks: { lane: string; row: number; x0: number; x1: number }[]): string | null {
  for (const a of marks) for (const b of marks) {
    if (a !== b && a.lane === b.lane && a.row === b.row && a.x0 < b.x1 && b.x0 < a.x1) return `${JSON.stringify(a)} / ${JSON.stringify(b)}`;
  }
  return null;
}

describe('layoutTimeline', () => {
  it('puts every fact in its lane, on its time, and the lanes one under the other', () => {
    const l = layoutTimeline(base);
    assert.deepEqual(l.lanes.map((x) => x.id), ['adj', 'soc', 'inv']);
    for (let i = 1; i < l.lanes.length; i++) assert.equal(l.lanes[i]!.y, l.lanes[i - 1]!.y + l.lanes[i - 1]!.h);
    const xs = l.marks.filter((m) => m.kind === 'event').map((m) => m.x);
    assert.ok(xs.every((x) => x >= 0 && x <= l.plotWidth));
    assert.ok(ev(l, 'a1').x < ev(l, 'a3').x, 'in order of time');
    const hours = layoutTimeline({ ...base, window: [Date.parse('2025-04-02T08:00:00Z'), Date.parse('2025-04-02T14:00:00Z')] });
    assert.ok(ev(hours, 'a3').x < ev(hours, 'a4').x, 'and by the hour when hours show');
  });

  it('keeps every fact where it was when others are filtered out', () => {
    const all = layoutTimeline(base);
    const some = layoutTimeline({ ...base, visible: new Set(['a1', 'i1']) });
    const at = (l: typeof all) => Object.fromEntries(l.marks.filter((m) => m.kind === 'event').map((m) => [m.id, [m.x, m.row, m.x0, m.lane]]));
    assert.deepEqual(at(some), at(all), 'same x, same row');
    assert.deepEqual(some.lanes.map((x) => [x.y, x.h]), all.lanes.map((x) => [x.y, x.h]), 'lanes do not move');
    const hidden = some.marks.filter((m) => m.kind === 'event' && m.ghost).map((m) => m.id).sort();
    assert.deepEqual(hidden, ['a2', 'a3', 's1', 's2'], 'a3 stands for 2 April, a4 with it');
  });

  it('draws the same, by the pixel, whatever the machine\'s zone', () => {
    const was = process.env.TZ;
    const runs = ['UTC', 'America/Bogota', 'Asia/Tokyo'].map((tz) => { process.env.TZ = tz; return JSON.stringify(layoutTimeline(base)); });
    if (was === undefined) delete process.env.TZ; else process.env.TZ = was;
    assert.equal(runs[1], runs[0]);
    assert.equal(runs[2], runs[0]);
  });

  it('draws a date as a span around its middle when what it covers shows, and as a point when not', () => {
    const l = layoutTimeline(base);
    assert.equal(ev(l, 'a2').precise, false, 'a month over years: a span');
    assert.ok(ev(l, 'a2').spanX1 - ev(l, 'a2').spanX0 >= 3);
    assert.equal(ev(l, 'a1').precise, true, 'a day over years: a point');
    assert.equal(ev(l, 'a3').precise, true);
    const day = layoutTimeline({ ...base, window: [Date.parse('2025-02-09T00:00:00Z'), Date.parse('2025-02-11T00:00:00Z')] });
    assert.equal(ev(day, 'a1').precise, false, 'a day among hours: a span');
  });

  it('never lets two labels of a lane touch, with 1, 10 and 200 facts on the same day', () => {
    for (const n of [1, 10, 200]) {
      const l = layoutTimeline({ ...base, events: [...events, ...crowded(n)], sameDay: false });
      const boxes = l.marks.filter((m) => m.kind === 'group' || m.labelled);
      assert.equal(boxesTouch(boxes), null, `${n} facts`);
      const grouped = l.marks.filter((m) => m.kind === 'group').reduce((s, g) => s + (g.kind === 'group' ? g.ids.length : 0), 0);
      const labelled = l.marks.filter((m) => m.kind === 'event' && m.labelled).length;
      assert.equal(labelled + grouped, events.length + n, 'each fact written or counted in a «+N»');
      assert.ok(l.lanes[0]!.rows <= 5, 'a lane never grows past its rows');
    }
  });

  it('opens a lane whole when it is asked to', () => {
    const l = layoutTimeline({ ...base, events: [...events, ...crowded(30)], expanded: new Set(['adj']), sameDay: false });
    assert.equal(l.marks.filter((m) => m.kind === 'group').length, 0);
    assert.ok(l.lanes[0]!.rows > 5);
  });

  it('writes round ticks on the axis that never touch', () => {
    for (const width of [620, 1000, 1400]) {
      const l = layoutTimeline({ ...base, width });
      for (let i = 1; i < l.ticks.length; i++) assert.ok(l.ticks[i]!.x - l.ticks[i - 1]!.x >= l.ticks[i - 1]!.w + 8, `${width}: ${l.ticks.map((t) => t.label).join(' ')}`);
    }
    const day = layoutTimeline({ ...base, window: [Date.parse('2025-04-02T10:15:00Z'), Date.parse('2025-04-02T11:30:00Z')] });
    const labels = day.ticks.map((t) => t.label);
    assert.ok(labels.includes('13:00'), labels.join(' '));
    assert.ok(labels.every((x) => Number(x.slice(-2)) % 5 === 0), `round minutes: ${labels.join(' ')}`);
  });

  it('draws the facts of one day in one lane as one mark that knows them all, and apart when hours show', () => {
    const l = layoutTimeline({ ...base, events: [...events, ...crowded(200)] });
    const day = l.marks.filter((m): m is EventMark => m.kind === 'event' && m.members.length > 1);
    assert.equal(day.length, 1, 'one mark for 2 April in Adjudicación');
    assert.equal(day[0]!.members.length, 202, 'the 200 facts of the day and the two with an hour');
    assert.equal(day[0]!.labelled, true);
    assert.equal(day[0]!.moment.precision, 'day');
    assert.equal(l.marks.filter((m) => m.kind === 'group').length, 0, 'nothing left for a «+N»');
    assert.equal(boxesTouch(l.marks.filter((m) => m.kind === 'group' || m.labelled)), null);
    const hours = layoutTimeline({ ...base, window: [Date.parse('2025-04-02T08:00:00Z'), Date.parse('2025-04-02T14:00:00Z')] });
    assert.ok(ev(hours, 'a3') && ev(hours, 'a4'), 'under two days, each fact at its hour');
    assert.equal(ev(hours, 'a3').members.length, 1);
    const other = layoutTimeline({ ...base, events: [...events, { id: 'x', lane: 'soc', title: 'Otro carril', when: '2025-04-02' }] });
    assert.equal(ev(other, 'x').members.length, 1, 'another lane, another mark');
  });

  it('counts in a day\'s mark only what the filters leave, and draws it faint when they leave nothing', () => {
    const l = layoutTimeline({ ...base, visible: new Set(['a4']) });
    const day = ev(l, 'a3');
    assert.deepEqual(day.members.map((e) => e.id), ['a3', 'a4']);
    assert.deepEqual(day.shown, ['a4']);
    assert.equal(day.event.id, 'a4', 'its tip says the fact that is left');
    assert.equal(day.ghost, false);
    assert.equal(ev(layoutTimeline({ ...base, visible: new Set(['a1']) }), 'a3').ghost, true);
    const all = layoutTimeline(base);
    assert.deepEqual([day.x, day.row, day.x0, day.x1], [ev(all, 'a3').x, ev(all, 'a3').row, ev(all, 'a3').x0, ev(all, 'a3').x1], 'a filter moves nothing');
  });

  it('marks what nobody has reviewed yet', () => {
    const l = layoutTimeline({ ...base, events: [...events, { id: 'u', lane: 'inv', title: 'Sin revisar', when: '2024-01-10', unreviewed: true }] });
    assert.equal(ev(l, 'u').unreviewed, true);
    assert.equal(ev(l, 'a1').unreviewed, false);
  });

  it('writes the axis in the level chosen and never in hours over facts of a day', () => {
    const units = (l: TimelineLayout) => l.ticks.map((t) => t.label);
    const years = layoutTimeline({ ...base, level: 'year' });
    assert.ok(units(years).every((x) => /^\d{4}$/.test(x)), `years: ${units(years).join(' ')}`);
    const y2025: [number, number] = [Date.parse('2025-01-01T00:00:00Z'), Date.parse('2025-12-31T00:00:00Z')];
    const months = layoutTimeline({ ...base, window: y2025, level: 'month' });
    assert.ok(units(months).includes('abr'), `months: ${units(months).join(' ')}`);
    assert.ok(units(months).every((x) => /^[a-z]{3,4}\.?$/.test(x)), `months: ${units(months).join(' ')}`);
    const april: [number, number] = [Date.parse('2025-04-01T00:00:00Z'), Date.parse('2025-05-01T00:00:00Z')];
    const days = layoutTimeline({ ...base, window: april, level: 'day' });
    assert.ok(units(days).every((x) => /^\d{1,2}$/.test(x)), `days: ${units(days).join(' ')}`);
    // Two days over facts of a day only: days, not hours.
    const dayOnly = events.filter((e) => !e.when.includes('T'));
    const two = layoutTimeline({ ...base, events: dayOnly, window: [Date.parse('2025-02-09T00:00:00Z'), Date.parse('2025-02-11T00:00:00Z')] });
    assert.ok(units(two).every((x) => !x.includes(':')), `no hours: ${units(two).join(' ')}`);
    // A window of hours with facts that say an hour: hours.
    const hours = layoutTimeline({ ...base, window: [Date.parse('2025-04-02T08:00:00Z'), Date.parse('2025-04-02T14:00:00Z')] });
    assert.ok(units(hours).some((x) => x.includes(':')), `hours: ${units(hours).join(' ')}`);
  });

  it('leaves out what it cannot read, and says which', () => {
    const l = layoutTimeline({ ...base, events: [...events, { id: 'bad', lane: 'adj', title: 'x', when: 'ayer' }, { id: 'nolane', lane: 'zz', title: 'y', when: '2024' }] });
    assert.deepEqual(l.unread, ['bad', 'nolane']);
  });

  it('draws the zone it is given and, if it does not know it, UTC and says so', () => {
    const ok = layoutTimeline(base);
    assert.equal(ok.zone, TZ);
    assert.equal(ok.badZone, false);
    const bad = layoutTimeline({ ...base, timeZone: 'Europe/Madird' });
    assert.equal(bad.zone, 'UTC');
    assert.equal(bad.badZone, true);
  });

  it('has nothing to draw with no facts, and does not break', () => {
    const l = layoutTimeline({ ...base, events: [] });
    assert.equal(l.marks.length, 0);
    assert.equal(l.lanes.length, 3);
  });
});

describe('zoomWindow', () => {
  it('zooms around a point, never closer than ten minutes nor wider than the whole', () => {
    const dom = timelineDomain(events, TZ)!;
    const mid = (dom[0] + dom[1]) / 2;
    const [a, b] = zoomWindow(dom, dom, 0.5, mid);
    assert.ok(Math.abs((b - a) - (dom[1] - dom[0]) / 2) < 2);
    const tiny = zoomWindow([mid, mid + 3_600_000], dom, 0.0001, mid);
    assert.equal(tiny[1] - tiny[0], 600_000);
    assert.deepEqual(zoomWindow(dom, dom, 4, mid), dom);
  });
});

describe('timeline navigation', () => {
  const dom = timelineDomain(events, TZ)!;
  const DAY = 86_400_000;

  it('reads a window as years, months or days by its width', () => {
    assert.equal(levelOf(dom), 'year');
    assert.equal(levelOf([0, 200 * DAY]), 'month');
    assert.equal(levelOf([0, 31 * DAY]), 'day');
    assert.equal(levelOf([0, 3_600_000]), 'day');
  });

  it('opens a level around a moment, inside the whole', () => {
    const at = Date.parse('2025-04-02T12:00:00Z');
    const m = levelWindow('month', at, dom);
    assert.ok(Math.abs(m[1] - m[0] - LEVEL_SPAN.month) < 2);
    assert.ok(Math.abs((m[0] + m[1]) / 2 - at) < 2, 'centred');
    const d = levelWindow('day', at, dom);
    assert.ok(Math.abs(d[1] - d[0] - 31 * DAY) < 2);
    assert.deepEqual(levelWindow('year', at, dom).map(Math.round), dom.map(Math.round), 'ten years over eight: the whole');
    const edge = levelWindow('month', dom[0], dom);
    assert.equal(edge[0], dom[0], 'at the start it stays inside');
  });

  it('slides the window by a period or a share, and stops at the ends', () => {
    const w = levelWindow('month', Date.parse('2022-01-01T00:00:00Z'), dom);
    const next = panWindow(w, dom, 1);
    assert.ok(Math.abs(next[0] - w[1]) < 2, 'the next period starts where this one ends');
    const back = panWindow(w, dom, -0.25);
    assert.ok(Math.abs(w[0] - back[0] - (w[1] - w[0]) / 4) < 2);
    const end = panWindow(w, dom, 100);
    assert.equal(end[1], dom[1]);
    assert.ok(Math.abs(end[1] - end[0] - (w[1] - w[0])) < 2, 'the same width');
    assert.equal(canPan(end, dom, 1), false);
    assert.equal(canPan(end, dom, -1), true);
    assert.equal(canPan(dom, dom, -1), false);
  });

  it('goes to a year, a month or a day, centred, and refuses what is not a date', () => {
    const y = goToWindow('2025', dom, dom, TZ)!;
    assert.equal(y.level, 'month');
    const mid = (y.window[0] + y.window[1]) / 2;
    assert.ok(Math.abs(mid - (Date.parse('2025-01-01T00:00:00+01:00') + Date.parse('2026-01-01T00:00:00+01:00')) / 2) < 2, 'centred on 2025');
    const m = goToWindow('2025-04', dom, dom, TZ)!;
    assert.equal(m.level, 'day');
    assert.ok(Math.abs(m.window[1] - m.window[0] - 31 * DAY) < 2);
    const close: [number, number] = [Date.parse('2025-01-01T00:00:00Z'), Date.parse('2025-01-05T00:00:00Z')];
    const d = goToWindow('2025-04-02', close, dom, TZ)!;
    assert.ok(Math.abs(d.window[1] - d.window[0] - 4 * DAY) < 2, 'a day keeps a closer window');
    assert.ok(d.window[0] < Date.parse('2025-04-02T12:00:00+02:00') && d.window[1] > Date.parse('2025-04-02T12:00:00+02:00'));
    for (const bad of ['ayer', '2025-13', '2025-02-30', '2025-04-02T10:00', '']) assert.equal(goToWindow(bad, dom, dom, TZ), null, bad);
  });

  it('lets a timeline of days only zoom to two days, and one with hours to ten minutes', () => {
    assert.equal(minSpanOf(events, TZ), 600_000);
    assert.equal(minSpanOf(events.filter((e) => !e.when.includes('T')), TZ), 2 * DAY);
  });

  it('filters by entity and by lane together with the page\'s own filter', () => {
    const named: TimelineEvent[] = [
      { id: 'n1', lane: 'adj', title: 'a', when: '2025', entities: [{ id: 'ps', label: 'Puerto Seco' }, { id: 'mr', label: 'Marina' }] },
      { id: 'n2', lane: 'soc', title: 'b', when: '2025', entities: [{ id: 'mr', label: 'Marina' }] },
      { id: 'n3', lane: 'soc', title: 'c', when: '2025' },
    ];
    assert.deepEqual(entitiesOf(named, 'es'), [{ id: 'mr', label: 'Marina' }, { id: 'ps', label: 'Puerto Seco' }]);
    assert.equal(filterVisible(named, {}), null);
    const seen = new Set(['n2', 'n3']);
    assert.equal(filterVisible(named, { visible: seen }), seen);
    assert.deepEqual([...filterVisible(named, { entity: 'mr' })!], ['n1', 'n2']);
    assert.deepEqual([...filterVisible(named, { lane: 'soc' })!], ['n2', 'n3']);
    assert.deepEqual([...filterVisible(named, { entity: 'mr', lane: 'soc' })!], ['n2']);
    assert.deepEqual([...filterVisible(named, { entity: 'mr', visible: new Set(['n1']) })!], ['n1']);
  });
});

describe('timelineList and timelineTable', () => {
  it('groups the facts by day in order, at their precision, only the visible ones', () => {
    const groups = timelineList({ events, lanes, timeZone: TZ, lang: 'es', visible: new Set(['a1', 'a3', 'a4', 's1']) });
    assert.deepEqual(groups.map((g) => g.day), ['2018', '10 feb 2025', '2 abr 2025']);
    assert.deepEqual(groups[2]!.items.map((i) => [i.id, i.hour]), [['a3', '12:28'], ['a4', '13:13']]);
    assert.equal(groups[0]!.items[0]!.disputed, true);
  });

  it('gives the table the same facts, text columns not aligned as figures', () => {
    const t = timelineTable({ events, lanes, timeZone: TZ, lang: 'es', columns: ['Fecha', 'Carril', 'Hecho', 'Estado'], disputed: 'discutido' });
    assert.equal(t.rows.length, events.length);
    assert.deepEqual(t.numeric, [false, false, false, false]);
    assert.deepEqual(t.rows[0], ['2018', 'Sociedades', 'Deja la sociedad (según él)', 'discutido']);
  });

  it('says in the list and the table what nobody has reviewed', () => {
    const more = [...events, { id: 'u', lane: 'inv', title: 'Sin revisar', when: '2024-01-10', unreviewed: true, disputed: true }];
    const item = timelineList({ events: more, lanes, timeZone: TZ, lang: 'es' }).flatMap((g) => g.items).find((i) => i.id === 'u')!;
    assert.equal(item.unreviewed, true);
    const t = timelineTable({ events: more, lanes, timeZone: TZ, lang: 'es', columns: ['F', 'C', 'H', 'E'], disputed: 'discutido', unreviewed: 'sin revisar' });
    assert.deepEqual(t.rows.find((r) => r[2] === 'Sin revisar')!.slice(3), ['discutido · sin revisar']);
  });
});
