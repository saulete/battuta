import { globSync, readFileSync } from 'node:fs';
import { sep } from 'node:path';

/**
 * The CI's parts of the suite (BATTUTA_TEST_SHARD=«i/n», scripts/test.ts), balanced by how long each
 * test file took instead of by how many files there are. Node's own `--test-shard` gives every part
 * the same number of files, and a few files take minutes: the slowest part took 1.6 times the
 * fastest. Here each file goes, longest first, to the part with the least time so far (the
 * «longest processing time first» rule), from the times kept in `.ci/test-durations.json`.
 *
 * A file with no time kept (a new one) counts as the median of the others and is placed first, so new
 * files spread over the parts and start early. With no times at all, or a file that cannot be read,
 * the parts are Node's own, as before. Every machine of the CI gets the same files and the same
 * times, so the parts are the same everywhere and every file runs in exactly one of them.
 *
 * The times come from the CI: each part of the `tests` job keeps a record of its run
 * (BATTUTA_TEST_RECORD, scripts/test-record.ts), and the `inventory` job joins the four and leaves
 * the new times in its `test-baselines` artifact (scripts/test-baselines.ts says how to bring them
 * here, and how the parts come out today).
 */
export const DURATIONS_FILE = '.ci/test-durations.json';
/** What `npm test` runs (scripts/test.ts). */
export const SUITE = 'test/**/*.test.ts';

/** Milliseconds per test file, by its path from the top with «/». */
export type Durations = Record<string, number>;

/** The suite's test files, from the top with «/», sorted: the same list on every machine. */
export function suiteFiles(cwd = process.cwd()): string[] {
  return globSync(SUITE, { cwd })
    .map((f) => f.split(sep).join('/'))
    .filter((f) => !f.split('/').includes('node_modules'))
    .sort();
}

/** The times kept, or null when there are none or they cannot be read (then the parts are Node's). */
export function readDurations(path: string): Durations | null {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Durations = {};
  for (const [file, ms] of Object.entries(raw)) if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) out[file] = ms;
  return Object.keys(out).length ? out : null;
}

function median(values: number[]): number {
  if (!values.length) return 1;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export interface Part { files: string[]; ms: number; unmeasured: number }

/**
 * The files in `n` parts of nearly the same time: files with no time first (each counted as the
 * median), then the rest from the longest, each to the part with the least time so far (the first
 * of them on a tie). Within a part the files keep that order, so its longest start first.
 */
export function planParts(files: string[], durations: Durations, n: number): Part[] {
  const known = files.filter((f) => durations[f] !== undefined);
  const guess = median(known.map((f) => durations[f]!));
  const order = [
    ...files.filter((f) => durations[f] === undefined).sort(),
    ...known.sort((a, b) => durations[b]! - durations[a]! || (a < b ? -1 : a > b ? 1 : 0)),
  ];
  const parts: Part[] = Array.from({ length: n }, () => ({ files: [], ms: 0, unmeasured: 0 }));
  for (const f of order) {
    let at = 0;
    for (let i = 1; i < n; i++) if (parts[i]!.ms < parts[at]!.ms) at = i;
    const part = parts[at]!;
    part.files.push(f);
    part.ms += durations[f] ?? guess;
    if (durations[f] === undefined) part.unmeasured++;
  }
  return parts;
}

/**
 * The files of part «i/n» of the whole suite by the times kept, and a line saying so; or null, with
 * the reason, when there are no times (Node's own parts then).
 */
export function partFiles(part: string, cwd = process.cwd()): { files: string[]; note: string } | { fallback: string } {
  const [i, n] = part.split('/').map(Number) as [number, number];
  const durations = readDurations(`${cwd}/${DURATIONS_FILE}`);
  if (!durations) return { fallback: `no times in ${DURATIONS_FILE}: part ${part} by Node's count of files` };
  const parts = planParts(suiteFiles(cwd), durations, n);
  const mine = parts[i - 1]!;
  const min = (ms: number) => (ms / 60_000).toFixed(1);
  const note = `part ${part} by the times kept: ${mine.files.length} files, ${min(mine.ms)} min measured`
    + `${mine.unmeasured ? ` (${mine.unmeasured} with no time yet)` : ''}; the parts: ${parts.map((p) => min(p.ms)).join(', ')} min`;
  return { files: mine.files, note };
}

/** The times of one or more runs' records: the median of each file's, rounded to the millisecond. */
export function durationsOf(records: { file: string; ms?: number }[]): Durations {
  const seen = new Map<string, number[]>();
  for (const r of records) if (typeof r.ms === 'number') seen.set(r.file, [...(seen.get(r.file) ?? []), r.ms]);
  return Object.fromEntries([...seen.keys()].sort().map((f) => [f, Math.round(median(seen.get(f)!))]));
}
