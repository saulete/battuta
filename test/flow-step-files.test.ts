import { test } from 'node:test';
import assert from 'node:assert/strict';
import { neutralizeCsv, outputPathProblem, outputsProblem, stepCover, workNameProblem } from '../src/core/flows/index.ts';
import { windowsNameProblem } from '../src/shared/folder-name.ts';

/**
 * The rules of what a python step leaves (plan of Flujos, §2, «Lo que sale»), pure: which names and
 * kinds may leave its salida/, the sheet without formulas, the names a work folder keeps for itself,
 * and whether a step may run at all where it cannot be enclosed. The real runs are in
 * flow-step-enclosed.test.ts.
 */

test('a name Windows cannot keep is refused everywhere: devices, «:», a backslash, a trailing dot or space', () => {
  for (const bad of ['CON', 'con.csv', 'NUL', 'nul.txt', 'Aux', 'PRN.md', 'COM1', 'lpt9.json', 'COM¹', 'a:b', 'hoja.csv:zone', 'a\\b', 'informe.', 'informe ']) {
    assert.ok(windowsNameProblem(bad), bad);
  }
  for (const ok of ['hoja.csv', 'console.csv', 'nulo.txt', 'com.md', 'informe-2026-12-09.md']) assert.equal(windowsNameProblem(ok), null, ok);
});

test('what leaves salida/: plain names of the closed list, a shallow folder at most, never hidden', () => {
  for (const ok of ['hoja.csv', 'informe.md', 'notas.txt', 'resumen.json', 'informes/informe-2026-12-09.md']) assert.equal(outputPathProblem(ok), null, ok);
  const bad = [
    'lanzar.command', 'script.sh', 'hoja.xlsx', 'macro.xlsm', 'pagina.html', 'hoja.CSV', 'sin-extension',
    '.oculto.md', 'informes/.claude/x.md', '.battuta-project/x.md', 'a\\..\\..\\fuera.csv', '..\\x.csv',
    'con.csv', 'NUL', 'a:b.csv', 'a/b/c/d.csv', 'tab\tname.csv', 'line\nname.csv', 'x/../y.csv', '', 'a//b.csv',
  ];
  for (const b of bad) assert.ok(outputPathProblem(b), JSON.stringify(b));
});

test('salida/ as a whole: only files and folders, within limits, no two names a disk would join', () => {
  const file = (path: string, size = 10) => ({ path, kind: 'file' as const, size });
  assert.equal(outputsProblem([file('hoja.csv'), { path: 'informes', kind: 'folder', size: 0 }, file('informes/a.md')]), null);
  assert.match(outputsProblem([{ path: 'enlace.csv', kind: 'link', size: 0 }])!, /link/);
  assert.match(outputsProblem([{ path: 'tuberia.csv', kind: 'other', size: 0 }])!, /plain file/);
  assert.match(outputsProblem([file('lanzar.command')])!, /lanzar\.command/);
  assert.match(outputsProblem([file('Hoja.csv'), file('hoja.csv')])!, /differ only/);
  assert.match(outputsProblem([file('café.md'), file('café.md')])!, /differ only/);
  assert.match(outputsProblem([file('grande.csv', 11 * 1024 * 1024)])!, /bigger/);
  assert.match(outputsProblem(Array.from({ length: 51 }, (_, i) => file(`h${i}.csv`)))!, /more than 50/);
  assert.match(outputsProblem(Array.from({ length: 6 }, (_, i) => file(`h${i}.csv`, 9 * 1024 * 1024)))!, /in all/);
});

test('a sheet never carries a formula: cells a spreadsheet would run are neutralized, numbers stay', () => {
  const sheet = 'proveedor,importe,nota\r\n"=HYPERLINK(""http://x"",""clic"")",-12.50,+34 600\r\n@SUM(A1),+7,-\r\nImprenta Sol,1.234,ok\r\n';
  assert.equal(neutralizeCsv(sheet), 'proveedor,importe,nota\r\n"\'=HYPERLINK(""http://x"",""clic"")",-12.50,\'+34 600\r\n\'@SUM(A1),+7,\'-\r\nImprenta Sol,1.234,ok\r\n');
  // A tab or a carriage return at the start, as OWASP lists them.
  assert.equal(neutralizeCsv('a,"\tb"\n'), 'a,"\'\tb"\n');
  // Leading spaces or a quote do not hide it.
  assert.equal(neutralizeCsv('a,"  =1+1"\n'), 'a,"  \'=1+1"\n');
});

test('a sheet opened with another separator than the one it was written with carries no formula either', () => {
  // Written with «,» but a Spanish Excel splits on «;»: the «=» after the «;» starts a cell there.
  const out = neutralizeCsv('proveedor,nota\n"Sol;=cmd|\' /C calc\'!A0",x\n');
  for (const sep of [',', ';', '\t']) {
    for (const line of out.split('\n')) {
      for (const cell of line.split(sep)) assert.doesNotMatch(cell.replace(/^[\s"]+/, ''), /^[=+@-](?![\d.,]+$)/, `${sep}: ${cell}`);
    }
  }
  // Semicolon sheets keep their separator.
  assert.equal(neutralizeCsv('a;b\n=1;2\n'), 'a;b\n\'=1;2\n');
  // A cell written across lines is read as one, and its second line is no formula either.
  assert.equal(neutralizeCsv('a,"uno\n=dos"\n'), 'a,"uno\n\'=dos"\n');
  // A BOM and no final newline are kept as they were.
  assert.equal(neutralizeCsv('﻿a,b\n1,2'), '﻿a,b\n1,2');
});

test('the work folder keeps its own names: a step cannot read a file over its input, its output or its script', () => {
  for (const bad of ['entrada.json', 'Entrada.JSON', 'anteriores.jsonl', 'salida.json', 'salida/x.csv', 'salida', 'tmp/x', 'caso.pdf', 'CASO', 'caso']) {
    assert.ok(workNameProblem(bad, ['comparar.py']), bad);
  }
  assert.ok(workNameProblem('comparar.py', ['comparar.py']), 'over a script of the flow');
  assert.ok(workNameProblem('lib', ['lib/util.py']), 'a file where the flow has a folder');
  assert.ok(workNameProblem('lib/util.py/x', ['lib/util.py']), 'a folder where the flow has a file');
  for (const ok of ['pedidos.csv', 'datos/pedidos.csv', 'casos.csv', 'salidas.csv']) assert.equal(workNameProblem(ok, ['comparar.py']), null, ok);
});

test('without an enclosure a step never runs quietly: it needs the confirmation, and one accepted enclosed never runs loose', () => {
  assert.equal(stepCover({ coverage: 'full', accepted: null }), 'enclosed');
  assert.equal(stepCover({ coverage: 'full', accepted: 'confirmed' }), 'enclosed', 'where it can be enclosed, it always is');
  assert.equal(stepCover({ coverage: 'full', accepted: 'partial' }), 'enclosed');
  assert.equal(stepCover({ coverage: 'none', accepted: null }), 'needs-confirmation');
  assert.equal(stepCover({ coverage: 'none', accepted: 'enclosed' }), 'enclosure-lost');
  assert.equal(stepCover({ coverage: 'none', accepted: 'partial' }), 'enclosure-lost', 'accepted enclosed in part, never run loose');
  assert.equal(stepCover({ coverage: 'none', accepted: 'confirmed' }), 'unenclosed');
});

test('an enclosure in part (macOS: the environment of the person\'s other processes) needs its own box once per version', () => {
  assert.equal(stepCover({ coverage: 'partial', accepted: null }), 'needs-confirmation');
  assert.equal(stepCover({ coverage: 'partial', accepted: 'enclosed' }), 'needs-confirmation', 'accepted where it was enclosed fully: not here without the box');
  assert.equal(stepCover({ coverage: 'partial', accepted: 'partial' }), 'partial');
  assert.equal(stepCover({ coverage: 'partial', accepted: 'confirmed' }), 'partial', 'accepted to run loose: here it runs enclosed, in part');
});
