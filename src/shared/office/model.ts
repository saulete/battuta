/**
 * What the Office readers give (spec 6): content, not layout. The page paints it
 * (Preact escapes every text); the server can turn it into plain text for the search index.
 */
export interface Span { text: string; b?: true; i?: true; u?: true; s?: true; sup?: true; sub?: true; href?: string }
/** A line break, a picture (a part of the package) or something not shown here (a chart, a diagram). */
export type Inline = Span | { br: true } | { img: string; alt: string } | { gap: 'chart' | 'diagram' | 'object' };
export interface Para { kind: 'p'; inl: Inline[]; heading?: number; marker?: string; depth?: number }
export interface Cell { blocks: Block[]; span?: number }
export interface Table { kind: 'table'; rows: Cell[][] }
export type Block = Para | Table;

/** A text document: Word, LibreOffice Writer, RTF. `cut`: a cap stopped the reading. */
export interface Doc { blocks: Block[]; cut: boolean }

/** A presentation: each slide's title and content. */
export interface Slide { title: string; blocks: Block[]; hidden?: true }
export interface Deck { slides: Slide[]; total: number }

/** A spreadsheet cell; `bool`: a TRUE or FALSE the page says in its language. */
export interface SheetCell { v: string; num?: true; bool?: true }
export interface SheetRow { n: number; cells: (SheetCell | null)[] }
export interface SheetPage {
  rows: SheetRow[];
  /** More rows after these. */
  more: boolean;
  /** Columns in use (at most the cap). */
  cols: number;
  /** More columns than the cap. */
  wide: boolean;
  /** Rows the sheet says it has, when it says so. */
  total: number | null;
  /** The part was bigger than the cap: rows past it are not read. */
  cut: boolean;
}
/** A spreadsheet's sheets, read one at a time and only as far as asked. */
export interface Workbook {
  sheets: { name: string; hidden?: true }[];
  read(sheet: number, maxRows: number): Promise<SheetPage>;
}

/** A book: its title and its chapters, each a part of the package. */
export interface Book { title: string; chapters: { path: string; title: string }[] }

export const isSpan = (x: Inline): x is Span => 'text' in x;

/** How a run of text looks (and where it links). */
export type Fmt = Omit<Span, 'text'>;
export const FLAGS = ['b', 'i', 'u', 's', 'sup', 'sub'] as const;

/** Adds text to a paragraph, joined to the last run when it looks the same. */
export function pushText(out: Inline[], text: string, f: Fmt): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && 'text' in last && FLAGS.every((k) => last[k] === f[k]) && last.href === f.href) { last.text += text; return; }
  const span: Span = { text };
  for (const k of FLAGS) if (f[k]) span[k] = true;
  if (f.href) span.href = f.href;
  out.push(span);
}

/** A para's text, with a tab between table cells and a line per row. */
function inlineText(inl: Inline[]): string {
  let s = '';
  for (const x of inl) s += isSpan(x) ? x.text : 'br' in x ? '\n' : 'img' in x ? (x.alt ? `[${x.alt}]` : '') : '';
  return s;
}
export function blocksText(blocks: Block[]): string {
  const out: string[] = [];
  for (const b of blocks) {
    if (b.kind === 'p') out.push((b.marker ? `${b.marker} ` : '') + inlineText(b.inl));
    else for (const r of b.rows) out.push(r.map((c) => blocksText(c.blocks).replace(/\n/g, ' ')).join('\t'));
  }
  return out.join('\n');
}
