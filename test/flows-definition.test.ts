import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { examplesFingerprint, flowFingerprint, loadFlow, parseDefinition } from '../src/core/flows/index.ts';
import { flowDir, invoiceFiles, invoiceFlow, tempProject, writeFlow } from './support/flows.ts';

/**
 * The format of a flow (spec 6, «Rutinas con pasos (flujos): el formato»): the zod schema of
 * flujo.json v1, the rules the format checks and not a habit, and the two fingerprints. Each
 * invalid definition says which rule and where, so the session can fix it.
 */

const files = new Map(Object.entries(invoiceFiles).map(([k, v]) => [k, String(v)]));
const clone = (): any => structuredClone(invoiceFlow);
const parse = (def: unknown, f = files) => parseDefinition(JSON.stringify(def), f);
const rules = (def: unknown, f = files) => {
  const r = parse(def, f);
  assert.equal(r.ok, false, 'the definition should be refused');
  return r.ok ? [] : r.errors.map((e) => `${e.rule} ${e.at}`);
};

test('the invoice flow is valid', () => {
  const r = parse(invoiceFlow);
  assert.ok(r.ok, r.ok ? '' : JSON.stringify(r.errors));
});

test('not JSON, another version, an unknown field or a missing one are refused by the schema', () => {
  const notJson = parseDefinition('{ "version": 1,', files);
  assert.equal(notJson.ok, false);
  assert.equal(!notJson.ok && notJson.errors[0]!.rule, 'json');
  assert.deepEqual(rules({ ...clone(), version: 2 }), ['schema version']);
  assert.deepEqual(rules({ ...clone(), extra: true }), ['schema ']);
  const noExplain = clone(); delete noExplain.pasos[0].explica;
  assert.deepEqual(rules(noExplain), ['schema pasos.0.explica']);
  const badId = clone(); badId.pasos[1].id = 'Comparar';
  assert.ok(rules(badId).some((r) => r.startsWith('schema pasos.1')));
  const unknownType = clone(); unknownType.pasos[1].tipo = 'agente';
  assert.ok(rules(unknownType).some((r) => r.startsWith('schema pasos.1')));
});

test('two steps with the same id are refused', () => {
  const def = clone(); def.pasos[2].id = 'comparar';
  assert.ok(rules(def).includes('duplicate-step pasos.2.id'));
});

test('rule: an si only names a field of an earlier python step, never what the AI answered', () => {
  const onAi = clone(); onAi.pasos[3].si = 'leer.legible == true';
  assert.deepEqual(rules(onAi), ['si-not-python pasos.3.si']);
  const said = parse(onAi);
  assert.ok(!said.ok && said.errors.some((e) => /decided by a code step/.test(e.message) && !/fixed sum/.test(e.message)), 'in the words the person sees');
  const later = clone(); later.pasos[1].si = 'nota.texto != null';
  assert.ok(rules(later).includes('reference pasos.1.si'));
  const unknown = clone(); unknown.pasos[2].si = 'nadie.estado == x';
  assert.ok(rules(unknown).includes('reference pasos.2.si'));
  const badSyntax = clone(); badSyntax.pasos[2].si = 'comparar.estado > 3';
  assert.deepEqual(rules(badSyntax), ['condition pasos.2.si']);
});

test('si_falla is for a step of a case, and fallo is a field an si may name of any earlier case step', () => {
  // A step of a case that goes on: an AI step, and one after it that looks at its fallo.
  const follow = clone();
  follow.pasos[2].si_falla = 'seguir';
  follow.pasos[3].si = 'nota.fallo != null';
  const r = parse(follow);
  assert.ok(r.ok, r.ok ? '' : JSON.stringify(r.errors));
  // The same for a field Battuta writes for any step, not only a python one; another AI field is still refused.
  const aiFall = clone(); aiFall.pasos[3].si = 'leer.fallo == null';
  assert.ok(parse(aiFall).ok);
  const aiField = clone(); aiField.pasos[3].si = 'nota.texto != null';
  assert.deepEqual(rules(aiField), ['si-not-python pasos.3.si']);
  // Not on a step at the end of the run, nor on the split.
  const run = clone(); run.pasos[4].si_falla = 'seguir';
  assert.deepEqual(rules(run), ['si-falla pasos.4.si_falla']);
  const splitFlow = {
    version: 1, entradas: [{ id: 'entrada', tipo: 'carpeta', explica: 'La carpeta.' }],
    casos: { nombre: { uno: 'caso', varios: 'casos' } },
    pasos: [
      { id: 'repartir', tipo: 'python', ambito: 'reparto', script: 'comparar.py', explica: 'Reparte.', si_falla: 'seguir' },
      { id: 'fin', tipo: 'python', script: 'comparar.py', explica: 'Termina.' },
    ],
    resultado: { x: 'fin.x' },
  };
  assert.deepEqual(rules(splitFlow), ['si-falla pasos.0.si_falla']);
  // On the yes: the error names where it does go.
  const approval = clone(); approval.pasos[3].si_falla = 'seguir';
  const said = parse(approval);
  assert.ok(!said.ok && said.errors.some((e) => e.at === 'pasos.3' && /only for a python, ia, conector or dejar step/.test(e.message)));
});

test('rule: steps may follow the approval (what the person chose goes on), and a case asks only once', () => {
  const after = clone();
  after.pasos.splice(4, 0, { id: 'otra', tipo: 'python', script: 'comparar.py', si: 'revisar.salida == pedir_correccion', explica: 'Después.' });
  assert.ok(parse(after).ok, 'a step after the click, with an si on what the person chose');
  const two = clone();
  two.pasos.splice(4, 0, { ...two.pasos[3], id: 'revisar2' });
  assert.ok(rules(two).includes('approval-one pasos.4'));
  const runAfter = clone();
  assert.ok(parse(runAfter).ok, 'a run step after the approval is fine');
});

test('rule: run steps are python, at the end, without si, and nothing names their fields', () => {
  const aiRun = clone(); aiRun.pasos[0].ambito = 'vuelta';
  assert.ok(rules(aiRun).some((r) => r.startsWith('schema pasos.0')));
  const notLast = clone();
  notLast.pasos.splice(1, 0, { id: 'antes', tipo: 'python', ambito: 'vuelta', script: 'exportar.py', explica: 'Pronto.' });
  assert.ok(rules(notLast).includes('run-step pasos.1'));
  const withSi = clone(); withSi.pasos[4].si = 'comparar.estado == correcta';
  assert.deepEqual(rules(withSi), ['run-step pasos.4.si']);
  const named = clone(); named.resultado.hoja = 'exportar.filas';
  assert.deepEqual(rules(named), ['reference resultado.hoja']);
  const onlyRun = clone(); onlyRun.pasos = [onlyRun.pasos[4]];
  assert.ok(rules(onlyRun).includes('run-step pasos'));
});

test('rule: every named field is of an earlier case step', () => {
  const facts = clone(); facts.pasos[2].hechos = 'revisar.x';
  assert.ok(rules(facts).includes('reference pasos.2.hechos'));
  const field = clone(); field.pasos[3].campos[0].campo = 'exportar.filas';
  assert.ok(rules(field).includes('reference pasos.3.campos.0.campo'));
  const res = clone(); res.resultado.otro = 'nadie.x';
  assert.deepEqual(rules(res), ['reference resultado.otro']);
});

test('rule: every path of the project is relative, inside, never hidden and escribe is never the root', () => {
  for (const bad of ['../fuera', '/etc', 'C:\\datos', 'a/../b', 'a//b', '.git', 'datos/.ssh', '.battuta-project/flujos', 'a\\b', '.']) {
    const carpeta = clone(); carpeta.casos.carpeta = bad;
    assert.deepEqual(rules(carpeta), ['project-path casos.carpeta'], bad);
    const lee = clone(); lee.pasos[1].lee = [bad];
    assert.deepEqual(rules(lee), ['project-path pasos.1.lee.0'], bad);
  }
  const root = clone(); root.pasos[4].escribe = './';
  assert.deepEqual(rules(root), ['project-path pasos.4.escribe']);
});

test('rule: the files a step names are in the flow, with their kind, and never in the examples', () => {
  const missing = clone(); missing.pasos[1].script = 'otro.py';
  assert.deepEqual(rules(missing), ['flow-file pasos.1.script']);
  const kind = clone(); kind.pasos[0].instrucciones = 'leer.txt';
  assert.ok(rules(kind).includes('flow-file pasos.0.instrucciones'));
  const examples = clone(); examples.pasos[1].script = 'ejemplos/comparar.py';
  const withExample = new Map(files); withExample.set('ejemplos/comparar.py', 'x');
  assert.ok(rules(examples, withExample).includes('flow-file pasos.1.script'));
  const outside = clone(); outside.pasos[1].script = '../comparar.py';
  assert.ok(rules(outside).includes('flow-file pasos.1.script'));
  const badSchema = new Map(files); badSchema.set('leer.schema.json', '[1, 2]');
  assert.deepEqual(rules(clone(), badSchema), ['flow-file pasos.0.esquema']);
});

test('the case pattern is a file name with * and ?, never a path', () => {
  const def = clone(); def.casos.patron = 'sub/*.pdf';
  assert.deepEqual(rules(def), ['schema casos.patron']);
});

test('the flow fingerprint changes with any byte of a file and with the resolved model; the examples have their own', () => {
  const models = new Map([['leer', 'deepseek/flash'], ['nota', 'deepseek/flash']]);
  const base = flowFingerprint(files, models);
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(flowFingerprint(new Map([...files].reverse()), models), base, 'the order the files were read in does not count');
  const changed = new Map(files); changed.set('comparar.py', `${files.get('comparar.py')} `);
  assert.notEqual(flowFingerprint(changed, models), base);
  assert.notEqual(flowFingerprint(files, new Map([['leer', 'otro/modelo'], ['nota', 'deepseek/flash']])), base);
  const renamed = new Map(files); renamed.delete('nota.md'); renamed.set('nota2.md', files.get('nota.md')!);
  assert.notEqual(flowFingerprint(renamed, models), base, 'a renamed file is another flow');
  const ex = new Map([['esperado.json', Buffer.from('{}')], ['casos/a.pdf', Buffer.from([1, 2, 3])]]);
  const exBase = examplesFingerprint(ex);
  const cut = new Map(ex); cut.delete('casos/a.pdf');
  assert.notEqual(examplesFingerprint(cut), exBase, 'removing an example changes it');
  assert.notEqual(exBase, base);
});

test('loading reads the flow folder, skips hidden files and caches, and checks the limits', async (t) => {
  const root = await tempProject(t);
  await writeFlow(root, 'facturas', invoiceFlow, { ...invoiceFiles, '.DS_Store': Buffer.from([0, 255]), '__pycache__/comparar.cpython-313.pyc': Buffer.from([0, 255]), 'ejemplos/esperado.json': '{}' });
  const r = await loadFlow(root, 'facturas', { forbidden: [] });
  assert.ok(r.ok, r.ok ? '' : JSON.stringify(r.errors));
  assert.deepEqual([...r.flow.files.keys()].sort(), ['comparar.py', 'exportar.py', 'flujo.json', 'leer.md', 'leer.schema.json', 'nota.md']);

  await writeFile(join(flowDir(root, 'facturas'), 'binario.py'), Buffer.from([0xff, 0xfe, 0x00]));
  const binary = await loadFlow(root, 'facturas', { forbidden: [] });
  assert.equal(!binary.ok && binary.errors[0]!.rule, 'limits');
  assert.match(!binary.ok ? binary.errors[0]!.at : '', /binario\.py/);

  const many = await tempProject(t);
  const lots = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`s${i}.py`, 'x']));
  await writeFlow(many, 'facturas', invoiceFlow, { ...invoiceFiles, ...lots });
  const tooMany = await loadFlow(many, 'facturas', { forbidden: [] });
  assert.equal(!tooMany.ok && tooMany.errors[0]!.rule, 'limits');

  const big = await tempProject(t);
  await writeFlow(big, 'facturas', invoiceFlow, { ...invoiceFiles, 'grande.md': 'a'.repeat(256 * 1024 + 1) });
  const tooBig = await loadFlow(big, 'facturas', { forbidden: [] });
  assert.equal(!tooBig.ok && tooBig.errors[0]!.rule, 'limits');

  const bad = await loadFlow(root, '../fuera', { forbidden: [] });
  assert.equal(!bad.ok && bad.errors[0]!.rule, 'name');
  const none = await loadFlow(root, 'nada', { forbidden: [] });
  assert.equal(!none.ok && none.errors[0]!.rule, 'missing');
});

test('a link inside the flow folder, or a flow folder that is a link, is refused', async (t) => {
  const root = await tempProject(t);
  const dir = await writeFlow(root, 'facturas', invoiceFlow, invoiceFiles);
  await symlink('/etc/hosts', join(dir, 'hosts.md'));
  const r = await loadFlow(root, 'facturas', { forbidden: [] });
  assert.equal(!r.ok && r.errors[0]!.rule, 'symlink');

  const other = await tempProject(t);
  const real = await writeFlow(other, 'real', invoiceFlow, invoiceFiles);
  await mkdir(join(other, '.battuta-project', 'flujos'), { recursive: true });
  await symlink(real, join(other, '.battuta-project', 'flujos', 'facturas'));
  const linked = await loadFlow(other, 'facturas', { forbidden: [] });
  assert.equal(!linked.ok && linked.errors[0]!.rule, 'symlink');
});

test('a path that leaves the project through a link, lands on a hidden folder or in a forbidden place is refused by its real path', async (t) => {
  const outside = await tempProject(t);
  const root = await tempProject(t);
  await writeFlow(root, 'facturas', invoiceFlow, invoiceFiles);
  await symlink(outside, join(root, 'facturas'));
  const out = await loadFlow(root, 'facturas', { forbidden: [] });
  assert.deepEqual(!out.ok && out.errors.map((e) => `${e.rule} ${e.at}`), ['outside-project casos.carpeta']);

  const hidden = await tempProject(t);
  await writeFlow(hidden, 'facturas', invoiceFlow, invoiceFiles);
  await mkdir(join(hidden, '.git'));
  await symlink(join(hidden, '.git'), join(hidden, 'pedidos.csv'));
  const toGit = await loadFlow(hidden, 'facturas', { forbidden: [] });
  assert.deepEqual(!toGit.ok && toGit.errors.map((e) => `${e.rule} ${e.at}`), ['outside-project pasos.1.lee.0']);

  const forbidden = await tempProject(t);
  await writeFlow(forbidden, 'facturas', invoiceFlow, invoiceFiles);
  await mkdir(join(forbidden, 'salida'));
  const refused = await loadFlow(forbidden, 'facturas', { forbidden: [join(forbidden, 'salida')] });
  assert.deepEqual(!refused.ok && refused.errors.map((e) => `${e.rule} ${e.at}`), ['forbidden pasos.4.escribe']);

  const missing = await tempProject(t);
  await writeFlow(missing, 'facturas', invoiceFlow, invoiceFiles);
  const ok = await loadFlow(missing, 'facturas', { forbidden: [] });
  assert.ok(ok.ok, 'paths that do not exist yet are fine: the folder of cases may come later');
});

test('rule: a path Windows cannot keep is refused (CON, NUL, «:»), and lee never lands on the work folder\'s own names', () => {
  for (const bad of ['CON', 'datos/nul.csv', 'a:b', 'facturas.', 'Aux/x']) {
    const carpeta = clone(); carpeta.casos.carpeta = bad;
    assert.deepEqual(rules(carpeta), ['project-path casos.carpeta'], bad);
    const escribe = clone(); escribe.pasos[4].escribe = bad;
    assert.deepEqual(rules(escribe), ['project-path pasos.4.escribe'], bad);
  }
  for (const bad of ['entrada.json', 'salida.json', 'salida/x.csv', 'caso.pdf', 'comparar.py']) {
    const lee = clone(); lee.pasos[1].lee = [bad];
    assert.deepEqual(rules(lee), ['work-name pasos.1.lee.0'], bad);
  }
});
