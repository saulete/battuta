import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assetRefsOf, assetTypeOf, bundleKindOf, namedInStyle } from '../src/shared/doc-assets.ts';

/**
 * The pieces a document's copy carries with it (spec 6): the pictures a Markdown or HTML document
 * shows by a relative path, and the local style sheets of an HTML page. Never a script, never an
 * address of the web, never a path from the root.
 */

test('which documents carry pieces, and what each piece is by its name', () => {
  assert.equal(bundleKindOf('sondeos/sondeos-2026-11-22.md'), 'markdown');
  assert.equal(bundleKindOf('web/index.HTML'), 'html');
  assert.equal(bundleKindOf('notas.txt'), null);
  assert.equal(assetTypeOf('graficos/media.svg'), 'image');
  assert.equal(assetTypeOf('estilo.css'), 'style');
  assert.equal(assetTypeOf('app.js'), null);
});

test('a Markdown document: its pictures by a relative path, once each, decoded, without query or anchor', () => {
  const md = [
    '# Sondeos',
    '![Media de voto](graficos/media-2026-11-22.svg)',
    '![Evolución](graficos/evolucion%202026.svg "título")',
    '<img src="./fotos/a.png" alt="a">',
    '![otra vez](graficos/media-2026-11-22.svg)',
    '![web](https://example.com/x.png) ![raíz](/etc/x.png) ![datos](data:image/png;base64,AA==) ![ancla](#x)',
    '[un enlace, no una imagen](informe.md)',
    '```',
    '![en un bloque](no/cuenta.png)',
    '```',
    '![con consulta](graficos/x.svg?v=2)',
  ].join('\n');
  assert.deepEqual(assetRefsOf(md, 'markdown'), [
    { ref: 'graficos/media-2026-11-22.svg', type: 'image' },
    { ref: 'graficos/evolucion 2026.svg', type: 'image' },
    { ref: 'fotos/a.png', type: 'image' },
    { ref: 'graficos/x.svg', type: 'image' },
  ]);
});

test('an HTML page: its pictures and its local style sheets, never its scripts', () => {
  const html = `<!doctype html><html><head>
    <link rel="stylesheet" href="css/estilo.css">
    <link href='tema.css' rel='stylesheet'>
    <link rel="icon" href="favicon.png">
    <link rel="stylesheet" href="https://cdn.example.com/x.css">
    <script src="app.js"></script>
  </head><body><img src="img/logo.svg" alt="logo"><IMG SRC="img/foto.jpg"></body></html>`;
  assert.deepEqual(assetRefsOf(html, 'html'), [
    { ref: 'css/estilo.css', type: 'style' },
    { ref: 'tema.css', type: 'style' },
    { ref: 'img/logo.svg', type: 'image' },
    { ref: 'img/foto.jpg', type: 'image' },
  ]);
});

test('a piece that is not a picture or a style sheet by its name is said, never copied', () => {
  assert.deepEqual(assetRefsOf('![x](datos/tabla.csv)', 'markdown'), [{ ref: 'datos/tabla.csv', type: null }]);
});

test('read as the page reads it: pictures by reference, an address in <…> with spaces, a lone %, entities, an alt with «>», never code', () => {
  const md = [
    '![por referencia][graf]',
    '',
    '[graf]: graficos/por%20referencia.svg',
    '',
    '![con espacios](<graficos/con espacio.png>)',
    '![por ciento](graficos/100%.png)',
    '<img alt="a > b" src="graficos/alt.png">',
    '<img src="graficos/a&amp;b.png">',
    'En línea: `![no](no/en-linea.png)`',
    '',
    '    ![sangrado](no/sangrado.png)',
    '',
    '![punto](./graficos/punto.png) y ![otra vez](graficos/punto.png)',
  ].join('\n');
  assert.deepEqual(assetRefsOf(md, 'markdown').map((r) => r.ref), [
    'graficos/por referencia.svg', 'graficos/con espacio.png', 'graficos/100%.png', 'graficos/alt.png', 'graficos/a&b.png', 'graficos/punto.png',
  ]);
});

test('the ways of naming a picture that are not followed count as missing, with why: srcset, <picture>, <svg><image>, url() in a style', () => {
  const html = `<html><head><style>body { background: url(fondo.png) }</style></head><body>
    <img src="a.png" srcset="a-2x.png 2x, a-3x.png 3x">
    <picture><source srcset="b.webp"><img src="b.png"></picture>
    <svg><image href="c.png"/><image xlink:href="d.png"/></svg>
    <div style="background-image: url('e.png')"></div>
    <img srcset="https://example.com/x.png 2x">
  </body></html>`;
  const refs = assetRefsOf(html, 'html');
  assert.deepEqual(refs.filter((r) => !r.notFollowed).map((r) => r.ref), ['a.png', 'b.png']);
  assert.deepEqual(refs.filter((r) => r.notFollowed).map((r) => r.ref), ['fondo.png', 'a-2x.png', 'a-3x.png', 'b.webp', 'c.png', 'd.png', 'e.png']);
});

test('what a style sheet names inside is not followed: said, never copied', () => {
  assert.deepEqual(namedInStyle('@import "base.css"; .x { background: url(img/fondo.png) } .y { background: url(data:image/png;base64,AA) } .z { background: url("https://e.com/a.png") }'), ['base.css', 'img/fondo.png']);
});

test('hostile text is read in linear time: many url( without an end, many style elements', () => {
  for (const [label, run] of [
    ['url(', () => namedInStyle('url('.repeat(250_000))],
    ['@import', () => namedInStyle('@import "'.repeat(100_000))],
    ['<style>', () => assetRefsOf('<style>a</style>'.repeat(50_000), 'html')],
  ] as const) {
    const start = performance.now();
    run();
    assert.ok(performance.now() - start < 1500, `${label}: ${Math.round(performance.now() - start)} ms`);
  }
});
