import { zipFiles } from '../zip-write.ts';
import { EXPORT_LIMITS } from './limits.ts';
import { XML_HEAD, contentTypes, esc, note, packageParts, part, rels, xmlSafe, type Notes, type Part } from './xml-write.ts';

/**
 * Excel workbooks written by Battuta (spec 6): one sheet or several, each a grid of values. Text
 * goes in the shared strings and is never a formula; numbers are numbers; dates and percentages
 * are numbers with their format. No macros (a plain `.xlsx`), no links outside; a formula only
 * when it is given as one (`{ f }`), never from text. Read back with Battuta's own reader (`src/shared/office/xlsx.ts`), like any other.
 */
/**
 * A cell: text, a number, TRUE/FALSE, empty, a number with its format, or a formula already checked
 * and written in its canonical form by `parseFormula` (`f`, without its «=»): written with no value,
 * the workbook asks to be recalculated when it is opened.
 */
export type XCell = string | number | boolean | null | { n: number; fmt: 'date' | 'datetime' | 'percent' | 'percent2' } | { f: string };
export interface XSheet { name: string; rows: XCell[][]; /** The first row is a header: bold, and it stays in view. */ header?: boolean }

/** The styles (`cellXfs`) the cells use, by index. */
const STYLE = { plain: 0, bold: 1, date: 2, datetime: 3, percent: 4, percent2: 5 } as const;
const STYLES = '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
  + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>'
  + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="6">'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
  + '<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
  + '<xf numFmtId="22" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
  + '<xf numFmtId="9" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
  + '<xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
  + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

const MAIN = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

export function colName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/**
 * A name Excel takes for a sheet: no `[]:*?/\`, no quote at either end, at most 31 characters,
 * not «History» (Excel's own), and not one already taken (case aside).
 */
export function sheetName(raw: string, taken: Set<string>): string {
  // Quotes and spaces at the ends go after cutting to 31 too: the name a second pass gives is the same.
  let base = xmlSafe(raw).replace(/[[\]:*?/\\]/g, '_');
  for (let was = ''; was !== base;) { was = base; base = base.replace(/^'+|'+$/g, '').trim().slice(0, 31); }
  if (!base) { let k = 1; while (taken.has(`sheet${k}`)) k++; base = `Sheet${k}`; }
  if (base.toLowerCase() === 'history') base = 'History_';
  let name = base;
  for (let k = 2; taken.has(name.toLowerCase()); k++) { const tail = ` (${k})`; name = base.slice(0, 31 - tail.length) + tail; }
  taken.add(name.toLowerCase());
  return name;
}

/** How wide a column looks good: its longest text in the first rows, between 8 and 60 characters. */
function widths(rows: XCell[][]): number[] {
  const out: number[] = [];
  for (const row of rows.slice(0, 1000)) {
    for (let c = 0; c < row.length && c < 1000; c++) {
      const v = row[c];
      const len = v === null || v === undefined ? 0 : typeof v === 'string' ? Math.max(...v.split('\n').map((l) => l.length)) : typeof v === 'object' ? 12 : String(v).length;
      out[c] = Math.max(out[c] ?? 0, len);
    }
  }
  return out.map((w) => Math.min(60, Math.max(8, (w ?? 0) + 2)));
}

export function writeXlsx(sheets: XSheet[], o: { title?: string; when?: Date }): { data: Buffer; notes: Notes } {
  const notes: Notes = {};
  const strings = new Map<string, number>();
  let stringCells = 0;
  let formulas = false;
  const taken = new Set<string>();
  const sheetParts: Part[] = [];
  const names: string[] = [];
  sheets.forEach((s, i) => {
    names.push(sheetName(s.name, taken));
    const chunks: string[] = [];
    let maxCol = 0;
    let lastRow = 0;
    s.rows.forEach((row, r) => {
      let cells = '';
      row.forEach((v, c) => {
        if (v === null || v === undefined || v === '') return;
        const ref = `${colName(c)}${r + 1}`;
        const bold = s.header && r === 0 ? ` s="${STYLE.bold}"` : '';
        if (typeof v === 'string') {
          let text = xmlSafe(v);
          if (text.length > EXPORT_LIMITS.cellText) { text = text.slice(0, EXPORT_LIMITS.cellText); note(notes, 'cell-cut'); }
          if (!text) return;
          let idx = strings.get(text);
          if (idx === undefined) { idx = strings.size; strings.set(text, idx); }
          stringCells++;
          cells += `<c r="${ref}" t="s"${bold}><v>${idx}</v></c>`;
        } else if (typeof v === 'number') {
          if (!Number.isFinite(v)) return;
          cells += `<c r="${ref}"${bold}><v>${v}</v></c>`;
        } else if (typeof v === 'boolean') {
          cells += `<c r="${ref}" t="b"${bold}><v>${v ? 1 : 0}</v></c>`;
        } else if ('f' in v) {
          // No cached value: Battuta never makes one up; Excel and LibreOffice calculate on opening.
          cells += `<c r="${ref}"${bold}><f>${esc(v.f)}</f></c>`;
          formulas = true;
        } else {
          if (!Number.isFinite(v.n)) return;
          cells += `<c r="${ref}" s="${STYLE[v.fmt]}"><v>${v.n}</v></c>`;
        }
        maxCol = Math.max(maxCol, c + 1);
        lastRow = r + 1;
      });
      if (cells) chunks.push(`<row r="${r + 1}">${cells}</row>`);
    });
    const dim = lastRow ? (maxCol === 1 && lastRow === 1 ? 'A1' : `A1:${colName(maxCol - 1)}${lastRow}`) : 'A1';
    const frozen = s.header && s.rows.length > 1 ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : '';
    const cols = widths(s.rows).map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`).join('');
    sheetParts.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: Buffer.concat([
        Buffer.from(XML_HEAD + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
          + `<dimension ref="${dim}"/><sheetViews><sheetView workbookViewId="0"${i === 0 ? ' tabSelected="1"' : ''}>${frozen}</sheetView></sheetViews>`
          + `<sheetFormatPr defaultRowHeight="15"/>${cols ? `<cols>${cols}</cols>` : ''}<sheetData>`, 'utf8'),
        Buffer.from(chunks.join(''), 'utf8'),
        Buffer.from('</sheetData></worksheet>', 'utf8'),
      ]),
    });
  });
  const sst: string[] = [`<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${stringCells}" uniqueCount="${strings.size}">`];
  // Spaces at either end, and line breaks, are kept as written.
  for (const s of strings.keys()) {
    // `_x0041_` in a text is Excel's escape for a character: written as is it would show «A».
    const t = esc(s.replace(/_x[0-9A-Fa-f]{4}_/g, '_x005F$&'));
    sst.push(/^\s|\s$|\n/.test(s) ? `<si><t xml:space="preserve">${t}</t></si>` : `<si><t>${t}</t></si>`);
  }
  sst.push('</sst>');
  const pkg = packageParts('xl/workbook.xml', o);
  const files: Part[] = [
    contentTypes({}, {
      'xl/workbook.xml': `${MAIN}.sheet.main+xml`,
      ...Object.fromEntries(sheetParts.map((p) => [p.name, `${MAIN}.worksheet+xml`])),
      'xl/styles.xml': `${MAIN}.styles+xml`,
      'xl/sharedStrings.xml': `${MAIN}.sharedStrings+xml`,
      ...pkg.overrides,
    }),
    ...pkg.parts,
    part('xl/workbook.xml', '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + '<bookViews><workbookView/></bookViews><sheets>'
      + names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')
      + '</sheets>'
      + (formulas ? '<calcPr calcId="191029" fullCalcOnLoad="1"/>' : '')
      + '</workbook>'),
    rels('xl/_rels/workbook.xml.rels', [
      ...names.map((_, i) => ({ id: `rId${i + 1}`, type: 'worksheet', target: `worksheets/sheet${i + 1}.xml` })),
      { id: `rId${names.length + 1}`, type: 'styles', target: 'styles.xml' },
      { id: `rId${names.length + 2}`, type: 'sharedStrings', target: 'sharedStrings.xml' },
    ]),
    part('xl/styles.xml', STYLES),
    { name: 'xl/sharedStrings.xml', data: Buffer.from(XML_HEAD + sst.join(''), 'utf8') },
    ...sheetParts,
  ];
  return { data: zipFiles(files, o.when), notes };
}
