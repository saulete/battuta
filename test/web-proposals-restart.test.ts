import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { proposalMark } from '../src/shared/proposal-cards.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { LibraryView, SessionProposalView, SessionSummary, SkillProposalView } from '../src/shared/api.ts';

/**
 * Proposals after a restart, in the chat: each call to Battuta's propose_* tool is its card,
 * never the raw call that says it waits; the card says how it ended when Battuta knows, «lost»
 * with «Pedir de nuevo» when it was never answered, and only a card of this session's own
 * proposals has buttons. Drawn in jsdom against a fake server.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, go } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { sessionProposals } = await import('../web/src/session-proposals.ts');
const { libraryView } = await import('../web/src/library.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
appState.value = stateOf({ lang: 'es', ready: ['claude-code', 'opencode'] });
const box = document.createElement('div');
document.body.append(box);

const SID = 's1';
const tr = () => t.value;
const library = (proposals: SkillProposalView[]): LibraryView => ({ layers: [], proposals, bridge: { state: 'ok' } as LibraryView['bridge'] });
const call = (id: string, name: string, input: unknown, pid: string | null, isError = false): ChatItem =>
  ({ kind: 'tool', id, name: `mcp__battuta__${name}`, input, running: false, result: { text: isError ? 'not valid' : `The proposal is in front of the user.${pid ? ` ${proposalMark(pid)}` : ''}`, isError } });
const lostChild = (pid: string, name: string): ChatItem => ({ kind: 'session-proposal', id: pid, draft: { prompt: `Haz ${name}`, name }, status: 'waiting', restored: 'transcript' });
const lostSkill = (pid: string, name: string): ChatItem => ({ kind: 'skill-proposal', id: pid, skill: { name, description: 'D', instructions: 'I', replaces: false }, status: 'waiting', restored: 'transcript' });

async function flush() { for (let i = 0; i < 5; i++) await act(async () => { await settle(); }); }
async function open(items: ChatItem[], s: SessionSummary = summaryOf({ id: SID, state: 'idle' })) {
  await act(async () => { render(null, box); });
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items, seq: 1 };
  server.routes['GET /api/library'] = libraryView.value ?? library([]);
  server.routes[`POST /api/sessions/${s.id}/messages`] = {};
  await act(async () => { go('session', s.id); });
  await settle();
  await act(async () => { render(h(SessionPane, { sessionId: s.id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} }), box); });
  await flush();
}
function lists(k: SkillProposalView[] = [], c: SessionProposalView[] = []) {
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
  libraryView.value = library(k);
  sessionProposals.value = c;
}
const card = (id: string) => box.querySelector<HTMLElement>(`[data-proposal-id="${id}"]`);
// A row of the call itself, by its full name (its label is readable now): never there.
const rawCalls = () => [...box.querySelectorAll('.tool-tag, .mono')].filter((e) => /(mcp__battuta__|battuta_)propose_/.test(`${e.textContent ?? ''} ${e.getAttribute('title') ?? ''}`) || /^Propone una (sesión|rutina|skill|receta)$/.test((e.textContent ?? '').trim()));
const askAgain = () => [...box.querySelectorAll<HTMLButtonElement>('button')].filter((b) => text(b) === tr()('session.askAgain'));

test('one never answered comes back as lost, with «Pedir de nuevo» and without the raw call', async () => {
  lists();
  await open([call('t1', 'propose_session', { prompt: 'Haz textos', name: 'textos' }, 'c1'), lostChild('c1', 'textos')]);
  assert.ok(card('c1'));
  assert.match(text(card('c1')!), new RegExp(tr()('session.proposalLost')));
  assert.equal(card('c1')!.querySelector('.ds-btn--primary'), null, 'nothing to launch');
  assert.equal(askAgain().length, 1);
  assert.deepEqual(rawCalls(), [], 'the call that says it waits is not shown');
  assert.equal(box.querySelector('.bt-session-composer-area .ds-banner[role="status"]'), null, 'the line does not count it either');
});

test('one launched before the restart says so, without a button', async () => {
  lists();
  await open([call('t1', 'propose_session', { prompt: 'Uno' }, 'c1'), { kind: 'session-proposal', id: 'c1', draft: { prompt: 'Uno' }, status: 'launched', sessionId: 'child-1', restored: 'transcript' }]);
  assert.match(text(card('c1')!), new RegExp(tr()('sessionProposal.launched')));
  assert.equal(askAgain().length, 0);
});

test('a call from an older Battuta, without a mark: «Ya no espera», no button', async () => {
  lists();
  await open([call('t1', 'propose_session', { prompt: 'De antes' }, null), { kind: 'session-proposal', id: 'old:t1', draft: { prompt: 'De antes' }, status: 'waiting', restored: 'old' }]);
  assert.match(text(card('old:t1')!), new RegExp(tr()('sessionProposal.gone')));
  assert.equal(askAgain().length, 0);
  assert.deepEqual(rawCalls(), []);
});

test('one still in Battuta keeps its buttons, drawn once; a call that failed stays raw', async () => {
  lists([], [{ id: 'c1', sessionId: SID, projectPath: '/w/demo', createdAt: 1, draft: { prompt: 'Haz textos', name: 'textos' } }]);
  await open([
    call('t1', 'propose_session', { prompt: 'Haz textos', name: 'textos' }, 'c1'), lostChild('c1', 'textos'),
    call('t2', 'propose_session', { prompt: 'Mal' }, null, true),
  ]);
  assert.equal(box.querySelectorAll('[data-proposal-id="c1"]').length, 1, 'not again at the end of the chat');
  const launch = card('c1')!.querySelector('.ds-btn--primary');
  assert.ok(launch);
  assert.equal(text(launch), tr()('sessionProposal.launch'));
  // It launches a session: the AI rule's accent and ✦, as «Lanzar» in Te toca.
  assert.ok(launch!.classList.contains('ds-btn--ai') && launch!.querySelector('.ds-ai-icon'), '«Lanzar» with the accent and the ✦');
  assert.ok(card('c1')!.querySelector('.ds-btn--ghost'), '«Descartar», a quiet button');
  assert.equal(askAgain().length, 0);
  assert.equal(rawCalls().length, 1, 'the call that failed');
});

test('with the session that proposed it closed, «Lanzar» is off and says why, by keyboard and touch too', async () => {
  lists([], [{ id: 'c1', sessionId: SID, projectPath: '/w/demo', createdAt: 1, draft: { prompt: 'Haz textos', name: 'textos' } }]);
  await open([call('t1', 'propose_session', { prompt: 'Haz textos', name: 'textos' }, 'c1'), lostChild('c1', 'textos')], summaryOf({ id: SID, state: 'idle', status: 'closed' }));
  const launch = card('c1')!.querySelector<HTMLButtonElement>('.ds-btn--primary');
  assert.ok(launch, '«Lanzar» is there');
  assert.equal(launch!.getAttribute('aria-disabled'), 'true');
  assert.equal(launch!.disabled, false, 'reached, so its reason is heard');
  await act(async () => { launch!.click(); });
  assert.equal(toast.value?.text, tr()('sessionProposal.coordinatorClosed'), 'pressed, it says why');
  assert.deepEqual(server.calls.filter((c) => c.method === 'POST' && /launch|sessions$/.test(c.path)).map((c) => c.path), [], 'nothing launched');
});

test('a mark that names a proposal of another session: no buttons here', async () => {
  lists([], [{ id: 'cx', sessionId: 'other', projectPath: '/w/demo', createdAt: 1, draft: { prompt: 'Ajena' } }]);
  await open([call('t1', 'propose_session', { prompt: 'Ajena' }, 'cx'), lostChild('cx', 'ajena')]);
  assert.equal(card('cx')!.querySelector('.ds-btn--primary'), null);
  assert.equal(box.querySelector('.bt-session-composer-area .ds-banner[role="status"]'), null);
});

test('a recipe in the same run of Battuta: its card, never the raw call next to it', async () => {
  const draft = { name: 'contrato', description: 'Revisa', instructions: '# C', replaces: false, recipe: { title: 'Revisar un contrato', fields: [], needsFiles: false, modelMayUse: false } };
  lists([{ id: 'r1', sessionId: SID, createdAt: 1, draft }]);
  await open([call('t1', 'propose_recipe', { name: 'contrato' }, 'r1'), { kind: 'skill-proposal', id: 'r1', skill: draft, status: 'waiting' }]);
  assert.ok(card('r1'));
  assert.deepEqual(rawCalls(), []);
});

test('«Pedir de nuevo» names every lost proposal of the session, once, and the button stops', async () => {
  lists();
  await open([
    call('t1', 'propose_session', { prompt: 'Haz textos', name: 'textos' }, 'c1'), lostChild('c1', 'textos'),
    call('t2', 'propose_skill', { name: 'resumen' }, 'k1'), lostSkill('k1', 'resumen'),
  ]);
  assert.equal(askAgain().length, 2, 'on each lost card');
  await act(async () => { askAgain()[1]!.click(); });
  await flush();
  const sent = server.to(`POST /api/sessions/${SID}/messages`);
  assert.equal(sent.length, 1);
  const body = sent[0]!.body as { text: string };
  assert.match(body.text, /«textos»/);
  assert.match(body.text, /«\/battuta:resumen»/);
  assert.ok(askAgain().every((b) => b.disabled), 'pressed once');
});

test('«Pedir de nuevo» is not offered while the session works, nor once it was asked', async () => {
  lists();
  const items = [call('t1', 'propose_session', { prompt: 'Haz textos', name: 'textos' }, 'c1'), lostChild('c1', 'textos')];
  await open(items, summaryOf({ id: SID, state: 'running' }));
  assert.equal(askAgain().length, 0, 'working');
  const asked = tr()('session.askAgainOne', { list: '«textos»' });
  await open([...items, { kind: 'user', id: 'u9', text: asked, origin: 'human', pending: false }]);
  assert.equal(askAgain().length, 0, 'already asked');
});

test('«Pedir de nuevo» says what it costs; with no process, that the session reads its whole context again', async () => {
  lists();
  const items = [call('t1', 'propose_session', { prompt: 'Haz textos', name: 'textos' }, 'c1'), lostChild('c1', 'textos')];
  await open(items);
  assert.equal(askAgain()[0]!.getAttribute('data-tip'), tr()('session.askAgainHelp'));
  await open(items, summaryOf({ id: SID, state: 'dormant' }));
  assert.equal(askAgain()[0]!.getAttribute('data-tip'), tr()('session.askAgainHelpDormant'));
});

test('one proposed again later under the same name is not lost, and the message names each once', async () => {
  lists();
  await open([
    call('t1', 'propose_skill', { name: 'resumen' }, 'k1'), lostSkill('k1', 'resumen'),
    call('t2', 'propose_skill', { name: 'resumen' }, 'k2'), { kind: 'skill-proposal', id: 'k2', skill: { name: 'resumen', description: 'D', instructions: 'I2', replaces: false }, status: 'saved', restored: 'transcript' },
    call('t3', 'propose_skill', { name: 'otra' }, 'k3'), lostSkill('k3', 'otra'),
    call('t4', 'propose_skill', { name: 'otra' }, 'k4'), lostSkill('k4', 'otra'),
  ]);
  assert.doesNotMatch(text(card('k1')!), new RegExp(tr()('session.proposalLost')), 'saved later: not lost');
  assert.match(text(card('k1')!), new RegExp(tr()('library.proposal.gone')));
  assert.doesNotMatch(text(card('k3')!), new RegExp(tr()('session.proposalLost')));
  assert.equal(askAgain().length, 1, 'only on the newest «otra»');
  await act(async () => { askAgain()[0]!.click(); });
  await flush();
  const body = server.to(`POST /api/sessions/${SID}/messages`).at(-1)!.body as { text: string };
  assert.equal(body.text, tr()('session.askAgainOne', { list: '«/battuta:otra»' }));
});

test('a second restart: «Pedir de nuevo» names only what was lost since it was last asked', async () => {
  lists();
  await open([
    call('t1', 'propose_session', { prompt: 'Haz uno', name: 'uno' }, 'c1'), lostChild('c1', 'uno'),
    { kind: 'user', id: 'u1', text: tr()('session.askAgainOne', { list: '«uno»' }), origin: 'human', pending: false },
    call('t2', 'propose_session', { prompt: 'Haz dos', name: 'dos' }, 'c2'), lostChild('c2', 'dos'),
  ]);
  assert.match(text(card('c1')!), new RegExp(tr()('session.proposalLost')), 'still says what happened');
  assert.equal(askAgain().length, 1, 'only on the new one');
  await act(async () => { askAgain()[0]!.click(); });
  await flush();
  const body = server.to(`POST /api/sessions/${SID}/messages`).at(-1)!.body as { text: string };
  assert.equal(body.text, tr()('session.askAgainOne', { list: '«dos»' }));
});

test('the message that resumed the session already named a lost proposal: «Pedir de nuevo» only for one it did not name', async () => {
  lists();
  const resumed = `${tr()('engine.resumeAfterPrepared')}\n\n${tr()('engine.lostProposalsOne', { list: '«uno»' })}`;
  await open([
    call('t1', 'propose_session', { prompt: 'Haz uno', name: 'uno' }, 'c1'), lostChild('c1', 'uno'),
    call('t2', 'propose_session', { prompt: 'Haz dos', name: 'dos' }, 'c2'), lostChild('c2', 'dos'),
    { kind: 'user', id: 'u1', text: resumed, origin: 'system', battuta: true, pending: false },
  ]);
  assert.match(text(card('c1')!), new RegExp(tr()('session.proposalLost')), 'still says what happened');
  assert.equal(askAgain().length, 1, 'only on «dos»');
  assert.ok(card('c2')!.contains(askAgain()[0]!));
  await act(async () => { askAgain()[0]!.click(); });
  await flush();
  const body = server.to(`POST /api/sessions/${SID}/messages`).at(-1)!.body as { text: string };
  assert.equal(body.text, tr()('session.askAgainOne', { list: '«dos»' }));
  // In English, and as a plain message (a manual «Seguir» goes as the person's).
  appState.value = stateOf({ lang: 'en', ready: ['claude-code', 'opencode'] });
  const en = `${tr()('engine.resumeAfterPrepared')}\n\n${tr()('engine.lostProposalsMany', { list: '«uno», «dos»' })}`;
  await open([
    call('t1', 'propose_session', { prompt: 'Haz uno', name: 'uno' }, 'c1'), lostChild('c1', 'uno'),
    call('t2', 'propose_session', { prompt: 'Haz dos', name: 'dos' }, 'c2'), lostChild('c2', 'dos'),
    { kind: 'user', id: 'u1', text: en, origin: 'human', pending: false },
  ]);
  assert.equal(askAgain().length, 0);
  appState.value = stateOf({ lang: 'es', ready: ['claude-code', 'opencode'] });
});

test('an OpenCode session after a restart: one card for its proposal, with its buttons, whatever its call is named', async () => {
  const kept: SessionProposalView = { id: 'oc1', sessionId: SID, projectPath: '/p', createdAt: 1, draft: { prompt: 'Haz pruebas', name: 'pruebas' } };
  const launch = () => [...box.querySelectorAll<HTMLButtonElement>('button')].filter((b) => text(b) === tr()('sessionProposal.launch'));
  // OpenCode's own name for Battuta's tool: no card in the chat it keeps; the one brought back from disk waits after the last message.
  lists([], [kept]);
  const ownName = { ...call('t1', 'propose_session', { prompt: 'Haz pruebas', name: 'pruebas' }, 'oc1'), name: 'battuta_propose_session' } as ChatItem;
  await open([ownName], summaryOf({ id: SID, state: 'idle', assistant: 'opencode' }));
  assert.equal(box.querySelectorAll('[data-proposal-id="oc1"]').length, 1, 'one card');
  assert.equal(launch().length, 1, 'with «Lanzar»');
  // Under Battuta's own name: the card drawn from the call, and none more after the last message.
  await open([call('t1', 'propose_session', { prompt: 'Haz pruebas', name: 'pruebas' }, 'oc1'), { kind: 'session-proposal', id: 'oc1', draft: kept.draft, status: 'waiting', restored: 'transcript' }], summaryOf({ id: SID, state: 'idle', assistant: 'opencode' }));
  assert.equal(box.querySelectorAll('[data-proposal-id="oc1"]').length, 1, 'one card');
  assert.equal(launch().length, 1, 'with «Lanzar»');
});

test('before the lists are read, a card drawn again from the transcript has no buttons, and the line does not count it', async () => {
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
  libraryView.value = library([]);
  sessionProposals.value = null;
  await open([call('t1', 'propose_session', { prompt: 'Haz textos', name: 'textos' }, 'c1'), lostChild('c1', 'textos')]);
  assert.equal(card('c1')!.querySelector('.ds-btn--primary'), null);
  assert.equal(card('c1')!.querySelector('.actions .chip'), null, 'nothing said about it until the list is read');
  assert.equal(box.querySelector('.bt-session-composer-area .ds-banner[role="status"]'), null);
});

test('sessions without a name are told apart by their whole prompt; two lost with one name count once, the newest', async () => {
  lists();
  const long = 'Trabaja en el repositorio siguiendo CONTRIBUTING y resuelve la issue número ';
  const unnamed = (pid: string, prompt: string): ChatItem => ({ kind: 'session-proposal', id: pid, draft: { prompt }, status: 'waiting', restored: 'transcript' });
  await open([
    call('t1', 'propose_session', { prompt: `${long}101` }, 'c1'), unnamed('c1', `${long}101`),
    call('t2', 'propose_session', { prompt: `${long}102` }, 'c2'), unnamed('c2', `${long}102`),
    call('t3', 'propose_session', { prompt: 'Uno', name: 'textos' }, 'c3'), lostChild('c3', 'textos'),
    call('t4', 'propose_session', { prompt: 'Dos', name: 'textos' }, 'c4'), lostChild('c4', 'textos'),
  ]);
  for (const id of ['c1', 'c2', 'c4']) assert.match(text(card(id)!), new RegExp(tr()('session.proposalLost')), id);
  assert.doesNotMatch(text(card('c3')!), new RegExp(tr()('session.proposalLost')));
  await act(async () => { askAgain()[0]!.click(); });
  await flush();
  const body = server.to(`POST /api/sessions/${SID}/messages`).at(-1)!.body as { text: string };
  assert.equal((body.text.match(/«textos»/g) ?? []).length, 1);
  assert.equal((body.text.match(/«/g) ?? []).length, 3, 'the two unnamed and «textos» once');
});

test('what «Pedir de nuevo» costs is in sight, not only on hover', async () => {
  lists();
  await open([call('t1', 'propose_session', { prompt: 'Haz textos', name: 'textos' }, 'c1'), lostChild('c1', 'textos')]);
  const b = askAgain()[0]!;
  const help = document.getElementById(b.getAttribute('aria-describedby') ?? '');
  assert.equal(text(help!), tr()('session.askAgainHelp'));
});

test('the texts in Spanish and English', async () => {
  const { dictionaries } = await import('../src/shared/i18n/t.ts');
  const en = dictionaries.en as { session: Record<string, string> };
  const es = dictionaries.es as { session: Record<string, string> };
  for (const k of ['proposalLost', 'askAgain', 'askAgainHelp', 'askAgainHelpDormant', 'askAgainOne', 'askAgainMany']) {
    assert.ok(es.session[k], `es ${k}`);
    assert.ok(en.session[k], `en ${k}`);
  }
  assert.match(es.session.askAgainOne!, /\{list\}/);
  assert.match(en.session.askAgainMany!, /\{list\}/);
});
