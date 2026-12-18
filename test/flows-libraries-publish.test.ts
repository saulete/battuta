import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FlowPublishError, FlowRecords, examplesSummary, parseDefinition, proposalCard, publishFlow, readDraft, routineCard, type FlowLibraries, type Library, type PlaceNow, type PublishDeps } from '../src/core/flows/index.ts';
import { flowDir, invoiceExamples, invoiceFiles, invoiceFlow, tempProject, writeFiles, writeFlow } from './support/flows.ts';
import { ANA, SCOPE, freshAddress, openStore } from './support/flows-state.ts';

/**
 * The libraries a flow declares, in its format, its card and «Crear» (plan of Flujos, second part,
 * A2): the card says what it installs, «Crear» installs them in the version's own space before it
 * keeps the version (a failure keeps nothing), and the version keeps that space and the sha256 of its
 * list for each run to check.
 */

const MODEL = 'fake/flash';
const FULL: PlaceNow = { coverage: 'full', shared: false };
const DOCX: Library[] = [
  { nombre: 'python-docx', version: '1.1.2', wheels: { todas: 'a'.repeat(64) } },
  { nombre: 'lxml', version: '5.3.0', wheels: { 'darwin-arm64': 'b'.repeat(64), 'linux-x64': 'c'.repeat(64) } },
];

function fakeLibraries(o: { fail?: string; tree?: () => string } = {}): FlowLibraries & { spaces: string[] } {
  const spaces: string[] = [];
  return {
    platform: 'linux-x64', spaces,
    install: async (_libs, space) => { if (o.fail) throw new Error(o.fail); spaces.push(space); return { space, tree: o.tree?.() ?? 'e'.repeat(64) }; },
    site: async () => '/site',
  };
}

async function setup(t: Parameters<typeof tempProject>[0], libraries: FlowLibraries | null) {
  const root = await tempProject(t);
  await writeFlow(root, 'facturas', { ...invoiceFlow, librerias: DOCX }, invoiceFiles);
  await writeFiles(join(flowDir(root, 'facturas'), 'ejemplos'), invoiceExamples);
  const { store, close } = openStore(await freshAddress('sqlite', t));
  t.after(close);
  const records = new FlowRecords(store, ANA);
  const deps: PublishDeps = { records, trials: null, forbidden: [], libraries };
  const read = await readDraft(root, 'facturas', MODEL, []);
  assert.ok(read.ok, JSON.stringify(!read.ok && read.errors));
  const publish = () => publishFlow(deps, {
    cwd: root, name: 'facturas', routineModel: MODEL, expectedPrint: read.draft.print, expectedExamples: examplesSummary(read.draft.examples!).print,
    routine: 'r1', scope: SCOPE, place: FULL, confirmed: false, by: ANA.id,
  });
  return { root, records, deps, draft: read.draft, publish };
}

test('the format: an exact version, a wheel for «todas» alone or for systems Battuta knows, and no library twice', () => {
  const files = new Map(Object.entries(invoiceFiles).map(([k, v]) => [k, String(v)] as [string, string]));
  const check = (librerias: unknown) => {
    const def = { ...invoiceFlow, librerias };
    const r = parseDefinition(JSON.stringify(def), new Map([...files, ['flujo.json', JSON.stringify(def)]]));
    return r.ok ? null : r.errors.map((e) => `${e.at}: ${e.message}`).join('; ');
  };
  assert.equal(check(DOCX), null);
  assert.match(check([{ nombre: 'lxml', version: '>=5', wheels: { todas: 'a'.repeat(64) } }])!, /exact version/);
  assert.match(check([{ nombre: 'lxml', version: '5.3.0', wheels: { todas: 'a'.repeat(64), 'linux-x64': 'b'.repeat(64) } }])!, /todas/);
  assert.match(check([{ nombre: 'lxml', version: '5.3.0', wheels: { 'linux-ppc64le': 'b'.repeat(64) } }])!, /declared for/);
  assert.match(check([{ nombre: 'lxml', version: '5.3.0', wheels: { todas: 'A'.repeat(64) } }])!, /sha256/);
  assert.match(check([{ nombre: 'lxml', version: '5.3.0', wheels: {} }])!, /at least one wheel/);
  assert.match(check([DOCX[1], { ...DOCX[1], nombre: 'LXML' }])!, /declared twice/);
});

test('the card and «Qué hace» say what it installs; «Crear» installs it in the version\'s own space and the version keeps it', async (t) => {
  const libs = fakeLibraries();
  const s = await setup(t, libs);
  const card = await proposalCard(s.deps, { draft: s.draft, projectId: 'p1', place: FULL });
  assert.deepEqual(card.libraries, [{ name: 'python-docx', version: '1.1.2' }, { name: 'lxml', version: '5.3.0' }]);
  const v = await s.publish();
  assert.deepEqual(libs.spaces, [`v-${s.draft.print}`], 'the version\'s own space, by its fingerprint');
  assert.deepEqual(v.libraries, { space: `v-${s.draft.print}`, tree: 'e'.repeat(64) });
  const kept = await s.records.version('r1', s.draft.print);
  assert.deepEqual(kept?.libraries, v.libraries, 'kept in the store with the version');
  const what = await routineCard(s.deps, { version: kept!, projectId: 'p1', place: FULL, draft: s.draft });
  assert.deepEqual(what?.libraries, card.libraries);
});

test('«Crear» with libraries that cannot be installed keeps nothing and says why', async (t) => {
  for (const [libraries, why] of [
    [fakeLibraries({ fail: 'undeclared: «python-docx» needs «typing-extensions», which the flow does not declare' }), /^undeclared:/],
    [null, /^platform:/],
    [fakeLibraries({ fail: 'folder: /home/someone/.battuta is not Battuta\'s user\'s own' }), /^disk: the libraries could not be written on this computer/],
  ] as const) {
    const s = await setup(t, libraries);
    await assert.rejects(s.publish(), (e: unknown) => {
      assert.ok(e instanceof FlowPublishError);
      assert.equal(e.code, 'libraries');
      assert.match(e.message, why);
      return true;
    });
    assert.equal(await s.records.version('r1', s.draft.print), null, 'no version kept');
  }
});

test('accepting a version again keeps the list of the space installed now (another computer, other native wheels)', async (t) => {
  let tree = 'e'.repeat(64);
  const s = await setup(t, fakeLibraries({ tree: () => tree }));
  await s.publish();
  tree = 'f'.repeat(64);
  await s.publish();
  assert.deepEqual((await s.records.version('r1', s.draft.print))?.libraries, { space: `v-${s.draft.print}`, tree: 'f'.repeat(64) });
});
