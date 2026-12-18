import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { layoutPeriods, periodList, periodTable, type Milestone, type Period } from '../web/src/design/charts/period-layout.ts';

const lanes = [{ id: 'edu', label: 'Formación' }, { id: 'job', label: 'Empleo' }, { id: 'own', label: 'Empresas' }, { id: 'post', label: 'Cargos' }, { id: 'home', label: 'Residencia' }];
const periods: Period[] = [
  { id: 'p1', lane: 'edu', title: 'Ingeniería industrial', from: '1997', to: '2002' },
  { id: 'p2', lane: 'edu', title: 'Máster en logística', from: '2003-09', to: '2004-06' },
  { id: 'p3', lane: 'job', title: 'Transportes Ejemplo', from: '2004-07', to: '2009-02' },
  { id: 'p4', lane: 'own', title: 'Nórdica Ejemplo Logística', from: '2009-03', to: null },
  { id: 'p5', lane: 'own', title: 'Socia de Pablo Ficticio en Lusitana', from: '2012', to: '2018', disputedUntil: '2020' },
  { id: 'p6', lane: 'own', title: 'Valcárcel Patrimonial (socia única)', from: '2016-05' },
  { id: 'p7', lane: 'post', title: 'Consejera de Puerto Seco Muestra', from: '2024-06' },
  { id: 'p8', lane: 'post', title: 'Patrona de la fundación', from: '2011', to: '2013' },
  { id: 'p9', lane: 'home', title: 'Valencia', from: '1979', to: '2004' },
  { id: 'p10', lane: 'home', title: 'Bilbao', from: '2004', to: '2009' },
  { id: 'p11', lane: 'home', title: 'Valencia', from: '2009' },
  { id: 'p12', lane: 'post', title: 'Gerente', from: '2019', to: '2019-04', disputed: true },
];
const milestones: Milestone[] = [
  { id: 'm1', date: '2009-03-02', title: 'Funda Nórdica', featured: true },
  { id: 'm2', date: '2022-06', title: 'Multa de competencia', featured: true },
  { id: 'm3', date: '2025-02', title: 'Su patrimonial compra la Nave 14' },
  { id: 'm4', date: '2025-04', title: 'Puerto Seco gana la terminal', featured: true },
  { id: 'm5', date: '2025-06', title: 'Compra Havenlijn' },
  { id: 'm6', date: '2026-04', title: 'Demanda mercantil', disputed: true },
];
const base = { lanes, periods, milestones, today: '2026-12-15', birth: '1979', width: 900, lang: 'es', ageText: (n: number) => `${n} años`, todayText: 'hoy' };

type Box = { x0: number; x1: number };
const touch = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1;

describe('layoutPeriods', () => {
  it('runs an open period up to today, and today at the right end', () => {
    const l = layoutPeriods(base);
    const p4 = l.bars.find((b) => b.id === 'p4')!;
    assert.equal(p4.open, true);
    assert.equal(p4.x1, l.today.x);
    assert.ok(l.today.x > base.width * 0.95 && l.today.x <= base.width);
    assert.equal(l.today.age, 47);
  });

  it('is a straight line in time: twice the years, twice the length', () => {
    const l = layoutPeriods(base);
    const bilbao = l.bars.find((b) => b.id === 'p10')!;
    const firstValencia = l.bars.find((b) => b.id === 'p9')!;
    const ratio = (firstValencia.x1 - firstValencia.x0) / (bilbao.x1 - bilbao.x0);
    assert.ok(Math.abs(ratio - 26 / 6) < 0.05, `ratio ${ratio}`);
  });

  it('puts periods of one lane that overlap in rows, never one over another, labels included', () => {
    for (const width of [620, 900, 1400]) {
      const l = layoutPeriods({ ...base, width });
      for (const a of l.bars) for (const b of l.bars) {
        if (a === b || a.lane !== b.lane || a.row !== b.row) continue;
        assert.ok(!touch({ x0: a.x0, x1: a.x1 }, { x0: b.x0, x1: b.x1 }), `${a.id} / ${b.id} at ${width}`);
        if (a.labelMode === 'right' || a.labelMode === 'left') assert.ok(!touch(a.labelBox, { x0: b.x0, x1: b.x1 }), `${a.id}'s label over ${b.id} at ${width}`);
      }
      assert.ok(l.lanes.find((x) => x.id === 'own')!.rows >= 2);
    }
  });

  it('writes a name inside its bar when it fits, outside when not, and never leaves it only in the tip if there is room', () => {
    const l = layoutPeriods(base);
    assert.equal(l.bars.find((b) => b.id === 'p4')!.labelMode, 'inside');
    const short = l.bars.find((b) => b.id === 'p12')!;
    assert.notEqual(short.labelMode, 'inside', 'four months cannot hold «Gerente»');
    assert.ok(['right', 'left'].includes(short.labelMode), `room beside it: ${short.labelMode}`);
  });

  it('hatches what is disputed: the whole period, or its tail until the date it may have lasted', () => {
    const l = layoutPeriods(base);
    const p5 = l.bars.find((b) => b.id === 'p5')!;
    assert.ok(p5.tail && p5.tail.x1 > p5.x1 && p5.tail.x0 === p5.x1);
    assert.equal(l.bars.find((b) => b.id === 'p12')!.disputed, true);
  });

  it('gives every milestone a name: its own, or its group\'s with «+N»; no group touches another', () => {
    const crowd: Milestone[] = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, date: `2025-${String((i % 12) + 1).padStart(2, '0')}`, title: `Hito de ejemplo número ${i}` }));
    for (const ms of [milestones, [...milestones, ...crowd]]) {
      for (const width of [620, 900]) {
        const l = layoutPeriods({ ...base, milestones: ms, width });
        const named = l.groups.flatMap((g) => g.ids);
        assert.deepEqual([...named].sort(), ms.map((m) => m.id).sort(), 'every diamond in exactly one named group');
        for (const g of l.groups) {
          assert.ok(g.text.length > 0);
          if (g.ids.length > 1) assert.match(g.text, new RegExp(`\\+${g.ids.length - 1}$`));
          assert.ok(g.x0 >= 0 && g.x1 <= width, `${g.text} inside`);
        }
        for (const a of l.groups) for (const b of l.groups) if (a !== b && a.row === b.row) assert.ok(!touch(a, b), `${a.text} / ${b.text}`);
      }
    }
  });

  it('writes the years under the axis with the age, round and apart, and none over «hoy»', () => {
    for (const width of [620, 900, 1400]) {
      const l = layoutPeriods({ ...base, width });
      const years = l.ticks.map((t) => t.year);
      const step = years[1]! - years[0]!;
      assert.ok([1, 2, 5, 10, 20].includes(step));
      assert.ok(years.every((y) => y % step === 0));
      for (let i = 1; i < l.ticks.length; i++) assert.ok(l.ticks[i]!.x - l.ticks[i - 1]!.x >= l.ticks[i - 1]!.w + 8);
      const last = l.ticks[l.ticks.length - 1]!;
      assert.ok(l.today.x - last.x >= last.w + 8, `${width}: the last year clear of «hoy»`);
      assert.equal(l.ticks.find((t) => t.year === 2000)?.age ?? 21, 21);
    }
  });

  it('draws the same whatever the machine\'s zone', () => {
    const was = process.env.TZ;
    const runs = ['UTC', 'Pacific/Kiritimati', 'America/Los_Angeles'].map((tz) => { process.env.TZ = tz; return JSON.stringify(layoutPeriods(base)); });
    if (was === undefined) delete process.env.TZ; else process.env.TZ = was;
    assert.equal(runs[1], runs[0]);
    assert.equal(runs[2], runs[0]);
  });

  it('has nothing to draw with nothing, and leaves out what it cannot read', () => {
    assert.equal(layoutPeriods({ ...base, periods: [], milestones: [] }).bars.length, 0);
    const l = layoutPeriods({ ...base, periods: [...periods, { id: 'bad', lane: 'edu', title: 'x', from: 'antes' }, { id: 'nolane', lane: 'zz', title: 'y', from: '2000' }] });
    assert.deepEqual(l.unread, ['bad', 'nolane']);
  });
});

describe('periodList and periodTable', () => {
  it('lists the life from today backwards, periods and milestones together', () => {
    const items = periodList({ ...base });
    assert.deepEqual(items.slice(0, 3).map((i) => i.id), ['m6', 'm5', 'm4']);
    assert.equal(items.find((i) => i.id === 'p4')!.when, '2009 – hoy');
    assert.equal(items.find((i) => i.id === 'p12')!.when, '2019', 'one year written once');
  });

  it('gives the table every period and milestone, as text', () => {
    const t = periodTable({ ...base, columns: ['Carril', 'Qué', 'Desde', 'Hasta', 'Estado'], milestonesLabel: 'Hitos', disputed: 'discutido' });
    assert.equal(t.rows.length, periods.length + milestones.length);
    assert.ok(t.rows.some((r) => r[1] === 'Nórdica Ejemplo Logística' && r[3] === 'hoy'));
    assert.deepEqual(t.numeric, [false, false, false, false, false]);
  });
});
