/**
 * «Juntar» in Ficheros (spec 6): a three-way merge, line by line, of your draft and the version
 * on disk against the version you opened. What only one side changed goes in by itself; where both
 * changed the same lines, yours stays and the place is reported, so the page can mark it and let
 * you take theirs. Pure, with no dependency, so it is tested in Node.
 */

/** A changed stretch: lines [aFrom, aTo) of the first list became [bFrom, bTo) of the second. */
export interface Hunk { aFrom: number; aTo: number; bFrom: number; bTo: number }

/** Lines with their own ending (`\n`, `\r\n`), so joining them gives the text back as it was. */
export function splitLines(text: string): string[] {
  if (!text) return [];
  return text.split(/(?<=\n)/);
}

/** Beyond this many differences, the middle counts as one change: the files are too different. */
const MAX_EDITS = 1500;

/** Myers' diff (O((N+M)·D)) over the lines, after taking off what both start and end with. */
export function diffLines(a: readonly string[], b: readonly string[]): Hunk[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  if (start === endA && start === endB) return [];
  // Lines as numbers: comparing them is then cheap.
  const ids = new Map<string, number>();
  const id = (s: string) => { let v = ids.get(s); if (v === undefined) { v = ids.size; ids.set(s, v); } return v; };
  const A = Int32Array.from(a.slice(start, endA), id);
  const B = Int32Array.from(b.slice(start, endB), id);
  const matches = myers(A, B);
  if (!matches) return [{ aFrom: start, aTo: endA, bFrom: start, bTo: endB }];
  // The gaps between matched lines are the changes.
  const out: Hunk[] = [];
  let x = 0;
  let y = 0;
  for (const [mx, my] of [...matches, [A.length, B.length] as [number, number]]) {
    if (mx > x || my > y) out.push({ aFrom: start + x, aTo: start + mx, bFrom: start + y, bTo: start + my });
    x = mx + 1;
    y = my + 1;
  }
  return out;
}

/** The matched pairs (index in A, index in B), in order; null when there are too many edits. */
function myers(A: Int32Array, B: Int32Array): [number, number][] | null {
  const N = A.length;
  const M = B.length;
  const max = Math.min(N + M, MAX_EDITS);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let done = -1;
  for (let d = 0; d <= max && done < 0; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < N && y < M && A[x] === B[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= N && y >= M) { done = d; break; }
    }
    // What each diagonal reached after this step, for the way back.
    trace.push(v.slice(off - d, off + d + 1));
  }
  if (done < 0) return null;
  const pairs: [number, number][] = [];
  let x = N;
  let y = M;
  for (let d = done; d > 0; d--) {
    const prev = trace[d - 1]!;
    const at = (k: number) => prev[k + d - 1]!;
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const prevK = down ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    // The equal lines after the edit, then the edit itself (one line in or out).
    while (x > prevX + (down ? 0 : 1) && y > prevY + (down ? 1 : 0)) { x--; y--; pairs.push([x, y]); }
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) { x--; y--; pairs.push([x, y]); }
  return pairs.reverse();
}

export interface Merged {
  text: string;
  /** Where both changed the same lines: lines [from, to) of `text`, which hold yours. */
  clashes: { from: number; to: number }[];
  /** How many of their changes went in by themselves. */
  theirsIn: number;
}

type Side = Hunk & { side: 'mine' | 'theirs' };

/** Your draft and their version, merged against the version you opened. */
export function merge3(base: string, mine: string, theirs: string): Merged {
  const B = splitLines(base);
  const M = splitLines(mine);
  const T = splitLines(theirs);
  const all: Side[] = [
    ...diffLines(B, M).map((h): Side => ({ ...h, side: 'mine' })),
    ...diffLines(B, T).map((h): Side => ({ ...h, side: 'theirs' })),
  ].sort((p, q) => p.aFrom - q.aFrom || p.aTo - q.aTo);
  const out: string[] = [];
  const clashes: Merged['clashes'] = [];
  let theirsIn = 0;
  let pos = 0;
  // Lines each side has gained or lost before the current place.
  let shiftM = 0;
  let shiftT = 0;
  for (let i = 0; i < all.length;) {
    const group: Side[] = [all[i]!];
    let lo = all[i]!.aFrom;
    let hi = all[i]!.aTo;
    i++;
    // Overlapping changes go together, and so do touching ones, as git does: two changes with no
    // untouched line between them are shown to decide, never merged by guess.
    while (i < all.length && all[i]!.aFrom <= hi) {
      hi = Math.max(hi, all[i]!.aTo);
      lo = Math.min(lo, all[i]!.aFrom);
      group.push(all[i]!);
      i++;
    }
    const mineH = group.filter((g) => g.side === 'mine');
    const theirsH = group.filter((g) => g.side === 'theirs');
    const grow = (hs: Side[]) => hs.reduce((n, h) => n + (h.bTo - h.bFrom) - (h.aTo - h.aFrom), 0);
    const mineLines = M.slice(lo + shiftM, hi + shiftM + grow(mineH));
    const theirsLines = T.slice(lo + shiftT, hi + shiftT + grow(theirsH));
    for (let j = pos; j < lo; j++) out.push(B[j]!);
    if (!theirsH.length) out.push(...mineLines);
    else if (!mineH.length) { out.push(...theirsLines); theirsIn++; }
    else if (mineLines.length === theirsLines.length && mineLines.every((l, j) => l === theirsLines[j])) out.push(...mineLines);
    else {
      const from = out.length;
      out.push(...mineLines);
      clashes.push({ from, to: out.length });
    }
    pos = hi;
    shiftM += grow(mineH);
    shiftT += grow(theirsH);
  }
  for (let j = pos; j < B.length; j++) out.push(B[j]!);
  return { text: out.join(''), clashes, theirsIn };
}
