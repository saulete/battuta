import type { Text } from '@codemirror/state';

/** Where an editor stands, to come back to it in another tab: the selection and the scroll. */
export interface EditorSpot { anchor: number; head: number; top: number }

/**
 * The selection for «go to line»: the whole line, or the cursor at its column (from
 * 1). A line past the end is the last one; a column past the end of its line is the line's end.
 */
export function lineSelection(doc: Text, line: number, col?: number): { anchor: number; head: number } {
  const l = doc.line(Math.min(Math.max(1, Math.floor(line) || 1), doc.lines));
  if (col) { const at = l.from + Math.min(Math.max(0, Math.floor(col) - 1), l.length); return { anchor: at, head: at }; }
  return { anchor: l.from, head: l.to };
}

/** A spot kept from before, inside the text as it is now (the file may have changed meanwhile). */
export function clampSpot(doc: Text, spot: EditorSpot): EditorSpot {
  const max = doc.length;
  return { anchor: Math.min(Math.max(0, spot.anchor), max), head: Math.min(Math.max(0, spot.head), max), top: Math.max(0, spot.top) };
}
