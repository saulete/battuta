import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore, type DataStore, type StoreNewRecord, type StoreQuery } from '../src/core/data-store.ts';
import { TaskError, TaskService, TaskStore, TASKS_EVENTS_SPEC, TASKS_EVENTS_SPACE, TASKS_SPEC, TASKS_SPACE } from '../src/core/tasks/service.ts';
import { TASK_OLD_MATCHES_SHOWN, TASKS_DONE_SHOWN, type TaskView } from '../src/shared/tasks.ts';
import { FakeRunner } from './tasks-helpers.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const ANA = { id: 'ana', name: 'Ana' };
const LUIS = { id: 'luis', name: 'Luis' };
const actorOf = (person: { id: string; name: string }) => ({ person, actor: { kind: 'person' as const, id: person.id } });

interface Seed {
  id: string;
  text: string;
  done?: boolean;
  discarded?: boolean;
  doneAt?: number;
  placedAt?: number;
  group?: 'unsorted' | 'today' | 'next' | 'someday';
  project?: string;
  brief?: string;
  criteria?: string;
  delivery?: { summary: string; files?: { path: string; name?: string; caption?: string }[]; at?: number };
}

async function seed(store: DataStore, person: { id: string; name: string }, rows: readonly Seed[]): Promise<void> {
  await store.open(TASKS_SPEC);
  await store.open(TASKS_EVENTS_SPEC);
  const ctx = actorOf(person);
  for (let base = 0; base < rows.length; base += 500) {
    const records: StoreNewRecord[] = rows.slice(base, base + 500).map((r) => ({
      id: r.id,
      scope: { kind: 'all' },
      data: {
        text: r.text,
        group: r.group ?? 'unsorted',
        done: r.discarded ? false : r.done ?? true,
        stage: r.discarded ? 'discarded' : r.done === false ? 'backlog' : 'done',
        doneAt: r.doneAt ?? r.placedAt ?? 1,
        placedAt: r.placedAt ?? r.doneAt ?? 1,
        ...(r.project ? { project: r.project } : {}),
        ...(r.brief ? { brief: r.brief } : {}),
        ...(r.criteria ? { criteria: r.criteria } : {}),
        ...(r.delivery ? { delivery: JSON.stringify({ summary: r.delivery.summary, at: r.delivery.at ?? 1, files: r.delivery.files ?? [] }) } : {}),
      },
    }));
    await store.batch(ctx, [{ op: 'insert', space: TASKS_SPACE, records }]);
  }
}

const fillers = (prefix: string, count: number, base = 1_000): Seed[] =>
  Array.from({ length: count }, (_, i) => ({ id: `${prefix}-${String(i).padStart(4, '0')}`, text: `Relleno ${i}`, doneAt: base + i, placedAt: base + i }));

/** The last TASKS_DONE_SHOWN discarded rows are loaded in their fold, so old ones need newer filler. */
const discardedFillers = (count: number): Seed[] =>
  Array.from({ length: count }, (_, i) => ({ id: `descarte-relleno-${String(i).padStart(4, '0')}`, text: `Descarte de relleno ${i}`, discarded: true, doneAt: 20_000 + i, placedAt: 20_000 + i }));

async function openStore(file: string, person = ANA) {
  const raw = new SqliteDataStore({ file, idleMs: 0 });
  const store = guardDataStore(raw, person);
  const tasks = new TaskStore({ store, person });
  return { raw, store, tasks, close: () => raw.close() };
}

test('the old search finds done and discarded tasks the list did not load, in title, brief, criteria and delivery', async () => {
  const { dir, cleanup } = await tempDir();
  const { raw, store, tasks, close } = await openStore(join(dir, 'store.sqlite'));
  try {
    await seed(store, ANA, [
      ...fillers('reciente', TASKS_DONE_SHOWN),
      ...discardedFillers(TASKS_DONE_SHOWN),
      { id: 'cargada-brujula', text: 'Coincide cargada con brújula', doneAt: 2_000, placedAt: 2_000 },
      { id: 'vieja-titulo', text: 'Presupuesto ANUAL', doneAt: 500, placedAt: 500 },
      { id: 'vieja-brief', text: 'Otra cosa', brief: 'Revisar el año', doneAt: 501, placedAt: 501 },
      { id: 'vieja-criteria', text: 'Sin pistas', criteria: '- [ ] Presentar CIFRAS', doneAt: 502, placedAt: 502 },
      { id: 'vieja-delivery', text: 'Sin pistas dos', delivery: { summary: 'Entrega con INFORME final', files: [{ path: '/p/anexo.md', name: 'anexo.md', caption: 'El anexo firmado' }] }, doneAt: 503, placedAt: 503 },
      { id: 'vieja-descartada', text: 'Descartada con AGUJA', discarded: true, doneAt: 504, placedAt: 504 },
      { id: 'vieja-brujula', text: 'Otra con brújula', doneAt: 505, placedAt: 505 },
    ]);

    const byTitle = await tasks.searchOlder('presupuesto anual');
    assert.deepEqual(byTitle.items.map((t) => t.id), ['vieja-titulo'], 'title, without capitals');
    assert.equal(byTitle.total, 1);

    assert.deepEqual((await tasks.searchOlder('ano')).items.map((t) => t.id), ['vieja-brief'], 'the brief, without accents');
    assert.deepEqual((await tasks.searchOlder('cifras')).items.map((t) => t.id), ['vieja-criteria'], 'the criteria');
    assert.deepEqual((await tasks.searchOlder('informe')).items.map((t) => t.id), ['vieja-delivery'], 'the delivery summary');
    assert.deepEqual((await tasks.searchOlder('anexo firmado')).items.map((t) => t.id), ['vieja-delivery'], 'the delivered file caption');
    assert.deepEqual((await tasks.searchOlder('aguja')).items.map((t) => t.id), ['vieja-descartada'], 'old discarded tasks too');

    const brujula = await tasks.searchOlder('brujula');
    assert.deepEqual(brujula.items.map((t) => t.id), ['vieja-brujula'], 'the loaded match is not repeated in the old ones');
    assert.equal(brujula.total, 1);

    const none = await tasks.searchOlder('zzzz');
    assert.deepEqual(none, { items: [], total: 0 }, 'zero matches');
    assert.deepEqual(await tasks.searchOlder('   '), { items: [], total: 0 }, 'empty text searches nothing');
  } finally {
    await close();
    await cleanup();
  }
});

test('discarded rows with the same dates keep a stable newest-by-id order in the list and the old search', async () => {
  const { dir, cleanup } = await tempDir();
  const { raw, store, tasks, close } = await openStore(join(dir, 'store.sqlite'));
  try {
    const tied: Seed[] = [
      { id: 'descarte-a', text: 'Empate A', discarded: true, doneAt: 500, placedAt: 500 },
      { id: 'descarte-b', text: 'Empate B', discarded: true, doneAt: 500, placedAt: 500 },
      { id: 'descarte-c', text: 'Empate C', discarded: true, doneAt: 500, placedAt: 500 },
    ];
    await seed(store, ANA, tied);
    assert.deepEqual((await tasks.list()).discarded.map((t) => t.id), ['descarte-c', 'descarte-b', 'descarte-a'], 'the loaded fold ties by id descending');
    await seed(store, ANA, discardedFillers(TASKS_DONE_SHOWN + 5));
    const found = await tasks.searchOlder('empate');
    assert.deepEqual(found.items.map((t) => t.id), ['descarte-c', 'descarte-b', 'descarte-a'], 'the old scan ties by id descending too');
  } finally {
    await close();
    await cleanup();
  }
});

test('the old search answers with the newest 50 matches and says how many there are; filters and the owner apply', async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const anaStore = guardDataStore(raw, ANA);
  const luisStore = guardDataStore(raw, LUIS);
  const ana = new TaskStore({ store: anaStore, person: ANA });
  const luis = new TaskStore({ store: luisStore, person: LUIS });
  try {
    await seed(anaStore, ANA, [
      ...fillers('ana-reciente', TASKS_DONE_SHOWN, 10_000),
      ...discardedFillers(TASKS_DONE_SHOWN),
      ...Array.from({ length: 60 }, (_, i) => ({
        id: `ana-muchas-${String(i).padStart(3, '0')}`, text: `Muchas coincidencias ${i}`,
        project: i % 2 ? '/alfa' : '/beta', group: i % 3 ? 'today' as const : 'next' as const, doneAt: 100 + i, placedAt: 100 + i,
      })),
      { id: 'ana-descartada', text: 'Muchas descartada', discarded: true, project: '/alfa', group: 'today' as const, doneAt: 500, placedAt: 500 },
    ]);
    await seed(luisStore, LUIS, [
      ...fillers('luis-reciente', TASKS_DONE_SHOWN, 10_000),
      { id: 'luis-muchas', text: 'Muchas de Luis', doneAt: 1, placedAt: 1 },
    ]);

    const all = await ana.searchOlder('muchas');
    assert.equal(all.total, 61, '60 done and 1 discarded old match');
    assert.equal(all.items.length, TASK_OLD_MATCHES_SHOWN, 'at most 50 are shown');
    assert.equal(all.items[0]!.id, 'ana-descartada', 'the newest first');
    assert.equal(all.items.some((t) => t.id === 'luis-muchas'), false, 'another person\'s task is never seen');

    assert.equal((await luis.searchOlder('muchas')).items.map((t) => t.id).join(','), 'luis-muchas', 'each person sees only their own');
    const luisOwn = await luis.searchOlder('muchas');
    assert.equal(luisOwn.total, 1);

    assert.equal((await ana.searchOlder('muchas', { project: '/alfa' })).total, 31, 'the project filter');
    assert.equal((await ana.searchOlder('muchas', { when: 'next' })).total, 20, 'the Cuándo filter');
    assert.equal((await ana.searchOlder('muchas', { stage: 'done' })).total, 60, 'done only');
    assert.equal((await ana.searchOlder('muchas', { project: 'none' })).total, 0, 'no project matches none');
    assert.equal((await ana.searchOlder('muchas', { stage: 'backlog' })).total, 0, 'open stages have no old rows');
  } finally {
    await raw.close();
    await cleanup();
  }
});

test('the service searches through the same person\'s store and refuses another actor', async () => {
  const { dir, cleanup } = await tempDir();
  const { raw, store, tasks, close } = await openStore(join(dir, 'store.sqlite'));
  try {
    await seed(store, ANA, [...fillers('srv', TASKS_DONE_SHOWN, 5_000), { id: 'vieja-servicio', text: 'Aguja del servicio', doneAt: 1, placedAt: 1 }]);
    const svc = new TaskService({ store: tasks, runner: new FakeRunner(), person: ANA, projectAllowed: async (ref) => ref });
    const found = await svc.searchOlder('aguja');
    assert.equal(found.total, 1);
    assert.deepEqual(found.items.map((t) => t.text), ['Aguja del servicio']);
    await assert.rejects(svc.searchOlder('aguja', {}, { kind: 'person', id: 'otro' }), /forbidden/);
  } finally {
    await close();
    await cleanup();
  }
});

test('5,000 done tasks with full texts and discarded rows: the old search reads fixed pages and nothing per row', async (t) => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  try {
    const base = guardDataStore(raw, ANA);
    const brief = 'Contexto del encargo con detalle suficiente para una tarea real '.repeat(45).slice(0, 3 * 1024);
    const criteria = 'Criterio de aceptación comprobable y concreto '.repeat(24).slice(0, 1 * 1024);
    const summary = 'Resumen de entrega con lo hecho y lo pendiente '.repeat(40).slice(0, 2 * 1024);
    const rows: Seed[] = Array.from({ length: 5_000 }, (_, i) => ({
      id: `muchas-${String(i).padStart(5, '0')}`,
      text: i === 3 ? 'Aguja perdida entre muchas tareas' : `Tarea de archivo ${i}`,
      brief: `${brief} ${i}`,
      criteria: `${criteria} ${i}`,
      delivery: { summary: `${summary} ${i}` },
      doneAt: i + 1,
      placedAt: i + 1,
    }));
    rows.push(...Array.from({ length: 300 }, (_, i): Seed => ({
      id: `descarte-${String(i).padStart(4, '0')}`,
      text: `Descarte de archivo ${i}`,
      discarded: true,
      brief: `${brief} descarte ${i}`,
      criteria: `${criteria} descarte ${i}`,
      delivery: { summary: `${summary} descarte ${i}` },
      doneAt: 10_000 + i,
      placedAt: 10_000 + i,
    })));
    await seed(base, ANA, rows);
    const calls: StoreQuery[] = [];
    const counting: DataStore = {
      kind: base.kind,
      backups: base.backups,
      open: (spec) => base.open(spec),
      insert: (ctx, space, records, opts) => base.insert(ctx, space, records, opts),
      find: (ctx, space, query) => {
        calls.push(query ?? {});
        return base.find(ctx, space, query);
      },
      count: (ctx, space, count) => base.count(ctx, space, count),
      update: (ctx, space, id, data) => base.update(ctx, space, id, data),
      delete: (ctx, space, ids) => base.delete(ctx, space, ids),
      trim: (ctx, space, trim) => base.trim(ctx, space, trim),
      batch: (ctx, ops) => base.batch(ctx, ops),
      close: () => base.close(),
      ...(base.snapshot ? { snapshot: (to: string) => base.snapshot!(to) } : {}),
      ...(base.checkpoint ? { checkpoint: () => base.checkpoint!() } : {}),
    };
    const tasks = new TaskStore({ store: counting, person: ANA });
    // Hot: the store workers and page caches already read the rows once.
    await tasks.searchOlder('calentamiento');
    const scanKind = (q: StoreQuery): 'done' | 'discarded' | null => {
      if (q.where?.length !== 1) return null;
      const f = q.where[0]!;
      if (f.field === 'done' && f.op === 'eq' && f.value === true) return 'done';
      if (f.field === 'stage' && f.op === 'eq' && f.value === 'discarded') return 'discarded';
      return null;
    };
    const checkWork = (label: string, qs: StoreQuery[]): void => {
      const donePages = qs.filter((q) => scanKind(q) === 'done');
      const discardedPages = qs.filter((q) => scanKind(q) === 'discarded');
      assert.deepEqual(donePages.map((q) => [q.offset, q.limit]), [[200, 1_000], [1_200, 1_000], [2_200, 1_000], [3_200, 1_000], [4_200, 1_000]], `${label}: five 1,000-row pages past the 200 loaded done rows`);
      assert.deepEqual(discardedPages.map((q) => [q.offset, q.limit]), [[200, 1_000]], `${label}: one 1,000-row page past the 200 loaded discarded rows`);
      assert.equal(qs.filter((q) => q.where?.some((f) => f.field === 'id')).length, 0, `${label}: no query per row`);
      assert.ok(qs.length <= 8, `${label}: ${qs.length} queries for 5,300 rows, not one per row`);
    };
    calls.length = 0;
    const t0 = performance.now();
    const narrow = await tasks.searchOlder('aguja');
    const narrowMs = performance.now() - t0;
    const narrowCalls = calls.splice(0);
    const t1 = performance.now();
    const broad = await tasks.searchOlder('archivo');
    const broadMs = performance.now() - t1;
    const broadCalls = calls.splice(0);
    t.diagnostic(`old search with 5000 done + 300 discarded full-size tasks: narrow ${narrowMs.toFixed(1)} ms, broad ${broadMs.toFixed(1)} ms`);
    assert.deepEqual(narrow.items.map((i) => i.id), ['muchas-00003'], 'done and delivered old task found');
    assert.equal(narrow.total, 1);
    assert.equal(broad.total, 4_899, '4,799 old done plus 100 old discarded with «archivo»');
    assert.equal(broad.items.length, TASK_OLD_MATCHES_SHOWN);
    checkWork('narrow', narrowCalls);
    checkWork('broad', broadCalls);
  } finally {
    await raw.close();
    await cleanup();
  }
});

test('a search stops its scan when its signal aborts, and a new search aborts the previous one for the person', async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  try {
    const base = guardDataStore(raw, ANA);
    await seed(base, ANA, [
      ...Array.from({ length: 1_300 }, (_, i): Seed => ({
        id: `cancela-${String(i).padStart(4, '0')}`,
        text: i === 1 ? 'Aguja de la segunda búsqueda' : `Relleno ${i}`,
        doneAt: i + 1,
        placedAt: i + 1,
      })),
    ]);
    const counts = { finds: 0 };
    const slow: DataStore = {
      kind: base.kind,
      backups: base.backups,
      open: (spec) => base.open(spec),
      insert: (ctx, space, records, opts) => base.insert(ctx, space, records, opts),
      find: async (...args) => {
        counts.finds++;
        await new Promise((r) => setTimeout(r, 40));
        return base.find(...args);
      },
      count: (ctx, space, count) => base.count(ctx, space, count),
      update: (ctx, space, id, data) => base.update(ctx, space, id, data),
      delete: (ctx, space, ids) => base.delete(ctx, space, ids),
      trim: (ctx, space, trim) => base.trim(ctx, space, trim),
      batch: (ctx, ops) => base.batch(ctx, ops),
      close: () => base.close(),
      ...(base.snapshot ? { snapshot: (to: string) => base.snapshot!(to) } : {}),
      ...(base.checkpoint ? { checkpoint: () => base.checkpoint!() } : {}),
    };
    const store = new TaskStore({ store: slow, person: ANA });
    const ac = new AbortController();
    const direct = store.searchOlder('relleno', {}, undefined, ac.signal);
    await until(() => counts.finds === 1, 'the first find page');
    ac.abort();
    await assert.rejects(direct, (e: unknown) => e instanceof TaskError && e.code === 'cancelled');
    assert.equal(counts.finds, 1, 'the aborted scan never asks for its next page');

    const svc = new TaskService({ store, runner: new FakeRunner(), person: ANA, projectAllowed: async (ref) => ref });
    counts.finds = 0;
    const first = svc.searchOlder('primero');
    await until(() => counts.finds === 1, 'the first search starts');
    const second = svc.searchOlder('segunda');
    await assert.rejects(first, (e: unknown) => e instanceof TaskError && e.code === 'cancelled');
    const found = await second;
    assert.deepEqual(found.items.map((t) => t.text), ['Aguja de la segunda búsqueda'], 'the latest search answers');
    assert.equal(found.total, 1);
  } finally {
    await raw.close();
    await cleanup();
  }
});
