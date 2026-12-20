import { norm } from '../../text-match.ts';

/**
 * The search's marks on the page, painted with the CSS Custom Highlight API: the chat's DOM belongs
 * to Preact and is never wrapped in `<mark>`. A browser without the API (Firefox before 140) still
 * jumps to each occurrence and counts them; it only paints nothing.
 */
const ALL = 'chat-find';
const CURRENT = 'chat-find-current';

interface HighlightApi { set(name: string, h: unknown): void; delete(name: string): void }
type HighlightCtor = new (...ranges: Range[]) => { priority: number };
const registry = (): HighlightApi | null => (globalThis as { CSS?: { highlights?: HighlightApi } }).CSS?.highlights ?? null;
const Highlight = (): HighlightCtor | null => (globalThis as { Highlight?: HighlightCtor }).Highlight ?? null;

/** A text without accents or capitals, with where each of its characters came from in the original. */
function normWithMap(s: string): { n: string; at: (i: number) => number } {
  const n = norm(s);
  // The usual case: folding kept one character for one, so the positions are the same.
  if (n.length === s.length) return { n, at: (i) => i };
  let out = '';
  const map: number[] = [];
  let i = 0;
  for (const ch of s) {
    const f = norm(ch);
    for (let k = 0; k < f.length; k++) map.push(i);
    out += f;
    i += ch.length;
  }
  map.push(i);
  return { n: out, at: (k) => map[k] ?? i };
}

/** Every occurrence of `query` in the text under `root`, as ranges in page order. One that crosses two text nodes is not found. */
export function textRanges(root: Node, query: string): Range[] {
  const q = norm(query.trim());
  if (!q) return [];
  const out: Range[] = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null) {
    const text = node.data;
    if (text.length < q.length) continue;
    const { n, at } = normWithMap(text);
    for (let i = n.indexOf(q); i >= 0; i = n.indexOf(q, i + q.length)) {
      const r = document.createRange();
      r.setStart(node, at(i));
      r.setEnd(node, at(i + q.length));
      out.push(r);
    }
  }
  return out;
}

/** Paints every occurrence and, above them, the current one. */
export function paint(all: Range[], current: Range | null): void {
  const reg = registry();
  const H = Highlight();
  if (!reg || !H) return;
  reg.set(ALL, new H(...all));
  if (current) {
    const h = new H(current);
    h.priority = 1;
    reg.set(CURRENT, h);
  } else reg.delete(CURRENT);
}

export function unpaint(): void {
  const reg = registry();
  reg?.delete(ALL);
  reg?.delete(CURRENT);
}

/** A row's wrapper in the chat (`display: contents`, so its first drawn child is what has a box). */
export const rowEl = (col: ParentNode, id: string): HTMLElement | null =>
  [...col.querySelectorAll<HTMLElement>(':scope > [data-item-id]')].find((x) => x.dataset.itemId === id) ?? null;

/** Where a piece of a row is drawn: a call's own row, a reasoning's line, else the whole row. */
export function pieceEl(row: HTMLElement, id: string): HTMLElement {
  const inner = [...row.querySelectorAll<HTMLElement>('[data-tool-id], [data-thinking-id]')].find((x) => x.dataset.toolId === id || x.dataset.thinkingId === id);
  return inner ?? row;
}

/** The first box a row draws (its wrapper has none). */
const boxOf = (row: Element): Element | null => row.firstElementChild;

/**
 * The rows drawn in the scroller's view, by id: the first and the last. Found by halving, so a chat
 * shown whole (thousands of rows) costs a few reads per scroll.
 */
export function rowsInView(scroller: HTMLElement): { first: string | null; last: string | null } {
  const col = scroller.firstElementChild;
  if (!col) return { first: null, last: null };
  const rows = [...col.children].filter((x): x is HTMLElement => x instanceof HTMLElement && !!x.dataset.itemId && !!boxOf(x));
  if (!rows.length) return { first: null, last: null };
  const view = scroller.getBoundingClientRect();
  const below = (y: number) => {
    // The first row whose box ends below y.
    let lo = 0;
    let hi = rows.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (boxOf(rows[mid]!)!.getBoundingClientRect().bottom > y) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  const first = below(view.top + 1);
  const last = Math.max(first, below(view.bottom - 1));
  return { first: rows[first]!.dataset.itemId ?? null, last: rows[last]!.dataset.itemId ?? null };
}

/** Moves the scroller so a box (or a range) sits at the height given, without moving the page around it. */
export function scrollTo(scroller: HTMLElement, target: Element | Range, where: 'center' | 'start'): void {
  // A range without its own box (jsdom's) is placed by the element it starts in.
  const at = 'getBoundingClientRect' in target ? target : (target as Range).startContainer.parentElement;
  if (!at) return;
  const box = at.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  const offset = where === 'center' ? (view.height - box.height) / 2 : 12;
  scroller.scrollTop += box.top - view.top - Math.max(0, offset);
}
