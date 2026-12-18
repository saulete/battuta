import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { FlowCardView } from '../src/shared/api.ts';
import type { ProjectView } from '../src/shared/api.ts';
import { fakeServer, failure, nextFrame, settle, stateOf, text, EMPTY_STATE_ROUTES, type Routes } from './web-dom.ts';

/**
 * «Te toca» › the waiting cases of a flow (spec 6): one row per routine that counts one, the sheet
 * with the invoices one by one, every value as text, J/K and the numbers, the focus after a
 * decision, the other tab's 409 and a file that changed since it was reviewed.
 */

const NOW = 1_700_000_000_000;

const project: ProjectView = {
  id: 'p1', path: '/w/demo', name: 'Oficina', exists: true, hidden: false, starred: false,
  worktrees: [], transcripts: 0, lastActivity: NOW,
};

const card = (over: Partial<FlowCardView> = {}): FlowCardView => ({
  id: `k${'a'.repeat(40)}`, routine: 'r-flow', run: 'run-1', caseKey: 'a'.repeat(64), name: 'factura-0142.pdf',
  step: 'revisar', kind: 'approval', status: 'waiting',
  fields: [
    { nombre: 'Número', valor: '0142', cita: 'Factura 0142' },
    { nombre: 'Proveedor', valor: 'Imprenta Sol' },
    { nombre: 'Base', valor: '216,00 €', cita: 'Base imponible: 216,00 €' },
    { nombre: 'Diferencia', valor: '+24,00 €' },
    { nombre: 'Nota', valor: 'La factura 0142 aplica 0,18 € por tarjeta; el pedido P-002 recoge 0,16 €.' },
  ],
  salidas: [
    { id: 'pedir_correccion', texto: 'Pedir corrección' },
    { id: 'aceptar_diferencia', texto: 'Aceptar la diferencia' },
    { id: 'rechazar', texto: 'Rechazar' },
    { id: 'pedir_datos', texto: 'Pedir datos' },
  ],
  failure: null, decision: null, closedReason: null, createdAt: NOW - 60_000,
  noun: { one: 'factura', many: 'facturas' }, routineName: 'Auditoría de facturas', projectPath: '/w/demo',
  ...over,
});

let server!: ReturnType<typeof fakeServer>;
let box!: HTMLDivElement;

const fileRoute = (answer: () => Response = () => new Response(new Uint8Array([37, 80, 68, 70]), { status: 200, headers: { 'content-type': 'application/pdf' } })): Routes => ({
  'GET /api/flows/cards/*': (c: { path: string }) => (c.path.endsWith('/file') ? answer() : failure(404, 'not-found')),
});

async function open(cards: FlowCardView[], routes: Routes = {}): Promise<void> {
  server = fakeServer({ ...EMPTY_STATE_ROUTES, ...fileRoute(), ...routes });
  const { appState, now, route, routeId, tab, routeQuery } = await import('../web/src/store.ts');
  const { projects } = await import('../web/src/sessions.ts');
  const { routinesView } = await import('../web/src/routines.ts');
  const { flowCardsView } = await import('../web/src/flows-cards.ts');
  const { InboxWorkspace } = await import('../web/src/inbox/index.ts');
  const { render, h } = await import('preact');
  const { act } = await import('preact/test-utils');

  now.value = NOW;
  projects.value = [project];
  routinesView.value = {
    routines: [{
      id: 'r-flow', name: 'Auditoría de facturas', projectPath: '/w/demo', kind: 'script', command: ['true'],
      schedule: '0 8 * * *', missed: 'once', notify: 'files', paused: false, createdAt: NOW - 86_400_000, lastCheck: NOW, next: NOW + 3_600_000, runs: [],
    }],
    scheduled: [], proposals: [], attention: [], later: [],
  };
  flowCardsView.value = { cards, total: cards.length };
  appState.value = stateOf({
    lang: 'es', theme: 'light', ready: ['claude-code'],
    modules: { profile: 'office', start: 'office', on: ['yourTurn', 'routines', 'projects', 'settings'], ask: false },
    ui: { sidebar: { collapsed: false, width: 216 }, context: { width: 280 }, keys: { letters: true }, pins: [], recents: { hours: 20 }, skin: { id: 'warm' } },
  });
  route.value = 'your-turn';
  routeId.value = null;
  tab.value = 'chat';
  routeQuery.value = new URLSearchParams();
  location.hash = '#/your-turn';
  box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(InboxWorkspace, {}), box); });
  await settle(4);
}

beforeEach(() => {
  URL.createObjectURL = () => 'blob:http://127.0.0.1/pdf';
  URL.revokeObjectURL = () => {};
});

afterEach(async () => {
  const { render } = await import('preact');
  if (box) {
    render(null, box);
    box.remove();
  }
});

const row = (needle: string): HTMLButtonElement => {
  const b = [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox .ds-row')].find((x) => text(x).includes(needle));
  assert.ok(b, `row ${needle}`);
  return b;
};

const click = async (el: Element): Promise<void> => {
  const { act } = await import('preact/test-utils');
  await act(async () => { (el as HTMLElement).click(); });
  await settle(4);
};

describe('FlowCasesDetail', () => {
  it('one row per routine counts one; the sheet shows the facts, their quotes and the invoice, all as text', async () => {
    const first = card({
      fields: [
        ...card().fields,
        { nombre: '<b>Prueba</b>', valor: '<img src=x onerror=alert(1)> y [enlace](https://example.com)' },
      ],
    });
    const second = card({ id: `k${'b'.repeat(40)}`, fields: [{ nombre: 'Número', valor: '0151' }, { nombre: 'Proveedor', valor: 'Papelera Surcalma' }] });
    await open([first, second]);
    const { turnOf } = await import('../web/src/sessions.ts');
    assert.equal(turnOf(null).count.waiting, 1, 'the row counts one, not its two invoices');
    assert.match(text(row('Auditoría de facturas')), /2 facturas esperan tu decisión/);

    await click(row('Auditoría de facturas'));
    await settle(10);
    await nextFrame();
    const detail = box.querySelector('.bt-turn-detail');
    assert.ok(detail);
    assert.match(text(detail), /0142 · Imprenta Sol/);
    assert.match(text(detail), /Base imponible: 216,00 €/);
    assert.match(text(detail), /La factura 0142 aplica 0,18 €/);
    assert.match(text(detail), /<img src=x onerror=alert\(1\)> y \[enlace\]\(https:\/\/example\.com\)/);
    assert.equal(detail.querySelector('img'), null, 'a field with an image is text');
    assert.equal(detail.querySelector('.flow-case-facts a'), null, 'a Markdown link is text');
    assert.equal(detail.querySelector('.flow-case-facts b'), null, 'a field name with HTML is text');
    assert.match(text(detail), /Pedir corrección/);
    assert.ok(detail.querySelector('.flow-case-pdf iframe'), 'the invoice is at sight on a computer');
    assert.ok([...detail.querySelectorAll<HTMLButtonElement>('.flow-case-pdf button')].some((b) => text(b) === 'Abrir en otra pestaña'), 'and opens bigger in a tab');
    const area = detail.querySelector('textarea')!;
    const outputs = detail.querySelector('.flow-case-decide')!;
    assert.ok(area.compareDocumentPosition(outputs) & Node.DOCUMENT_POSITION_FOLLOWING, 'the comment comes before the outputs: choosing saves at once');
    assert.match(text(detail), /J \/ K para pasar/, 'the keys are told on a computer');
  });

  it('a decision takes its card out, the row drops, and the focus goes to the next invoice', async () => {
    const first = card();
    const second = card({ id: `k${'b'.repeat(40)}`, name: 'factura-0151.pdf', fields: [{ nombre: 'Número', valor: '0151' }, { nombre: 'Proveedor', valor: 'Papelera Surcalma' }] });
    await open([first, second], { 'POST /api/flows/cards/*': () => card({ ...first, status: 'decided' }) });
    await click(row('Auditoría de facturas'));
    await nextFrame();
    const area = box.querySelector<HTMLTextAreaElement>('.bt-turn-detail textarea')!;
    area.value = 'hablado con el proveedor';
    area.dispatchEvent(new InputEvent('input', { bubbles: true }));
    await click([...box.querySelectorAll<HTMLButtonElement>('.flow-case-decide button')].find((b) => text(b) === 'Pedir corrección')!);
    await nextFrame();
    const calls = server.to('POST /api/flows/cards/k' + 'a'.repeat(40) + '/answer');
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]!.body, { salida: 'pedir_correccion', comment: 'hablado con el proveedor' });
    assert.match(text(box.querySelector('.bt-turn-detail')), /0151 · Papelera Surcalma/);
    assert.equal(document.activeElement, box.querySelector('.flow-case'), 'the next invoice takes the focus');
    assert.match(text(row('Auditoría de facturas')), /1 factura espera tu decisión/);
  });

  it('another tab decided it: 409 in words, the card leaves, and the next one is shown', async () => {
    const first = card();
    const second = card({ id: `k${'b'.repeat(40)}`, name: 'factura-0151.pdf', fields: [{ nombre: 'Número', valor: '0151' }, { nombre: 'Proveedor', valor: 'Papelera Surcalma' }] });
    await open([first, second], { 'POST /api/flows/cards/*': () => failure(409, 'already-decided') });
    await click(row('Auditoría de facturas'));
    await click([...box.querySelectorAll<HTMLButtonElement>('.flow-case-decide button')].find((b) => text(b) === 'Pedir corrección')!);
    assert.match(text(box.querySelector('.bt-turn-detail')), /ya se decidió en otra pestaña/);
    assert.match(text(box.querySelector('.bt-turn-detail')), /0151 · Papelera Surcalma/);
  });



  it('the last invoice decided in another tab leaves the sheet with a close', async () => {
    await open([card()], { 'POST /api/flows/cards/*': () => failure(409, 'already-decided') });
    await click(row('Auditoría de facturas'));
    await click([...box.querySelectorAll<HTMLButtonElement>('.flow-case-decide button')].find((b) => text(b) === 'Pedir corrección')!);
    const detail = box.querySelector('.bt-turn-detail')!;
    assert.match(text(detail), /ya se decidió en otra pestaña/);
    assert.match(text(detail), /No queda nada por decidir/);
    const close = [...detail.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Cerrar')!;
    await click(close);
    await nextFrame();
    assert.ok(box.querySelector('.bt-today'), 'the empty sheet closes and the cover is back');
    assert.equal(box.querySelector('.flow-case-body'), null, 'no flow sheet is left');
  });

  it('why the case is here, first: the flow\'s «Motivo» on top and not among the facts; «sends nothing» at the foot', async () => {
    await open([card({ fields: [
      { nombre: 'Motivo', valor: 'La factura dice 240,00 €; el pedido, 216,00 €: 24,00 € de más.' },
      { nombre: 'Número', valor: '0142' },
      { nombre: 'Proveedor', valor: 'Imprenta Sol' },
    ] })]);
    await click(row('Auditoría de facturas'));
    await settle(10);
    const detail = box.querySelector('.bt-turn-detail')!;
    const reason = detail.querySelector('.flow-case-reason');
    assert.equal(text(reason), 'La factura dice 240,00 €; el pedido, 216,00 €: 24,00 € de más.');
    assert.equal(detail.querySelector('.flow-case')!.firstElementChild, reason, 'before the facts');
    assert.deepEqual([...detail.querySelectorAll('.flow-case-fact dt')].map(text), ['Número', 'Proveedor'], 'not repeated as a fact');
    assert.equal(detail.querySelector('.ds-banner'), null, 'no box on top just to say it sends nothing');
    assert.match(text(detail), /Battuta apunta lo que decides y no envía nada\. Al elegir, pasa al siguiente/);
  });

  it('only the field named «Motivo» goes on top: another «Motivo de…» stays a fact, and an empty one leaves no line', async () => {
    await open([card({ fields: [
      { nombre: 'Motivo', valor: null },
      { nombre: 'Motivo de devolución', valor: 'Rota' },
      { nombre: 'Número', valor: '0142' },
    ], salidas: [{ id: 'alta', texto: 'Darla de alta', tools: ['odoo__create'] }, { id: 'no', texto: 'No' }] })]);
    await click(row('Auditoría de facturas'));
    await settle(10);
    const detail = box.querySelector('.bt-turn-detail')!;
    assert.equal(detail.querySelector('.flow-case-reason'), null, 'an empty Motivo is no headline');
    assert.deepEqual([...detail.querySelectorAll('.flow-case-fact dt')].map(text), ['Motivo de devolución', 'Número'], 'nothing is lost');
    assert.match(text(detail.querySelector('.ds-banner')), /hace algo fuera de este equipo/, 'what changes outside is said on top');
    assert.doesNotMatch(text(detail), /no envía nada/, 'and the foot does not say it sends nothing');
  });

  it('on a phone the invoice is a button, not a frame', async () => {
    const before = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...before(query), matches: /max-width/.test(query) })) as typeof window.matchMedia;
    try {
      await open([card()]);
      await click(row('Auditoría de facturas'));
      await settle(10);
      await nextFrame();
      const detail = box.querySelector('.bt-turn-detail')!;
      assert.ok([...detail.querySelectorAll<HTMLButtonElement>('button')].some((b) => text(b) === 'Ver el documento'), 'the invoice opens from its button');
      assert.equal(detail.querySelector('.flow-case-pdf iframe'), null, 'no PDF frame on a phone');
      assert.doesNotMatch(text(detail), /J \/ K/, 'no keys to tell on a phone');
    } finally {
      window.matchMedia = before;
    }
  });

  it('an invoice that could not be reviewed has one way out, in words', async () => {
    const broken = card({
      id: `k${'c'.repeat(40)}`, kind: 'unreviewed', fields: [], salidas: [{ id: 'a_mano', texto: '' }],
      failure: { step: '-unreviewed', error: 'the step was cut 3 times', code: 'timeout' },
    });
    await open([broken], { 'POST /api/flows/cards/*': () => card({ ...broken, status: 'decided' }) });
    await click(row('Auditoría de facturas'));
    const detail = box.querySelector('.bt-turn-detail')!;
    assert.match(text(detail), /Revísalo tú/);
    assert.match(text(detail), /La IA no contestó a tiempo/);
    const hand = [...detail.querySelectorAll<HTMLButtonElement>('.flow-case-decide button')].find((b) => text(b) === 'La reviso a mano');
    assert.ok(hand, 'the only way out, in words');
    await click(hand);
    const calls = server.to('POST /api/flows/cards/k' + 'c'.repeat(40) + '/answer');
    assert.deepEqual(calls[0]!.body, { salida: 'a_mano' });
  });

  it('a connector that may have changed something says to check it before trying again', async () => {
    const unsure = card({
      id: `k${'d'.repeat(40)}`, kind: 'unreviewed', fields: [], salidas: [{ id: 'a_mano', texto: '' }],
      failure: { step: 'alta', error: 'unsure: odoo', code: 'unsure' },
    });
    await open([unsure]);
    await click(row('Auditoría de facturas'));
    const detail = box.querySelector('.bt-turn-detail')!;
    assert.match(text(detail), /No se sabe si llegó: compruébalo en odoo antes de repetir\./);
    assert.doesNotMatch(text(detail), /Se intentó tres veces/, 'not the three-runs sentence');
  });

  it('a choice that lets a connector tool run says so before the person chooses', async () => {
    await open([card({ salidas: [{ id: 'alta', texto: 'Darla de alta', tools: ['odoo: create'] }, { id: 'no', texto: 'No' }] })]);
    await click(row('Auditoría de facturas'));
    const detail = box.querySelector('.bt-turn-detail')!;
    assert.match(text(detail), /Si eliges «Darla de alta», se usará odoo: create\./);
    assert.doesNotMatch(text(detail), /Si eliges «No»/, 'a choice that lets nothing run says nothing');
  });

  it('a case of any flow: no invoice words, no «sends nothing» when a choice changes something, and no document pane for a row of a list', async () => {
    await open([card({
      name: 'Gestoría Iborra', noun: { one: 'gestoría', many: 'gestorías' }, routineName: 'Gestorías al CRM',
      fields: [{ nombre: 'Gestoría', valor: 'Gestoría Iborra' }, { nombre: 'Correo', valor: 'info@gestoriaiborra.example' }],
      salidas: [{ id: 'alta', texto: 'Darla de alta', tools: ['crm: create'] }, { id: 'no', texto: 'No' }],
    })], fileRoute(() => failure(404, 'no-file')));
    await click(row('Gestorías al CRM'));
    const detail = box.querySelector('.bt-turn-detail')!;
    assert.doesNotMatch(text(detail), /factura|proveedor|no está en la carpeta/i, 'nothing of the invoice flow');
    assert.doesNotMatch(text(detail), /no envía nada/, 'never «sends nothing» when «Sí» changes something outside');
    assert.match(text(detail), /Alguna respuesta hace algo fuera de este equipo/);
    assert.match(text(detail), /Si eliges «Darla de alta», se usará crm: create\./);
    assert.equal(detail.querySelector('.flow-case-aside'), null, 'a case with no document has no document pane');
    assert.ok(detail.querySelector('.flow-case-split--one'), 'and takes the whole width');
  });

  it('a file changed since it was reviewed is not shown as the proof', async () => {
    await open([card()], fileRoute(() => failure(409, 'file-changed')));
    await click(row('Auditoría de facturas'));
    const detail = box.querySelector('.bt-turn-detail')!;
    assert.match(text(detail), /ha cambiado desde que se revisó/);
    assert.equal(detail.querySelector('.flow-case-pdf iframe'), null, 'the new file is not shown as the reviewed one');
  });

  it('a case that is not a PDF says so instead of a broken viewer', async () => {
    await open([card()], fileRoute(() => failure(415, 'file-not-pdf')));
    await click(row('Auditoría de facturas'));
    const detail = box.querySelector('.bt-turn-detail')!;
    assert.match(text(detail), /no es un PDF/);
    assert.equal(detail.querySelector('.flow-case-pdf iframe'), null);
  });

  it('J and K move through the invoices; a number chooses an output; typing writes the comment', async () => {
    const first = card();
    const second = card({ id: `k${'b'.repeat(40)}`, name: 'factura-0151.pdf', fields: [{ nombre: 'Número', valor: '0151' }, { nombre: 'Proveedor', valor: 'Papelera Surcalma' }] });
    await open([first, second], { 'POST /api/flows/cards/*': () => card({ ...first, status: 'decided' }) });
    await click(row('Auditoría de facturas'));
    const key = async (k: string) => {
      const { act } = await import('preact/test-utils');
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });
      await settle(2);
      await nextFrame();
    };
    await key('j');
    assert.match(text(box.querySelector('.bt-turn-detail')), /0151 · Papelera Surcalma/);
    await key('k');
    assert.match(text(box.querySelector('.bt-turn-detail')), /0142 · Imprenta Sol/);
    // A number in a field is the field's, never an answer.
    const area = box.querySelector<HTMLTextAreaElement>('.bt-turn-detail textarea')!;
    area.focus();
    await key('1');
    assert.equal(server.to('POST /api/flows/cards/k' + 'a'.repeat(40) + '/answer').length, 0, 'the number typed in the comment answers nothing');
    area.blur();
    await key('2');
    const calls = server.to('POST /api/flows/cards/k' + 'a'.repeat(40) + '/answer');
    assert.deepEqual(calls.map((c) => c.body), [{ salida: 'aceptar_diferencia' }], 'outside a field, 2 chooses the second output');
  });

  it('with the invoices open, the key legend promises only what acts on them: J and K, and a number per output', async () => {
    await open([card()]);
    await click(row('Auditoría de facturas'));
    const legend = box.querySelector('.bt-inbox-pane .bt-turn-legend');
    assert.ok(legend, 'the legend is there');
    assert.deepEqual([...legend.querySelectorAll('kbd')].map((k) => text(k)), ['J', 'K', '1', '4'], 'no A or D: an invoice has no permission to give');
    const { t } = await import('../web/src/store.ts');
    assert.doesNotMatch(text(legend), new RegExp(t.value('keys.allow')));
    assert.match(text(legend), new RegExp(t.value('keys.chooseOutput')));
  });
});
