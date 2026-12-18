import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { layoutNetwork, networkList, networkTable, type NetEdge, type NetNode } from '../web/src/design/charts/network-layout.ts';

const nodes: NetNode[] = [
  { id: 'ps', label: 'Puerto Seco Muestra', sub: 'Adjudicataria', kind: 'org' },
  { id: 'marina', label: 'Marina Ejemplo', sub: 'Consejera', kind: 'person' },
  { id: 'andres', label: 'Andrés Muestra', sub: 'Consejero', kind: 'person' },
  { id: 'nordica', label: 'Nórdica Ejemplo', kind: 'org' },
  { id: 'nave', label: 'Nave 14', sub: 'Inmueble', kind: 'asset' },
  { id: 'apm', label: 'Autoridad Portuaria', kind: 'org' },
  { id: 'pablo', label: 'Pablo Ficticio', sub: 'Vocal del consejo', kind: 'person' },
  { id: 'puerto', label: 'Puerto de Muestra', kind: 'place' },
  { id: 'lucia', label: 'Lucía Valcárcel', kind: 'person' },
  { id: 'solo', label: 'Sin relaciones', kind: 'person' },
];
const edges: NetEdge[] = [
  { id: 'e1', from: 'marina', to: 'ps', type: 'cargo', label: 'consejera' },
  { id: 'e2', from: 'andres', to: 'ps', type: 'cargo', label: 'consejero' },
  { id: 'e3', from: 'nordica', to: 'ps', type: 'propiedad', label: '40 %' },
  { id: 'e4', from: 'ps', to: 'nave', type: 'contrato', label: 'arrendataria' },
  { id: 'e5', from: 'apm', to: 'ps', type: 'contrato', label: 'adjudica' },
  { id: 'e6', from: 'pablo', to: 'apm', type: 'cargo', label: 'vocal' },
  { id: 'e7', from: 'marina', to: 'nordica', type: 'propiedad', label: 'fundadora' },
  { id: 'e8', from: 'lucia', to: 'marina', type: 'familia', label: 'hermana', disputed: true },
  { id: 'e9', from: 'apm', to: 'puerto', type: 'lugar', label: 'gestiona' },
  { id: 'bad', from: 'ps', to: 'nadie', type: 'cargo' },
];
const types = [{ id: 'cargo', label: 'Cargo' }, { id: 'propiedad', label: 'Propiedad' }, { id: 'contrato', label: 'Contratación' }, { id: 'familia', label: 'Familia' }, { id: 'lugar', label: 'Lugar' }];

type Box = { x0: number; x1: number; y0: number; y1: number };
const cross = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
/** Every label and every mark: none of them may cover another. */
function anyCross(l: ReturnType<typeof layoutNetwork>): string | null {
  const boxes = l.nodes.flatMap((n) => [{ id: `${n.id}·label`, ...n.labelBox }, { id: `${n.id}·mark`, x0: n.x - n.r, x1: n.x + n.r, y0: n.y - n.r, y1: n.y + n.r }]);
  for (const a of boxes) for (const b of boxes) {
    if (a.id < b.id && a.id.split('·')[0] !== b.id.split('·')[0] && cross(a, b)) return `${a.id} / ${b.id}`;
  }
  return null;
}

/** A shuffle that is the same every run. */
function shuffled<T>(xs: readonly T[], seed: number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) { seed = (seed * 48271) % 2147483647; const j = seed % (i + 1); [out[i], out[j]] = [out[j]!, out[i]!]; }
  return out;
}

/** A large network: a hub, its ring and their own contacts, made up and repeatable. */
function big(n: number): { nodes: NetNode[]; edges: NetEdge[] } {
  const ns: NetNode[] = Array.from({ length: n }, (_, i) => ({ id: `n${String(i).padStart(3, '0')}`, label: `Entidad de ejemplo ${i}`, sub: i % 3 ? 'Sociedad' : undefined, kind: (['person', 'org', 'asset', 'place'] as const)[i % 4]! }));
  const es: NetEdge[] = [];
  for (let i = 1; i < n; i++) es.push({ id: `a${i}`, from: ns[i]!.id, to: ns[i < 12 ? 0 : (i * 7) % 12]!.id, type: 'cargo' });
  for (let i = 12; i < n; i += 5) es.push({ id: `b${i}`, from: ns[i]!.id, to: ns[(i * 3) % n]!.id, type: 'propiedad' });
  return { nodes: ns, edges: es.filter((e) => e.from !== e.to) };
}

describe('layoutNetwork', () => {
  it('puts the centre in the middle, its relations around it and the rest further out', () => {
    const l = layoutNetwork({ nodes, edges, center: 'ps', width: 1000 });
    const at = Object.fromEntries(l.nodes.map((n) => [n.id, n]));
    assert.equal(l.centerId, 'ps');
    assert.equal(at.ps!.ring, 0);
    assert.equal(Math.round(at.ps!.x), 500);
    for (const id of ['marina', 'andres', 'nordica', 'nave', 'apm']) assert.equal(at[id]!.ring, 1, id);
    for (const id of ['pablo', 'lucia', 'puerto']) assert.equal(at[id]!.ring, 2, id);
    assert.equal(at.solo!.ring, -1, 'no relation: apart, under the rest');
    // Farther rings sit farther from the middle, on the side of what they hang from.
    assert.ok(Math.abs(at.pablo!.x - 500) > Math.abs(at.apm!.x - 500));
    assert.equal(Math.sign(at.pablo!.x - 500), Math.sign(at.apm!.x - 500));
  });

  it('leaves out a relation to a node that does not exist, and says which', () => {
    const l = layoutNetwork({ nodes, edges, center: 'ps', width: 1000 });
    assert.deepEqual(l.ignored, ['bad']);
    assert.equal(l.edges.length, 9);
  });

  it('takes the node with most relations as the centre when none is given', () => {
    assert.equal(layoutNetwork({ nodes, edges, width: 1000 }).centerId, 'ps');
  });

  it('draws the same, by the pixel, whatever order the nodes and relations come in', () => {
    const a = layoutNetwork({ nodes, edges, center: 'ps', width: 1000 });
    for (const seed of [3, 11, 97]) {
      const b = layoutNetwork({ nodes: shuffled(nodes, seed), edges: shuffled(edges, seed + 1), center: 'ps', width: 1000 });
      assert.deepEqual(b.nodes.map((n) => [n.id, n.x, n.y]).sort(), a.nodes.map((n) => [n.id, n.x, n.y]).sort());
      assert.deepEqual(b.edges.map((e) => [e.id, e.path]).sort(), a.edges.map((e) => [e.id, e.path]).sort());
    }
  });

  it('never lets a label cover another label or a mark, with 10, 40 and 60 nodes and at 620 px', () => {
    assert.equal(anyCross(layoutNetwork({ nodes, edges, center: 'ps', width: 1000 })), null);
    for (const n of [40, 60]) {
      for (const width of [620, 1100]) {
        const g = big(n);
        assert.equal(anyCross(layoutNetwork({ ...g, width })), null, `${n} nodes at ${width}`);
      }
    }
  });

  it('keeps every node inside the drawing', () => {
    const g = big(60);
    for (const width of [620, 1100]) {
      const l = layoutNetwork({ ...g, width });
      for (const n of l.nodes) assert.ok(n.labelBox.x0 >= 0 && n.labelBox.x1 <= width && n.labelBox.y0 >= 0 && n.labelBox.y1 <= l.height, `${n.id} at ${width}`);
    }
  });

  it('shows the 60 with most relations of a large network, and always the chosen one', () => {
    const g = big(150);
    const l = layoutNetwork({ ...g, width: 1100 });
    assert.equal(l.nodes.length, 60);
    assert.equal(l.hidden, 90);
    const degree = (id: string) => g.edges.filter((e) => e.from === id || e.to === id).length;
    const shownMin = Math.min(...l.nodes.map((n) => degree(n.id)));
    const left = g.nodes.filter((n) => !l.nodes.some((m) => m.id === n.id));
    assert.ok(left.every((n) => degree(n.id) <= shownMin), 'none left out has more relations than one shown');
    const quiet = left[left.length - 1]!.id;
    const withChosen = layoutNetwork({ ...g, width: 1100, selected: quiet });
    assert.ok(withChosen.nodes.some((n) => n.id === quiet));
    assert.equal(layoutNetwork({ ...g, width: 1100, limit: 120 }).nodes.length, 120);
  });

  it('draws nothing for nothing, and a lone node alone', () => {
    assert.equal(layoutNetwork({ nodes: [], edges: [], width: 800 }).nodes.length, 0);
    const one = layoutNetwork({ nodes: [nodes[0]!], edges: [], width: 800 });
    assert.equal(one.nodes.length, 1);
    assert.equal(one.centerId, 'ps');
  });

  it('gives the keyboard columns from left to right, each from top to bottom', () => {
    const l = layoutNetwork({ nodes, edges, center: 'ps', width: 1000 });
    const at = Object.fromEntries(l.nodes.map((n) => [n.id, n]));
    for (const col of l.columns) for (let i = 1; i < col.length; i++) assert.ok(at[col[i]!]!.y > at[col[i - 1]!]!.y);
    const xs = l.columns.map((c) => at[c[0]!]!.x);
    assert.ok(l.columns.some((c) => c.includes('ps')));
    assert.ok(xs.slice(0, -1).every((x, i) => i === 0 || x >= xs[i - 1]!), 'left to right (the loose row last)');
  });
});

describe('networkList', () => {
  it('lists the centre, its relations grouped by type in the given order, and the rest', () => {
    const list = networkList({ nodes, edges, center: 'ps', types });
    assert.equal(list.center!.id, 'ps');
    assert.equal(list.center!.count, 5);
    assert.deepEqual(list.groups.map((g) => [g.type, g.items.map((i) => i.node.id)]), [
      ['cargo', ['andres', 'marina']],
      ['propiedad', ['nordica']],
      ['contrato', ['apm', 'nave']],
    ]);
    assert.equal(list.groups[2]!.items.find((i) => i.node.id === 'nave')!.out, true, 'Puerto Seco → Nave 14');
    assert.deepEqual(list.others.map((o) => o.edge.id), ['e9', 'e8', 'e7', 'e6'], 'by who, then whom');
    assert.equal(list.others.find((o) => o.edge.id === 'e8')!.edge.disputed, true);
  });
});

describe('networkTable', () => {
  it('gives every relation that is drawn, as text', () => {
    const t = networkTable({ nodes, edges, types, columns: ['De', 'Relación', 'A', 'Estado'], disputed: 'discutida' });
    assert.equal(t.rows.length, 9);
    assert.deepEqual(t.numeric, [false, false, false, false]);
    assert.ok(t.rows.some((r) => r[0] === 'Lucía Valcárcel' && r[1] === 'Familia · hermana' && r[2] === 'Marina Ejemplo' && r[3] === 'discutida'));
  });
});
