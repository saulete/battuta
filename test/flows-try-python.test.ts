import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, type TestContext } from 'node:test';
import { examplesFingerprint, loadExamples, loadFlow, tryFlowTool, type FlowSteps, type TrialRecord, type TryFlowDeps } from '../src/core/flows/index.ts';
import type { ShortQuestions } from '../src/core/short-question.ts';
import { detectEnclosure } from '../src/system/enclose.ts';
import { Exporter } from '../src/system/export/exporter.ts';
import { flowSteps } from '../src/wiring/flows.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { noteFromFacts, readInvoice } from './support/facturas-model.ts';
import { battutaPython } from './support/python.ts';

/**
 * try_flow with real Python (plan of Flujos, P7 on P4): the 60 invoices of piece P5 through the tool,
 * with the real scripts, Battuta's PDF reader, a fake model and the code step of piece P4 as Battuta
 * wires it (wiring/flows.ts): Battuta's own Python under this computer's enclosure, in its trial mode.
 * Without Battuta's Python these fail, they are never skipped.
 */

const FIXTURE = fileURLToPath(new URL('./fixtures/flows/facturas/', import.meta.url));
const exporter = new Exporter();
after(() => exporter.stop());

async function temp(t: TestContext, prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

let enclosure: ReturnType<typeof detectEnclosure> | undefined;

/** The code steps as Battuta wires them: P4's step with Battuta's Python and this system's enclosure. */
async function realSteps(work: string, deny: string[]): Promise<FlowSteps> {
  const python = await battutaPython();
  if (!python) assert.fail('these tests need Battuta\'s Python, and it could not be had here');
  return flowSteps({ python, enclosure: () => (enclosure ??= detectEnclosure()), forbidden: [], deny, workBase: work });
}

test('the step of its own is gone: src/system/flow-step.ts does not exist and nothing imports it', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  assert.equal(existsSync(join(root, 'src', 'system', 'flow-step.ts')), false);
  for (const dir of ['src', 'test']) {
    for (const f of await readdir(join(root, dir), { recursive: true })) {
      if (!/\.tsx?$/.test(String(f))) continue;
      const text = await readFile(join(root, dir, String(f)), 'utf8');
      assert.ok(!/system\/flow-step\.ts['"]/.test(text), `${dir}/${f} imports src/system/flow-step.ts`);
    }
  }
});

/** The fake model of P5 as a short question: the text Battuta's reader took from each PDF. */
const fakeModel: Pick<ShortQuestions, 'ask'> = {
  ask: async (text, o) => {
    const base = { assistant: 'direct' as const, provider: 'fake', model: 'model', usage: { inputTokens: 900, outputTokens: 100, cacheReadTokens: 0, cacheCreationTokens: 0 } as never, costUsd: 0.001, costSource: 'provider' as const };
    if (o.shape.kind === 'text') {
      const facts = (() => { try { return JSON.parse(text) as unknown; } catch { return text; } })();
      return { ...base, answers: [{ value: noteFromFacts(facts) }] };
    }
    const data = readInvoice(text.replace(/^\[page \d+\]\n/gm, ''));
    return { ...base, answers: [{ value: JSON.stringify(data), data }] };
  },
};

async function facturas(t: TestContext, o: { steps?: (real: FlowSteps) => FlowSteps } = {}) {
  const root = await temp(t, 'battuta-try-facturas-');
  await cp(FIXTURE, join(root, '.battuta-project', 'flujos', 'facturas'), { recursive: true });
  await writeFile(join(root, 'pedidos.csv'), 'proveedor\n');
  await mkdir(join(root, 'facturas'));
  const work = await temp(t, 'battuta-try-work-');
  const data = await temp(t, 'battuta-try-data-');
  const real = await realSteps(work, [data]);
  const steps = o.steps ? o.steps(real) : real;
  const records: TrialRecord[] = [];
  const deps: TryFlowDeps = {
    session: () => ({ cwd: root, projectId: 'p', assistant: 'opencode', permissionMode: 'bypassPermissions', modelRef: 'fake/model', open: true, automated: false }),
    denied: () => false, place: async () => null, forbidden: [], steps, ask: async () => 'allow',
    questions: fakeModel, exporter, trials: { record: async (r) => { records.push(r); } }, closing: () => false,
    texts: () => ({ t: makeT('es'), lang: 'es' }),
  };
  return { root, work, steps: real, run: async (args: Record<string, unknown>) => { const r = await tryFlowTool(deps)('s').run(args); return typeof r === 'string' ? r : r.text; }, records };
}

// The two passes of 60 examples run real Python each: a heavy test, with the same budget as the other
// flows' real ones (flows-open-real, flows-open-run). Nothing in it waits for a fixed time.
test('the 60 invoices through try_flow: «60 de 60 · 36 pedirían tu decisión · coste», and a broken comparar.py names its cases', { timeout: 300_000 }, async (t) => {
  const f = await facturas(t);
  const r = await f.run({ flow: 'facturas' });
  assert.equal(r.split('\n')[0], '60 de 60 · 36 pedirían tu decisión · 0,09 $');
  assert.deepEqual(await readdir(f.work), [], 'every work folder went');
  // Enclosed where this computer encloses (proved with Battuta's Python), as the record says; never fully on macOS.
  const coverage = await f.steps.coverage();
  assert.equal(f.records[0]!.enclosure, coverage);
  if (process.platform === 'darwin') assert.notEqual(coverage, 'full');
  // 54 readings and 36 notes: the six damaged PDFs are not asked about (si_vacio).
  // Broken on purpose: an unknown supplier is taken as correct. Those six cases come out, by name.
  const comparar = join(f.root, '.battuta-project', 'flujos', 'facturas', 'comparar.py');
  const text = await readFile(comparar, 'utf8');
  const broken = text.replace(/"proveedor_desconocido"/g, '"correcta"');
  assert.notEqual(broken, text, 'the script still names the state');
  await writeFile(comparar, broken);
  const bad = await f.run({ flow: 'facturas' });
  const head = bad.split('\n')[0]!;
  assert.match(head, /^54 de 60 · 30 pedirían tu decisión/);
  const failing = [...bad.matchAll(/- (gen-\d+b?\.pdf): estado should be "proveedor_desconocido"/g)].map((m) => m[1]);
  assert.equal(failing.length, 6, bad);
  assert.equal(f.records.length, 2);
});

test('a link among the examples is refused, never followed', async (t) => {
  const f = await facturas(t);
  const outside = join(await temp(t, 'battuta-out-'), 'gen-9999.pdf');
  await writeFile(outside, '%PDF-1.4');
  await symlink(outside, join(f.root, '.battuta-project', 'flujos', 'facturas', 'ejemplos', 'casos', 'gen-9999.pdf'));
  const r = await f.run({ flow: 'facturas' });
  assert.match(r, /symlink/);
  assert.equal(f.records.length, 0);
});

test('what runs is what was fingerprinted: an example changed on the disk halfway is not what the steps get', async (t) => {
  let n = 0;
  let root = '';
  const f = await facturas(t, {
    steps: (real) => ({
      ...real,
      runner: (o) => {
        const run = real.runner(o);
        return async (req) => {
          // After the second step, the orders and a later invoice change on the disk.
          if (++n === 2) {
            const ex = join(root, '.battuta-project', 'flujos', 'facturas', 'ejemplos');
            await writeFile(join(ex, 'datos', 'pedidos.csv'), 'proveedor,base\n');
            await writeFile(join(ex, 'casos', 'gen-9003.pdf'), 'no es un PDF');
          }
          return run(req);
        };
      },
    }),
  });
  root = f.root;
  const flow = await loadFlow(f.root, 'facturas', { forbidden: [] });
  assert.ok(flow.ok);
  const before = await loadExamples(flow.flow);
  assert.ok(before.ok);
  const r = await f.run({ flow: 'facturas' });
  assert.ok(n > 2, 'the disk changed while the trial ran');
  assert.equal(r.split('\n')[0], '60 de 60 · 36 pedirían tu decisión · 0,09 $');
  assert.equal(f.records[0]!.report.fingerprints.examples, examplesFingerprint(before.examples.files));
});

test('a script that fails: its trace names files by their path in the work folder, never a path of this machine', async (t) => {
  const f = await facturas(t);
  const comparar = join(f.root, '.battuta-project', 'flujos', 'facturas', 'comparar.py');
  await writeFile(comparar, `raise ValueError("roto")\n${await readFile(comparar, 'utf8')}`);
  const r = await f.run({ flow: 'facturas', case: 'gen-9001.pdf' });
  assert.match(r, /comparar\.py", line 1/);
  assert.match(r, /ValueError: roto/);
  const failures = JSON.stringify(f.records[0]!.report.failures);
  assert.match(failures, /ValueError: roto/);
  const machine = [await realpath(tmpdir()), tmpdir(), homedir(), f.work, 'step-', '/var/folders', '/private', 'battuta-test-python'];
  for (const text of [r, failures]) for (const m of machine) assert.ok(!text.includes(m), `«${m}» in: ${text}`);
  // A failure inside Python's own library: its files as `python/…`, whichever spelling of its folder Python printed.
  await writeFile(comparar, 'import json\njson.loads("{")\n');
  const inside = await f.run({ flow: 'facturas', case: 'gen-9001.pdf' });
  // As Python lays its library out: `lib/python3.x/` on Linux and macOS, `Lib/` on Windows.
  assert.match(inside, /File "python\/(lib\/python3\.\d+|Lib)\/json\/decoder\.py", line \d+/);
  assert.equal(inside.includes('\r'), false, 'the lines end with LF, also from Python on Windows');
  for (const text of [inside, JSON.stringify(f.records[1]!.report.failures)]) for (const m of machine) assert.ok(!text.includes(m), `«${m}» in: ${text}`);
});
