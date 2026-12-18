import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatItem } from '../src/shared/chat.ts';
import type { FlowDraftView, ProjectView, SessionSummary } from '../src/shared/api.ts';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * «Nuevo flujo» (tanda 2, «Dibujo junto al chat»): the page before the first message has no form,
 * only the drawing that is still empty and the box; the session opens with the drawing beside it;
 * the column draws what the server read of the flow (nothing yet, half written, whole); once the
 * session proposes it, the column carries the card itself and the chat's card points to it. Made-up data.
 */

const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/projects/p1/placement': { busyBy: null, existing: [], git: true },
  'POST /api/sessions': { id: 'n1' },
  'GET /api/sessions/n1': { summary: { id: 'n1', projectPath: '/w/tienda', cwd: '/w/tienda' } },
});

const { appState, route, routeId, routeQuery, t } = await import('../web/src/store.ts');
const { projects, chats } = await import('../web/src/sessions.ts');
const { routinesView, routinesLoaded } = await import('../web/src/routines.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { NewPiece } = await import('../web/src/screens/automate-new.tsx');
const { FlowDraftColumn, drawnSession } = await import('../web/src/components/flow-draft/index.ts');
const { drawingAsked } = await import('../web/src/components/flow-draft/state.ts');
const { FlowProposalCard } = await import('../web/src/components/chat/FlowProposalCard.tsx');

const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await settle(); }); };
const project: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 5 };
const session = { id: 's1', status: 'open', projectPath: '/w/tienda', cwd: '/w/tienda' } as SessionSummary;
const item: Extract<ChatItem, { kind: 'proposal' }> = {
  kind: 'proposal', id: 'p1', status: 'waiting',
  routine: { name: 'Partes por cliente', kind: 'flow', flujo: 'partes', schedule: '0 17 * * 5' },
};

const half: FlowDraftView = {
  sketch: {
    flow: 'partes', ready: false, noun: { one: 'parte', many: 'partes' },
    steps: [
      { id: 'repartir', kind: 'code', split: true, explica: 'Uno por parte de la semana. <img src="x">' },
      { id: 'leer', kind: 'ai', explica: 'Saca cliente, fecha y horas.', ai: { mode: 'read', model: null, service: null } },
    ],
  },
};

async function column(view: FlowDraftView): Promise<void> {
  server.routes['GET /api/routines/session-flow/s1'] = view;
  await act(async () => { render(null, box); });
  await act(async () => { render(h(FlowDraftColumn, { session, card: (i: typeof item) => h('p', { class: 'the-card' }, i.id) }), box); });
  await flush();
}

beforeEach(async () => {
  await act(async () => { render(null, box); });
  appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: { profile: 'office', start: 'office', on: ['routines'], ask: false } });
  projects.value = [project];
  chats.value = {};
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
  routinesLoaded.value = true;
  drawnSession.value = null;
  server.calls.length = 0;
});

describe('«Nuevo flujo»', () => {
  it('before the first message: the drawing still empty and the box, no form; the session opens with the drawing', async () => {
    route.value = 'flows';
    routeId.value = 'new';
    routeQuery.value = new URLSearchParams('project=p1');
    await act(async () => { render(h(NewPiece, { kind: 'flow' }), box); });
    await flush();
    assert.match(text(box), new RegExp(tr('flows.draft.emptyTitle')));
    assert.ok(text(box).includes(tr('flows.draft.newLead')));
    assert.equal(box.querySelector('.ds-canvas-bar'), null, 'no Vista · Editar tabs');
    assert.ok(![...box.querySelectorAll('button')].some((b) => text(b) === tr('automate.newHand')), 'nothing to fill in by hand');
    assert.equal(box.querySelector('form'), null, 'no form');
    const area = box.querySelector<HTMLTextAreaElement>('.an-chat textarea')!;
    await act(async () => { area.value = 'Cada viernes, un Word por cliente'; area.dispatchEvent(new Event('input', { bubbles: true })); });
    await flush();
    await act(async () => { box.querySelector<HTMLButtonElement>('.bt-create-btn')!.click(); });
    await flush();
    const sent = server.to('POST /api/sessions')[0]!.body as { text: string; automate?: string; cwd: string };
    assert.deepEqual([sent.text, sent.automate, sent.cwd], ['Cada viernes, un Word por cliente', 'flow', '/w/tienda']);
    assert.equal(location.hash, '#/session/n1?from=flows', 'its chat, with Flujos as origin: the drawing goes beside it');
  });

  it('the column: empty at first, then the steps as they are written, then ready; the flow\'s words as text', async () => {
    await column({ sketch: null });
    assert.match(text(box), new RegExp(tr('flows.draft.emptyTitle')));
    await column(half);
    assert.ok(text(box).includes(tr('flows.draft.writing')));
    assert.match(text(box), /Uno por parte de la semana/);
    assert.match(text(box), /Saca cliente, fecha y horas/);
    assert.match(text(box), /partes/);
    assert.equal(box.querySelector('img'), null, 'what the flow says is painted as text');
    await column({ sketch: { flow: 'partes', ready: false, steps: [], noun: null } });
    assert.ok(text(box).includes(tr('flows.draft.writingNone')));
    await column({ sketch: { ...half.sketch!, ready: true } });
    assert.ok(text(box).includes(tr('flows.draft.ready')));
    assert.ok(server.to('GET /api/routines/session-flow/s1').length >= 4, 'read from the server, never run here');
  });

  it('once proposed: the column carries the card, and the chat\'s card only points to it and opens it', async () => {
    chats.value = { s1: [item] };
    await column({ sketch: null });
    assert.equal(text(box.querySelector('.the-card')), 'p1', 'the proposal\'s card in the column');
    const reads = server.to('GET /api/routines/session-flow/s1').length;
    assert.equal(reads, 0, 'the card reads the flow itself: the drawing stops reading');

    // The chat's card, with the drawing on screen: a pointer, with «Ver el dibujo».
    drawnSession.value = 's1';
    await act(async () => { render(h(FlowProposalCard, { item, sessionId: 's1' }), box); });
    await flush();
    assert.ok(text(box).includes(tr('flows.draft.inDrawing')));
    assert.equal(box.querySelector('input[type="checkbox"]'), null, 'no fichas nor box in the chat');
    const before = drawingAsked.value.seq;
    const see = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('flows.draft.see'))!;
    await act(async () => { see.click(); });
    assert.deepEqual(drawingAsked.value, { sessionId: 's1', seq: before + 1 });

    // Another session's drawing, or none: the chat keeps the whole card.
    drawnSession.value = 'otra';
    server.routes['GET /api/routines/proposals/p1/flow'] = new Response(null, { status: 500 });
    await act(async () => { render(null, box); });
    await act(async () => { render(h(FlowProposalCard, { item, sessionId: 's1' }), box); });
    await flush();
    assert.ok(!text(box).includes(tr('flows.draft.inDrawing')));
  });
});
