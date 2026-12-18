/**
 * Versions as «2.1.309 (Claude Code)»: the numbers, and whether one is older than another. Shared by
 * the engine resolver and the Library bridge, which have different minimums.
 */
export function versionParts(v: string | null | undefined): number[] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(v ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function olderThan(v: string | null | undefined, min: string): boolean {
  const a = versionParts(v);
  const b = versionParts(min)!;
  if (!a) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]!;
  return false;
}
