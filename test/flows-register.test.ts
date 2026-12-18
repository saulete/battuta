import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FlowRecords, FlowRegister } from '../src/core/flows/index.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { decisionsCsv } from '../src/server/routes/flow-register.ts';
import { tempDir } from './helpers.ts';
import {
  ANA, BOB, ROUTINE, addInvoices, flowsOn, routineAt, stateFiles, stateFlow, stateScripts, versionOf, writeStateFlow,
} from './support/flows-state.ts';
import { fakeAi } from './support/flows.ts';
import { openStore } from './support/flows-state.ts';

/**
 * The register of a flow routine's runs (spec 6, «El estado guardado de un flujo», P9b): a run with
 * invoices that ended well, invoices that wait and one that could not be reviewed; its steps with
 * their words, model, cost and time; the decisions with the one each corrects; and another person
 * reads nothing. The rows are made by the real runner and store of P6.
 */

const runStore = async () => {
  const { dir, cleanup } = await tempDir();
  const project = join(dir, 'oficina');
  const opened = openStore({ kind: 'sqlite', file: join(dir, 'store.sqlite') });
  try {
    await writeStateFlow(project);
    await addInvoices(project, [1, 2, 3, 4, 5]);
    const flows = flowsOn(opened.store, {
      ai: fakeAi((req, text) => {
        if (text.includes('Factura 2')) throw new Error('El proveedor no contestó.');
        if (req.step.modo === 'redactar') return { texto: `Nota de la factura ${text.match(/Factura (\d+)/)?.[1]}` };
        return {
          numero: text.match(/Factura (\d+)/)?.[1] ?? null,
          base: Number(text.match(/Base: (.*)/)?.[1]),
          pedido: Number(text.match(/Pedido: (.*)/)?.[1]),
        };
      }, 0.002),
      scripts: {
        ...stateScripts,
        exportar: ({ entrada, anteriores }) => ({
          filas: anteriores.length,
          fecha: entrada.vuelta.fecha,
          hoja: 'facturas-revisadas.csv',
          informe: `informes/informe-${entrada.vuelta.fecha}.md`,
        }),
      },
    });
    const version = await versionOf(project);
    await flows.records!.saveVersion(version, { kind: 'project', id: 'p-oficina' });
    const summary = await flows.runner.start(routineAt(project), { version: version.fingerprint, trigger: 'test' });
    return { dir, project, opened, flows, summary, cleanup };
  } catch (e) {
    await opened.close();
    await cleanup();
    throw e;
  }
};

test('a run with failures and waiting invoices: counts, steps, what it left and who approved what', async () => {
  const { dir, opened, flows, summary, cleanup } = await runStore();
  try {
    const register = new FlowRegister(flows.records!);
    const page = await register.runs(ROUTINE);
    assert.equal(page.total, 1);
    const run = page.runs[0]!;
    assert.equal(run.id, summary.runId);
    assert.equal(run.status, 'done');
    assert.deepEqual(
      { done: run.counts.done, waiting: run.counts.waiting, failed: run.counts.failed },
      { done: 2, waiting: 2, failed: 1 },
      'two ended, two wait for the person, one could not be reviewed',
    );
    assert.deepEqual(run.caseName, { uno: 'factura', varios: 'facturas' });
    assert.equal(run.costUsd > 0, true);
    assert.equal(run.costUnknown, false);

    const detail = await register.run(ROUTINE, summary.runId);
    assert.ok(detail);
    assert.equal(detail.casesTotal, 5);
    assert.equal(detail.cases.length, 5);
    const failed = detail.cases.find((c) => c.name === 'f-002.txt')!;
    assert.equal(failed.status, 'failed');
    assert.equal(failed.failure?.step, 'leer');
    assert.match(failed.failure!.error, /no contestó/);
    const waiting = detail.cases.filter((c) => c.status === 'waiting');
    assert.equal(waiting.length, 2);
    for (const c of waiting) {
      assert.equal(c.card?.status, 'waiting');
      assert.deepEqual(c.card?.salidas.map((s) => s.texto), ['Pedir corrección', 'Aceptar la diferencia']);
    }
    const read = detail.cases.find((c) => c.name === 'f-004.txt')!.steps.find((s) => s.step === 'leer')!;
    assert.equal(read.kind, 'ai');
    assert.equal(read.label, 'Lee la factura.');
    assert.equal(read.model, 'fake/flash');
    assert.equal(read.costUsd, 0.002);
    assert.equal(typeof read.ms, 'number');
    assert.equal(read.input, null, 'the AI step keeps no input: the document is not copied into the register');
    assert.match(read.output ?? '', /"numero":\s*"4"/);
    const compare = detail.cases.find((c) => c.name === 'f-004.txt')!.steps.find((s) => s.step === 'comparar')!;
    assert.equal(compare.kind, 'python');
    assert.equal(compare.model, null);
    assert.equal(compare.costUsd, null);
    assert.match(compare.input ?? '', /f-004\.txt/, 'the fixed step keeps its input summary');
    const approval = detail.cases.find((c) => c.name === 'f-004.txt')!.steps.find((s) => s.step === 'revisar')!;
    assert.equal(approval.kind, 'approval');
    assert.equal(approval.label, 'Te la enseña.');
    assert.deepEqual(detail.steps.map((s) => s.label), ['Rehace la hoja.']);
    assert.deepEqual(detail.left.map((f) => f.name), ['facturas-revisadas.csv', `informes/informe-${detail.date}.md`]);

    const card = waiting[0]!.card!;
    await flows.cards.answer(card.id, { salida: 'pedir_correccion', comment: 'Hablado con el proveedor' });
    const after = await register.run(ROUTINE, summary.runId);
    const decided = after!.cases.find((c) => c.name === waiting[0]!.name)!;
    assert.equal(decided.card?.status, 'decided');
    assert.equal(decided.card?.current?.texto, 'Pedir corrección');
    assert.equal(decided.card?.current?.byName, ANA.name);
    assert.equal(decided.card?.current?.comment, 'Hablado con el proveedor');
    assert.deepEqual([after!.counts.done, after!.counts.waiting], [3, 1], 'the answer counts live');

    const current = decided.card!.current!;
    await flows.cards.change(card.id, { salida: 'aceptar', comment: 'Al final, conforme', replaces: current.id });
    const changed = await register.run(ROUTINE, summary.runId);
    const chain = changed!.cases.find((c) => c.name === waiting[0]!.name)!.card!;
    assert.equal(chain.decisions.length, 2, 'the previous one stays');
    assert.equal(chain.decisions[0]!.texto, 'Pedir corrección');
    assert.equal(chain.decisions[1]!.texto, 'Aceptar la diferencia');
    assert.equal(chain.decisions[1]!.replaces, chain.decisions[0]!.id);
    assert.equal(chain.current?.id, chain.decisions[1]!.id);
    assert.deepEqual([changed!.counts.done, changed!.counts.waiting], [3, 1]);

    const rows = await register.decisions(ROUTINE);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.decision, 'Pedir corrección');
    assert.equal(rows[1]!.decision, 'Aceptar la diferencia');
    assert.deepEqual(rows[1]!.corrects, { decision: 'Pedir corrección', by: ANA.name, at: rows[0]!.at });
    assert.equal(rows[1]!.caseName, waiting[0]!.name);

    const others = new FlowRegister(new FlowRecords(opened.store, BOB));
    assert.deepEqual(await others.runs(ROUTINE), { runs: [], total: 0 }, 'another person finds no run');
    assert.equal(await others.run(ROUTINE, summary.runId), null);
    assert.deepEqual(await others.decisions(ROUTINE), []);
  } finally {
    await opened.close();
    await cleanup();
  }
});

test('an unknown run, a run of another routine and a store without the row: null, never another routine\'s', async () => {
  const { opened, flows, summary, cleanup } = await runStore();
  try {
    const register = new FlowRegister(flows.records!);
    assert.equal(await register.run(ROUTINE, 'not-a-run'), null);
    assert.equal(await register.run('r-otra', summary.runId), null, 'the same run is not read through another routine');
    assert.deepEqual((await register.runs('r-otra')).runs, []);
  } finally {
    await opened.close();
    await cleanup();
  }
});

test('the CSV of decisions: every row with the one it corrects, text never a formula, in either language', () => {
  const at = new Date(2026, 11, 9, 9, 12).getTime();
  const rows = [
    {
      runDate: '2026-12-09', caseName: 'f-0142.pdf', why: 'Diferencia: 24', decision: 'Pedir corrección',
      comment: '=HYPERLINK("https://x","abre")', by: 'Marta', at, corrects: null,
    },
    {
      runDate: '2026-12-09', caseName: 'f-0142.pdf', why: 'Diferencia: 24', decision: 'Aceptar la diferencia',
      comment: 'Al final, "conforme"', by: 'Marta', at: at + 60_000,
      corrects: { decision: 'Pedir corrección', by: 'Marta', at },
    },
  ];
  const es = decisionsCsv(rows, makeT('es'), 'es');
  assert.match(es, /^\ufeff"Ejecución";"Factura";"Qué pasaba";"Decisión";"Comentario";"Quién";"Cuándo";"Corrige a"/);
  assert.match(es, /"'=HYPERLINK\(""https:\/\/x"",""abre""\)"/, 'a comment that looks like a formula stays text');
  assert.match(es, /"Aceptar la diferencia";"Al final, ""conforme"""/);
  assert.match(es, /"Pedir corrección \(Marta, 2026-12-09 09:12\)"/);
  const en = decisionsCsv(rows, makeT('en'), 'en');
  assert.match(en, /^\ufeff"Run","Case","What happened","Decision","Comment","Who","When","Corrects"/);
  assert.match(en, /"Aceptar la diferencia","Al final, ""conforme"""/);
});

test('the CSV of decisions: a cell that starts as a formula, in any column, is text', () => {
  const at = new Date(2026, 11, 9, 9, 12).getTime();
  const starts = ['=1+1', '+34 600', '-24,00', '@SUM(A1)', '\t=1', ' =cmd|x'];
  const rows = starts.map((s) => ({
    runDate: '2026-12-09', caseName: s, why: s, decision: s, comment: s, by: s, at, corrects: { decision: s, by: 'Marta', at },
  }));
  const csv = decisionsCsv(rows, makeT('es'), 'es');
  const cells = csv.replace(/^﻿/, '').split('\r\n').slice(1, -1).flatMap((line) => line.split(';'));
  for (const c of cells) {
    const inner = c.slice(1, -1);
    assert.doesNotMatch(inner, /^\s*[=+\-@]/, `${JSON.stringify(c)} is read as text`);
  }
  for (const s of starts) assert.ok(csv.includes(`"'${s}"`), `${JSON.stringify(s)} keeps its words after the mark`);
});
