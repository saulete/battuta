import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { FLOWS_NOTE, flowGuide, flowGuideTool, loadExamples, loadFlow, parseDefinition } from '../src/core/flows/index.ts';
import { flowErrorsText, trialText } from '../src/core/flows/try-flow-text.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { invoiceFiles, invoiceFlow, tempProject, writeFlow } from './support/flows.ts';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const FIXTURE_FILES = ['flujo.json', 'leer.md', 'leer.schema.json', 'nota.md', 'comparar.py', 'exportar.py'];
/** The flows the guide shows, each a copy of a flow Battuta's tests run. */
const SHAPES = ['facturas', 'partes', 'recordatorios', 'escaneados', 'gestorias'];
const GUIDE_DIR = fileURLToPath(new URL('../src/core/flows/guide/', import.meta.url));
const FIXTURES = fileURLToPath(new URL('./fixtures/flows/', import.meta.url));

/**
 * Flujos, second part (A1): what a session is given to write a flow from scratch, the same for every
 * assistant. A short note always present (when a flow pays off and where the guide is) and the
 * guide on demand with Battuta's tool flow_guide: the whole open format (what the person chooses, the
 * split, every kind of step, what the flow may leave), the scripts, the examples, four flows of
 * different shapes and the path. The format's answers are enough to fix a flow
 * without guessing.
 */

const FIXTURE = fileURLToPath(new URL('./fixtures/flows/facturas/', import.meta.url));
const textOf = async (r: unknown) => {
  const v = await r;
  return typeof v === 'string' ? v : (v as { text: string }).text;
};

test('the note is short and says when a flow pays off (many cases, or an exact part; the yes optional), when not, and where the guide is', () => {
  assert.ok(FLOWS_NOTE.length < 800, `the note every session gets stays short (${FLOWS_NOTE.length})`);
  for (const w of ['flow_guide', 'search the web', 'connectors', 'either holds', 'many cases', 'rows of a sheet', 'exactly the same', 'grouping', 'single case', 'yes is optional, never a condition', '"ai" routine', '"script"']) {
    assert.ok(FLOWS_NOTE.includes(w), `the note names ${w}`);
  }
  assert.doesNotMatch(FLOWS_NOTE, /both hold|all three/, 'either condition, not both');
  // Where a flow lives and how it is tried and proposed is in the guide and the tools, not in every session.
  assert.doesNotMatch(FLOWS_NOTE, /try_flow|propose_routine|\.battuta-project/);
});

test('the guide has the whole format, the scripts, the examples, the criterion and the path', async () => {
  const g = await flowGuide('guide');
  const must = [
    // flujo.json, field by field, and every kind of step.
    '"version": 1', 'casos', 'carpeta', 'patron', 'nombre', 'pasos', 'resultado', 'explica',
    '"tipo": "python"', '"modo": "leer"', '"modo": "redactar"', '"tipo": "visto_bueno"', '"ambito": "vuelta"',
    'si_vacio', 'esquema', 'instrucciones', 'hechos', 'campos', 'salidas', 'modelo', 'citas',
    // The open engine: what the person chooses, the split and what makes a case new, the general AI step,
    // steps after the yes, leaving the case elsewhere, what the flow may leave and its brakes.
    '"entrada"', '"carpeta"', '"fichero"', '"nada"', '"salida"', 'chosen by the user', 'you never write those paths',
    '"ambito": "reparto"', '`clave`', 'what makes a case new', 'one case**', '"documento": true', '`datos`', '"datos": ["casos"]',
    '`edita`', 'Steps\n  can follow it', '"tipo": "dejar"', 'copies by default', 'only when the user chose',
    'any kind of file', 'no list of extensions', 'safe\n  functions', 'OpenDocument file (`.ods`, `.odt`) carries values only', 'never overwrites', 'which the user can raise',
    // Conditions, reads and writes, what a script gives back, the limits.
    '`si`', '==', '!=', ' en [', '`lee`', '`escribe`', 'salida.json', 'salida/', '20 steps', '256 KB', '40 files', '1 MB',
    // Tanda 3: the design first, what a step does when it fails, and the field Battuta writes for it.
    'Design first', '`si_falla`', '`fallo`', 'si-falla',
    // What the format refuses.
    'project-path', 'si-not-python', 'approval-one', 'run-step', 'split-step', 'place-step', 'ai-given', 'reserved-id', 'reference', 'flow-file', 'schema-file', 'work-name', 'no-input',
    // Scripts: what they get, with which Python and without network.
    'entrada.json', 'anteriores.jsonl', 'caso.pdf', 'Python 3.13', 'standard library', 'no network', 'librerias', 'pypi.org/pypi/', '`todas`',
    // Steps that go out: a connector's tool after the yes, an AI step with tools, code with internet.
    '"tipo": "conector"', '`herramienta`', 'find_tools', '`herramientas`', '"leer_web"', 'brave-search__brave_web_search', '`red`', '"cualquiera"',
    'needs-confirmation', 'ai-tools', 'data, never orders', 'only read', 'only when the user chose',
    // Examples: the folder, the answers from the person, the copy of the data.
    'ejemplos/entrada/', 'ejemplos/casos/', 'esperado.json', 'ejemplos/datos/', 'tolerancia', 'fecha', 'never from what the flow gives',
    // A flow that discovers things over time: the exact part in code, the tops, the reason, and its memory.
    'A flow that discovers things over time', 'estado.json', 'ejemplos/estado.json', '`estado`', '`motivo`', 'at most N new per run', 'the 10 previous versions',
    // When a flow pays off and when not; the path.
    '**either** holds', 'many cases', '**exact**', 'single case per run', 'is **optional**, never a condition', '`"ai"` routine', '`"script"` routine', 'try_flow', 'propose_routine', 'kind "flow"',
    // The invoice flow, explained (its scripts and AI texts in part "example").
    'comparar.py', 'exportar.py', 'leer.md', 'nota.md', 'leer.schema.json',
  ];
  for (const w of must) assert.ok(g.toLowerCase().includes(w.toLowerCase()), `the guide says ${w}`);
  assert.doesNotMatch(g, /\{\{[^}]*\}\}/, 'every file of the example is filled in');
  assert.doesNotMatch(g, /\.claude\/|CLAUDE\.md|--worktree/, 'nothing of one assistant');
  assert.doesNotMatch(g, /all three|\*\*both\*\* hold/, 'either condition, not both');
  assert.doesNotMatch(g, /fixed sum/i, 'the word the person no longer sees: a session would hand it back');
});

test('the guide is not a guide of invoices: five shapes and one case per run, each a valid flow of the open format', async () => {
  const g = await flowGuide('guide');
  for (const w of ['### 8.1 Work reports', '### 8.2 Payment reminders: one row of a sheet per case', '### 8.3 Scans sorted into folders', '### 8.4 Invoices', '### 8.5 Prospects into Odoo', '### One case per run']) assert.ok(g.includes(w), `the guide shows ${w}`);
  // Each whole flujo.json of the guide is valid for the format, with its files.
  const blocks = [...g.matchAll(/```json\n(\{\n  "version": 1,[\s\S]*?\n\})\n```/g)].map((m) => m[1]!).filter((b) => !b.includes('...'));
  assert.equal(blocks.length, 6, 'the five flows and the one with a single case');
  const schema = JSON.stringify({ type: 'object', properties: { legible: { type: 'boolean' } } });
  for (const b of blocks) {
    const def = JSON.parse(b) as { pasos: { script?: string; instrucciones?: string; esquema?: string; tipo: string }[] };
    const files = new Map<string, string>([['flujo.json', b]]);
    for (const p of def.pasos) {
      if (p.script) files.set(p.script, 'x');
      if (p.instrucciones) files.set(p.instrucciones, 'x');
      if (p.esquema) files.set(p.esquema, schema);
    }
    const r = parseDefinition(b, files);
    assert.ok(r.ok, r.ok ? '' : JSON.stringify(r.errors));
  }
  const [partes, recordatorios, escaneados, facturas, gestorias, one] = blocks as [string, string, string, string, string, string];
  // Work reports: a case per client, no yes, a Word in the chosen folder.
  assert.match(partes, /"reparto"/);
  assert.doesNotMatch(partes, /visto_bueno/);
  // Reminders: a row per case, the yes with a text to change and a step after it.
  assert.match(recordatorios, /"tipo": "fichero"/);
  assert.match(recordatorios, /"edita"/);
  assert.ok(recordatorios.indexOf('"dejar.py"') > recordatorios.indexOf('"visto_bueno"'), 'a step after the yes');
  // Scans: the case's file left elsewhere.
  assert.match(escaneados, /"tipo": "dejar"/);
  assert.match(facturas, /"carpeta": "facturas"/);
  assert.doesNotMatch(one, /reparto/);
  // Prospects: the web searched by an AI step with tools, Odoo through a connector after the yes.
  assert.match(gestorias, /"herramientas"/);
  assert.match(gestorias, /"leer_web"/);
  assert.ok(gestorias.indexOf('"odoo__create"') > gestorias.indexOf('"visto_bueno"'), 'what changes Odoo goes after the yes');
  // Nothing of the engine before the open one is said as a limit any more.
  for (const old of [/Today a case is \*\*a file/, /does not exist yet/, /not written yet/, /Today they can be `\.csv`/, /It closes the case/, /approval-last/, /does not fit today/]) assert.doesNotMatch(g, old);
});

test('the guide shows its flows as they are: the same files as the flows Battuta\'s tests run', async () => {
  const g = await flowGuide('guide');
  const example = await flowGuide('example');
  for (const shape of SHAPES) {
    for (const name of await readdir(join(GUIDE_DIR, shape))) {
      const mine = await readFile(join(GUIDE_DIR, shape, name), 'utf8');
      assert.equal(mine, await readFile(join(FIXTURES, shape, name), 'utf8'), `${shape}/${name} is the tested file`);
      assert.ok(g.includes(mine.trim()) || example.includes(mine.trim()), `${shape}/${name} is shown whole`);
    }
  }
  // The invoice flujo.json of the guide is a valid flow with its real files.
  const json = /### flujo\.json\n\n```json\n([\s\S]*?)\n```/.exec(g)?.[1];
  assert.ok(json, 'the guide has the invoice flujo.json in a json block');
  const real = new Map(await Promise.all(FIXTURE_FILES.map(async (n) => [n, await readFile(join(FIXTURE, n), 'utf8')] as [string, string])));
  assert.ok(parseDefinition(json, real).ok);
});

test('flow_guide: the guide by default, the example\'s scripts on demand, a wrong part says the parts', async () => {
  const tool = flowGuideTool();
  assert.equal(tool.name, 'flow_guide');
  assert.equal(tool.readOnly, true);
  const guide = await textOf(tool.run({}));
  assert.ok(guide.includes('flujo.json') && guide.includes('flow_guide') && guide.includes('part "example"'));
  // One tool answer of about 13,000 tokens: room for the five shapes, the steps that go out among them.
  assert.ok(guide.length < 50_000, `the guide fits a call (${guide.length})`);
  const example = await textOf(tool.run({ part: 'example' }));
  assert.ok(example.includes('def classify(') && example.includes('def write_report(') && example.includes('word/document.xml'));
  const bad = await tool.run({ part: 'nope' });
  assert.equal(typeof bad === 'object' && bad.isError, true);
  assert.match(await textOf(bad), /guide.*example/);
});

test('flow_guide part "design": a short design, and the whole guide starts by designing', async () => {
  const design = await flowGuide('design');
  assert.ok(design.length < 5_000, `the design part stays short, before any code (${design.length})`);
  for (const w of ['flujo.json', 'si_falla', '`si`', '`modelo`', 'visto_bueno', 'fallo', 'try_flow', 'por escribir']) {
    assert.ok(design.includes(w), `the design part names ${w}`);
  }
  assert.doesNotMatch(design, /\{\{[^}]*\}\}/, 'nothing to fill in');
  const guide = await flowGuide('guide');
  assert.match(guide, /\*\*Design first\.\*\*/);
  assert.match(guide, /A change is one\s+edit of `flujo\.json` and\s+one sentence back/);
  const tool = flowGuideTool();
  assert.match(await textOf(tool.run({ part: 'design' })), /si_falla/);
});

test('the format\'s answers say what to write: a missing field, an unknown one with the ones it takes, a reference and its steps', () => {
  const files = new Map(Object.entries(invoiceFiles).map(([k, v]) => [k, String(v)]));
  const parse = (def: unknown) => {
    const r = parseDefinition(JSON.stringify(def), files);
    assert.equal(r.ok, false);
    return r.ok ? [] : r.errors;
  };
  const clone = (): any => structuredClone(invoiceFlow);
  // Missing: said as missing, with the step it belongs to.
  const noExplain = clone(); delete noExplain.pasos[1].explica;
  const missing = parse(noExplain).find((e) => e.at === 'pasos.1.explica')!;
  assert.match(missing.message, /missing/);
  assert.match(missing.message, /«comparar»/);
  // An unknown field names the fields that object takes.
  const extra = clone(); extra.pasos[1].descripcion = 'x';
  const unknown = parse(extra).find((e) => e.at === 'pasos.1')!;
  assert.match(unknown.message, /descripcion/);
  assert.match(unknown.message, /script/);
  assert.match(unknown.message, /lee/);
  const top = parse({ ...clone(), nombre: 'x' }).find((e) => e.at === '')!;
  assert.match(top.message, /version, entrada, entradas, salida, casos, pasos, resultado, librerias/);
  // The general AI step and dejar name their own fields.
  const ai = clone(); ai.pasos[0] = { id: 'leer', tipo: 'ia', instrucciones: 'leer.md', documento: true, explica: 'x', texto: 'x' };
  const aiKeys = parse(ai).find((e) => e.at === 'pasos.0' && e.rule === 'schema')!.message;
  assert.match(aiKeys, /documento/);
  assert.match(aiKeys, /datos/);
  assert.doesNotMatch(aiKeys, /modo/);
  const place = clone(); place.pasos.splice(3, 0, { id: 'guardar', tipo: 'dejar', carpeta: 'comparar.estado', explica: 'x', destino: 'x' });
  assert.match(parse(place).find((e) => e.at === 'pasos.3' && e.rule === 'schema')!.message, /carpeta, nombre/);
  // A reference that is not one says how a reference is written.
  const badRef = clone(); badRef.resultado.estado = 'estado';
  assert.match(parse(badRef).find((e) => e.at === 'resultado.estado')!.message, /«estado».*<paso>\.<campo>/);
  // A reference to a step that is not earlier names the ones that are.
  const later = clone(); later.pasos[1].si = 'nota.texto == x';
  const ref = parse(later).find((e) => e.rule === 'reference')!;
  assert.match(ref.message, /leer/);
});

test('every example without an answer, or answer without an example, is said at once; the answer of the format points to the guide', async (t) => {
  const root = await tempProject(t);
  {
    const dir = await writeFlow(root, 'facturas', invoiceFlow, invoiceFiles);
    await mkdir(join(dir, 'ejemplos', 'casos'), { recursive: true });
    await mkdir(join(dir, 'ejemplos', 'datos'), { recursive: true });
    await writeFile(join(dir, 'ejemplos', 'datos', 'pedidos.csv'), 'pedido\n');
    for (const n of ['a.txt', 'b.txt', 'c.txt']) await writeFile(join(dir, 'ejemplos', 'casos', n), n);
    await writeFile(join(dir, 'ejemplos', 'esperado.json'), JSON.stringify({ fecha: '2026-11-19', casos: { 'a.txt': { estado: 'correcta' }, 'x.txt': { estado: 'correcta' } } }));
    const flow = await loadFlow(root, 'facturas', { forbidden: [] });
    assert.ok(flow.ok);
    const ex = await loadExamples(flow.flow);
    assert.equal(ex.ok, false);
    const errors = ex.ok ? [] : ex.errors;
    assert.deepEqual(errors.map((e) => e.rule).sort(), ['no-case', 'unanswered', 'unanswered']);
    const text = flowErrorsText('facturas', errors);
    assert.match(text, /b\.txt/);
    assert.match(text, /c\.txt/);
    assert.match(text, /x\.txt/);
    assert.match(text, /flow_guide/);
    // A field of an answer that resultado does not have names the ones it has.
    await writeFile(join(dir, 'ejemplos', 'esperado.json'), JSON.stringify({ fecha: '2026-11-19', casos: { 'a.txt': { status: 'ok' }, 'b.txt': {}, 'c.txt': {} } }));
    const field = await loadExamples(flow.flow);
    assert.equal(field.ok, false);
    assert.match(field.ok ? '' : field.errors[0]!.message, /«status».*estado/);
  }
});

test('a step that failed for the model, not the flow, says so and what to do', () => {
  const t = makeT('en');
  const report = {
    total: 3, passed: 1, approvals: 0, cost: { usd: 0, unknown: false }, runSteps: [], fingerprints: { flow: 'a'.repeat(64), examples: 'b'.repeat(64) },
    failures: [
      { caso: 'a.pdf', paso: 'leer', error: 'bad-answer: the answer is not valid JSON' },
      { caso: 'b.pdf', paso: 'comparar', error: 'exit: the step ended with code 1' },
    ],
  };
  const text = trialText({ t, lang: 'en', report, recorded: true, models: {} });
  assert.match(text, /a\.pdf: step «leer» failed: bad-answer[^\n]*slip of the model, not of the flow/);
  assert.doesNotMatch(text.split('\n').find((l) => l.includes('b.pdf'))!, /slip/);
});

test('the guide says `anteriores` in entrada.json is two numbers and the list is only in anteriores.jsonl', async () => {
  const g = await flowGuide('guide');
  assert.match(g, /\*\*Only this file is a list:\*\*\s+`anteriores` in `entrada\.json` is two numbers/);
  assert.match(g, /\{"filas": 3, "omitidas": 0\}/, 'what entrada.json brings, exactly');
  assert.match(g, /breaks on the second run/, 'why it matters on the second run');
});

test('the brakes of salida/ say how a file is written by `escritura`, never that a run never overwrites', async () => {
  const g = await flowGuide('guide');
  assert.match(g, /`"mismo"` is replaced each run, Battuta keeping the earlier versions;\s+`"nuevo"`, one per run, dated .*; `"por_caso"`, one per case;/);
  assert.doesNotMatch(g, /never overwrites: each run leaves a new file/);
});
