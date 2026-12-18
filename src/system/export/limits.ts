/**
 * The caps of «Descargar como…» (spec 6). A file past one is refused with
 * its reason, never cut in silence: a sheet with rows missing would pass for the whole one.
 */
export const EXPORT_LIMITS = {
  /** A Markdown document read at most. */
  markdownBytes: 5 * 1024 * 1024,
  /** A CSV read at most. */
  csvBytes: 20 * 1024 * 1024,
  /** Rows of a sheet (Excel's own limit is 1 048 576). */
  rows: 1_048_576,
  /** Columns of a sheet (Excel's own limit). */
  cols: 16_384,
  /** Cells of a whole workbook: what keeps the worker's memory in bounds. */
  cells: 2_000_000,
  /** Characters of one cell (Excel's own limit): past it the text is cut, and said. */
  cellText: 32_767,
  /** Blocks of a document (paragraphs, list items, table rows). */
  blocks: 100_000,
  /** Cells of all the tables of a document. */
  tableCells: 200_000,
  /** Pictures of a document, each one's size and all of them together. */
  images: 200,
  imageBytes: 10 * 1024 * 1024,
  imagesBytes: 40 * 1024 * 1024,
  /** The file written, at most (Entregables keeps up to 50 MB of one file). */
  outputBytes: 50 * 1024 * 1024,
  /** How long one conversion may take in its worker before it is stopped. */
  timeMs: 30_000,
  /** The worker's memory: past it the worker dies, Battuta does not. */
  memoryMb: 512,
} as const;

/**
 * Why a conversion was refused: `unsupported` (no such conversion for that file), `too-big`,
 * `too-many-rows`, `too-many-columns`, `too-many-cells`, `too-many-blocks`, `not-text` (not
 * readable as text), `busy` (too many conversions waiting), `timeout`, `failed`.
 */
export class ExportError extends Error {}
