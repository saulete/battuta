/**
 * The formulas a session may put in a workbook through `export_file` (spec 6), read with a real
 * parser, never with patterns: numbers, text, TRUE and FALSE, cell references and ranges of this
 * workbook (`B2`, `$B$2:$B$9`, `A:A`, `2:2`, `Ventas!B2`, `'Resumen 2026'!A1`), the operators
 * (`+ - * / ^ & % = <> < > <= >=`), brackets, and a closed list of plain functions. Anything else
 * is refused with its reason: functions that fetch, run or look elsewhere (HYPERLINK, WEBSERVICE,
 * INDIRECT, OFFSET, CALL…), other workbooks (`[book.xlsx]`), DDE (`cmd|'…'!A0`), names, arrays,
 * `@`, the newer functions that need a prefix, `;` between arguments. What is written is the
 * formula built again from what was parsed, in one canonical form, so nothing else rides along.
 * Battuta never computes a value: the workbook asks to be recalculated when it is opened.
 */
export const FORMULA_FUNCTIONS = new Set([
  'SUM', 'SUMIF', 'SUMIFS', 'SUMPRODUCT', 'AVERAGE', 'AVERAGEIF', 'AVERAGEIFS', 'COUNT', 'COUNTA', 'COUNTBLANK',
  'COUNTIF', 'COUNTIFS', 'MIN', 'MAX', 'MEDIAN', 'MODE', 'STDEV', 'VAR', 'RANK', 'LARGE', 'SMALL', 'PERCENTILE',
  'ROUND', 'ROUNDUP', 'ROUNDDOWN', 'INT', 'TRUNC', 'ABS', 'MOD', 'POWER', 'SQRT', 'PRODUCT', 'PI', 'SIGN', 'CEILING', 'FLOOR',
  'IF', 'IFERROR', 'AND', 'OR', 'NOT', 'ISBLANK', 'ISNUMBER', 'ISTEXT', 'ISERROR',
  'CONCATENATE', 'LEN', 'LEFT', 'RIGHT', 'MID', 'UPPER', 'LOWER', 'PROPER', 'TRIM', 'SUBSTITUTE', 'REPLACE', 'FIND',
  'SEARCH', 'TEXT', 'VALUE', 'REPT', 'EXACT',
  'TODAY', 'NOW', 'DATE', 'TIME', 'YEAR', 'MONTH', 'DAY', 'HOUR', 'MINUTE', 'SECOND', 'WEEKDAY', 'WEEKNUM', 'EDATE',
  'EOMONTH', 'DATEDIF', 'NETWORKDAYS', 'WORKDAY', 'DAYS360',
  'VLOOKUP', 'HLOOKUP', 'INDEX', 'MATCH', 'CHOOSE', 'ROW', 'COLUMN', 'ROWS', 'COLUMNS',
]);

/** Text of a formula at most, and how deep brackets and calls may go. */
export const FORMULA_MAX = 2000;
const MAX_DEPTH = 64;
const MAX_COL = 16_384;
const MAX_ROW = 1_048_576;

type Tok =
  | { t: 'num'; v: string } | { t: 'str'; v: string } | { t: 'name'; v: string } | { t: 'sheet'; v: string }
  | { t: 'op'; v: string } | { t: 'end' };

class FormulaError extends Error {}

const colNumber = (letters: string) => { let n = 0; for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n; };

function tokens(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
    if (c === '"') {
      let v = '';
      i++;
      for (;;) {
        if (i >= src.length) throw new FormulaError('a text in quotes is not closed');
        if (src[i] === '"') { if (src[i + 1] === '"') { v += '"'; i += 2; continue; } i++; break; }
        v += src[i++];
      }
      if (v.length > 255) throw new FormulaError('a text in quotes is longer than 255 characters');
      out.push({ t: 'str', v });
      continue;
    }
    if (c === "'") {
      // A quoted sheet name, which must be followed by «!».
      let v = '';
      i++;
      for (;;) {
        if (i >= src.length) throw new FormulaError('a sheet name in quotes is not closed');
        if (src[i] === "'") { if (src[i + 1] === "'") { v += "'"; i += 2; continue; } i++; break; }
        v += src[i++];
      }
      if (src[i] !== '!') throw new FormulaError('a name in single quotes must be a sheet followed by «!»');
      i++;
      out.push({ t: 'sheet', v });
      continue;
    }
    const num = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
    if (num && !/^[\p{L}_]/u.test(src.slice(i + num[0].length)) && !(num[0].length && src[i + num[0].length] === ':')) {
      out.push({ t: 'num', v: num[0].toUpperCase() });
      i += num[0].length;
      continue;
    }
    // A name: a function, a reference, TRUE/FALSE, or a sheet when «!» follows (any letters: «Año!A1»).
    // A row range (2:2) starts with digits.
    const name = /^(?:\$?[\p{L}_][\p{L}\p{N}_.]*\$?\d*|\$?\d+)/u.exec(src.slice(i));
    if (name) {
      i += name[0].length;
      if (src[i] === '!') { i++; out.push({ t: 'sheet', v: name[0] }); continue; }
      out.push({ t: 'name', v: name[0] });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '<>' || two === '<=' || two === '>=') { out.push({ t: 'op', v: two }); i += 2; continue; }
    if ('+-*/^&%=<>(),:'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    if (c === ';') throw new FormulaError('use a comma between arguments, not «;»');
    if (c === '[') throw new FormulaError('references to other workbooks are not allowed');
    if (c === '|') throw new FormulaError('links to other programs (DDE) are not allowed');
    if (c === '{') throw new FormulaError('array constants are not allowed');
    if (c === '@' || c === '#') throw new FormulaError(`«${c}» is not allowed`);
    throw new FormulaError(`unexpected «${c}»`);
  }
  out.push({ t: 'end' });
  return out;
}

const CELL = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})$/;
const COL = /^(\$?)([A-Za-z]{1,3})$/;
const ROW = /^(\$?)(\d{1,7})$/;

function cell(v: string): string | null {
  const m = CELL.exec(v);
  if (!m) return null;
  const col = colNumber(m[2]!);
  const row = Number(m[4]);
  if (col > MAX_COL || row < 1 || row > MAX_ROW) throw new FormulaError(`${v} is outside a sheet`);
  return `${m[1]}${m[2]!.toUpperCase()}${m[3]}${m[4]}`;
}
function column(v: string): string | null {
  const m = COL.exec(v);
  if (!m) return null;
  if (colNumber(m[2]!) > MAX_COL) throw new FormulaError(`${v} is outside a sheet`);
  return `${m[1]}${m[2]!.toUpperCase()}`;
}
function row(v: string): string | null {
  const m = ROW.exec(v);
  if (!m) return null;
  const n = Number(m[2]);
  if (n < 1 || n > MAX_ROW) throw new FormulaError(`${v} is outside a sheet`);
  return `${m[1]}${m[2]}`;
}

/** A sheet's name in a formula, always in quotes: also names Excel would read as a reference (R1C1, RC). */
const quoteSheet = (name: string) => `'${name.replace(/'/g, "''")}'`;

class Parser {
  private i = 0;
  private depth = 0;
  private readonly toks: Tok[];
  private readonly sheets: Map<string, string>;

  constructor(toks: Tok[], sheets: Map<string, string>) {
    this.toks = toks;
    this.sheets = sheets;
  }

  private peek(): Tok { return this.toks[this.i]!; }
  private next(): Tok { return this.toks[this.i++]!; }
  private isOp(v: string): boolean { const t = this.peek(); return t.t === 'op' && t.v === v; }
  private expect(v: string): void { if (!this.isOp(v)) throw new FormulaError(`«${v}» expected`); this.i++; }

  parse(): string {
    const out = this.comparison();
    if (this.peek().t !== 'end') throw new FormulaError('something is left after the formula (a missing operator?)');
    return out;
  }

  private nest<T>(fn: () => T): T {
    if (++this.depth > MAX_DEPTH) throw new FormulaError('the formula is nested too deep');
    try { return fn(); } finally { this.depth--; }
  }

  private binary(ops: string[], operand: () => string): string {
    let left = operand();
    for (;;) {
      const t = this.peek();
      if (t.t !== 'op' || !ops.includes(t.v)) return left;
      this.i++;
      left += t.v + operand();
    }
  }

  private comparison(): string { return this.binary(['=', '<>', '<', '>', '<=', '>='], () => this.concat()); }
  private concat(): string { return this.binary(['&'], () => this.additive()); }
  private additive(): string { return this.binary(['+', '-'], () => this.multiplicative()); }
  private multiplicative(): string { return this.binary(['*', '/'], () => this.power()); }
  private power(): string { return this.binary(['^'], () => this.unary()); }

  private unary(): string {
    if (this.isOp('-') || this.isOp('+')) { const op = this.next() as { v: string }; return this.nest(() => op.v + this.unary()); }
    let out = this.primary();
    while (this.isOp('%')) { this.i++; out += '%'; }
    return out;
  }

  private primary(): string {
    const t = this.next();
    if (t.t === 'num') return t.v;
    if (t.t === 'str') return `"${t.v.replace(/"/g, '""')}"`;
    if (t.t === 'op' && t.v === '(') { const inner = this.nest(() => this.comparison()); this.expect(')'); return `(${inner})`; }
    if (t.t === 'sheet') {
      const real = this.sheets.get(t.v.toLowerCase());
      if (!real) throw new FormulaError(`there is no sheet «${t.v}» in this workbook`);
      const ref = this.next();
      if (ref.t !== 'name') throw new FormulaError(`a cell or range expected after «${t.v}!»`);
      return `${quoteSheet(real)}!${this.reference(ref.v)}`;
    }
    if (t.t === 'name') {
      if (this.isOp('(')) return this.call(t.v);
      if (/^(TRUE|FALSE)$/i.test(t.v)) return t.v.toUpperCase();
      return this.reference(t.v);
    }
    if (t.t === 'end') throw new FormulaError('the formula ends too soon');
    throw new FormulaError(`unexpected «${t.v}»`);
  }

  /** A cell, a range of cells, whole columns (A:C) or whole rows (2:5). */
  private reference(first: string): string {
    if (this.isOp(':')) {
      this.i++;
      const second = this.next();
      if (second.t !== 'name' && second.t !== 'num') throw new FormulaError('a range is not complete');
      const a = cell(first); const b = cell(second.v);
      if (a && b) return `${a}:${b}`;
      const ca = column(first); const cb = column(second.v);
      if (ca && cb) return `${ca}:${cb}`;
      const ra = row(first); const rb = row(second.v);
      if (ra && rb) return `${ra}:${rb}`;
      throw new FormulaError(`${first}:${second.v} is not a range`);
    }
    const c = cell(first);
    if (c) return c;
    throw new FormulaError(`«${first}» is not a cell, and names are not allowed`);
  }

  private call(name: string): string {
    const fn = name.toUpperCase();
    if (!FORMULA_FUNCTIONS.has(fn)) throw new FormulaError(`the function ${fn} is not allowed`);
    this.expect('(');
    const args: string[] = [];
    this.nest(() => {
      if (this.isOp(')')) return;
      for (;;) {
        // An empty argument (IF(A1,,0)) is allowed, as in Excel.
        args.push(this.isOp(',') || this.isOp(')') ? '' : this.comparison());
        if (args.length > 255) throw new FormulaError(`${fn} has too many arguments`);
        if (this.isOp(',')) { this.i++; continue; }
        break;
      }
    });
    this.expect(')');
    return `${fn}(${args.join(',')})`;
  }
}

/**
 * A formula, with or without its «=», checked and written again; `sheets`: the workbook's sheets,
 * by their name in lower case, to the name they are written with.
 */
export function parseFormula(src: string, sheets: Map<string, string>): { ok: true; text: string } | { ok: false; error: string } {
  try {
    const body = src.trim().replace(/^=/, '');
    if (body.length > FORMULA_MAX) throw new FormulaError(`the formula is too long (at most ${FORMULA_MAX} characters)`);
    if (!body) throw new FormulaError('the formula is empty');
    return { ok: true, text: new Parser(tokens(body), sheets).parse() };
  } catch (e) {
    if (e instanceof FormulaError) return { ok: false, error: e.message };
    throw e;
  }
}
