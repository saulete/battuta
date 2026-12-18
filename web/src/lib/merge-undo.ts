/**
 * What Deshacer after «Quedarme con la suya» keeps of the merge view and gives back (spec
 * 6.11). Pure, so it is tested without a browser.
 */
/**
 * A clash as lines of the document (`merge3`'s shape; `from === to`: a place). `theirs`, once read
 * back from the view: its side in their version (offsets in `original`), kept for Deshacer.
 */
export type ClashAt = { from: number; to: number; theirs?: { from: number; to: number } | null };
type Lines = ClashAt[];

/** What the merge view shows now, read from its editor (`mergeNow` in `editor.ts`). */
export interface MergeNow { text: string; clashes: Lines; original: string }

/**
 * The merge view's state. `opened`: the text it first opened with (what «changed in the view» is
 * measured against); `count`: the places in its header; `original`: their version as decided in
 * the view («Lo mío» changes that one, not the text).
 */
export interface MergeKept { start: string; clashes: Lines; theirs: { text: string | null }; opened?: string; count?: number; original?: string }

/** The view as you left it, to open again on Deshacer. Their version on disk stays the base of a later merge. */
export function keepForUndo<M extends MergeKept>(m: M, now: MergeNow | null): M {
  return {
    ...m,
    start: now?.text ?? m.start, clashes: now?.clashes ?? m.clashes, original: now?.original ?? m.original,
    opened: m.opened ?? m.start, count: m.count ?? m.clashes.length,
  };
}

/** What the merge view compares with: their version, or as «Lo mío» left it. */
export const originalOf = (m: MergeKept): string => m.original ?? m.theirs.text ?? '';

/**
 * After «se junta otra vez»: the new merge is the measure if the view had not been changed (so
 * leaving does not ask for nothing); if it had, the first text stays, so leaving still asks.
 */
export function openedAfterRejoin(m: MergeKept, viewText: string, rejoined: string): string {
  const opened = m.opened ?? m.start;
  return viewText === opened ? rejoined : opened;
}
