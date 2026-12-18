import { seriesBases, versionKey } from '../shared/version-name.ts';

/** What the family rule needs of a document: its path, who showed it, when (`at`) and whether it is automatic. */
interface FamilyDocument {
  path: string;
  sessionId: string | null;
  /** When it was shown, newest first. */
  at: number;
  auto?: boolean;
}

/**
 * Option C: documents (groups of one path, newest first) that are versions of one
 * another by name (`isVersionOf`: one folder, one stem, never a series of dates), shown by one session
 * at least, and not parted with «Separar» (`apart`), are one family: one group, newest first, at the
 * place of its newest. Only the view: every path stays its own document.
 */
export function byFamily<T extends FamilyDocument>(groups: T[][], apart: (path: string) => boolean): T[][] {
  const parent = groups.map((_, n) => n);
  const top = (n: number): number => (parent[n] === n ? n : (parent[n] = top(parent[n]!)));
  // The sessions that showed each document (never an automatic version's: it says who edited it).
  const sessions = groups.map((g) => new Set(g.flatMap((c) => (c.sessionId && !c.auto ? [c.sessionId] : []))));
  // Paired only inside one bucket of folder, extension and stem, each computed once: never every pair.
  const buckets = new Map<string, number[]>();
  const keys = groups.map((g) => versionKey(g[0]!.path));
  groups.forEach((g, n) => { if (apart(g[0]!.path)) return; buckets.set(keys[n]!.key, [...(buckets.get(keys[n]!.key) ?? []), n]); });
  // The dates a family holds: a family never takes a member with other dates (a series through its undated base).
  const dates = keys.map((k) => k.dates);
  // An undated document with a series of dated siblings: never joined with a dated one (the
  // rule of option B too). Every document counts, also one parted with «Separar».
  const bases = seriesBases(groups.map((g) => g[0]!.path));
  for (const members of buckets.values()) {
    if (members.length < 2) continue;
    for (let a = 0; a < members.length; a++) {
      for (let b = a + 1; b < members.length; b++) {
        const [x, y] = [members[a]!, members[b]!];
        const [tx, ty] = [top(x), top(y)];
        if (tx === ty || (!keys[x]!.tagged && !keys[y]!.tagged)) continue;
        if ((bases.has(groups[x]![0]!.path) && keys[y]!.dates) || (bases.has(groups[y]![0]!.path) && keys[x]!.dates)) continue;
        if (![...sessions[x]!].some((s) => sessions[y]!.has(s))) continue;
        if (dates[tx] && dates[ty] && dates[tx] !== dates[ty]) continue;
        parent[ty] = tx;
        dates[tx] ||= dates[ty]!;
      }
    }
  }
  const out = new Map<number, T[]>();
  groups.forEach((g, n) => { const k = top(n); out.set(k, [...(out.get(k) ?? []), ...g]); });
  return [...out.values()].map((g) => g.sort((p, q) => q.at - p.at)).sort((p, q) => q[0]!.at - p[0]!.at);
}
