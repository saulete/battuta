import { readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';

/**
 * A record of a test run, next to the usual output (BATTUTA_TEST_RECORD=<file>, scripts/test.ts):
 * one JSON line per test file with how long it took (Node's `test:summary` of the file, from its
 * start to its end, its process included), and one per test with its whole name (a subtest's,
 * «parent › child») and whether it ran, was skipped or is a todo. The CI keeps one per part of the
 * suite: the times balance the parts (scripts/test-shards.ts) and the names are the suite's
 * inventory (scripts/test-inventory.ts). Paths from the top, with «/».
 */
export type TestState = 'run' | 'skip' | 'todo';
export type RecordLine = { file: string; ms: number } | { file: string; test: string; state: TestState };

interface TestEvent {
  type: string;
  data: { file?: string; name?: string; nesting?: number; skip?: unknown; todo?: unknown; duration_ms?: number };
}

const SEPARATOR = ' › ';
const where = (file: string, cwd: string) => relative(cwd, file).split(sep).join('/');
const flag = (v: unknown) => v !== undefined && v !== false;

/**
 * The record's lines from the runner's events. A test's own event comes after its subtests' (in the
 * order they are written), so each level keeps its finished names until its parent comes and names them.
 */
export async function* recordLines(source: AsyncIterable<TestEvent>, cwd = process.cwd()): AsyncGenerator<RecordLine> {
  const pending = new Map<string, { name: string; state: TestState }[][]>();
  for await (const e of source) {
    const { file } = e.data;
    if (!file) continue;
    if (e.type === 'test:summary' && typeof e.data.duration_ms === 'number') {
      yield { file: where(file, cwd), ms: Math.round(e.data.duration_ms) };
      continue;
    }
    if (e.type !== 'test:pass' && e.type !== 'test:fail') continue;
    const levels = pending.get(file) ?? [];
    pending.set(file, levels);
    const nesting = e.data.nesting ?? 0;
    const name = String(e.data.name ?? '');
    // A file that does not load (or fails outside its tests) is reported as a test named after the
    // file: not a test of the inventory; its own tests are missing, which is what the check sees.
    if (e.type === 'test:fail' && nesting === 0 && (name === file || name === where(file, cwd))) continue;
    const state: TestState = flag(e.data.skip) ? 'skip' : flag(e.data.todo) ? 'todo' : 'run';
    const children = (levels[nesting + 1] ?? []).map((c) => ({ ...c, name: `${name}${SEPARATOR}${c.name}` }));
    levels.length = nesting + 1;
    const done = [{ name, state }, ...children];
    if (nesting > 0) { (levels[nesting] ??= []).push(...done); continue; }
    levels.length = 0;
    for (const t of done) yield { file: where(file, cwd), test: t.name, state: t.state };
  }
}

/** The reporter Node loads (`--test-reporter`): the record as JSON lines. */
export default async function* recorder(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  for await (const line of recordLines(source)) yield `${JSON.stringify(line)}\n`;
}

/** The lines of one or more records; a line that is not one is left out. */
export function readRecords(paths: string[]): RecordLine[] {
  const out: RecordLine[] = [];
  for (const p of paths) {
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as RecordLine;
        if (r && typeof r.file === 'string' && (('ms' in r && typeof r.ms === 'number') || ('test' in r && typeof r.test === 'string'))) out.push(r);
      } catch { /* a cut line: the run was stopped while writing */ }
    }
  }
  return out;
}
