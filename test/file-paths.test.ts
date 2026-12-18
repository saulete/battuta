import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitPath, shortDir, resolveDocImage, parsePathRef, findPathRefs, grepHit, tidyPath } from '../web/src/file-paths.ts';

test('a path splits into its file name and its folder', () => {
  assert.deepEqual(splitPath('docs/reports/data/2026-10/fig4-top-stories.png'), { dir: 'docs/reports/data/2026-10/', name: 'fig4-top-stories.png' });
  assert.deepEqual(splitPath('README.md'), { dir: '', name: 'README.md' });
  assert.deepEqual(splitPath('out\\report.pdf'), { dir: 'out/', name: 'report.pdf' });
});

test('a long folder keeps its last two parts, shortened from the start', () => {
  assert.equal(shortDir('docs/reports/data/2026-10/monthly/'), '…/2026-10/monthly/');
  assert.equal(shortDir('docs/reports/'), 'docs/reports/');
  assert.equal(shortDir(''), '');
});

test('an image of a document is found next to the document', () => {
  assert.equal(resolveDocImage('docs/reports/october.md', 'charts/fig1.png'), 'docs/reports/charts/fig1.png');
  assert.equal(resolveDocImage('docs/reports/october.md', './fig1.png'), 'docs/reports/fig1.png');
  assert.equal(resolveDocImage('docs/reports/october.md', '../shared/logo.png'), 'docs/shared/logo.png');
  assert.equal(resolveDocImage('october.md', 'fig%201.png?v=2#top'), 'fig 1.png');
  assert.equal(resolveDocImage('docs/reports/october.md', '/assets/logo.png'), 'assets/logo.png', 'a leading slash is the folder of the panel');
});

test('what is not a file of the folder is not fetched', () => {
  assert.equal(resolveDocImage('docs/a.md', 'https://example.com/x.png'), null);
  assert.equal(resolveDocImage('docs/a.md', '//example.com/x.png'), null);
  assert.equal(resolveDocImage('docs/a.md', 'data:image/png;base64,AAAA'), null);
  assert.equal(resolveDocImage('docs/a.md', '../../outside.png'), null, 'above the folder of the panel');
  assert.equal(resolveDocImage('docs/a.md', ''), null);
  assert.equal(resolveDocImage('docs/a.md', '%E0%A4%A'), null, 'a broken escape');
});

test('a path in the chat with its line and column', () => {
  assert.deepEqual(parsePathRef('src/app.ts'), { path: 'src/app.ts' });
  assert.deepEqual(parsePathRef('src/app.ts:42'), { path: 'src/app.ts', line: 42 });
  assert.deepEqual(parsePathRef('src/app.ts:42:7'), { path: 'src/app.ts', line: 42, col: 7 });
  assert.deepEqual(parsePathRef('/home/ana/web/src/app.ts:3'), { path: '/home/ana/web/src/app.ts', line: 3 });
  assert.deepEqual(parsePathRef('./lib/x.py:10'), { path: './lib/x.py', line: 10 });
  assert.deepEqual(parsePathRef('src/app.ts#L42'), { path: 'src/app.ts', line: 42 }, 'as a link to a code site writes it');
  assert.deepEqual(parsePathRef('src/app.ts#L42C3'), { path: 'src/app.ts', line: 42, col: 3 });
  assert.deepEqual(parsePathRef('package.json'), { path: 'package.json' }, 'a name alone, in a code span');
  assert.deepEqual(parsePathRef('docker/Dockerfile:4'), { path: 'docker/Dockerfile', line: 4 });
  assert.deepEqual(parsePathRef('Makefile'), { path: 'Makefile' });
  assert.deepEqual(parsePathRef('config/.env.example'), { path: 'config/.env.example' });
  assert.deepEqual(parsePathRef('node_modules/@types/node/index.d.ts'), { path: 'node_modules/@types/node/index.d.ts' });
  // In running text, a name alone counts only with its line.
  assert.equal(parsePathRef('package.json', true), null);
  assert.deepEqual(parsePathRef('package.json:12', true), { path: 'package.json', line: 12 });
});

test('what only looks like a path is left as text: times, ratios, addresses, versions, folders', () => {
  for (const s of ['10:42', '10:42:05', '3:2', '16:9', 'ratio', 'localhost:3000', 'example.com:443', 'example.com', 'https://example.com/a.ts:3', '//cdn.example.com/a.js',
    'www.example.com/page.html', 'example.com/index.html', 'mailto:ana@example.com', 'ana@example.com', 'C:/Users/a.ts', 'C:\\Users\\a.ts', '~/notes.md',
    'v1.2.3', '1.2.0-beta', '12.5%', 'e.g.', 'e.g./i.e', 'and/or', 'TCP/IP', 'km/h', '1/2', '2026/11/06', 'src/', 'src/components', 'a//b.ts', 'a b.ts', '..', 'src/app.ts:0', 'src/app.ts:4:0']) {
    assert.equal(parsePathRef(s, true), null, s);
  }
  // A name alone stays text in running text, even with a known kind (Node.js, Vue.js).
  for (const s of ['Node.js', 'Vue.js', 'index.html', 'notes.md']) assert.equal(parsePathRef(s, true), null, s);
  // Hosts with more parts, a machine's address, and words joined by a slash.
  for (const s of ['docs.google.com/informe.pdf', 'example.co.uk/a.html', '192.168.1.1/admin.html', '192.168.1.1:8080/admin.html', 'entrada/salida.Procesados', 'proyecto/Informe.Final', 'A/B.testing']) {
    assert.equal(parsePathRef(s, true), null, s);
  }
  for (const s of ['docs.google.com/informe.pdf', 'example.co.uk/a.html', '192.168.1.1/admin.html']) assert.equal(parsePathRef(s), null, `${s} in a code span`);
});

test('a range takes its first line; spaces only inside a code span, never as a command', () => {
  assert.deepEqual(parsePathRef('src/app.ts:42-45'), { path: 'src/app.ts', line: 42 });
  assert.deepEqual(parsePathRef('src/app.ts:42-45', true), { path: 'src/app.ts', line: 42 });
  assert.deepEqual(parsePathRef('src/app.ts#L12-L20'), { path: 'src/app.ts', line: 12 });
  assert.deepEqual(parsePathRef('src/app.ts#L12-20'), { path: 'src/app.ts', line: 12 });
  assert.deepEqual(parsePathRef('docs/Informe mensual.pdf'), { path: 'docs/Informe mensual.pdf' });
  assert.deepEqual(parsePathRef('docs/Actas 2026/acta final.docx:3'), { path: 'docs/Actas 2026/acta final.docx', line: 3 });
  assert.deepEqual(parsePathRef('/Users/ana/Mis cosas/a.pdf'), { path: '/Users/ana/Mis cosas/a.pdf' });
  for (const s of ['git add a.ts', 'npm test src/a.ts', 'acta final.docx', 'docs/ a.pdf', 'docs/a  b.pdf']) assert.equal(parsePathRef(s), null, s);
  assert.equal(parsePathRef('docs/Informe mensual.pdf', true), null, 'not in running text');
  assert.deepEqual(findPathRefs('ver src/app.ts:42-45.').map((r) => [r.path, r.line]), [['src/app.ts', 42]]);
});

test('the paths in a sentence, with where each one is, without the marks around them', () => {
  const text = 'Mira src/app.ts:42, y (lib/util.py:3:1). A las 10:42 en localhost:3000; ver https://x.com/a.ts:3 o «docs/plan.md».';
  const found = findPathRefs(text).map(({ path, line, col, start, end }) => ({ path, line, col, at: text.slice(start, end) }));
  assert.deepEqual(found, [
    { path: 'src/app.ts', line: 42, col: undefined, at: 'src/app.ts:42' },
    { path: 'lib/util.py', line: 3, col: 1, at: 'lib/util.py:3:1' },
    { path: 'docs/plan.md', line: undefined, col: undefined, at: 'docs/plan.md' },
  ]);
  assert.deepEqual(findPathRefs('El ratio 3:2, Node.js 18 y package.json sin línea.'), []);
});

test('a line of Grep: its path and, with line numbers, its line', () => {
  assert.deepEqual(grepHit('src/app.ts:42:  const x = 1;'), { path: 'src/app.ts', line: 42 });
  assert.deepEqual(grepHit('src/app.ts'), { path: 'src/app.ts' });
});

test('a path of the panel in one spelling, so a file never gets two tabs; never above the folder', () => {
  assert.equal(tidyPath('./src//a.ts'), 'src/a.ts');
  assert.equal(tidyPath('src/./a.ts'), 'src/a.ts');
  assert.equal(tidyPath('a.ts'), 'a.ts');
  assert.equal(tidyPath('../a.ts'), null);
  assert.equal(tidyPath('src/../../a.ts'), null);
  assert.equal(tidyPath('./'), null);
});
