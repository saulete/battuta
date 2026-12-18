import type { RecordLine } from './test-record.ts';

/**
 * The suite's inventory: every test the runner saw in a whole run, by file, and which of them were
 * skipped or are todos. A photo before and a check after: `.ci/test-inventory.json` is the
 * photo, kept in the repository; the CI's `inventory` job builds the same from the records of the
 * four parts (scripts/test-record.ts) and fails when a test of the photo is no longer there (a file
 * that no longer loads, a test deleted or renamed by the way) or when a skip or a todo appears that
 * the photo did not have. A new test is welcome and fails nothing. A test taken out on purpose
 * leaves the photo in the same change, so the review sees it go. The assertions that cannot fail
 * and a forgotten `test.only` are test/test-hygiene.test.ts's.
 *
 * scripts/test-baselines.ts compares, and writes the photo of a run (the `inventory` job leaves it in
 * its `test-baselines` artifact).
 */
export const INVENTORY_FILE = '.ci/test-inventory.json';

/** Per file, the names of its tests (all of them), and those skipped and those todo. */
export type Inventory = Record<string, { tests: string[]; skip?: string[]; todo?: string[] }>;

export function inventoryOf(records: RecordLine[]): Inventory {
  const out: Inventory = {};
  for (const r of records) {
    if (!('test' in r)) continue;
    const entry = (out[r.file] ??= { tests: [] });
    entry.tests.push(r.test);
    if (r.state !== 'run') (entry[r.state] ??= []).push(r.test);
  }
  const sorted: Inventory = {};
  for (const file of Object.keys(out).sort()) {
    const e = out[file]!;
    sorted[file] = { tests: e.tests.sort(), ...(e.skip ? { skip: e.skip.sort() } : {}), ...(e.todo ? { todo: e.todo.sort() } : {}) };
  }
  return sorted;
}

function counts(names: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const n of names) m.set(n, (m.get(n) ?? 0) + 1);
  return m;
}

/** The names of one list of an inventory, by file. */
const namesOf = (inv: Inventory, list: 'tests' | 'skip' | 'todo'): Record<string, string[]> =>
  Object.fromEntries(Object.entries(inv).map(([file, e]) => [file, e[list] ?? []]));

/** What `now` lacks of `before`, a name counted as many times as it was there, as «file: name». */
function lacking(before: Record<string, string[]>, now: Record<string, string[]>): string[] {
  const out: string[] = [];
  for (const [file, names] of Object.entries(before)) {
    const have = counts(now[file] ?? []);
    for (const [name, n] of counts(names)) for (let k = (have.get(name) ?? 0); k < n; k++) out.push(`${file}: ${name}`);
  }
  return out;
}

export interface Comparison {
  /** Tests of the photo the run did not see. */
  gone: string[];
  /** Skips and todos the photo did not have. */
  newSkips: string[];
  newTodos: string[];
  /** How many tests the photo does not have yet. */
  added: number;
}

export function compare(before: Inventory, now: Inventory): Comparison {
  return {
    gone: lacking(namesOf(before, 'tests'), namesOf(now, 'tests')),
    newSkips: lacking(namesOf(now, 'skip'), namesOf(before, 'skip')),
    newTodos: lacking(namesOf(now, 'todo'), namesOf(before, 'todo')),
    added: lacking(namesOf(now, 'tests'), namesOf(before, 'tests')).length,
  };
}

/** The totals of an inventory: files, tests, skips and todos. */
export function totals(inv: Inventory): string {
  const all = Object.values(inv);
  const sum = (f: (e: Inventory[string]) => number) => all.reduce((s, e) => s + f(e), 0);
  return `${all.length} files, ${sum((e) => e.tests.length)} tests, ${sum((e) => e.skip?.length ?? 0)} skipped, ${sum((e) => e.todo?.length ?? 0)} todo`;
}

/** The report of a comparison, and whether it passes. */
export function report(c: Comparison, before: Inventory, now: Inventory): { ok: boolean; text: string } {
  const lines = [`test-inventory: the photo has ${totals(before)}; this run, ${totals(now)}.`];
  const list = (title: string, items: string[]) => { if (items.length) lines.push(`${title} (${items.length}):`, ...items.slice(0, 50).map((s) => `  ${s}`), ...(items.length > 50 ? [`  … and ${items.length - 50} more`] : [])); };
  list('Tests of the photo this run did not see', c.gone);
  list('Skips the photo did not have', c.newSkips);
  list('Todos the photo did not have', c.newTodos);
  const ok = !c.gone.length && !c.newSkips.length && !c.newTodos.length;
  if (!ok) lines.push(`If it is on purpose, take them out of ${INVENTORY_FILE} (or put the skip there) in the same change.`);
  if (c.added) lines.push(`${c.added} tests are not in the photo yet: they are kept from the next update of ${INVENTORY_FILE}.`);
  return { ok, text: `${lines.join('\n')}\n` };
}
