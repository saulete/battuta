import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FORMULA_FUNCTIONS, parseFormula } from '../src/system/export/formula.ts';

const sheets = new Map([['ventas', 'Ventas'], ['resumen 2026', 'Resumen 2026'], ['año', 'Año'], ['r1c1', 'R1C1'], ['rc', 'RC']]);
const ok = (src: string) => { const r = parseFormula(src, sheets); assert.ok(r.ok, `${src}: ${r.ok ? '' : r.error}`); return r.ok ? r.text : ''; };
const bad = (src: string) => { const r = parseFormula(src, sheets); assert.ok(!r.ok, `${src} should be refused`); return r.ok ? '' : r.error; };

test('formulas: simple ones parse and are written back in one canonical form', () => {
  assert.equal(ok('=SUM(B2:B4)'), 'SUM(B2:B4)');
  assert.equal(ok('sum( b2 : b4 )'), 'SUM(B2:B4)');
  assert.equal(ok('=B2*C2'), 'B2*C2');
  assert.equal(ok('=ROUND(AVERAGE($B$2:$B$10), 2)'), 'ROUND(AVERAGE($B$2:$B$10),2)');
  assert.equal(ok('=IF(B2>=100,"alto","bajo")'), 'IF(B2>=100,"alto","bajo")');
  assert.equal(ok('="Total: "&TEXT(B5,"0.00")'), '"Total: "&TEXT(B5,"0.00")');
  assert.equal(ok('=-B2^2+10%'), '-B2^2+10%');
  assert.equal(ok('=(1+2)*3'), '(1+2)*3');
  assert.equal(ok('=B2<>C2'), 'B2<>C2');
  assert.equal(ok('=Ventas!B2+ventas!c3'), "'Ventas'!B2+'Ventas'!C3");
  // Any letters in a sheet's name, without quotes; written always in quotes, also names Excel reads as references.
  assert.equal(ok('=Año!A1+año!B2'), "'Año'!A1+'Año'!B2");
  assert.equal(ok('=R1C1!A1+RC!B2'), "'R1C1'!A1+'RC'!B2");
  assert.equal(ok("='Resumen 2026'!A1"), "'Resumen 2026'!A1");
  assert.equal(ok('=COUNTIF(A:A,"x")'), 'COUNTIF(A:A,"x")');
  assert.equal(ok('=SUM(2:2)'), 'SUM(2:2)');
  assert.equal(ok('=TODAY()'), 'TODAY()');
  assert.equal(ok('=TRUE'), 'TRUE');
  assert.equal(ok('="dice ""hola"""'), '"dice ""hola"""');
  assert.equal(ok('=1.5e3'), '1.5E3');
  assert.equal(ok('=XFD1048576'), 'XFD1048576');
});

test('formulas: what could fetch, run or reach outside the workbook is refused, with why', () => {
  for (const f of ['=HYPERLINK("http://x","y")', '=WEBSERVICE("http://x")', '=INDIRECT("A1")', '=OFFSET(A1,1,1)', '=CALL("a")', '=FILTERXML(A1,"x")', '=IMAGE("http://x")', '=INFO("system")', '=CELL("filename")', '=RTD("a","b")', '=EXEC("x")']) {
    assert.match(bad(f), /not allowed/, f);
  }
  // DDE (cmd|'/C calc'!A0), external workbooks ([book.xlsx]Sheet!A1), sheets that are not in this one.
  assert.match(bad("=cmd|' /C calc'!A0"), /./);
  assert.match(bad('=[libro.xlsx]Hoja1!A1'), /./);
  assert.match(bad("='C:\\x\\[a.xlsx]S'!A1"), /./);
  assert.match(bad('=Otra!A1'), /no sheet/);
  // Excel's newer functions need a prefix older ones lack: not offered.
  assert.match(bad('=XLOOKUP(1,A:A,B:B)'), /not allowed/);
  assert.match(bad('=_xlfn.XLOOKUP(1,A:A,B:B)'), /./);
});

test('formulas: broken or odd syntax is refused, not guessed', () => {
  for (const f of ['', '=', '=SUM(', '=SUM(A1', '=A1+', '=1 2', '=A1 B1', '=SUM(A1;A2)', '={1,2}', '=@A1', '=A1#', '=#N/A', '=A0', '=A1048577', '=XFE1', '="sin cerrar', '=SUM(A1:)', '=Ventas!', '=ventas!!A1', '=a.b', "=''!A1"]) {
    bad(f);
  }
  assert.match(bad('=SUM(A1;A2)'), /comma/);
  assert.match(bad('=' + '('.repeat(100) + '1' + ')'.repeat(100)), /deep/);
  assert.match(bad('=' + 'A1+'.repeat(800) + 'A1'), /long/);
});

test('formulas: the allowed list is the plain functions every spreadsheet has', () => {
  for (const f of ['SUM', 'AVERAGE', 'COUNT', 'COUNTIF', 'SUMIF', 'MIN', 'MAX', 'ROUND', 'IF', 'IFERROR', 'AND', 'OR', 'VLOOKUP', 'INDEX', 'MATCH', 'TODAY', 'DATE', 'TEXT', 'CONCATENATE']) assert.ok(FORMULA_FUNCTIONS.has(f), f);
  for (const f of ['HYPERLINK', 'WEBSERVICE', 'INDIRECT', 'OFFSET', 'CALL', 'REGISTER.ID', 'XLOOKUP', 'IFS', 'CONCAT', 'TEXTJOIN', 'IMAGE']) assert.ok(!FORMULA_FUNCTIONS.has(f), f);
});
