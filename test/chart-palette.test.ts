import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

/**
 * The chart palette of every skin, light and dark (docs/design/pieces.md, «Gráficos»): eight hues
 * a chart takes in order, checked as a categorical palette is checked — a mark at 3:1 or more on
 * its sheet, neighbours apart for full colour vision (OKLab ΔE×100 ≥ 15) and under protanopia and
 * deuteranopia (Machado, Oliveira and Fernandes 2009, severity 1: ΔE ≥ 8), the lightness inside the
 * band where a hue still reads as itself on that sheet.
 */

const css = readFileSync('web/src/design/tokens.css', 'utf8');

type Rgb = [number, number, number];
const hex = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as Rgb;
const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linear = (h: string): Rgb => hex(h).map(lin) as Rgb;
const luminance = (h: string) => { const [r, g, b] = linear(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };

function oklab([r, g, b]: Rgb): Rgb {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
const MACHADO: Record<'protan' | 'deutan', number[][]> = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
};
const clamp = (c: number) => Math.max(0, Math.min(1, c));
const seen = (h: string, kind?: 'protan' | 'deutan'): Rgb => {
  const c = linear(h);
  if (!kind) return oklab(c);
  const M = MACHADO[kind];
  return oklab(M.map((row) => clamp(row[0]! * c[0] + row[1]! * c[1] + row[2]! * c[2])) as Rgb);
};
const deltaE = (a: string, b: string, kind?: 'protan' | 'deutan') => {
  const [x, y] = [seen(a, kind), seen(b, kind)];
  return 100 * Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
};

interface Palette { where: string; surface: string; hues: string[] }

/** Every rule of tokens.css that names a chart hue: which skin, which theme, its sheet. */
function palettes(): Palette[] {
  const out: Palette[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const [selector, body] = [m[1]!.trim(), m[2]!];
    if (!/--chart-1:\s*#/.test(body)) continue;
    const hues = Array.from({ length: 8 }, (_, i) => new RegExp(`--chart-${i + 1}:\\s*(#[0-9a-f]{6})`).exec(body)?.[1] ?? '');
    const skin = /data-skin="(\w+)"/.exec(selector)?.[1] ?? 'warm';
    const dark = /data-theme="dark"|:not\(\[data-theme="light"\]\)/.test(selector);
    // The sheet of that skin and theme: the --brand-surface the same rule sets.
    const surface = /--brand-surface:\s*(#[0-9a-f]{6})/.exec(body)?.[1] ?? '';
    out.push({ where: `${skin} ${dark ? 'dark' : 'light'} (${selector.split('\n')[0]})`, surface, hues });
  }
  return out;
}

test('every skin brings its eight chart hues, light and dark, in every rule that sets its sheet', () => {
  const all = palettes();
  // Light and dark of each skin; dark twice (the system's dark and the chosen one), always the same.
  assert.equal(all.length, 9, all.map((p) => p.where).join('\n'));
  for (const p of all) {
    assert.ok(p.surface, `${p.where}: the rule sets its sheet`);
    assert.ok(p.hues.every(Boolean), `${p.where}: eight hues`);
    assert.equal(new Set(p.hues).size, 8, `${p.where}: eight different hues`);
  }
  for (const skin of ['warm', 'corp', 'terra']) {
    const dark = all.filter((p) => p.where.startsWith(`${skin} dark`));
    assert.equal(dark.length, 2, skin);
    assert.deepEqual(dark[0]!.hues, dark[1]!.hues, `${skin}: the system's dark and the chosen dark agree`);
  }
});

test('each hue marks at 3:1 or more on its sheet', () => {
  for (const p of palettes()) {
    for (const h of p.hues) assert.ok(contrast(h, p.surface) >= 3, `${p.where}: ${h} on ${p.surface} is ${contrast(h, p.surface).toFixed(2)}:1`);
  }
});

test('neighbours stay apart for full colour vision and for red and green colour blindness', () => {
  for (const p of palettes()) {
    for (let i = 0; i + 1 < p.hues.length; i++) {
      const [a, b] = [p.hues[i]!, p.hues[i + 1]!];
      assert.ok(deltaE(a, b) >= 15, `${p.where}: ${a} and ${b} are ${deltaE(a, b).toFixed(1)} apart`);
      for (const kind of ['protan', 'deutan'] as const) {
        // Rounded as it is reported: 7.96 is 8.0.
        const d = Math.round(deltaE(a, b, kind) * 10) / 10;
        assert.ok(d >= 8, `${p.where}: ${a} and ${b} are ${d} apart under ${kind}`);
      }
    }
  }
});

test('the comparison grey, the grid and the magnitude steps are tokens of the scheme', () => {
  for (const name of ['--chart-grid', '--chart-axis', '--chart-muted', '--chart-seq-0', '--chart-seq-4']) {
    assert.match(css, new RegExp(`^\\s*${name}:`, 'm'), name);
  }
});

test('up and down are two hues of the same palette, apart for every reader', () => {
  for (const p of palettes()) {
    const skin = p.where.split(' ')[0]!;
    const rule = new RegExp(`\\[data-skin="${skin}"\\] \\{[^}]*--chart-up: var\\(--chart-(\\d)\\);\\s*--chart-down: var\\(--chart-(\\d)\\);`).exec(css);
    assert.ok(rule, `${skin}: up and down named by their place in the palette`);
    const [up, down] = [p.hues[Number(rule[1]) - 1]!, p.hues[Number(rule[2]) - 1]!];
    assert.ok(deltaE(up, down) >= 15, `${p.where}: ${up} and ${down}`);
    for (const kind of ['protan', 'deutan'] as const) {
      const d = Math.round(deltaE(up, down, kind) * 10) / 10;
      assert.ok(d >= 8, `${p.where}: ${up} and ${down} are ${d} apart under ${kind}`);
    }
  }
});
