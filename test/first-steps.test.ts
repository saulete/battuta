import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { firstStepsFor, type FirstStepsAdd, type FirstStepsAddSlice } from '../src/core/first-steps/index.ts';
import { makeT, type Lang } from '../src/shared/i18n/t.ts';
import type { ProfileId } from '../src/shared/modules.ts';
import { tempDir } from './helpers.ts';

/**
 * «Primeros pasos» through its door: the mark on disk, the tasks it leaves once in Mi Espacio, the
 * order the list reads them in, the modules that take a task away, the words of each profile and
 * language, and a stop in the middle.
 */

interface Made {
  id: string;
  text: string;
  brief: string;
  project: string;
  parentId: string | null;
  /** What Tareas lists by, newest first: a made-up order, one step per creation. */
  placedAt: number;
}

/** A stand-in for Tareas that records what would be left, and can fail from a call on, as a stop does. */
function recorder(o: { failFrom?: number } = {}) {
  const made: Made[] = [];
  let calls = 0;
  let failFrom = o.failFrom ?? Number.POSITIVE_INFINITY;
  const fail = () => {
    calls++;
    if (calls >= failFrom) throw new Error('the disk stopped');
  };
  const add: FirstStepsAdd = async (text, x) => {
    fail();
    const task = { id: x.id ?? `t${made.length + 1}`, text, brief: x.brief, project: x.project, parentId: null, placedAt: made.length };
    made.push(task);
    return { id: task.id };
  };
  const addSlice: FirstStepsAddSlice = async (parentId, text, x) => {
    fail();
    const task = { id: x.id ?? `t${made.length + 1}`, text, brief: x.brief, project: x.project, parentId, placedAt: made.length };
    made.push(task);
    return { slice: { id: task.id } };
  };
  return { port: { add, addSlice }, made, calls: () => calls, lift: () => { failFrom = Number.POSITIVE_INFINITY; } };
}

const ALL = ['mail', 'routines', 'recipes'];
const WANTED = [
  'Configura Battuta',
  'Tu asistente y sus modelos',
  'Conecta tu correo',
  'Que te avise cuando una sesión te necesita',
  'Crea tu primer proyecto',
  'Pide tu primera rutina',
  'Prueba una receta con algo tuyo',
];

function facade(o: {
  home: string;
  tasks: { add: FirstStepsAdd; addSlice: FirstStepsAddSlice } | null;
  on?: string[];
  ask?: boolean;
  start?: ProfileId;
  lang?: Lang;
}) {
  return firstStepsFor({
    home: o.home,
    add: o.tasks?.add ?? null,
    addSlice: o.tasks?.addSlice ?? null,
    modules: { on: (id) => (o.on ?? ALL).includes(id), view: () => ({ ask: o.ask ?? false, start: o.start ?? 'development' }) },
    t: () => makeT(o.lang ?? 'es'),
    log: () => {},
  });
}

/** What `/api/tasks` shows: the newest placedAt first. */
const displayed = (made: readonly Made[]) => [...made].sort((a, b) => b.placedAt - a.placedAt);
const titles = (made: readonly Made[]) => made.map((t) => t.text);

test('leaves the four first steps once, in the order the list shows them', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = recorder();
    const steps = facade({ home: dir, tasks: r.port });
    await steps.start(join(dir, 'Battuta', 'my-space'));
    // Created from the last to the first: Tareas lists the newest first and groups the subtasks.
    assert.deepEqual(titles(r.made), [...WANTED].reverse());
    const shown = displayed(r.made);
    assert.deepEqual(titles(shown), WANTED);
    assert.deepEqual(shown.map((t) => t.id), [
      'first-step-config', 'first-step-assistant', 'first-step-mail', 'first-step-notifications',
      'first-step-project', 'first-step-routine', 'first-step-recipe',
    ], 'each task keeps the catalog id, so the page finds it without its words');
    const parent = shown[0]!;
    assert.equal(parent.project, join(dir, 'Battuta', 'my-space'));
    assert.deepEqual(shown.slice(1, 4).map((t) => t.parentId), [parent.id, parent.id, parent.id], 'the configuration is one feature');
    assert.deepEqual(shown.slice(4).map((t) => t.project), Array(3).fill(parent.project), 'the other tasks are in Mi Espacio');
    // The steps and the exact screen, and what the person does with each one.
    const links: Record<string, string> = {
      'Tu asistente y sus modelos': '](#/settings/providers)',
      'Conecta tu correo': '](#/settings/mail)',
      'Que te avise cuando una sesión te necesita': '](#/settings/notifications)',
      'Crea tu primer proyecto': '](#/projects/add)',
    };
    for (const [title, link] of Object.entries(links)) assert.ok(shown.find((t) => t.text === title)!.brief.includes(link), title);
    const doIt = makeT('es')('tasks.firstSteps.doItYourself');
    for (const title of ['Tu asistente y sus modelos', 'Conecta tu correo', 'Que te avise cuando una sesión te necesita', 'Crea tu primer proyecto']) {
      assert.ok(shown.find((t) => t.text === title)!.brief.endsWith(doIt), `${title} says who does it`);
    }
    // The mail step says where the mail shows, as the screen is: Correo, not a portada that does not exist yet.
    const mail = shown.find((t) => t.text === 'Conecta tu correo')!.brief;
    assert.match(mail, /\*\*Correo\*\*/);
    assert.ok(!mail.includes('«Hoy»'));
    // The session asks with the ideas as examples and proposes; the person accepts.
    const routine = shown.find((t) => t.text === 'Pide tu primera rutina')!.brief;
    for (const idea of [
      'Créame un informe todos los viernes a las 13:00 con los hitos de la semana y las tareas importantes para la semana que viene.',
      'Todos los días a las 8 de la mañana, prepárame un boletín con las noticias más importantes del día.',
      'Revisa cada día a mis competidores y dime qué novedades tienen.',
    ]) assert.ok(routine.includes(idea), idea);
    assert.match(routine, /Con «Lanzar sesión», la sesión te pregunta qué quieres/);
    assert.match(routine, /la prueba una vez y te la propone/);
    assert.ok(!routine.includes('la persona'));
    const recipe = shown.find((t) => t.text === 'Prueba una receta con algo tuyo')!.brief;
    for (const idea of [
      'Resúmeme este documento: lo esencial, las cifras y las fechas.',
      'Revisa este texto antes de mandarlo: ortografía, claridad y tono.',
      'Traduce este contrato al inglés y entrégamelo en Word.',
    ]) assert.ok(recipe.includes(idea), idea);
    assert.match(recipe, /Con «Lanzar sesión», la sesión te pregunta qué necesitas/);
    assert.match(recipe, /Pide el fichero si hace falta/);
    assert.ok(!recipe.includes('la persona'));
    // Once: a second tab, a retry and a restart add nothing.
    await steps.start(join(dir, 'Battuta', 'my-space'));
    await steps.settle();
    const restarted = facade({ home: dir, tasks: r.port });
    await restarted.start(join(dir, 'Battuta', 'my-space'));
    await restarted.settle();
    assert.equal(r.made.length, 7);
  } finally { await cleanup(); }
});

test('two tabs or two processes at once leave one set, not two', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = recorder();
    const a = facade({ home: dir, tasks: r.port });
    const b = facade({ home: dir, tasks: r.port });
    await Promise.all([a.start(join(dir, 'space')), b.start(join(dir, 'space'))]);
    await Promise.all([a.settle(), b.settle()]);
    assert.equal(r.made.length, 7);
  } finally { await cleanup(); }
});

test('a module that is off takes its task with it', async () => {
  const cases: { on: string[]; expected: string[] }[] = [
    { on: ['routines', 'recipes'], expected: ['Configura Battuta', 'Tu asistente y sus modelos', 'Que te avise cuando una sesión te necesita', 'Crea tu primer proyecto', 'Pide tu primera rutina', 'Prueba una receta con algo tuyo'] },
    { on: ['mail', 'recipes'], expected: ['Configura Battuta', 'Tu asistente y sus modelos', 'Conecta tu correo', 'Que te avise cuando una sesión te necesita', 'Crea tu primer proyecto', 'Prueba una receta con algo tuyo'] },
    { on: ['mail', 'routines'], expected: ['Configura Battuta', 'Tu asistente y sus modelos', 'Conecta tu correo', 'Que te avise cuando una sesión te necesita', 'Crea tu primer proyecto', 'Pide tu primera rutina'] },
    { on: [], expected: ['Configura Battuta', 'Tu asistente y sus modelos', 'Que te avise cuando una sesión te necesita', 'Crea tu primer proyecto'] },
  ];
  for (const c of cases) {
    const { dir, cleanup } = await tempDir();
    try {
      const r = recorder();
      await facade({ home: dir, tasks: r.port, on: c.on }).start(join(dir, 'space'));
      assert.deepEqual(titles(displayed(r.made)), c.expected, `with ${c.on.join(', ') || 'no module'}`);
    } finally { await cleanup(); }
  }
});

test('the profile words: Oficina speaks of conversations and documents, Desarrollo of sessions and files', async () => {
  for (const [profile, yes, no] of [
    ['office', ['conversaciones', 'conversación', 'documentos', 'expediente'], ['ficheros', 'sesiones']],
    ['development', ['sesiones', 'sesión', 'ficheros'], ['conversaciones', 'conversación', 'expediente']],
  ] as const) {
    const { dir, cleanup } = await tempDir();
    try {
      const r = recorder();
      await facade({ home: dir, tasks: r.port, start: profile }).start(join(dir, 'space'));
      const shown = displayed(r.made);
      const text = shown.map((t) => `${t.text}\n${t.brief}`).join('\n');
      for (const word of yes) assert.ok(text.includes(word), `${profile}: ${word}`);
      for (const word of no) assert.ok(!text.includes(word), `${profile} does not say ${word}`);
      assert.ok(shown.some((t) => t.text === (profile === 'office' ? 'Que te avise cuando una conversación te necesita' : 'Que te avise cuando una sesión te necesita')), `${profile}: the notification title`);
    } finally { await cleanup(); }
  }
});

test('Spanish and English: the language of Battuta when the tasks are written', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const es = recorder();
    await facade({ home: join(dir, 'es'), tasks: es.port, lang: 'es' }).start(join(dir, 'space-es'));
    assert.equal(displayed(es.made)[0]!.text, 'Configura Battuta');
    assert.ok(displayed(es.made).find((t) => t.text === 'Conecta tu correo')!.brief.includes('Ajustes › Correo'));
    const en = recorder();
    await facade({ home: join(dir, 'en'), tasks: en.port, lang: 'en' }).start(join(dir, 'space-en'));
    assert.equal(displayed(en.made)[0]!.text, 'Set up Battuta');
    const mail = displayed(en.made).find((t) => t.text === 'Connect your email')!.brief;
    assert.ok(mail.includes('Settings › Mail'));
    assert.ok(mail.includes('You do this yourself') && mail.includes('“Mark done”'));
    const notifications = displayed(en.made).find((t) => t.text === 'Get notified when a session needs you')!.brief;
    assert.ok(notifications.includes('when it is your turn'));
    assert.ok(!notifications.includes('“Waiting for you”'));
  } finally { await cleanup(); }
});

test('a server waits for its profile: nothing is written before it, and then in its words', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = recorder();
    const waiting = facade({ home: dir, tasks: r.port, ask: true, start: 'development' });
    await waiting.start(join(dir, 'space'));
    await waiting.settle();
    assert.equal(r.made.length, 0, 'the profile is not answered yet');
    const answered = facade({ home: dir, tasks: r.port, ask: false, start: 'office' });
    await answered.settle();
    assert.equal(r.made.length, 7);
    assert.ok(displayed(r.made).find((t) => t.text === 'Crea tu primer proyecto')!.brief.includes('expediente'));
    assert.equal(displayed(r.made)[0]!.text, 'Configura Battuta');
  } finally { await cleanup(); }
});

test('a stop in the middle leaves what it left and never makes it again', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = recorder({ failFrom: 3 });
    await facade({ home: dir, tasks: r.port }).start(join(dir, 'space'));
    assert.equal(r.made.length, 2, 'the stop cut it after the first two, before the parent');
    r.lift();
    const restarted = facade({ home: dir, tasks: r.port });
    await restarted.settle();
    await restarted.start(join(dir, 'space'));
    assert.equal(r.made.length, 2, 'the mark was taken before the tasks: a restart adds nothing');
  } finally { await cleanup(); }
});

test('a pending mark left by a stop before the profile is answered finishes once on the next start', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = recorder();
    await facade({ home: dir, tasks: r.port, ask: true }).start(join(dir, 'space'));
    assert.equal(r.made.length, 0);
    const afterRestart = facade({ home: dir, tasks: r.port, ask: false, start: 'office' });
    await afterRestart.settle();
    await afterRestart.settle();
    assert.equal(r.made.length, 7);
  } finally { await cleanup(); }
});

test('an install with no mark gets nothing; a broken mark never makes the tasks twice', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = recorder();
    await facade({ home: dir, tasks: r.port }).settle();
    assert.equal(r.made.length, 0, 'an existing install has no mark');
    const broken = join(dir, 'first-steps');
    await mkdir(broken, { recursive: true });
    await writeFile(join(broken, 'pending.json'), 'not json\n');
    const after = facade({ home: dir, tasks: r.port });
    await after.settle();
    await after.start(join(dir, 'space'));
    await after.settle();
    assert.equal(r.made.length, 0, 'a doubtful mark creates nothing');
  } finally { await cleanup(); }
});
