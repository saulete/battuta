import './web-dom.ts';
import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { RoutineView, FlowCardView, FlowRegisterRun, FlowRegisterRunDetail } from '../src/shared/api.ts';

/**
 * The register in a routine's Ejecuciones (P9b): each run with «N bien, M para ti», what it left,
 * who approved what with «Cambiar», and each case with its steps (model, cost, time) and its input
 * and output folded under «Detalles» — always as text: a picture or a link written in a step's
 * output is shown as written and requests nothing. A decision changed in another tab says so.
 */

const PRINT = 'a'.repeat(64);

const run1: FlowRegisterRun = {  id: 'run1', date: '2026-12-09', startedAt: new Date(2026, 11, 9, 8, 0).getTime(), endedAt: new Date(2026, 11, 9, 8, 3).getTime(),
  status: 'done', counts: { done: 2, waiting: 1, failed: 1, repeated: 0, seen: 0, recent: 0, left: 0 },
  costUsd: 0.004, costUnknown: false, error: null, trigger: 'test', caseName: { uno: 'factura', varios: 'facturas' },
};

const decision = (over: Record<string, unknown>) => ({
  id: 'k2.1', seq: 1, salida: 'aceptar_diferencia', texto: 'Aceptar la diferencia', comment: null,
  by: 'local', byName: 'Marta', at: new Date(2026, 11, 9, 9, 14).getTime(), replaces: null, ...over,
});

const detail = (changed = false): FlowRegisterRunDetail => ({
  ...run1,
  version: { name: 'facturas', print: 'v1', acceptedBy: 'local', acceptedAt: 1, enclosed: true },
  left: [{ name: 'facturas-revisadas-2026-12-09-0930.csv', folder: '' }, { name: 'informe-2026-12-09.md', folder: 'informes' }, { name: 'gen-9001.pdf', folder: 'Facturas', moved: true }],
  nothing: null,
  steps: [{
    id: 'a-run', step: 'exportar', label: 'Rehace la hoja.', kind: 'python', attempt: 1, status: 'ok',
    input: '{"vuelta":"run1"}', output: JSON.stringify({ hoja: 'facturas-revisadas.csv', informe: 'informes/informe-2026-12-09.md' }), outputCut: false,
    error: null, model: null, tokens: null, costUsd: null, costUnknown: false, ms: 400, startedAt: run1.startedAt + 1000, endedAt: run1.startedAt + 1400,
  }],
  cases: [
    {
      key: 'c1', name: 'gen-9001.pdf', status: 'done', failure: null, failedRuns: 0, result: { base: 240 }, card: null,
      steps: [{
        id: 'a1', step: 'leer', label: 'Lee la factura.', kind: 'ai', attempt: 1, status: 'ok',
        input: null, output: JSON.stringify({ base: 240, nota: '<img src="https://example.com/x.png"> ![foto](https://example.com/y.png) [enlace](https://example.com)' }),
        outputCut: false, error: null, model: 'fake/flash', tokens: 120, costUsd: 0.0006, costUnknown: false, ms: 2010, startedAt: 1, endedAt: 2,
      }],
    },
    {
      // Decided: the case is closed (done), and its card says what was chosen.
      key: 'c2', name: 'gen-9002.pdf', status: 'done', failure: null, failedRuns: 0, result: { base: 264, diferencia: 24 },
      card: {
        id: 'k2', kind: 'approval', status: 'decided',
        fields: [{ nombre: 'Base', valor: '264,00 €' }, { nombre: 'Diferencia', valor: 24 }],
        salidas: [{ id: 'pedir_correccion', texto: 'Pedir corrección' }, { id: 'aceptar_diferencia', texto: 'Aceptar la diferencia' }],
        failure: null, closedReason: null,
        decisions: changed
          ? [decision({}), decision({ id: 'k2.2', seq: 2, salida: 'pedir_correccion', texto: 'Pedir corrección', comment: 'Hablar con Imprenta Sol', at: new Date(2026, 11, 9, 9, 20).getTime(), replaces: 'k2.1' })]
          : [decision({})],
        current: changed
          ? decision({ id: 'k2.2', seq: 2, salida: 'pedir_correccion', texto: 'Pedir corrección', comment: 'Hablar con Imprenta Sol', at: new Date(2026, 11, 9, 9, 20).getTime(), replaces: 'k2.1' })
          : decision({}),
      },
      steps: [{
        id: 'a2', step: 'comparar', label: 'La compara con su pedido.', kind: 'python', attempt: 1, status: 'ok',
        input: '{"caso":{"nombre":"gen-9002.pdf"}}', output: '{"base":264,"diferencia":24,"hechos":{"diferencia":"+24,00 €"}}', outputCut: false,
        error: null, model: null, tokens: null, costUsd: null, costUnknown: false, ms: 30, startedAt: 3, endedAt: 4,
      }],
    },
    {
      key: 'c4', name: 'gen-9004.pdf', status: 'waiting', failure: null, failedRuns: 0, result: { base: 150 },
      card: {
        id: 'k4', kind: 'approval', status: 'waiting',
        fields: [{ nombre: 'Proveedor', valor: 'Talleres Bermejal' }, { nombre: 'Base', valor: '150,00 €' }],
        salidas: [{ id: 'pedir_correccion', texto: 'Pedir corrección' }, { id: 'aceptar_diferencia', texto: 'Aceptar la diferencia' }],
        failure: null, closedReason: null, decisions: [], current: null,
      },
      steps: [],
    },
    {
      // Could not be reviewed, then reviewed by hand: its only output has no words of the flow's own.
      key: 'c5', name: 'gen-9005.pdf', status: 'done', failure: null, failedRuns: 3, result: null,
      card: {
        id: 'k5', kind: 'unreviewed', status: 'decided', fields: [], salidas: [{ id: 'a_mano', texto: '' }],
        failure: { step: 'leer', error: 'El proveedor no contestó.' }, closedReason: null,
        decisions: [decision({ id: 'k5.1', salida: 'a_mano', texto: '' })], current: decision({ id: 'k5.1', salida: 'a_mano', texto: '' }),
      },
      steps: [],
    },
    {
      key: 'c3', name: 'gen-9003.pdf', status: 'failed', failure: { step: 'leer', error: 'El proveedor no contestó.' }, failedRuns: 1, result: null, card: null,
      steps: [{
        id: 'a3', step: 'leer', label: 'Lee la factura.', kind: 'ai', attempt: 1, status: 'failed',
        input: null, output: null, outputCut: false, error: 'El proveedor no contestó.', model: 'fake/flash', tokens: null, costUsd: 0.0006, costUnknown: false, ms: 3000, startedAt: 5, endedAt: 6,
      }],
    },
  ],
  casesTotal: 4,
});

let changed = false;
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': { delivered: [], suggested: [], projects: [] },
  'GET /api/flows/routines/r1/runs': { runs: [run1], total: 1 },
  'GET /api/flows/routines/r1/runs/run1': () => detail(changed),
  'GET /api/flows/routines/r1/decisions.csv': () => new Response('\ufeff"Ejecución";"Factura"\r\n', { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': "attachment; filename*=UTF-8''decisiones-2026-12-10.csv" } }),
  'POST /api/flows/cards/k2/change': () => { changed = true; return { decision: { id: 'k2.2' } }; },
});

const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { LocalRuns } = await import('../web/src/screens/routines/index.ts');
const { useFlowRuns } = await import('../web/src/screens/routines/flow-runs.tsx');

const tr = (k: Parameters<typeof t.value>[0], v?: Parameters<typeof t.value>[1]) => t.value(k, v);
const box = document.createElement('div');
document.body.append(box);
const draw = async (vnode: Parameters<typeof render>[0]) => {
  await act(async () => { render(vnode, box); });
  await act(() => settle(8));
};
after(async () => {
  await act(async () => { render(null, box); });
  box.remove();
});

const click = async (el: Element | null | undefined) => {
  assert.ok(el, 'the element is there');
  await act(async () => { (el as HTMLElement).click(); });
  await act(() => settle(10));
};

const routine = (over: Partial<RoutineView> = {}): RoutineView => ({
  id: 'r1', name: 'Auditoría de facturas', projectPath: '/w/facturas', kind: 'ai', prompt: 'Revisa facturas.',
  schedule: '0 8 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [], ...over,
});

// The latest run opens on its own: «openRun» only opens it if it is not open yet.
const openRun = async () => {
  const fold = box.querySelector('.fr-run .ds-sheet-fold');
  if (fold?.getAttribute('aria-expanded') !== 'true') await click(fold);
  else await act(() => settle(10));
};
// «Qué hizo, paso a paso» is folded in the run: opened first, then the case.
const openCase = async (name: string) => {
  const cases = [...box.querySelectorAll('.fr-fold')].find((x) => text(x.querySelector('.ds-sheet-head'))?.startsWith(tr('flows.register.caseTitle')));
  const casesFold = cases?.querySelector('.ds-sheet-fold');
  if (casesFold && casesFold.getAttribute('aria-expanded') !== 'true') await click(casesFold);
  const sheet = [...box.querySelectorAll('.fr-case')].find((x) => text(x.querySelector('.fr-case-title'))?.startsWith(name))!;
  await click(sheet.querySelector('.ds-sheet-fold'));
};

describe('the register in Ejecuciones', () => {
  beforeEach(async () => {
    await act(async () => { render(null, box); });
    changed = false;
    appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: ['routines', 'deliverables'], ask: false } });
    location.hash = '#/routines/r-r1';
    server.calls.length = 0;
    // The register and the flow of the tests before: a running run of one test is not the next one's.
    server.routes['GET /api/flows/routines/r1/runs'] = { runs: [run1], total: 1 };
    server.routes['GET /api/flows/routines/r1/runs/run1'] = () => detail(changed);
    delete server.routes['GET /api/flows/routines/r1/runs/run-live'];
    delete server.routes['GET /api/routines/r1/flow'];
    server.routes['POST /api/flows/cards/k2/change'] = () => { changed = true; return { decision: { id: 'k2.2' } }; };
    const { flowCardsView } = await import('../web/src/flows-cards.ts');
    flowCardsView.value = null;
    Object.defineProperty(URL, 'createObjectURL', { value: () => 'blob:test', configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: () => {}, configurable: true });
    HTMLAnchorElement.prototype.click = function click() {};
  });

  it('a run with what went well, what waits and a failure; its decisions with «Cambiar» and «Descargar la hoja»', async () => {
    await draw(h(LocalRuns, { r: routine() }));
    const section = box.querySelector('.fr-runs')!;
    assert.ok(section, 'the flow runs are in the tab');
    assert.match(text(section), /4 facturas/);
    assert.match(text(section), new RegExp(tr('flows.register.good', { n: 2 })));
    assert.match(text(section), new RegExp(tr('flows.register.forYou', { n: 1 })));
    assert.match(text(section), new RegExp(tr('flows.register.unreviewed', { n: 1 })));
    const downloads = [...section.querySelectorAll<HTMLButtonElement>('button')].filter((b) => text(b) === tr('flows.register.download'));
    assert.equal(downloads.length, 1, 'the decisions of the whole flow, once');
    assert.equal(section.querySelector('.fr-run')!.contains(downloads[0]!), false, 'not on a run: it is not one run\'s sheet');
    assert.equal(box.querySelector('.fr-run .ds-sheet-fold')!.getAttribute('aria-expanded'), 'true', 'the latest run is open: what it left is in sight');
    await openRun();
    assert.equal(text(box.querySelector('.fr-run .fr-block .fr-h3')), tr('flows.register.leftTitle'), 'what it left comes first');
    const left = [...section.querySelectorAll('.fr-files li')].map(text);
    assert.deepEqual(left, [
      `facturas-revisadas-2026-12-09-0930.csv ${tr('flows.register.leftInChosen')}`,
      `informe-2026-12-09.md ${tr('flows.register.leftInFolder', { folder: 'informes' })}`,
      `gen-9001.pdf ${tr('flows.register.leftMovedTo', { folder: 'Facturas' })}`,
    ], '«Dejó»: one line per file, its name and the subfolder of the chosen folder it went to');
    assert.match(text(section), /Costó/);
    assert.match(text(section), /0,004/);
    const decisions = section.querySelector('.fr-decisions')!;
    assert.match(text(decisions), /gen-9002\.pdf/);
    const facts = (root: Element) => [...root.querySelectorAll('dl .rt-fact')].map((f) => [text(f.querySelector('dt')), text(f.querySelector('dd'))]);
    assert.deepEqual(facts(decisions), [['Base', '264,00 €'], ['Diferencia', '+24,00']], 'each field as label and value, a difference with its sign');
    assert.match(text(decisions), /Aceptar la diferencia/);
    assert.doesNotMatch(text(decisions), /gen-9004\.pdf/, 'what still waits is not under who approved what');
    const waiting = section.querySelector('.fr-waiting')!;
    assert.ok(waiting, 'what waits has its own place');
    assert.match(text(waiting), new RegExp(tr('flows.register.waitingTitle')));
    assert.match(text(waiting), /gen-9004\.pdf/);
    assert.deepEqual(facts(waiting), [['Proveedor', 'Talleres Bermejal'], ['Base', '150,00 €']]);
    const toTurn = waiting.querySelector<HTMLAnchorElement>('a[href*="your-turn"]');
    assert.ok(toTurn, 'it leads to Te toca, where it is decided');
    assert.equal(text(toTurn), tr('flows.register.waitingGo'));
    assert.equal(waiting.querySelectorAll('button').length, 0, 'nothing to change before it is decided');
    assert.match(text(decisions), /Marta/);
    const change = [...decisions.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('flows.register.change'));
    assert.ok(change, 'each decision can change');
    assert.equal(section.querySelectorAll('.fr-case').length, 5);
    assert.match(text(section), new RegExp(tr('flows.register.caseFailed')));
    const title = (name: string) => text([...section.querySelectorAll('.fr-case-title')].find((x) => text(x).startsWith(name)));
    assert.match(title('gen-9002.pdf'), new RegExp(tr('flows.register.caseDecided', { salida: 'Aceptar la diferencia' })), 'a decided invoice says what was chosen');
    assert.doesNotMatch(title('gen-9002.pdf'), new RegExp(`${tr('flows.register.caseDone')}$`), 'not «Bien»');
    assert.match(title('gen-9001.pdf'), new RegExp(tr('flows.register.caseDone')));
    assert.match(title('gen-9005.pdf'), new RegExp(tr('flows.register.caseDecided', { salida: tr('flows.register.manualReview') })), '«La reviso a mano» in words, not its id');
    assert.doesNotMatch(title('gen-9005.pdf'), /a_mano/);
  });

  it('only the latest run opens; a count at zero, a run without decisions and the steps stay out of the way', async () => {
    const quiet: FlowRegisterRun = { ...run1, id: 'run0', date: '2026-12-08', startedAt: run1.startedAt - 86_400_000, endedAt: run1.startedAt - 86_000_000, counts: { ...run1.counts, done: 0, waiting: 0, failed: 0 } };
    server.routes['GET /api/flows/routines/r1/runs'] = { runs: [{ ...run1, counts: { ...run1.counts, done: 0 } }, quiet], total: 2 };
    server.routes['GET /api/flows/routines/r1/runs/run1'] = () => ({ ...detail(), cases: detail().cases.filter((c) => !c.card || c.card.status === 'waiting') });
    await draw(h(LocalRuns, { r: routine() }));
    const runs = [...box.querySelectorAll('.fr-run')];
    assert.equal(runs.length, 2);
    assert.equal(runs[0]!.querySelector('.ds-sheet-fold')!.getAttribute('aria-expanded'), 'true', 'the latest, open');
    assert.equal(runs[1]!.querySelector('.ds-sheet-fold')!.getAttribute('aria-expanded'), 'false', 'an older one, folded');
    assert.equal(server.to('GET /api/flows/routines/r1/runs/run0').length, 0, 'and not read until it opens');
    assert.doesNotMatch(text(runs[0]!.querySelector('.ds-sheet-head')), new RegExp(tr('flows.register.good', { n: 0 })), 'no «Hecho: 0»');
    await until(async () => { await act(() => settle(4)); return !!runs[0]!.querySelector('.fr-fold'); }, 'the latest run read');
    assert.equal(box.querySelector('.fr-decisions'), null, 'no «Quién aprobó qué» without decisions');
    const folds = [...runs[0]!.querySelectorAll('.fr-fold > .ds-sheet-head .ds-sheet-fold, .fr-fold .ds-sheet-fold')].filter((b) => b.closest('.fr-case') === null);
    assert.ok(folds.length >= 2, 'the steps and the cases are folds');
    assert.ok(folds.every((b) => b.getAttribute('aria-expanded') === 'false'), 'folded at first');
  });

  it('a step that fails in Python is said in one plain line, with the technical text folded under it', async () => {
    const raw = 'exit: the step ended with code 1: Traceback (most recent call last):\n  File "repartir.py", line 9\nTypeError: string indices must be integers';
    const base = detail();
    server.routes['GET /api/flows/routines/r1/runs/run1'] = () => ({
      ...base, status: 'stopped', error: raw, cases: [],
      steps: [{ ...base.steps[0]!, step: 'repartir', label: 'Hace un caso por cada gestoría.', status: 'failed', output: null, error: raw }],
    });
    await draw(h(LocalRuns, { r: routine() }));
    await openRun();
    const section = box.querySelector('.fr-runs')!;
    const plain = tr('flows.register.failure.step', { step: 'Hace un caso por cada gestoría.', why: tr('flows.register.failure.why.exit') });
    const failures = [...section.querySelectorAll('.fr-failure')];
    assert.equal(failures.length, 2, 'the run\'s reason and its step\'s');
    assert.equal(text(failures[0]!.querySelector('.fr-error')), plain, 'one plain line in the person\'s language, naming the step');
    assert.equal(text(failures[1]!.querySelector('.fr-error')), tr('flows.register.failure.here', { why: tr('flows.register.failure.why.exit') }), 'under the step, without its words again');
    for (const f of failures) {
      const folded = f.querySelector('details.tech-detail');
      assert.ok(folded && !(folded as HTMLDetailsElement).open, 'the technical text is folded');
      assert.equal(text(folded.querySelector('summary')), tr('common.techDetail'));
      assert.match(text(folded.querySelector('pre')), /TypeError: string indices/);
    }
    assert.ok(![...section.querySelectorAll('.fr-error')].some((x) => /Traceback/.test(text(x))), 'never raw Python in a line');
  });

  it('each kind of failure the engine writes has its own plain words, never the generic one', async () => {
    const { failureWords } = await import('../web/src/screens/routines/flow-failure.tsx');
    const generic = tr('flows.register.failure.why.other');
    for (const raw of [
      'input: what the person chose is no longer there', 'no-input: the person has not chosen the file this flow works on',
      'split: salida.json has no list "casos"', 'place: the folder chosen for what the flow leaves is no longer there',
    ]) {
      const { line, detail } = failureWords(raw, 'Reparte la lista.', t.value);
      assert.ok(!line.includes(generic), `${raw.split(':')[0]}: ${line}`);
      assert.ok(!line.includes(raw), 'the engine\'s text stays folded');
      assert.equal(detail, raw);
    }
  });

  it('a routine with steps: the fix the runs show above them, and «Arreglarla» on an open run opens its own session', async () => {
    const bodies: unknown[] = [];
    server.routes['GET /api/routines/r1/flow/hint'] = { hint: { step: 'comparar', label: 'La compara con su pedido.', error: 'leyó 1.284,10 como 1,28', runs: 2, run: 'run1' } };
    server.routes['POST /api/routines/r1/session'] = (c: { body: unknown }) => { bodies.push(c.body); return { sessionId: 's7' }; };
    const flowRoutine = routine({ kind: 'flow', prompt: undefined, flow: { name: 'facturas', version: 'a'.repeat(64) }, runs: [{ id: 'run1', routineId: 'r1', at: run1.startedAt, status: 'ok', recovered: false, seen: true } as RoutineView['runs'][number]] });
    try {
      await draw(h(LocalRuns, { r: flowRoutine }));
      await act(() => settle(10));
      const hint = box.querySelector('.fr-hint')!;
      assert.ok(hint, 'the repeated failure is said');
      assert.match(text(hint), /El paso «La compara con su pedido\.» falló igual en 2 de las últimas ejecuciones/);
      await click([...hint.querySelectorAll('button')].find((b) => text(b) === 'Arreglarla'));
      let dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      assert.match(text(dialog), /los casos que fallaron y el paso donde fallaron/);
      await click([...dialog.querySelectorAll('button')].find((b) => text(b) === 'Arreglarla'));
      assert.deepEqual(bodies.at(-1), { purpose: 'fix', run: 'run1' }, 'after a failure, what was expected is optional');
      assert.match(location.hash, /^#\/session\/s7/);
      location.hash = '#/routines/r-r1';
      await openRun();
      const fix = box.querySelector('.fr-run-fix button')!;
      assert.equal(text(fix), 'Arreglarla');
      assert.ok(fix.classList.contains('ds-btn--danger'), 'a run with a case it could not review is a failure');
      await click(fix);
      dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const field = dialog.querySelector<HTMLTextAreaElement>('textarea')!;
      await act(async () => { field.value = 'el punto de miles'; field.dispatchEvent(new Event('input', { bubbles: true })); });
      await click([...dialog.querySelectorAll('button')].find((b) => text(b) === 'Arreglarla'));
      assert.deepEqual(bodies.at(-1), { purpose: 'fix', run: 'run1', text: 'el punto de miles' });
      assert.equal(server.to('POST /api/routines/r1/change').length, 0, 'never the change of an AI routine');
    } finally {
      delete server.routes['GET /api/routines/r1/flow/hint'];
      location.hash = '#/routines/r-r1';
    }
  });

  it('a case opens its steps: with what, cost and time, and the input and output folded under «Detalles», as text', async () => {
    await draw(h(LocalRuns, { r: routine() }));
    await openRun();
    await openCase('gen-9001.pdf');
    const caseSheet = [...box.querySelectorAll('.fr-case')].find((x) => text(x.querySelector('.fr-case-title'))?.startsWith('gen-9001.pdf'))!;
    const steps = caseSheet.querySelector('.fr-steps')!;
    assert.match(text(steps), /Lee la factura\./);
    assert.match(text(steps), /fake\/flash/);
    assert.match(text(steps), /0,001 \$|0,0006 \$/);
    assert.match(text(steps), /2 s/);
    assert.ok(steps.querySelector('.fr-details'), '«Detalles» is folded');
    const output = text(steps.querySelectorAll('.fr-pre')[1]);
    assert.match(output, /img src=/, 'the markup is text');
    assert.match(output, /example\.com\/x\.png/);
    assert.match(output, /!\[foto\]\(https:\/\/example\.com\/y\.png\)/, 'a Markdown image is text');
    assert.equal(box.querySelectorAll('img').length, 0, 'nothing loads a remote image');
    assert.equal(box.querySelectorAll('a[href^="http"]').length, 0, 'no link is made from a script\u2019s text');
  });

  it('a decision changes with a new line that names the one seen, and the previous stays in view', async () => {
    await draw(h(LocalRuns, { r: routine() }));
    await openRun();
    await click([...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('flows.register.change')));
    const dialog = box.querySelector('.ds-dialog')!;
    assert.ok(dialog);
    assert.match(text(dialog), /gen-9002\.pdf/);
    const select = dialog.querySelector('select')!;
    assert.deepEqual([...select.querySelectorAll('option')].map((o) => text(o)), ['Pedir corrección', 'Aceptar la diferencia']);
    const area = dialog.querySelector('textarea')!;
    await act(async () => {
      (select as HTMLSelectElement).value = 'pedir_correccion';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      (area as HTMLTextAreaElement).value = 'Hablar con Imprenta Sol';
      area.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const form = dialog.querySelector('form')!;
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await settle(10); });
    await act(() => settle(10));
    const sent = server.to('POST /api/flows/cards/k2/change');
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0]!.body, { salida: 'pedir_correccion', comment: 'Hablar con Imprenta Sol', replaces: 'k2.1' });
    assert.equal(box.querySelector('.ds-dialog'), null, 'the dialog closes');
    assert.match(text(box.querySelector('.fr-decisions')), /Pedir corrección/);
    assert.match(text(box.querySelector('.fr-decisions')), /antes:/, 'the decision it corrects stays in view');
  });

  it('a run that is going opens on its own with its live drawing, before anyone presses it', async () => {
    const running: FlowRegisterRun = { ...run1, id: 'run-live', status: 'running', endedAt: null, counts: { done: 1, waiting: 0, failed: 0, repeated: 0, seen: 0, recent: 0, left: 0 } };
    server.routes['GET /api/flows/routines/r1/runs'] = { runs: [running], total: 1 };
    server.routes['GET /api/flows/routines/r1/runs/run-live'] = {
      ...detail(), id: 'run-live', status: 'running', endedAt: null,
      cases: [{ key: 'c1', name: 'gen-9001.pdf', status: 'running', failure: null, failedRuns: 0, result: null, card: null, steps: [{
        id: 'a1', step: 'leer', label: 'Lee la factura.', kind: 'ai', attempt: 1, status: 'ok',
        input: null, output: null, outputCut: false, error: null, model: 'fake/flash', tokens: 120, costUsd: 0.0006, costUnknown: false, ms: 2010, startedAt: 1, endedAt: 2,
      }, {
        id: 'a2', step: 'comparar', label: 'Compara.', kind: 'python', attempt: 1, status: 'running',
        input: null, output: null, outputCut: false, error: null, model: null, tokens: null, costUsd: null, costUnknown: false, ms: null, startedAt: 3, endedAt: null,
      }] }],
      casesTotal: 1,
    };
    server.routes['GET /api/routines/r1/flow'] = {
      flow: 'facturas', print: PRINT, noun: { one: 'factura', many: 'facturas' },
      steps: [{ id: 'leer', kind: 'ai', explica: 'Lee la factura.', ai: { mode: 'read', model: 'fake/flash', service: null } }, { id: 'comparar', kind: 'code', explica: 'Compara con el pedido.' }],
      cases: { folder: 'facturas', pattern: '*.pdf' }, reads: [], writes: [],
      examples: null, enclosure: { hasCode: true, coverage: 'full', needsConfirmation: false, blocked: false },
      acceptance: 'enclosed', acceptedBy: 'local', acceptedAt: 1, draftChanged: false, runs: 'ok',
    };
    await draw(h(LocalRuns, { r: routine({ kind: 'flow', flow: { name: 'facturas', version: PRINT }, runs: [{ id: 'run-live', routineId: 'r1', at: running.startedAt, status: 'running', recovered: false, seen: true }] }) }));
    await until(() => !!box.querySelector('.fr-run-body .fv-live'), 'the live drawing of the running run', 5000);
    const live = box.querySelector('.fr-run-body .fv-live')!;
    assert.ok(live, 'the running run opens by itself');
    assert.match(text(live), /En vivo/);
    assert.match(text(live), /1 ahora/);
    assert.equal(box.querySelectorAll('.fr-run-body [data-flow-step]').length, 2);
  });

  it('the list poll pauses with the tab hidden and stops after three failures in a row', async () => {
    const realSetInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    let beat: (() => void) | null = null;
    let cleared = 0;
    globalThis.setInterval = ((fn: () => void, ms?: number, ...args: unknown[]) => {
      if (ms === 4000) { beat = fn; return 0 as unknown as ReturnType<typeof setInterval>; }
      return realSetInterval(fn, ms, ...args);
    }) as typeof setInterval;
    globalThis.clearInterval = ((id?: number) => { cleared++; return realClearInterval(id); }) as typeof clearInterval;
    const hidden = (value: boolean) => Object.defineProperty(document, 'hidden', { configurable: true, value });
    const Probe = () => h('span', null, useFlowRuns('r1', true).runs?.length ?? -1);
    try {
      server.routes['GET /api/flows/routines/r1/runs'] = { runs: [run1], total: 1 };
      server.calls.length = 0;
      await draw(h(Probe, {}));
      await until(() => text(box) === '1', 'the list of the probe', 5000);
      const reads = () => server.to('GET /api/flows/routines/r1/runs').length;
      const base = reads();
      assert.ok(base > 0);
      assert.ok(beat, 'the list leaves its next read ready');

      hidden(true);
      await act(async () => { (beat as unknown as () => void)(); await settle(4); });
      assert.equal(reads(), base, 'a hidden tab does not read');

      hidden(false);
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await settle(10); });
      assert.equal(reads(), base + 1, 'coming back reads once');

      server.routes['GET /api/flows/routines/r1/runs'] = failure(500, 'boom');
      await act(async () => { (beat as unknown as () => void)(); await settle(10); });
      await act(async () => { (beat as unknown as () => void)(); await settle(10); });
      await act(async () => { (beat as unknown as () => void)(); await settle(10); });
      await until(() => cleared > 0, 'the list to stop after three failures', 5000);
      assert.equal(reads(), base + 4, 'three failures are read, one after another');
    } finally {
      hidden(false);
      globalThis.setInterval = realSetInterval;
      globalThis.clearInterval = realClearInterval;
      await act(async () => { render(null, box); });
    }
  });

  it('a run that ended before it was ever seen going: the list reads again when the routine\'s runs change', async () => {
    const r = (runs: RoutineView['runs']) => routine({ kind: 'flow', runs });
    const row = (id: string, at: number): RoutineView['runs'][number] => ({ id, routineId: 'r1', at, status: 'ok', recovered: false, seen: true });
    await draw(h(LocalRuns, { r: r([row('run1', 1)]) }));
    await until(() => !!box.querySelector('.fr-run'), 'the first run', 5000);
    assert.equal(box.querySelectorAll('.fr-run').length, 1);
    // A second run of one second: the routine's list already says it ended; the register has it too.
    const run2: FlowRegisterRun = { ...run1, id: 'run2', startedAt: run1.startedAt + 60_000 };
    server.routes['GET /api/flows/routines/r1/runs'] = { runs: [run2, run1], total: 2 };
    await draw(h(LocalRuns, { r: r([row('run2', 2), row('run1', 1)]) }));
    await until(() => box.querySelectorAll('.fr-run').length === 2, 'the second run in the list without leaving the tab', 5000);
  });

  it('a decision changed in another tab says so and keeps the dialog open', async () => {
    server.routes['POST /api/flows/cards/k2/change'] = () => failure(409, 'changed-elsewhere');
    await draw(h(LocalRuns, { r: routine() }));
    await openRun();
    await click([...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('flows.register.change')));
    const dialog = box.querySelector('.ds-dialog')!;
    await act(async () => { dialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await act(() => settle(8));
    assert.ok(box.querySelector('.ds-dialog'), 'it stays open to read why');
    assert.match(text(box.querySelector('.ds-dialog .fr-error')), new RegExp(tr('flows.register.changeStale').slice(0, 20)));
  });

  it('«Descargar la hoja» asks for the CSV with the session and saves it with the server\u2019s name', async () => {
    await draw(h(LocalRuns, { r: routine() }));
    let saved: { name: string; href: string } | null = null;
    const original = document.createElement.bind(document);
    (document as { createElement: typeof document.createElement }).createElement = ((tag: string) => {
      const el = original(tag);
      if (tag === 'a') {
        const anchor = el as HTMLAnchorElement;
        anchor.click = () => { saved = { name: anchor.download, href: anchor.href }; };
      }
      return el;
    }) as typeof document.createElement;
    try {
      await click([...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('flows.register.download')));
    } finally {
      (document as { createElement: typeof document.createElement }).createElement = original;
    }
    assert.equal(server.to('GET /api/flows/routines/r1/decisions.csv').length, 1);
    assert.deepEqual(saved, { name: 'decisiones-2026-12-10.csv', href: 'blob:test' });
  });

  it('a run that left nothing for the person says why, in the code step\'s own words', async () => {
    const motivo = 'Ninguna de las candidatas era una gestoría de Valencia.';
    server.routes['GET /api/flows/routines/r1/runs/run1'] = () => ({ ...detail(), left: [], cases: [], nothing: { motivo, last: null } });
    await draw(h(LocalRuns, { r: routine() }));
    await openRun();
    assert.match(text(box), new RegExp(tr('flows.register.nothingReason', { motivo })), 'one plain line, with the motivo the deciding step left');
  });

  it('deciding a case from Ejecuciones takes it out of Te toca too', async () => {
    const flowCard: FlowCardView = {
      id: 'k4', routine: 'r1', run: 'run1', caseKey: 'c4', name: 'gen-9004.pdf', step: 'revisar', kind: 'approval', status: 'waiting',
      fields: [{ nombre: 'Proveedor', valor: 'Talleres Bermejal' }, { nombre: 'Base', valor: '150,00 €' }],
      salidas: [{ id: 'pedir_correccion', texto: 'Pedir corrección' }, { id: 'aceptar_diferencia', texto: 'Aceptar la diferencia' }],
      failure: null, decision: null, closedReason: null, createdAt: 1, noun: { one: 'factura', many: 'facturas' },
      routineName: 'Auditoría de facturas', projectPath: '/w/facturas',
    };
    let decided = false;
    const { flowCardsView } = await import('../web/src/flows-cards.ts');
    flowCardsView.value = { cards: [flowCard], total: 1 };
    server.routes['GET /api/flows/cards'] = () => ({ cards: decided ? [] : [flowCard], total: decided ? 0 : 1 });
    server.routes['GET /api/flows/cards/k4/file'] = () => failure(404, 'no-file');
    server.routes['POST /api/flows/cards/k4/answer'] = () => { decided = true; return { ...flowCard, status: 'decided' }; };
    // The waiting case carries its approval step, where the same card is offered too.
    const base = detail();
    server.routes['GET /api/flows/routines/r1/runs/run1'] = () => ({
      ...base,
      cases: base.cases.map((c) => c.key === 'c4' ? {
        ...c,
        steps: [{
          id: 'a4', step: 'revisar', label: 'Te la enseña.', kind: 'approval', attempt: 0, status: 'ok',
          input: null, output: null, outputCut: false, error: null, model: null, tokens: null, costUsd: null, costUnknown: false, ms: 0, startedAt: 1, endedAt: 1,
        }],
      } : c),
    });
    await draw(h(LocalRuns, { r: routine() }));
    await openRun();
    await openCase('gen-9004.pdf');
    const heads = [...box.querySelectorAll('.flow-cases-embedded .ds-sheet-head .ds-meta')];
    assert.equal(heads.length, 2, 'the card is in the run and in its waiting step');
    for (const head of heads) assert.equal(text(head), 'facturas', 'inside Ejecuciones: the place, without «1 de 1» nor «J / K para pasar»');
    // In Ejecuciones the keys decide nothing: with several runs open, each would take them.
    const { act } = await import('preact/test-utils');
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true })); });
    await settle(4);
    assert.equal(server.to('POST /api/flows/cards/k4/answer').length, 0, 'a number decides nothing from Ejecuciones');
    assert.equal(box.querySelectorAll('.flow-case-decide').length, 2, 'the card is in the run and in its waiting step');
    const buttons = [...box.querySelectorAll<HTMLButtonElement>('.flow-case-decide button')];
    await click(buttons[1]);
    assert.equal(decided, true, 'the same decision call as Te toca');
    await until(() => flowCardsView.value?.cards.some((c) => c.id === 'k4') === false || null, 'the card out of Te toca');
    await until(() => box.querySelectorAll('.flow-case-decide').length === 0 || null, 'the card out of the run and its step');
    assert.equal(server.to('POST /api/flows/cards/k4/answer').length, 1);
  });

  it('«Dejó» says how each file was written, and «Volver a esta versión» puts back the one of that run (the person\'s, «Volver a la tuya»)', async () => {
    const V1 = `k${'1'.repeat(40)}`;
    const V2 = `k${'2'.repeat(40)}`;
    server.routes['GET /api/flows/routines/r1/runs/run1'] = () => ({ ...detail(), left: [
      { name: 'registro.xlsx', folder: '', replaced: true, version: V1, kept: V2 },
      { name: 'informe-2026-12-09-0930.md', folder: '' },
      { name: 'informe-2026-11-01-0930.md', folder: '', trashed: true },
      { name: 'otro-2026-12-09-0930.md', folder: '', apart: true },
    ] });
    let restored = '';
    server.routes[`POST /api/routines/r1/flow/versions/${V1}/restore`] = () => { restored = V1; return { path: 'registro.xlsx', kept: V2 }; };
    server.routes[`POST /api/routines/r1/flow/versions/${V2}/restore`] = () => failure(404, 'version-gone');
    await draw(h(LocalRuns, { r: routine() }));
    await openRun();
    const rows = [...box.querySelectorAll('.fr-files li')];
    assert.match(text(rows[0]), new RegExp(`${tr('flows.register.leftReplaced')}.*${tr('flows.register.leftKeptMine')}`));
    assert.equal(rows[1]!.querySelector('button'), null, 'a file left under a new name has nothing to go back to');
    assert.match(text(rows[2]), new RegExp(tr('flows.register.leftTrashed')));
    assert.match(text(rows[3]), new RegExp(tr('flows.register.leftApart')));
    const buttons = [...rows[0]!.querySelectorAll<HTMLButtonElement>('button')];
    assert.deepEqual(buttons.map(text), [tr('flows.register.restore'), tr('flows.register.restoreMine')]);
    const { toast } = await import('../web/src/toast.ts');
    const reads = server.to('GET /api/flows/routines/r1/runs/run1').length;
    await click(buttons[0]);
    assert.equal(restored, V1);
    assert.equal(toast.value?.text, tr('flows.register.restoredKeptMine'));
    await until(() => server.to('GET /api/flows/routines/r1/runs/run1').length > reads || null, 'the run read again: the person\'s version just kept is offered');
    await click([...box.querySelectorAll('.fr-files li')][0]!.querySelectorAll<HTMLButtonElement>('button')[1]);
    assert.equal(toast.value?.text, tr('flows.register.restoreGone'));
  });
});
