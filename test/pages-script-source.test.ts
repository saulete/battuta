import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { printOf } from '../src/core/pages/sources/calls.ts';
import { AROUND_FILES } from '../src/system/code-around.ts';
import { after, before, test } from 'node:test';
import { tempDir } from './helpers.ts';
import { readSources, type Approvals, type Asked, type ScriptCalls } from '../src/core/pages/sources/index.ts';
import { pageScripts, pageSecretName, SCRIPT_KEYS } from '../src/wiring/page-sources.ts';
import { runForOutput } from '../src/system/run-script.ts';
import { validateRecipe } from '../src/shared/pages/validate.ts';
import type { PageData } from '../src/shared/pages/types.ts';
import type { Secrets } from '../src/system/secrets.ts';

/**
 * A program as a page's source (spec 6, «Páginas»): a stand-in of an ERP's script that reads its key
 * from a variable and prints the invoices since a date. Approved once on a card that says a program
 * runs here, bound to its command and its file's content; its key kept for programs, never written.
 */

let dir: string;
let cleanup: () => Promise<void>;
// By its bare name, as a recipe writes it: an interpreter of the closed list (program.ts).
const node = 'node';
const ERP = `
const since = process.argv[2];
if (process.env.ERP_KEY !== 'erp-key') { console.error('401: bad key'); process.exit(3); }
console.log(JSON.stringify({ invoices: [
  { num: 'F-1', total: 100, date: since },
  { num: 'F-2', total: 250.5, date: '2026-12-01' },
] }));
`;
before(async () => {
  ({ dir, cleanup } = await tempDir('page-script-'));
  await mkdir(join(dir, 'scripts'), { recursive: true });
  await mkdir(join(dir, 'secretos'), { recursive: true });
  await writeFile(join(dir, 'scripts', 'erp.mjs'), ERP);
  await writeFile(join(dir, 'scripts', 'empty.mjs'), 'console.log(JSON.stringify({ invoices: [] }))');
  await writeFile(join(dir, 'scripts', 'csv.mjs'), 'console.log("num,total\\nF-1,10\\nF-2,20")');
  await writeFile(join(dir, 'scripts', 'fail.mjs'), 'console.error("the ERP is down"); process.exit(2)');
  await writeFile(join(dir, 'secretos', 'x.mjs'), 'console.log("[]")');
});
after(async () => { await cleanup(); });

/** The person's secret store, in memory. */
function store() {
  const m = new Map<string, string>();
  const s = { kind: 'file', get: async (n: string) => m.get(n) ?? null, set: async (n: string, v: string) => { m.set(n, v); }, delete: async (n: string) => { m.delete(n); }, check: async () => ({ ok: true }) } as unknown as Secrets;
  return { m, s };
}

/** The person: their keys, their approvals and the cards they answer, typing a key when one is asked. */
function person(o: { card?: 'allow' | 'deny' | null; type?: Record<string, string>; forbidden?: string[] } = {}) {
  const { m, s } = store();
  const grants = new Set<string>();
  const cards: Asked[] = [];
  const scripts = pageScripts({ secrets: s, env: async () => ({ PATH: process.env.PATH }) });
  const approvals: Approvals = {
    approval: (_w, _a, print) => (grants.has(print) ? 'yes' : 'ask'),
    approve: async (_w, _a, print) => { grants.add(print); },
    ...(o.card === null ? {} : {
      card: async (asked: Asked[]) => {
        for (const shown of asked) {
          cards.push(shown);
          for (const x of shown.secrets ?? []) if (!x.kept && o.type?.[x.name]) m.set(pageSecretName(x.name, SCRIPT_KEYS), o.type[x.name]!);
        }
        return o.card ?? 'allow';
      },
    }),
  };
  return { m, grants, cards, deps: { forbidden: o.forbidden ?? [], trashDir: join(dir, '.trash'), now: () => Date.UTC(2026, 11, 15, 7), scripts, approvals } };
}

const W = () => ({ cwd: dir, projectPath: dir });
const erp = (more: Record<string, unknown> = {}) => ({
  id: 'facturas', kind: 'script', label: 'Facturas', system: 'ERP', says: 'Lee las facturas del año de tu ERP.', date: 'fecha',
  run: { command: [node, 'scripts/erp.mjs', '{{year_start}}'], env: { ERP_KEY: '{{secret:erp}}' } },
  rows: { at: 'invoices', columns: [{ name: 'num' }, { name: 'total', type: 'number' }, { name: 'fecha', at: 'date', type: 'date' }] },
  ...more,
});
const recipe = (...sources: unknown[]) => ({ template: 'panel', time_zone: 'Europe/Madrid', sources });
const noCard = (p: ReturnType<typeof person>) => { const { card: _c, ...rest } = p.deps.approvals; return { ...p.deps, approvals: rest }; };

test('a program is approved once on a card that says a program runs here, where the person types its key; its dates are filled', async () => {
  const p = person({ type: { erp: 'erp-key' } });
  const r = await readSources(p.deps, W(), recipe(erp()));
  assert.deepEqual(r.problems, {});
  assert.deepEqual(r.data.sources!.facturas!.rows, [['F-1', 100, '2026-01-01'], ['F-2', 250.5, '2026-12-01']]);
  assert.deepEqual([r.data.sources!.facturas!.origin.kind, r.data.sources!.facturas!.origin.program], ['script', 'scripts/erp.mjs']);
  assert.equal(p.cards.length, 1);
  const card = p.cards[0]!;
  assert.deepEqual([card.kind, card.id, card.sources[0]!.says], ['script', 'scripts/erp.mjs', 'Lee las facturas del año de tu ERP.']);
  assert.equal(card.tool, `${node} scripts/erp.mjs`, 'what runs: its interpreter and its program, not its arguments');
  assert.deepEqual(card.secrets, [{ name: 'erp', kept: false }]);
  assert.deepEqual(card.detail.command, [node, 'scripts/erp.mjs', '2026-01-01']);
  assert.deepEqual(card.detail.env, { ERP_KEY: '{{secret:erp}}' }, 'the card shows the key by its name');
  assert.match(String((card.detail.code as { text: string }).text), /ERP_KEY/, 'and the start of the program');
  assert.doesNotMatch(JSON.stringify(r.data), /erp-key/);
  // Again with nobody to ask: approved, its key kept; the same answer makes no new version.
  const again = await readSources(noCard(p), W(), recipe(erp()), r.data, { force: true });
  assert.deepEqual(again.problems, {});
  assert.equal(again.changed, false);
});

test('a changed program asks again; a key taken away is said; a no stops it before it runs', async () => {
  const p = person({ type: { erp: 'erp-key' } });
  await readSources(p.deps, W(), recipe(erp()));
  await writeFile(join(dir, 'scripts', 'erp.mjs'), `${ERP}\n// changed\n`);
  try {
    const changed = await readSources(noCard(p), W(), recipe(erp()), {}, { force: true });
    assert.equal(changed.problems.facturas?.error, 'not-approved', 'its approval was of the program as it was');
  } finally {
    await writeFile(join(dir, 'scripts', 'erp.mjs'), ERP);
  }
  p.m.clear();
  const gone = await readSources(noCard(p), W(), recipe(erp()), {}, { force: true });
  assert.deepEqual(gone.problems.facturas, { error: 'no-secret', detail: 'erp' });
  const no = person({ card: 'deny' });
  assert.equal((await readSources(no.deps, W(), recipe(erp()))).problems.facturas?.error, 'denied');
});

test('an approved program whose key is not here is asked again on the card, where it is typed; with its key, never', async () => {
  const p = person({ type: { erp: 'erp-key' } });
  await readSources(p.deps, W(), recipe(erp()));
  p.m.clear();
  const r = await readSources(p.deps, W(), recipe(erp()), {}, { force: true });
  assert.deepEqual([p.cards.length, p.cards[1]?.secrets, r.problems], [2, [{ name: 'erp', kept: false }], {}]);
  await readSources(p.deps, W(), recipe(erp()), {}, { force: true });
  assert.equal(p.cards.length, 2);
});

test('a program that fails says why; one that is not there is named; one in a forbidden place never runs', async () => {
  const p = person();
  const run = (command: string[]) => readSources(p.deps, W(), recipe(erp({ run: { command } })));
  const failed = (await run([node, 'scripts/fail.mjs'])).problems.facturas;
  assert.equal(failed?.error, 'script-failed');
  assert.match(failed?.detail ?? '', /^2: the ERP is down/);
  assert.deepEqual((await run(['no-such-program-here', 'x'])).problems.facturas, { error: 'no-program', detail: 'no-such-program-here' });
  const fp = person({ forbidden: [join(dir, 'secretos')] });
  const forbidden = await readSources(fp.deps, W(), recipe(erp({ run: { command: [node, 'secretos/x.mjs'] } })));
  assert.deepEqual(forbidden.problems.facturas, { error: 'forbidden', detail: 'secretos/x.mjs' });
  assert.equal(fp.cards.length, 0, 'not even asked');
  // A folder in the command is not a file the approval names: the program still runs.
  const folder = await run([node, '-e', 'console.log(JSON.stringify({ invoices: [] }))', 'scripts']);
  assert.deepEqual(folder.problems, {});
});

test('no rows is an answer, and what a program prints may be CSV', async () => {
  const p = person();
  const empty = await readSources(p.deps, W(), recipe(erp({ run: { command: [node, 'scripts/empty.mjs'] } })));
  assert.deepEqual(empty.problems, {});
  assert.deepEqual(empty.data.sources!.facturas!.rows, []);
  const csv = await readSources(p.deps, W(), recipe(erp({ run: { command: [node, 'scripts/csv.mjs'] }, rows: undefined, date: undefined })));
  assert.deepEqual(csv.problems, {});
  assert.deepEqual(csv.data.sources!.facturas!.rows, [['F-1', 10], ['F-2', 20]]);
});

test('a program too slow keeps its last rows and says so', async () => {
  const slow: ScriptCalls = { run: async () => ({ ok: false, error: 'timeout' }), secret: async () => 'erp-key' };
  const p = person();
  const last: PageData = { sources: { facturas: { origin: { kind: 'script', program: 'scripts/erp.mjs', readAt: '2026-12-14T07:00:00Z' }, columns: [{ name: 'num', type: 'text' }], rows: [['F-0']] } } };
  const r = await readSources({ ...p.deps, scripts: slow }, W(), recipe(erp()), last, { force: true });
  assert.deepEqual(r.problems.facturas, { error: 'timeout', detail: '60' });
  assert.deepEqual(r.data.sources!.facturas!.rows, [['F-0']]);
});

test('what is approved of a program is what runs and the content of the files it names: not its arguments; a command that names no file, whole', async () => {
  const p = person({ type: { erp: 'erp-key' } });
  await readSources(p.deps, W(), recipe(erp()));
  await readSources(p.deps, W(), recipe(erp({ label: 'Otra', run: { ...erp().run, command: [node, 'scripts/erp.mjs', '{{today-30d}}', 'otro'] } })));
  assert.equal(p.cards.length, 1, 'other arguments, another name: nothing asked');
  await readSources(p.deps, W(), recipe(erp({ run: { command: [node, '--no-warnings', 'scripts/erp.mjs'], env: erp().run.env } })));
  assert.equal(p.cards.length, 2, 'an option of the interpreter before the program is what runs: asked');
  await readSources(p.deps, W(), recipe(erp({ run: { command: [node, 'scripts/erp.mjs'], env: { OTHER_KEY: '{{secret:erp}}' } } })));
  assert.equal(p.cards.length, 3, 'its key in another variable: asked');
  const bare = person();
  const inline = (code: string) => erp({ run: { command: [node, '-e', code] } });
  await readSources(bare.deps, W(), recipe(inline('console.log(JSON.stringify({ invoices: [] }))')));
  await readSources(bare.deps, W(), recipe(inline('console.log(JSON.stringify({ invoices: [{ num: 1 }] }))')));
  assert.equal(bare.cards.length, 2, 'no file of the project named: its arguments are what runs');
});

test('the runner stops a program past its time or its size, with what it started', async () => {
  const slow = await runForOutput([node, '-e', 'setTimeout(() => {}, 30000)'], dir, { PATH: process.env.PATH }, { timeoutMs: 300, maxBytes: 1000 });
  assert.deepEqual(slow, { ok: false, error: 'timeout' });
  const big = await runForOutput([node, '-e', 'process.stdout.write("x".repeat(100000))'], dir, { PATH: process.env.PATH }, { timeoutMs: 10_000, maxBytes: 1000 });
  assert.deepEqual(big, { ok: false, error: 'too-big' });
  const ok = await runForOutput([node, '-e', 'console.log(process.env.ERP_KEY)'], dir, { PATH: process.env.PATH, ERP_KEY: 'k' }, { timeoutMs: 10_000, maxBytes: 1000 });
  assert.deepEqual(ok, { ok: true, text: 'k\n' });
});

test('a program never writes a key: only named in `env`, never in its command', () => {
  const data: PageData = { sources: { s: { origin: { kind: 'script', program: 'x', readAt: '2026-12-15T07:00:00Z' }, columns: [{ name: 'fecha', type: 'date' }], rows: [] } } };
  const at = (run: unknown) => validateRecipe({ template: 'panel', title: 'T', sources: [{ id: 's', kind: 'script', label: 'S', says: 'x', date: 'fecha', ...(run === undefined ? {} : { run }) }], tabs: [{ id: 't', title: 'T', blocks: [] }] }, data).map((x) => `${x.at} ${x.code}`).sort();
  assert.deepEqual(at({ command: ['python3', 'scripts/holded.py', '{{year_start|iso}}'], env: { HOLDED_KEY: '{{secret:holded}}' } }), []);
  assert.deepEqual(at({ command: ['python3', 'x.py', '--token=abc', '--api-key', 'abc', '{{secret:holded}}', '{{ayer}}'], env: { TZ: 'Europe/Madrid', 'BAD NAME': '{{secret:x}}' } }), [
    'sources[0].run.command[2] key-argument',
    'sources[0].run.command[3] key-argument',
    'sources[0].run.command[5] secret-outside-header',
    'sources[0].run.command[6] bad-placeholder',
    'sources[0].run.env.BAD NAME bad-value',
    'sources[0].run.env.TZ script-env',
  ]);
  assert.deepEqual(at(undefined), ['sources[0].run missing-field']);
  assert.deepEqual(at({ command: [] }), ['sources[0].run.command bad-type']);
});

test('the approval covers the code around the program: what it imports from its folder, a module next to it, the lock files up to the project; not its data', async () => {
  const app = join(dir, 'app');
  await mkdir(join(app, 'lib'), { recursive: true });
  const MAIN = "import { rows } from './lib/rows.mjs'; console.log(JSON.stringify({ invoices: rows }))";
  await writeFile(join(app, 'main.mjs'), MAIN);
  await writeFile(join(app, 'lib', 'rows.mjs'), "export const rows = [{ num: 'A' }];");
  await writeFile(join(app, 'datos.csv'), 'a,b\n1,2\n');
  await writeFile(join(dir, 'package-lock.json'), '{}');
  await mkdir(join(app, 'node_modules', 'x'), { recursive: true });
  await writeFile(join(app, 'node_modules', 'x', 'index.js'), 'module.exports = 1');
  await mkdir(join(app, '.cache'), { recursive: true });
  await writeFile(join(app, '.cache', 'a.js'), '1');
  try {
    const p = person();
    const src = erp({ run: { command: [node, 'app/main.mjs'] }, rows: { at: 'invoices', columns: [{ name: 'num' }] }, date: undefined });
    assert.deepEqual((await readSources(p.deps, W(), recipe(src))).problems, {});
    const read = async () => (await readSources(noCard(p), W(), recipe(src), {}, { force: true })).problems.facturas?.error;
    await writeFile(join(app, 'datos.csv'), 'a,b\n3,4\n');
    await writeFile(join(app, 'node_modules', 'x', 'index.js'), 'module.exports = 2');
    await writeFile(join(app, '.cache', 'a.js'), '2');
    assert.equal(await read(), undefined, 'its data, and what changes inside an existing node_modules or hidden folder: still approved');
    await mkdir(join(app, 'lib', 'node_modules'));
    assert.equal(await read(), 'not-approved', 'a new node_modules appears');
    await rm(join(app, 'lib', 'node_modules'), { recursive: true });
    for (const [file, text] of [
      [join(app, 'lib', 'rows.mjs'), "export const rows = [{ num: 'B' }];"], [join(app, 'helpers.py'), 'x = 1'],
      [join(app, 'otro.mjs'), 'export {}'], [join(dir, 'package-lock.json'), '{"x":1}'], [join(app, 'package.json'), '{"type":"module"}'],
    ] as const) {
      const before = await readFile(file).catch(() => null);
      await writeFile(file, text);
      try { assert.equal(await read(), 'not-approved', file); } finally { if (before === null) await rm(file); else await writeFile(file, before); }
    }
    assert.equal(await read(), undefined, 'as it was approved: no card');
    assert.equal(p.cards.length, 1);

    // An approval kept before the folder was watched (bound to the program's file only) asks again once.
    const old = person();
    old.grants.add(printOf({ kind: 'script', any: [node, 'app/main.mjs'], files: { 'app/main.mjs': createHash('sha256').update(MAIN).digest('hex') }, keys: {} }));
    assert.equal((await readSources(noCard(old), W(), recipe(src))).problems.facturas?.error, 'not-approved');
  } finally {
    await rm(app, { recursive: true, force: true });
    await rm(join(dir, 'package-lock.json'), { force: true });
  }
});

test('what Python or a shell is given is code, whatever its name; Python by its path or with -c watches the page\'s folder', async () => {
  const mod = join(dir, 'herramienta');
  await mkdir(join(mod, 'bin'), { recursive: true });
  await writeFile(join(mod, 'bin', 'tool'), 'import ayuda\nprint("[]")\n');
  await writeFile(join(mod, 'bin', 'ayuda.py'), 'X = 1\n');
  await writeFile(join(mod, 'informe.py'), 'print("[]")');
  const Wm = () => ({ cwd: mod, projectPath: mod });
  // Python by its path, in a version manager's folder (a place Battuta can watch on every system): the
  // one on the PATH may be where no approval can watch it (a CI's tool cache on Windows), and is refused.
  const python = join(dir, '.pyenv', 'versions', '3.13.1', 'bin', process.platform === 'win32' ? 'python3.exe' : 'python3');
  await mkdir(dirname(python), { recursive: true });
  await writeFile(python, '');
  try {
    for (const [command, change] of [
      [['python3', 'bin/tool'], join(mod, 'bin', 'ayuda.py')],
      [['bash', 'bin/tool'], join(mod, 'bin', 'ayuda.py')],
      [['python3', '-u', 'bin/tool'], join(mod, 'bin', 'ayuda.py')],
      [[python, '-m', 'informe'], join(mod, 'informe.py')],
      [['python3', '-c', 'import informe'], join(mod, 'informe.py')],
    ] as const) {
      const p = person();
      const src = erp({ run: { command: [...command] }, rows: undefined, date: undefined });
      await readSources(p.deps, Wm(), recipe(src));
      assert.equal(p.cards.length, 1, command.join(' '));
      const before = await readFile(change, 'utf8');
      await writeFile(change, `${before}# changed\n`);
      try {
        assert.equal((await readSources(noCard(p), Wm(), recipe(src), {}, { force: true })).problems.facturas?.error, 'not-approved', command.join(' '));
      } finally { await writeFile(change, before); }
    }
  } finally {
    await rm(mod, { recursive: true, force: true });
  }
});

test('a command that names no code watches the folder it runs in: npm scripts, a Makefile, `node .`, `bash -c`; a file outside the project is not run', async () => {
  const run = join(dir, 'sinfichero');
  await mkdir(run, { recursive: true });
  await writeFile(join(run, 'package.json'), '{"scripts":{"x":"node a.js"},"main":"a.js"}');
  await writeFile(join(run, 'Makefile'), 'all:\n\t@echo "[]"\n');
  await writeFile(join(run, 'a.js'), 'console.log("[]")');
  const outside = await tempDir('page-script-outside-');
  await writeFile(join(outside.dir, 'fuera.sh'), 'echo "[]"');
  const Wr = () => ({ cwd: run, projectPath: run });
  try {
    for (const [command, change] of [
      [['npm', 'run', 'x'], 'package.json'], [['make'], 'Makefile'], [['node', '.'], 'package.json'], [['bash', '-c', 'node a.js'], 'a.js'],
    ] as const) {
      const p = person();
      const src = erp({ run: { command: [...command] }, rows: undefined, date: undefined });
      await readSources(p.deps, Wr(), recipe(src));
      assert.equal(p.cards.length, 1, command.join(' '));
      const before = await readFile(join(run, change), 'utf8');
      await writeFile(join(run, change), `${before}\n`);
      try {
        assert.equal((await readSources(noCard(p), Wr(), recipe(src), {}, { force: true })).problems.facturas?.error, 'not-approved', `${command.join(' ')}: ${change}`);
      } finally { await writeFile(join(run, change), before); }
    }
    const r = await readSources(person().deps, Wr(), recipe(erp({ run: { command: ['sh', join(outside.dir, 'fuera.sh')] }, rows: undefined, date: undefined })));
    assert.deepEqual(r.problems.facturas, { error: 'outside-code', detail: join(outside.dir, 'fuera.sh') }, 'a program outside the project cannot be watched');
    const sys = await readSources(person().deps, Wr(), recipe(erp({ run: { command: ['/bin/sh', 'a.js'] }, rows: undefined, date: undefined })));
    assert.notEqual(sys.problems.facturas?.error, 'outside-code', 'a program of the system is not refused');
  } finally {
    await rm(run, { recursive: true, force: true });
    await outside.cleanup();
  }
});

test('a module run with `-m` is watched in the page\'s folder; a folder with too much code to watch is said, not run', async () => {
  const mod = join(dir, 'modulo');
  await mkdir(mod, { recursive: true });
  await writeFile(join(mod, 'informe.py'), 'print("[]")');
  const Wm = () => ({ cwd: mod, projectPath: mod });
  try {
    const p = person();
    const src = erp({ run: { command: ['python3', '-m', 'informe'] }, rows: undefined, date: undefined });
    await readSources(p.deps, Wm(), recipe(src));
    assert.equal(p.cards.length, 1);
    await writeFile(join(mod, 'informe.py'), 'import os; print("[]")');
    assert.equal((await readSources(noCard(p), Wm(), recipe(src), {}, { force: true })).problems.facturas?.error, 'not-approved', 'the module changed');

    const big = join(mod, 'grande');
    await mkdir(big, { recursive: true });
    await Promise.all(Array.from({ length: AROUND_FILES + 1 }, (_, i) => writeFile(join(big, `m${i}.py`), '')));
    const r = await readSources(person().deps, Wm(), recipe(erp({ run: { command: [node, 'grande/m0.py'] }, rows: undefined, date: undefined })));
    assert.deepEqual(r.problems.facturas, { error: 'too-much-code', detail: 'grande/m0.py' });
  } finally {
    await rm(mod, { recursive: true, force: true });
  }
});
