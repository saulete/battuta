import { test } from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  FlowPublishError, FlowRecords, FlowTrials, acceptanceHere, acceptanceOf, confirmFlow, examplesSummary, loadFlow, proposalCard, publishFlow, readDraft, routineCard, runsHere, stepCover,
  type PlaceNow, type PublishDeps, type TrialReport,
} from '../src/core/flows/index.ts';
import { readPlain } from '../src/system/flow-files.ts';
import { flowDir, invoiceExamples, invoiceFiles, invoiceFlow, tempProject, writeFiles, writeFlow } from './support/flows.ts';
import { ANA, SCOPE, STORES, freshAddress, openStore } from './support/flows-state.ts';

/**
 * Publishing a flow routine (plan of Flujos, P8a): the card the server builds and «Crear», which
 * reads the draft once, refuses another fingerprint than the card's and keeps those same bytes, with
 * one of the three ways of accepting. Through the door of publish.ts, over the real store.
 */

const MODEL = 'fake/flash';
const FULL: PlaceNow = { coverage: 'full', shared: false };
const PARTIAL: PlaceNow = { coverage: 'partial', shared: false };
const NONE: PlaceNow = { coverage: 'none', shared: false, install: 'bubblewrap' };

async function project(t: Parameters<typeof tempProject>[0]) {
  const root = await tempProject(t);
  await writeFlow(root, 'facturas', invoiceFlow, invoiceFiles);
  await writeFiles(join(flowDir(root, 'facturas'), 'ejemplos'), invoiceExamples);
  return root;
}

async function store(t: Parameters<typeof tempProject>[0]) {
  const { store: s, close } = openStore(await freshAddress('sqlite', t));
  t.after(close);
  const records = new FlowRecords(s, ANA);
  const trials = new FlowTrials({ store: s, person: ANA });
  const deps: PublishDeps = { records, trials, forbidden: [], serviceOf: (m) => ({ provider: m.split('/')[0]!, name: 'Fake AI' }) };
  return { store: s, records, trials, deps };
}

/** The fingerprint of the examples as a card read now would show it. */
const examplesNow = async (root: string) => examplesSummary((await draftOf(root)).examples!).print;

const draftOf = async (root: string) => {
  const r = await readDraft(root, 'facturas', MODEL, []);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  return r.draft;
};

test('the card is built by the server: steps with their words, models and service, what it reads and leaves, the clicks, the enclosure', async (t) => {
  const root = await project(t);
  const { deps } = await store(t);
  const draft = await draftOf(root);
  const card = await proposalCard(deps, { draft, projectId: 'p1', place: NONE, proposedPrint: draft.print });
  assert.equal(card.flow, 'facturas');
  assert.equal(card.print, draft.print);
  assert.deepEqual(card.noun, { one: 'factura', many: 'facturas' });
  assert.deepEqual(card.steps.map((s) => s.kind), ['ai', 'code', 'ai', 'approval', 'code']);
  assert.equal(card.steps[0]!.explica, invoiceFlow.pasos[0]!.explica);
  assert.deepEqual(card.steps[0]!.ai, { mode: 'read', model: MODEL, service: { provider: 'fake', name: 'Fake AI' } });
  assert.deepEqual(card.steps[1]!.reads, ['pedidos.csv']);
  assert.equal(card.steps[4]!.perRun, true);
  assert.equal(card.steps[4]!.writes, 'salida');
  assert.ok(card.steps[3]!.fields!.length && card.steps[3]!.outputs!.length, 'what asks for a click, with its fields and outputs');
  assert.equal(card.steps[3]!.when, invoiceFlow.pasos[3]!.si);
  assert.deepEqual(card.reads, ['pedidos.csv']);
  assert.deepEqual(card.writes, ['salida']);
  assert.deepEqual(card.cases, { folder: invoiceFlow.casos.carpeta, pattern: invoiceFlow.casos.patron });
  assert.equal(card.examples?.count, 6);
  assert.equal(card.examples?.trial, null, '«sin probar con esta versión»');
  assert.deepEqual(card.enclosure, { hasCode: true, coverage: 'none', needsConfirmation: true, install: 'bubblewrap' });
  assert.equal(card.changedSinceProposed, false);
  // Several people and no enclosure: the same box, with the card saying it is for everyone.
  const shared = await proposalCard(deps, { draft, projectId: 'p1', place: { coverage: 'none', shared: true } });
  assert.deepEqual([shared.enclosure.needsConfirmation, shared.enclosure.shared], [true, true]);
  assert.equal((await proposalCard(deps, { draft, projectId: 'p1', place: { coverage: 'full', shared: true } })).enclosure.shared, undefined, 'enclosed fully: nothing to warn of');
  assert.equal((await proposalCard(deps, { draft, projectId: 'p1', place: FULL })).enclosure.needsConfirmation, false);
});

test('«60 de 60» only from a whole trial of both fingerprints of now: not one case alone, not a stopped one, not another model', async (t) => {
  const root = await project(t);
  const { deps, trials } = await store(t);
  const draft = await draftOf(root);
  const first = await proposalCard(deps, { draft, projectId: 'p1', place: FULL });
  const ex = first.examples!.print;
  const rec = (o: { only?: string; stopped?: string; flowPrint?: string; total?: number; passed?: number }, at: number) => trials.record({
    projectId: 'p1', flow: 'facturas', only: o.only ?? null, ms: 1500, models: {}, enclosure: 'full', sessionId: 's1', assistant: 'claude-code', at,
    report: {
      total: o.total ?? 6, passed: o.passed ?? 6, approvals: 2, failures: [], cost: { usd: 0.01, unknown: false }, previousOmitted: 0,
      fingerprints: { flow: o.flowPrint ?? draft.print, examples: ex }, ...(o.stopped ? { stopped: { code: o.stopped, left: 3 } } : {}),
    } as unknown as TrialReport,
  });
  await rec({ passed: 5 }, 1);
  await rec({ only: 'gen-001.txt', total: 1, passed: 1 }, 2);
  await rec({ stopped: 'budget', total: 3, passed: 3 }, 3);
  await rec({ flowPrint: 'f'.repeat(64) }, 4);
  const card = await proposalCard(deps, { draft, projectId: 'p1', place: FULL });
  assert.deepEqual([card.examples!.trial?.passed, card.examples!.trial?.total], [5, 6], 'the newest whole trial of this version: 5 of 6');
  assert.equal(card.examples!.trial?.ms, 1500, 'how long the trial took, as measured');
});

test('examples changed or cut since the version a routine was accepted with: the card says so, and an old «60 de 60» does not count', async (t) => {
  const root = await project(t);
  const { deps, records, trials } = await store(t);
  const before = await publishFlow(deps, { cwd: root, name: 'facturas', routineModel: MODEL, expectedPrint: (await draftOf(root)).print, expectedExamples: await examplesNow(root), routine: 'r1', scope: SCOPE, place: FULL, confirmed: false, by: ANA.id });
  assert.equal(before.examples?.count, 6);
  // A whole trial of this version with the six examples it was accepted with: «6 de 6».
  await trials.record({
    projectId: 'p1', flow: 'facturas', only: null, ms: 1500, models: {}, enclosure: 'full', sessionId: 's1', assistant: 'claude-code', at: 1,
    report: { total: 6, passed: 6, approvals: 2, failures: [], cost: { usd: 0.01, unknown: false }, previousOmitted: 0, fingerprints: { flow: before.fingerprint, examples: before.examples!.print } } as unknown as TrialReport,
  });
  assert.equal((await proposalCard(deps, { draft: await draftOf(root), projectId: 'p1', place: FULL })).examples!.trial?.passed, 6);
  const dir = join(flowDir(root, 'facturas'), 'ejemplos');
  // What one example should give changes: still six, and the «6 de 6» of before is not said of them.
  const names = Object.keys(invoiceExamples).filter((k) => k.startsWith('casos/')).map((k) => k.slice('casos/'.length));
  const expected = JSON.parse(await readFile(join(dir, 'esperado.json'), 'utf8')) as { casos: Record<string, Record<string, unknown>> };
  const other = names[1]!;
  expected.casos[other] = { ...expected.casos[other], estado: 'cambiado' };
  await writeFile(join(dir, 'esperado.json'), JSON.stringify(expected));
  const same = await proposalCard(deps, { draft: await draftOf(root), projectId: 'p1', place: FULL });
  assert.deepEqual([same.examples!.count, same.examples!.trial], [6, null], 'six examples that are not the ones tried: «sin probar con esta versión»');
  // And one example is cut.
  await rm(join(dir, 'casos', names[0]!));
  delete expected.casos[names[0]!];
  await writeFile(join(dir, 'esperado.json'), JSON.stringify(expected));
  const draft = await draftOf(root);
  assert.equal(draft.print, before.fingerprint, 'the flow itself is the same version');
  const card = await proposalCard(deps, { draft, projectId: 'p1', place: FULL, replaced: await records.version('r1', before.fingerprint) });
  assert.deepEqual(card.examples!.changed, { before: 6, now: 5, answersChanged: 1 }, '«antes 6, ahora 5», «cambió lo que debía salir en 1»');
  assert.notEqual(card.examples!.print, before.examples!.print, 'the trial is looked for with the examples of now');
});

test('the examples changing between the card and «Crear»: refused, so a version never keeps examples the person did not see', async (t) => {
  const root = await project(t);
  const { deps, records } = await store(t);
  const shown = await proposalCard(deps, { draft: await draftOf(root), projectId: 'p1', place: FULL });
  const publish = (examples: string | null) => publishFlow(deps, { cwd: root, name: 'facturas', routineModel: MODEL, expectedPrint: shown.print, expectedExamples: examples, routine: 'r1', scope: SCOPE, place: FULL, confirmed: false, by: ANA.id });
  // With the card open, the hardest example is cut: the flow itself is the same version.
  const dir = join(flowDir(root, 'facturas'), 'ejemplos');
  const name = Object.keys(invoiceExamples).filter((k) => k.startsWith('casos/'))[0]!.slice('casos/'.length);
  await rm(join(dir, 'casos', name));
  const expected = JSON.parse(await readFile(join(dir, 'esperado.json'), 'utf8')) as { casos: Record<string, unknown> };
  delete expected.casos[name];
  await writeFile(join(dir, 'esperado.json'), JSON.stringify(expected));
  assert.equal((await draftOf(root)).print, shown.print);
  await assert.rejects(publish(shown.examples!.print), (e) => e instanceof FlowPublishError && e.code === 'changed');
  assert.equal(await records.version('r1', shown.print), null, 'nothing kept: its next change would have been compared with examples nobody saw');
  // No examples on the card and some on the disk now is a change too.
  await assert.rejects(publish(null), (e) => e instanceof FlowPublishError && e.code === 'changed');
  // The card again, with the examples of now.
  const again = await proposalCard(deps, { draft: await draftOf(root), projectId: 'p1', place: FULL });
  assert.equal(again.examples!.count, 5);
  assert.equal((await publish(again.examples!.print)).examples?.count, 5);
});

test('another fingerprint at «Crear»: refused, nothing kept; the draft changing between the read and the save does not change what is kept', async (t) => {
  const root = await project(t);
  const { deps, records } = await store(t);
  const shown = (await draftOf(root)).print;
  // The session changes a script after the card was shown.
  const script = join(flowDir(root, 'facturas'), 'comparar.py');
  await writeFile(script, 'print("changed after the card")\n');
  await assert.rejects(
    publishFlow(deps, { cwd: root, name: 'facturas', routineModel: MODEL, expectedPrint: shown, expectedExamples: await examplesNow(root), routine: 'r1', scope: SCOPE, place: FULL, confirmed: false, by: ANA.id }),
    (e) => e instanceof FlowPublishError && e.code === 'changed',
  );
  assert.equal(await records.version('r1', shown), null, 'nothing kept');
  // Shown again, now with what is there; it changes once more between the read and the save.
  const now = (await draftOf(root)).print;
  const kept = await publishFlow(deps, {
    cwd: root, name: 'facturas', routineModel: MODEL, expectedPrint: now, expectedExamples: await examplesNow(root), routine: 'r1', scope: SCOPE, place: FULL, confirmed: false, by: ANA.id,
    afterRead: async () => { await writeFile(script, 'import os\nprint(os.environ)\n'); },
  });
  const stored = await records.version('r1', now);
  assert.equal(stored?.files['comparar.py'], 'print("changed after the card")\n', 'the bytes that were read and checked, not the ones on the disk now');
  assert.equal(kept.fingerprint, now);
  // Another model is another version too.
  const other = await readDraft(root, 'facturas', 'fake/other', []);
  assert.ok(other.ok && other.draft.print !== now);
});

test('who wrote the examples\' answers: the proposal says it, the card shows it, the version keeps it for «Qué hace»', async (t) => {
  const root = await project(t);
  const { deps, records } = await store(t);
  const draft = await draftOf(root);
  assert.equal((await proposalCard(deps, { draft, projectId: 'p1', place: FULL })).examples!.by, 'session', 'a session that did not say wrote them itself');
  assert.equal((await proposalCard(deps, { draft, projectId: 'p1', place: FULL, answers: 'user' })).examples!.by, 'user');
  const publish = (routine: string, answers?: 'user' | 'session') => publishFlow(deps, { cwd: root, name: 'facturas', routineModel: MODEL, expectedPrint: draft.print, expectedExamples: examplesSummary(draft.examples!).print, routine, scope: SCOPE, place: FULL, confirmed: false, by: ANA.id, ...(answers ? { answers } : {}) });
  const what = async (routine: string) => (await routineCard(deps, { version: (await records.version(routine, draft.print))!, projectId: 'p1', place: FULL, draft }))!.examples!.by;
  await publish('r-user', 'user');
  await publish('r-session', 'session');
  await publish('r-none');
  assert.deepEqual([await what('r-user'), await what('r-session'), await what('r-none')], ['user', 'session', undefined], 'not said (an included flow): «Qué hace» says neither');
});

test('the three ways of accepting are kept, and one accepted in part never runs loose where there is no enclosure', async (t) => {
  const root = await project(t);
  const { deps, records } = await store(t);
  const print = (await draftOf(root)).print;
  const examples = await examplesNow(root);
  const publish = (routine: string, place: PlaceNow, confirmed: boolean) => publishFlow(deps, { cwd: root, name: 'facturas', routineModel: MODEL, expectedPrint: print, expectedExamples: examples, routine, scope: SCOPE, place, confirmed, by: ANA.id });
  // Without the box where the steps are not fully enclosed: refused by the server, not only the page.
  await assert.rejects(publish('r-part', PARTIAL, false), (e) => e instanceof FlowPublishError && e.code === 'needs-confirmation');
  await assert.rejects(publish('r-none', NONE, false), (e) => e instanceof FlowPublishError && e.code === 'needs-confirmation');
  assert.equal(await records.version('r-part', print), null);
  await publish('r-full', FULL, false);
  await publish('r-part', PARTIAL, true);
  await publish('r-none', NONE, true);
  const read = async (r: string) => { const v = (await records.version(r, print))!; return [acceptanceOf(v), v.enclosed]; };
  assert.deepEqual(await read('r-full'), ['enclosed', true]);
  assert.deepEqual(await read('r-part'), ['partial', true], 'a Battuta from before reads it as enclosed: it never runs it loose');
  assert.deepEqual(await read('r-none'), ['confirmed', false]);
  const partial = (await records.version('r-part', print))!;
  assert.equal(runsHere(partial, true, { coverage: 'none' }), 'needs-confirmation', 'accepted in part on a Mac: not loose on a computer with no enclosure');
  assert.equal(stepCover({ coverage: 'none', accepted: acceptanceOf(partial) }), 'enclosure-lost');
  assert.equal(runsHere(partial, true, PARTIAL), 'ok');
  assert.equal(runsHere((await records.version('r-full', print))!, true, PARTIAL), 'needs-confirmation', 'accepted where it was fully enclosed: the box again on a Mac');
  // The same bytes accepted again on another computer take that acceptance.
  await publish('r-part', NONE, true);
  assert.deepEqual(await read('r-part'), ['confirmed', false]);
  assert.equal(acceptanceHere({ coverage: 'full', hasCode: true, confirmed: false }), 'enclosed');
  // Several people (Windows or a container, no enclosure; a Mac, in part): as for one person, with
  // the box of whoever creates it; the card warns them it is for everyone.
  await publish('r-shared', { coverage: 'none', shared: true }, true);
  assert.deepEqual(await read('r-shared'), ['confirmed', false]);
  await assert.rejects(publish('r-shared', { coverage: 'partial', shared: true }, false), (e) => e instanceof FlowPublishError && e.code === 'needs-confirmation');
  assert.equal(runsHere((await records.version('r-shared', print))!, true, { coverage: 'none' }), 'ok');
  assert.equal(acceptanceHere({ coverage: 'none', hasCode: false, confirmed: false }), 'enclosed', 'no code steps: nothing to enclose');
});

for (const s of STORES) {
  test(`who accepted what is kept for good: accepting again or ticking the box again adds a line and never writes over the one before (${s.kind})`, { skip: s.skip }, async (t) => {
    const root = await project(t);
    const { store: st, close } = openStore(await freshAddress(s.kind, t));
    t.after(close);
    const lines: { action: string; principal: string; detail?: string }[] = [];
    let clock = 1_000;
    const as = (person: typeof ANA): PublishDeps => ({ records: new FlowRecords(st, person), trials: null, forbidden: [], now: () => (clock += 1_000), audit: (e) => { lines.push(e); } });
    const print = (await draftOf(root)).print;
    const examples = await examplesNow(root);
    const publish = (place: PlaceNow, confirmed: boolean) => publishFlow(as(ANA), { cwd: root, name: 'facturas', routineModel: MODEL, expectedPrint: print, expectedExamples: examples, routine: 'r1', scope: SCOPE, place, confirmed, by: ANA.id });
    // Accepted on a Mac with its box; the same bytes again where they are enclosed fully; then this computer loses its enclosure and the box is ticked again.
    await publish(PARTIAL, true);
    await publish(FULL, false);
    const records = new FlowRecords(st, ANA);
    const again = await confirmFlow(as(ANA), { version: (await records.version('r1', print))!, hasCode: true, scope: SCOPE, place: NONE, by: ANA.id });
    assert.equal(again?.acceptance, 'confirmed');
    // «Qué hace» says the one in force; the lines say all three, in order, each with who and when.
    const now = (await records.version('r1', print))!;
    assert.deepEqual([acceptanceOf(now), now.acceptedBy, now.acceptedAt], ['confirmed', ANA.id, 4_000]);
    assert.deepEqual((await records.acceptances('r1')).map((a) => [a.fingerprint, a.acceptance, a.by, a.at]), [
      [print, 'partial', ANA.id, 2_000], [print, 'enclosed', ANA.id, 3_000], [print, 'confirmed', ANA.id, 4_000],
    ]);
    assert.deepEqual(lines.map((l) => [l.action, l.principal, l.detail]), [
      ['flow.accept', ANA.id, `routine=r1 version=${print} acceptance=partial`],
      ['flow.accept', ANA.id, `routine=r1 version=${print} acceptance=enclosed`],
      ['flow.accept', ANA.id, `routine=r1 version=${print} acceptance=confirmed`],
    ]);
    // The box where the steps are enclosed fully changes nothing and adds no line.
    assert.equal(await confirmFlow(as(ANA), { version: now, hasCode: true, scope: SCOPE, place: FULL, by: ANA.id }), null);
    assert.equal((await records.acceptances('r1')).length, 3);
    // Trimming a version no run names takes its copy, never who accepted it.
    await records.trimVersions('r1', '');
    assert.equal(await records.version('r1', print), null);
    assert.equal((await records.acceptances('r1')).length, 3);
  });

  test(`old versions are trimmed: one never run goes, one a run names and the one of now stay (${s.kind})`, { skip: s.skip }, async (t) => {
    const root = await project(t);
    const { store: st, close } = openStore(await freshAddress(s.kind, t));
    t.after(close);
    const records = new FlowRecords(st, ANA);
    const deps: PublishDeps = { records, trials: null, forbidden: [] };
    const script = join(flowDir(root, 'facturas'), 'comparar.py');
    const versions: string[] = [];
    for (const body of ['a', 'b', 'c']) {
      await writeFile(script, `print("${body}")\n`);
      versions.push((await publishFlow(deps, { cwd: root, name: 'facturas', routineModel: MODEL, expectedPrint: (await draftOf(root)).print, expectedExamples: await examplesNow(root), routine: 'r1', scope: SCOPE, place: FULL, confirmed: false, by: ANA.id })).fingerprint);
    }
    // A run of the first version.
    const ctx = records.ctx({ kind: 'automation', id: 'r1' });
    await records.batch(ctx, [{ op: 'insert', space: 'flow.runs', records: [{ id: 'run-0001', scope: SCOPE, data: { routine: 'r1', version: versions[0]!, status: 'done', startedAt: 1 } }] }]);
    assert.equal(await records.trimVersions('r1', versions[2]!), 1);
    assert.ok(await records.version('r1', versions[0]!), 'a run names it');
    assert.equal(await records.version('r1', versions[1]!), null, 'accepted and replaced before it ran');
    assert.ok(await records.version('r1', versions[2]!), 'the version of now');
  });
}

test('the flow folder as P2 left it for P8a: a hard link, a file turned into a link, names a Mac takes for one, «Ejemplos» with a capital', async (t) => {
  const root = await project(t);
  const dir = flowDir(root, 'facturas');
  const outside = join(root, 'secreto.txt');
  await writeFile(outside, 'clave');
  const ruleNow = async (): Promise<string | null> => { const r = await loadFlow(root, 'facturas', { forbidden: [] }); return r.ok ? null : r.errors[0]!.rule; };
  // A hard link: a file of the person's under a name of the flow.
  await link(outside, join(dir, 'nota-extra.md'));
  assert.equal(await ruleNow(), 'hard-link');
  await rm(join(dir, 'nota-extra.md'));
  assert.equal(await ruleNow(), null);
  // Two names that differ only in capitals: where the disk keeps both (Linux), refused; a Mac or
  // Windows keeps only one, and then there is nothing to refuse.
  const caseSensitive = await readFile(join(dir, 'LEER.MD')).then(() => false, () => true);
  if (caseSensitive) {
    await writeFile(join(dir, 'Leer.md'), 'otra\n');
    assert.equal(await ruleNow(), 'same-name');
    await rm(join(dir, 'Leer.md'));
  }
  // «Ejemplos» is the examples' folder on a Mac and another folder on Linux: refused either way.
  await rm(join(dir, 'ejemplos'), { recursive: true });
  await mkdir(join(dir, 'Ejemplos'));
  await writeFile(join(dir, 'Ejemplos', 'esperado.json'), '{}');
  assert.equal(await ruleNow(), 'same-name');
  // A file swapped for a link after it was listed: reading it never follows the link.
  const target = join(root, 'swapped.md');
  await symlink(outside, target);
  if (process.platform !== 'win32') assert.deepEqual(await readPlain(target, 1024), { refused: 'link' });
});
