import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES, LEVELS_VIEW } from './web-dom.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { SessionProposalView } from '../src/shared/api.ts';

/**
 * The permission mode a session suggests with propose_session, on its card (spec 6): it comes
 * chosen and said, the person changes it with the keyboard and a screen reader names it; bypass
 * not allowed in Ajustes falls to the person's default and the card says so; without a suggestion,
 * the person's default as before.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { catalog } = await import('../web/src/catalog.ts');
const { defaults } = await import('../web/src/models.ts');
const { sessionProposals } = await import('../web/src/session-proposals.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionProposalCard } = await import('../web/src/components/SessionProposalCard.tsx');
const box = document.createElement('div');
document.body.append(box);

const CATALOG = [{ value: 'opus', displayName: 'Opus 5.5', description: '', efforts: ['low', 'high'], auto: true }];
const settled = async () => { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); };

async function card(o: { lang?: 'es' | 'en'; suggested?: string; personMode?: string; allowBypass: boolean }) {
  appState.value = stateOf({ lang: o.lang ?? 'es', ready: ['claude-code'] });
  catalog.value = { models: CATALOG, account: null };
  defaults.value = { ...defaults.value, model: 'claude/opus', effort: 'high', levels: LEVELS_VIEW, permissionMode: o.personMode ?? 'default', allowBypass: o.allowBypass };
  sessions.value = [summaryOf({ id: 'coord', state: 'idle' })];
  const p: SessionProposalView = { id: 'p1', sessionId: 'coord', projectPath: '/w', createdAt: 1, draft: { prompt: 'Haz las pruebas', name: 'pruebas', ...(o.suggested ? { permissionMode: o.suggested as 'bypassPermissions' } : {}) } };
  sessionProposals.value = [p];
  const item: Extract<ChatItem, { kind: 'session-proposal' }> = { kind: 'session-proposal', id: p.id, draft: p.draft, status: 'waiting' };
  await act(async () => { render(null, box); });
  await act(async () => { render(h(SessionProposalCard, { item, sessionId: 'coord' }), box); });
  await settled();
}
const modePill = () => box.querySelector<HTMLButtonElement>('.sp-facts .mode-pill')!;
/** What a screen reader says for the pill: the spans its aria-labelledby names, in order. */
const spoken = (el: HTMLElement) => (el.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => text(document.getElementById(id))).join(' ');
const modeNote = () => box.querySelector<HTMLElement>('[data-mode-note]');
async function launched(): Promise<Record<string, unknown>> {
  server.routes['POST /api/session-proposals/p1/accept'] = { sessionId: 'new' };
  const before = server.to('POST /api/session-proposals/p1/accept').length;
  await act(async () => { [...box.querySelectorAll('button')].find((b) => text(b) === t.value('sessionProposal.launch'))!.click(); });
  await settled();
  const calls = server.to('POST /api/session-proposals/p1/accept');
  assert.equal(calls.length, before + 1);
  return calls.at(-1)!.body as Record<string, unknown>;
}

for (const lang of ['es', 'en'] as const) {
  test(`${lang}: a suggested bypass comes chosen and said, and «Lanzar» sends it`, async () => {
    await card({ lang, suggested: 'bypassPermissions', allowBypass: true });
    assert.equal(text(modePill()), t.value('modes.bypassPermissions'));
    assert.equal(spoken(modePill()), `${t.value('session.mode')} ${t.value('modes.bypassPermissions')}`);
    assert.equal(modeNote()!.dataset.modeNote, 'suggested');
    assert.equal(text(modeNote()), t.value('sessionProposal.modeSuggested', { mode: t.value('modes.bypassPermissions') }));
    assert.equal((await launched()).permissionMode, 'bypassPermissions');
  });

  test(`${lang}: by keyboard the person changes the suggested mode, and that is what goes`, async () => {
    await card({ lang, suggested: 'bypassPermissions', allowBypass: true });
    // Enter or Space on the pill is its click; the menu opens on the chosen mode.
    await act(async () => { modePill().focus(); modePill().click(); });
    await settled();
    assert.equal(modePill().getAttribute('aria-expanded'), 'true');
    const focused = () => document.activeElement as HTMLElement;
    assert.equal(focused().getAttribute('role'), 'menuitemradio');
    assert.equal(box.querySelector('.mode-item[aria-checked="true"]')?.textContent?.includes(t.value('modes.bypassPermissions')), true);
    // Down until «Aceptar ediciones», then Enter (its click) on the item that has the focus.
    for (let i = 0; i < 6 && !text(focused()).includes(t.value('modes.acceptEdits')); i++) {
      await act(async () => { focused().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
    }
    assert.ok(text(focused()).includes(t.value('modes.acceptEdits')), 'the arrows reach it');
    await act(async () => { focused().click(); });
    await settled();
    assert.equal(text(modePill()), t.value('modes.acceptEdits'));
    assert.equal(modeNote(), null, 'once changed, the suggestion is no longer said as chosen');
    assert.equal((await launched()).permissionMode, 'acceptEdits');
  });

  test(`${lang}: a suggested bypass with Ajustes not allowing it falls to the person's default and says so`, async () => {
    await card({ lang, suggested: 'bypassPermissions', personMode: 'acceptEdits', allowBypass: false });
    assert.equal(text(modePill()), t.value('modes.acceptEdits'));
    assert.equal(modeNote()!.dataset.modeNote, 'refused');
    assert.equal(modeNote()!.getAttribute('role'), 'status');
    assert.equal(text(modeNote()), t.value('sessionProposal.modeBypassOff', { mode: t.value('modes.acceptEdits') }));
    assert.equal((await launched()).permissionMode, 'acceptEdits');
  });

  test(`${lang}: without a suggestion, the person's default as before, and nothing is said`, async () => {
    await card({ lang, personMode: 'plan', allowBypass: false });
    assert.equal(text(modePill()), t.value('modes.plan'));
    assert.equal(modeNote(), null);
    assert.equal((await launched()).permissionMode, 'plan');
  });
}

test('a suggested bypass waits for Ajustes to load: allowed later, it is chosen then', async () => {
  await card({ suggested: 'bypassPermissions', allowBypass: false });
  assert.equal(text(modePill()), t.value('modes.default'));
  await act(async () => { defaults.value = { ...defaults.value, allowBypass: true }; });
  await settled();
  assert.equal(text(modePill()), t.value('modes.bypassPermissions'));
  assert.equal(modeNote()!.dataset.modeNote, 'suggested');
});
