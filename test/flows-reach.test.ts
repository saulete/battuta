import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  FlowCards, FlowRecords, FlowRunner, MemoryFlowState, acceptanceHere, loadFlow, readCase, runFlow, parseDefinition, proposalCard, reachAdded, readDraft, runsHere, stepReach, storedFlow,
  type ConnectorRequest, type ConnectorRunner, type FlowDefinition, type PublishDeps,
} from '../src/core/flows/index.ts';
import { fakeAi, fakePython, tempProject, writeFiles, writeFlow, type FakeScript } from './support/flows.ts';
import { ANA, ROUTINE, STORES, freshAddress, openStore, routineAt, versionOf, writeStateFlow } from './support/flows-state.ts';

/**
 * Flows that go out (spec 6, «Pasos que salen a internet»): the format of the three new forms (a
 * `conector` step, an AI step with `herramientas`, a code step with `red`), the `conector` step in a
 * run, where a tool the person asks about runs only after the case's click, and what the card says
 * of each step before «Crear», with what a change adds said as new.
 */

/** «Captar una gestoría y darla de alta en Odoo»: the shape the guide gives. */
const gestorias = {
  version: 1,
  entradas: [{ id: 'lista', tipo: 'fichero', explica: 'La lista de gestorías.', acepta: ['.csv'] }],
  salida: { explica: 'El registro de altas.' },
  casos: { nombre: { uno: 'gestoría', varios: 'gestorías' } },
  pasos: [
    { id: 'repartir', tipo: 'python', ambito: 'reparto', script: 'repartir.py', explica: 'Una gestoría por fila.' },
    { id: 'buscar', tipo: 'ia', instrucciones: 'buscar.md', esquema: 'buscar.schema.json', datos: ['caso'], herramientas: ['brave-search__brave_web_search', 'leer_web'], explica: 'Busca su web y su correo.' },
    { id: 'preparar', tipo: 'python', script: 'preparar.py', explica: 'Prepara el contacto y mira si ya está.' },
    { id: 'existe', tipo: 'conector', herramienta: 'odoo__search_read', entrada: 'preparar.busqueda', explica: 'Mira si ya está en Odoo.' },
    {
      id: 'revisar', tipo: 'visto_bueno', si: 'preparar.completa == true', explica: 'Te enseña el contacto.',
      campos: [{ nombre: 'Nombre', campo: 'preparar.nombre' }], salidas: [{ id: 'alta', texto: 'Darla de alta' }, { id: 'no', texto: 'No' }],
    },
    { id: 'alta', tipo: 'conector', herramienta: 'odoo__create', entrada: 'preparar.contacto', si: 'revisar.salida == alta', explica: 'La da de alta en Odoo.' },
    { id: 'registro', tipo: 'python', ambito: 'vuelta', script: 'registro.py', red: ['api.ejemplo.es'], explica: 'Apunta las altas.' },
  ],
  resultado: { nombre: 'preparar.nombre', alta: 'alta.datos' },
};
const files = {
  'repartir.py': '#', 'preparar.py': '#', 'registro.py': '#', 'buscar.md': 'Busca.',
  'buscar.schema.json': JSON.stringify({ type: 'object', properties: { web: { type: ['string', 'null'] } }, required: ['web'] }),
};
const fileMap = new Map(Object.entries(files));
const parse = (def: unknown) => parseDefinition(JSON.stringify(def), fileMap);
const rules = (def: unknown) => { const r = parse(def); assert.equal(r.ok, false); return r.ok ? [] : r.errors.map((e) => `${e.rule} ${e.at}`); };
const clone = (): any => structuredClone(gestorias);

test('the format: a conector step, an AI step with tools and a code step with red', () => {
  const ok = parse(gestorias);
  assert.ok(ok.ok, ok.ok ? '' : JSON.stringify(ok.errors));
  const anywhere = clone(); anywhere.pasos[2].red = 'cualquiera';
  assert.ok(parse(anywhere).ok);

  const badTool = clone(); badTool.pasos[3].herramienta = 'odoo.search';
  assert.deepEqual(rules(badTool), ['schema pasos.3.herramienta']);
  const later = clone(); later.pasos[3].entrada = 'alta.datos';
  assert.ok(rules(later).includes('reference pasos.3.entrada'), 'what it is given comes from an earlier step');
  const site = clone(); site.pasos[6].red = ['https://api.ejemplo.es/v1'];
  assert.deepEqual(rules(site), ['schema pasos.6.red.0']);
  const twice = clone(); twice.pasos[1].herramientas = ['leer_web', 'leer_web'];
  assert.deepEqual(rules(twice), ['ai-tools pasos.1.herramientas']);
  const capped = clone(); capped.pasos[1].usos = 8;
  const withUses = parse(capped);
  assert.ok(withUses.ok);
  assert.equal(stepReach((withUses as { definition: FlowDefinition }).definition.pasos[1]!)?.uses, 8, 'the card says the cap the flow declares');
  const usesAlone = clone(); delete usesAlone.pasos[1].herramientas; usesAlone.pasos[1].usos = 2;
  assert.deepEqual(rules(usesAlone), ['ai-tools pasos.1.usos']);
  const unknown = clone(); unknown.pasos[1].herramientas = ['buscar_en_google'];
  assert.deepEqual(rules(unknown), ['schema pasos.1.herramientas.0']);
  const onRead = clone(); onRead.pasos[1] = { id: 'buscar', tipo: 'ia', modo: 'leer', instrucciones: 'buscar.md', esquema: 'buscar.schema.json', herramientas: ['leer_web'], explica: 'x' };
  const said = parse(onRead);
  assert.ok(!said.ok && said.errors.some((e) => /unknown field «herramientas»/.test(e.message)), 'only the general AI step takes tools');
  const field = clone(); field.pasos[3].modo = 'x';
  assert.ok(!parse(field).ok && (parse(field) as { errors: { message: string }[] }).errors.some((e) => /this object takes only: id, explica, tipo, herramienta, entrada, si/.test(e.message)));
});

test('what each step reaches, and what a change adds said as new', () => {
  const def = (parse(gestorias) as { definition: FlowDefinition }).definition;
  assert.deepEqual(def.pasos.map((s) => stepReach(s)), [
    null,
    { readsWeb: true, tools: [{ connector: 'brave-search', tool: 'brave_web_search', search: true }] },
    null,
    { call: true, tools: [{ connector: 'odoo', tool: 'search_read' }] },
    null,
    { call: true, tools: [{ connector: 'odoo', tool: 'create' }] },
    { internet: ['api.ejemplo.es'] },
  ]);
  const before = clone(); before.pasos = before.pasos.filter((s: { id: string }) => !['alta', 'registro'].includes(s.id)); delete before.resultado.alta;
  const old = (parse(before) as { definition: FlowDefinition }).definition;
  assert.deepEqual(reachAdded(old, def), [{ step: 'alta', reach: { call: true, tools: [{ connector: 'odoo', tool: 'create' }] } }, { step: 'registro', reach: { internet: ['api.ejemplo.es'] } }]);
  assert.deepEqual(reachAdded(def, def), [], 'the same version adds nothing');
  const wide = clone(); wide.pasos[6].red = 'cualquiera';
  const anywhere = (parse(wide) as { definition: FlowDefinition }).definition;
  assert.deepEqual(reachAdded(def, anywhere), [{ step: 'registro', reach: { internet: 'any' } }], 'from a list to any site is new');
  assert.deepEqual(reachAdded(anywhere, def), [], 'from any site to a list is not');
});

test('several people share this Battuta: a flow whose code goes out reaches only the internet; where flows may reach the private network, the card warns and «Crear» asks for the box', async (t) => {
  // `sharedOnline`: several people, a code step that goes out, and the private network allowed.
  assert.equal(acceptanceHere({ coverage: 'full', hasCode: true, confirmed: false, sharedOnline: true }), 'needs-confirmation');
  assert.equal(acceptanceHere({ coverage: 'full', hasCode: true, confirmed: true, sharedOnline: true }), 'enclosed');
  assert.equal(acceptanceHere({ coverage: 'full', hasCode: true, confirmed: false }), 'enclosed', 'without it: no box, as before');
  assert.equal(acceptanceHere({ coverage: 'none', hasCode: true, confirmed: true, sharedOnline: true }), 'confirmed', 'not enclosed: the one box of running loose, no wall');
  assert.equal(acceptanceHere({ coverage: 'partial', hasCode: true, confirmed: true }), 'partial', 'on a Mac, with the box: the card warns, nothing more');
  assert.equal(runsHere({ enclosed: true, acceptance: 'enclosed' }, true, { coverage: 'full' }), 'ok');

  const root = await tempProject(t);
  await writeFlow(root, 'gestorias', gestorias, files);
  const read = await readDraft(root, 'gestorias', 'fake/flash', []);
  assert.ok(read.ok, JSON.stringify(!read.ok && read.errors));
  const deps = { records: null, trials: null, forbidden: [] };
  const only = await proposalCard(deps, { draft: read.draft, projectId: 'p', place: { coverage: 'full', shared: true } });
  assert.deepEqual(
    { needs: only.enclosure.needsConfirmation, warned: only.enclosure.sharedOnline ?? false },
    { needs: false, warned: false },
    'without the setting it reaches only the internet: nothing to warn about',
  );
  const card = await proposalCard(deps, { draft: read.draft, projectId: 'p', place: { coverage: 'full', shared: true, privateNetwork: true } });
  assert.deepEqual(
    { needs: card.enclosure.needsConfirmation, warned: card.enclosure.sharedOnline },
    { needs: true, warned: true },
  );
  assert.deepEqual(card.steps.find((s) => s.id === 'registro')!.reach, { internet: ['api.ejemplo.es'], privateNetwork: true }, 'its line says the private network');
});

test('the card says, step by step, what goes out; for a change, what is new; on a Mac, the box warns', async (t) => {
  const root = await tempProject(t);
  await writeFlow(root, 'gestorias', gestorias, files);
  const read = await readDraft(root, 'gestorias', 'fake/flash', []);
  assert.ok(read.ok, JSON.stringify(!read.ok && read.errors));
  const deps: PublishDeps = { records: null, trials: null, forbidden: [] };
  // The connector marks search_read as only looking up; create has no mark, so it may change things.
  const describe = async (_c: string, tool: string) => (tool === 'search_read' ? { readOnly: true, decision: 'yes' as const, description: '', schema: '' } : null);
  const card = await proposalCard(deps, { draft: read.draft, projectId: 'p', place: { coverage: 'partial', shared: false }, describe });
  assert.deepEqual(card.steps.map((s) => [s.id, s.kind, s.reach ?? null]), [
    ['repartir', 'code', null],
    ['buscar', 'ai', { readsWeb: true, tools: [{ connector: 'brave-search', tool: 'brave_web_search', search: true }] }],
    ['preparar', 'code', null],
    ['existe', 'code', { call: true, tools: [{ connector: 'odoo', tool: 'search_read', reads: true }] }],
    ['revisar', 'approval', null],
    ['alta', 'code', { call: true, tools: [{ connector: 'odoo', tool: 'create' }] }],
    ['registro', 'code', { internet: ['api.ejemplo.es'] }],
  ]);
  assert.equal(card.enclosure.online, true);
  assert.equal(card.enclosure.needsConfirmation, true);
  assert.equal(card.reachAdded, undefined, 'a new routine has nothing «new»');

  const old = clone(); old.pasos = old.pasos.filter((s: { id: string }) => s.id !== 'alta'); delete old.resultado.alta;
  await writeFlow(root, 'antes', old, files);
  const was = await readDraft(root, 'antes', 'fake/flash', []);
  assert.ok(was.ok);
  const replaced = { routine: 'r', fingerprint: was.draft.print, name: 'gestorias', files: Object.fromEntries(was.draft.flow.files), models: was.draft.models, enclosed: true, acceptance: 'enclosed' as const, acceptedBy: 'ana', acceptedAt: 1, examples: null };
  const change = await proposalCard(deps, { draft: read.draft, projectId: 'p', place: { coverage: 'full', shared: false }, replaced });
  assert.deepEqual(change.reachAdded, [{ step: 'alta', reach: { call: true, tools: [{ connector: 'odoo', tool: 'create' }] } }]);
  assert.deepEqual(change.steps.find((s) => s.id === 'registro')!.reach, { internet: ['api.ejemplo.es'] }, 'enclosed: only through the proxy, to its sites');
  const loose = await proposalCard(deps, { draft: read.draft, projectId: 'p', place: { coverage: 'none', shared: false } });
  assert.deepEqual(loose.steps.find((s) => s.id === 'registro')!.reach, { internet: ['api.ejemplo.es'], local: true }, 'without an enclosure it runs loose, and the card says so');
});

/** Contacts to register: a script prepares each, Odoo is searched, the person approves, and Odoo gets the contact. */
const altas = {
  version: 1,
  casos: { carpeta: 'altas', patron: '*.txt', nombre: { uno: 'alta', varios: 'altas' } },
  pasos: [
    { id: 'preparar', tipo: 'python', script: 'preparar.py', explica: 'Prepara el contacto.' },
    { id: 'existe', tipo: 'conector', herramienta: 'odoo__search_read', entrada: 'preparar.busqueda', explica: 'Mira si ya está.' },
    { id: 'revisar', tipo: 'visto_bueno', explica: 'Te lo enseña.', campos: [{ nombre: 'Nombre', campo: 'preparar.nombre' }], salidas: [{ id: 'alta', texto: 'Darla de alta' }, { id: 'no', texto: 'No' }] },
    { id: 'alta', tipo: 'conector', herramienta: 'odoo__create', entrada: 'preparar.contacto', si: 'revisar.salida == alta', explica: 'La da de alta.' },
  ],
  resultado: { nombre: 'preparar.nombre', id: 'alta.datos' },
};
const altasScripts: Record<string, FakeScript> = {
  preparar: async ({ caseText }) => { const nombre = (await caseText()).trim(); return { nombre, busqueda: { domain: [['name', '=', nombre]] }, contacto: { name: nombre, is_company: true } }; },
};

/** A connector played as the person's permissions would run it: create asks, search_read does not. */
function odoo(calls: ConnectorRequest[]): ConnectorRunner {
  return async (req) => {
    calls.push(req);
    if (req.step.herramienta === 'odoo__create' && !req.confirmed) return { ok: false, error: 'needs-confirmation: odoo__create asks the person before it runs' };
    return { ok: true, output: req.step.herramienta === 'odoo__create' ? { texto: '42', datos: 42 } : { texto: '[]', datos: [] } };
  };
}

async function world(t: TestContext, kind: 'sqlite' | 'postgres', def: object = altas) {
  const root = await tempProject(t);
  await writeStateFlow(root, def, { 'preparar.py': '#' });
  await writeFiles(root, { 'altas/a.txt': 'Gestoría Pérez', 'altas/b.txt': 'Asesoría Sol' });
  const { store, close } = openStore(await freshAddress(kind, t));
  t.after(close);
  return { root, store, version: await versionOf(root) };
}

for (const s of STORES) {
  test(`a conector step: what it reads runs at once; one the person asks about runs only after the case's click, and «No» skips it (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(t, s.kind);
    const calls: ConnectorRequest[] = [];
    const records = new FlowRecords(w.store, ANA);
    const python = fakePython(altasScripts);
    const ai = fakeAi(() => ({}));
    const runner = new FlowRunner({
      records, python, ai, ports: () => ({ python, ai, connector: odoo(calls) }),
      flowOf: async (v, r) => storedFlow(v, r.projectRoot, join(r.projectRoot, '.battuta-project', 'flujos', v.name)), forbidden: [], recentMs: 0,
    });
    await records.saveVersion(w.version, { kind: 'project', id: 'p-oficina' });
    const cards = new FlowCards({ records });
    const first = await runner.start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test', id: 'run-odoo-1' });
    assert.deepEqual([first.counts.waiting, first.counts.failed], [2, 0]);
    assert.deepEqual(calls.map((c) => [c.step.id, c.confirmed, c.input]), [
      ['existe', false, { domain: [['name', '=', 'Gestoría Pérez']] }], ['existe', false, { domain: [['name', '=', 'Asesoría Sol']] }],
    ], 'the search ran with the arguments the script left; nothing was created before the click');
    const waiting = (await cards.waiting({ routine: ROUTINE })).cards;
    assert.deepEqual(waiting[0]!.salidas.map((x) => [x.id, x.tools ?? null]), [['alta', ['odoo: create']], ['no', null]], 'the card says what each choice lets run');
    await cards.answer(waiting.find((c) => c.name === 'a.txt')!.id, { salida: 'alta' });
    await cards.answer(waiting.find((c) => c.name === 'b.txt')!.id, { salida: 'no' });
    const after = await runner.continueDecided(routineAt(w.root), w.version.fingerprint);
    assert.deepEqual([after!.counts.done, after!.counts.failed], [2, 0]);
    assert.deepEqual(calls.slice(2).map((c) => [c.step.id, c.confirmed, c.input]), [['alta', true, { name: 'Gestoría Pérez', is_company: true }]], 'created once, for the case the person said yes to');
    const rows = await records.all(records.ctx({ kind: 'person', id: 'ana' }), 'flow.cases', { where: [{ field: 'routine', op: 'eq', value: ROUTINE }], order: [{ field: 'name' }] });
    assert.deepEqual(rows.map((r) => JSON.parse(String(r.data.result))), [{ nombre: 'Gestoría Pérez', id: 42 }, { nombre: 'Asesoría Sol', id: null }]);
  });
}

test('«No» is never a yes: a step that runs whatever the person chose does not get their click as one', async (t) => {
  const anyChoice = { ...structuredClone(altas), pasos: altas.pasos.map((s) => (s.id === 'alta' ? { ...s, si: undefined } : s)) };
  delete (anyChoice.pasos[3] as { si?: string }).si;
  const w = await world(t, 'sqlite', anyChoice);
  const calls: ConnectorRequest[] = [];
  const records = new FlowRecords(w.store, ANA);
  const python = fakePython(altasScripts);
  const ai = fakeAi(() => ({}));
  const runner = new FlowRunner({
    records, python, ai, ports: () => ({ python, ai, connector: odoo(calls) }),
    flowOf: async (v, r) => storedFlow(v, r.projectRoot, join(r.projectRoot, '.battuta-project', 'flujos', v.name)), forbidden: [], recentMs: 0,
  });
  await records.saveVersion(w.version, { kind: 'project', id: 'p-oficina' });
  const cards = new FlowCards({ records });
  await runner.start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test', id: 'run-odoo-no' });
  const waiting = (await cards.waiting({ routine: ROUTINE })).cards;
  assert.ok(waiting.every((c) => c.salidas.every((x) => !x.tools)), 'no choice lets it run, so none says so');
  for (const c of waiting) await cards.answer(c.id, { salida: c.name === 'a.txt' ? 'alta' : 'no' });
  const after = await runner.continueDecided(routineAt(w.root), w.version.fingerprint);
  assert.equal(after!.counts.failed, 2);
  assert.deepEqual(calls.slice(2).map((c) => [c.step.id, c.confirmed]), [['alta', false], ['alta', false]], 'neither click counted as the yes');
});

test('a conector step without a click before it fails needs-confirmation for a tool the person asks about; with arguments that are not an object, connector-input', async (t) => {
  const root = await tempProject(t);
  const def = { ...structuredClone(altas), pasos: [altas.pasos[0], { ...altas.pasos[3], si: undefined }] };
  delete (def.pasos[1] as { si?: string }).si;
  await writeFlow(root, 'altas', def, { 'preparar.py': '#' });
  await writeFiles(root, { 'altas/a.txt': 'Gestoría Pérez' });
  const loaded = await loadFlow(root, 'altas', { forbidden: [] });
  assert.ok(loaded.ok, loaded.ok ? '' : JSON.stringify(loaded.errors));
  const cases = [await readCase(join(root, 'altas', 'a.txt'))];
  const run = (scripts: Record<string, FakeScript>, connector?: ConnectorRunner) => runFlow({
    flow: loaded.flow, cases, run: { id: 'r', date: '2026-12-11' }, state: new MemoryFlowState(), python: fakePython(scripts), ai: fakeAi(() => ({})),
    model: () => null, readSource: (p) => join(root, p), ...(connector ? { connector } : {}),
  });
  const asked = await run(altasScripts, odoo([]));
  assert.match(asked.cases[0]!.failure!.error, /^needs-confirmation/);
  const notObject = await run({ preparar: () => ({ nombre: 'x', contacto: 'texto' }) }, odoo([]));
  assert.match(notObject.cases[0]!.failure!.error, /^connector-input: preparar\.contacto is not an object/);
  const none = await run(altasScripts);
  assert.match(none.cases[0]!.failure!.error, /^no-connectors/);
});
