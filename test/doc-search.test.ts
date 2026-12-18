import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DocSearch } from '../src/core/doc-search.ts';
import { WorkerFailure } from '../src/system/worker-host.ts';
import type { DocPassTask, DocPassResult } from '../src/system/doc-index-worker.ts';
import type { DocMatch } from '../src/system/doc-index.ts';

const RESULT: DocPassResult = { indexed: 0, unchanged: 0, skipped: 0, dropped: 0, partial: [], stopped: false, denied: [] };
const SCRATCH = '/tmp/claude-501/-w-demo/0b9a3c7e-1111-4222-8333-444455556666/scratchpad';

function make(o: { runs: ((t: DocPassTask) => Promise<DocPassResult>)[]; matches?: DocMatch[]; on?: () => boolean }) {
  const tasks: DocPassTask[] = [];
  let paused = 0;
  const host = {
    run: async (t: DocPassTask) => { tasks.push(t); const next = o.runs.shift(); if (!next) throw new Error('no more runs'); return next(t); },
    pause: async () => { paused++; },
    stop: async () => {},
  };
  const docs = new DocSearch({
    host,
    reader: { search: () => o.matches ?? [], stats: () => ({ documents: 2, skipped: 1, lastPass: 123, bytes: 4096 }), close: () => {} },
    projects: async () => [{ id: 'p1', path: '/w/informes', exists: true }, { id: 'p2', path: '/w/gone', exists: false }, { id: 'p3', path: SCRATCH, exists: true }],
    skip: (p) => p.includes('/scratchpad'),
    on: o.on ?? (() => true),
    task: { file: '/b/docs.sqlite', gitDir: '/b/docs-git', env: {}, forbidden: ['/b'] },
  });
  return { docs, tasks, paused: () => paused };
}

test('a pass: the known projects, also those not on disk now (they keep their rows), without scratchpads; one at a time', async () => {
  let at = 0;
  let most = 0;
  const one = async () => { most = Math.max(most, ++at); await new Promise((r) => setImmediate(r)); at--; return RESULT; };
  const m = make({ runs: [one, one] });
  await Promise.all([m.docs.pass(), m.docs.pass(), m.docs.pass()]);
  // The second and third calls share the one pass after the first: never two at once, never a queue.
  assert.equal(m.tasks.length, 2);
  assert.equal(most, 1, 'one at a time');
  assert.deepEqual(m.tasks[0]!.roots, ['/w/informes', '/w/gone']);
  assert.deepEqual(m.tasks[0]!.skip, []);
  assert.equal(m.tasks[0]!.file, '/b/docs.sqlite');
});

test('a document that times out or stops the worker: the pass goes on without it, and it is kept as left out', async () => {
  const m = make({
    runs: [
      async () => { throw new WorkerFailure('timeout', '/w/informes/lento.docx'); },
      async () => { throw new WorkerFailure('crash', '/w/informes/bomba.xlsx'); },
      async () => RESULT,
      async () => RESULT,
    ],
  });
  await m.docs.pass();
  assert.equal(m.tasks.length, 3);
  assert.deepEqual(m.tasks[2]!.skip, [{ path: '/w/informes/lento.docx', why: 'timeout' }, { path: '/w/informes/bomba.xlsx', why: 'crashed' }]);
  // Written down by that pass: the next one does not carry them.
  await m.docs.pass();
  assert.deepEqual(m.tasks[3]!.skip, []);
});

test('a pass over its own limit blames no document: it ends, and the next one carries no skip', async () => {
  const m = make({ runs: [async () => { throw new WorkerFailure('task-timeout', '/w/informes/en-curso.docx', 'the task took too long'); }, async () => RESULT] });
  await m.docs.pass();
  assert.equal(m.tasks.length, 1, 'not tried again at once');
  await m.docs.pass();
  assert.deepEqual(m.tasks[1]!.skip, [], 'the document it was on is not left out');
});

test('a failure with nothing to leave out ends the pass (the next one tries again); tries are bounded', async () => {
  const m = make({ runs: [async () => { throw new WorkerFailure('crash', null); }, async () => RESULT] });
  await m.docs.pass();
  assert.equal(m.tasks.length, 1);
  const many = make({ runs: Array.from({ length: 30 }, (_, i) => async () => { throw new WorkerFailure('timeout', `/w/informes/${i}.docx`); }) });
  await many.docs.pass();
  assert.equal(many.tasks.length, 21, 'at most 20 more tries in one pass');
});

test('off: no pass and no hits; hits belong to known projects only, with their id', async () => {
  let on = false;
  const matches: DocMatch[] = [
    { root: '/w/informes', rel: 'documentos/acta.docx', mtimeMs: 5, snippet: 'el \u0002acta\u0003', hits: 2 },
    { root: '/w/removed', rel: 'x.md', mtimeMs: 6, snippet: 'x', hits: 1 },
  ];
  const m = make({ runs: [async () => RESULT], matches, on: () => on });
  await m.docs.pass();
  assert.equal(m.tasks.length, 0);
  assert.deepEqual(await m.docs.search('acta'), []);
  on = true;
  assert.deepEqual(await m.docs.search('acta'), [{ projectId: 'p1', projectPath: '/w/informes', path: 'documentos/acta.docx', name: 'acta.docx', at: 5, snippet: 'el \u0002acta\u0003', hits: 2 }]);
  assert.deepEqual(m.docs.status(), { bytes: 4096, documents: 2, skipped: 1, lastPass: 123, running: false });
  await m.docs.pause();
  assert.equal(m.paused(), 1);
});

/** A worker pass that waits until the test lets it end. */
function held() {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  return { run: async () => { await gate; return RESULT; }, release };
}
const settled = async (p: Promise<unknown>) => { let done = false; void p.then(() => { done = true; }); for (let i = 0; i < 20; i++) await Promise.resolve(); return done; };
const reading = async (m: { tasks: unknown[] }, n: number) => {
  for (let i = 0; i < 1000 && m.tasks.length < n; i++) await new Promise((r) => setImmediate(r));
  assert.equal(m.tasks.length, n, 'the worker got the task');
};

test('a pass asked for while one runs gets one more after it, shared by every call meanwhile: it sees what changed', async () => {
  const first = held();
  const second = held();
  const m = make({ runs: [first.run, second.run] });
  const a = m.docs.pass();
  await reading(m, 1);
  // Asked for now, while the worker reads: only a pass that starts after this sees what changed.
  const b = m.docs.pass();
  const c = m.docs.pass();
  first.release();
  await a;
  assert.equal(await settled(b), false, 'not the pass that was already reading');
  await reading(m, 2);
  assert.equal(await settled(b), false, 'not before its own pass ends');
  second.release();
  await Promise.all([b, c]);
  assert.equal(m.tasks.length, 2, 'one pass more for both calls, never a queue');
  assert.equal(m.docs.status().running, false);
});

test('a pass asked for meanwhile ends without running once the module is off or Battuta stops', async () => {
  for (const end of ['off', 'stop'] as const) {
    let on = true;
    const first = held();
    const m = make({ runs: [first.run], on: () => on });
    const a = m.docs.pass();
    await reading(m, 1);
    const b = m.docs.pass();
    if (end === 'off') on = false;
    const stopped = end === 'stop' ? m.docs.stop() : Promise.resolve();
    first.release();
    await Promise.all([a, b, stopped]);
    assert.equal(m.tasks.length, 1, end);
  }
});
