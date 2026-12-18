/** How a panel writes a figure: money, a number, a decimal, a share, or a change with its sign («+16,2 %», what a `change` measure is written as unless said). */
export const FORMATS = ['money', 'number', 'decimal', 'percent', 'change'] as const;
export type ValueFormat = typeof FORMATS[number];
/** A cell of a list of rows may also be a date or plain text. */
export const CELL_FORMATS = [...FORMATS, 'date', 'text'] as const;
