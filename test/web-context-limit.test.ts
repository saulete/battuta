import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES, type Call } from './web-dom.ts';
import type { Defaults } from '../src/shared/api.ts';

/**
 * «Resumir la conversación al llegar a…» in Ajustes › Modelos (spec 6): one per person, «Sin límite»
 * until one is chosen, saved on its own so another tab's setting is never overwritten, and the
 * assistants whose sessions it cannot reach say so through the `contextLimit` capability.
 */
const saved: { contextLimit: number | null } = { contextLimit: 256_000 };
const base = (): Defaults => ({ model: null, effort: null, ultracode: false, permissionMode: 'default', allowBypass: false, favorites: [] } as Defaults);
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/defaults': () => ({ ...base(), contextLimit: saved.contextLimit }),
  // The route touches only the fields the body carries: another setting's save leaves the size as it was.
  'POST /api/defaults': (c: Call) => {
    const b = c.body as { contextLimit?: number | null; favorites?: string[] };
    if (b.contextLimit !== undefined) saved.contextLimit = b.contextLimit;
    return { ...base(), contextLimit: saved.contextLimit, ...(b.favorites ? { favorites: b.favorites } : {}) };
  },
});
const { appState } = await import('../web/src/store.ts');
const { defaults } = await import('../web/src/models.ts');
const { api } = await import('../web/src/api.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ContextLimitSection } = await import('../web/src/screens/settings-context-limit.tsx');

const bothOn = () => stateOf({
  lang: 'es', claudeCode: { on: true, chosen: true, forced: false },
  opencode: { on: true, allowed: true, why: 'allowed', freeModels: false, canTry: false, ready: true },
});
const rounds = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await settle(); }); };
const draw = async (props: { capabilities?: Record<string, Partial<Record<import('../src/shared/assistants.ts').PageCapability, boolean>>> } = {}) => {
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(ContextLimitSection, props), box); });
  await rounds();
  return box;
};
const capable = { 'claude-code': { contextLimit: true }, opencode: { contextLimit: true } };

test('with nothing saved it reads «Sin límite», named and helped, and both assistants apply it', async () => {
  appState.value = bothOn();
  defaults.value = base();
  const box = await draw({ capabilities: capable });
  const sel = box.querySelector('select')!;
  assert.equal(sel.value, '', 'Sin límite');
  assert.deepEqual([...sel.options].map((o) => o.textContent), ['Sin límite', '128K', '256K', '500K'], 'the closed list, in order');
  assert.equal(sel.labels?.[0]?.textContent, 'Resumir la conversación al llegar a…', 'its visible name');
  assert.equal(sel.tabIndex, 0, 'it is in the keyboard order');
  assert.equal(sel.disabled, false);
  const described = document.getElementById(sel.getAttribute('aria-describedby')!)?.textContent ?? '';
  assert.match(described, /al 80 %, cuando acaba de responder\. Gasta menos; lo más antiguo se recuerda peor/, 'when it summarises, and what it costs');
  assert.doesNotMatch(described, /No vale para/, 'both assistants have the capability: no note');
  assert.ok(box.querySelector('.ds-field--row'), 'the label in its column, as in Ajustes › Modelos');
  await act(async () => { render(null, box); });
});

test('an assistant on without the capability is named in the list\'s description; one that is off is not', async () => {
  appState.value = bothOn();
  defaults.value = base();
  const box = await draw({ capabilities: { 'claude-code': { contextLimit: true }, opencode: { contextLimit: false } } });
  const sel = box.querySelector('select')!;
  const described = document.getElementById(sel.getAttribute('aria-describedby')!)?.textContent ?? '';
  assert.match(described, /No vale para las sesiones de OpenCode/, 'read with the list, not only seen');
  assert.ok(text(box).includes('No vale para las sesiones de OpenCode'), 'and on screen');
  await act(async () => { render(null, box); });

  // OpenCode off: its sessions do not exist, so its line is not there.
  appState.value = stateOf({ lang: 'es', claudeCode: { on: true, chosen: true, forced: false }, opencode: { on: false, allowed: true, why: 'allowed' } });
  const off = await draw({ capabilities: { 'claude-code': { contextLimit: true }, opencode: { contextLimit: false } } });
  const offSel = off.querySelector('select')!;
  assert.doesNotMatch(document.getElementById(offSel.getAttribute('aria-describedby')!)?.textContent ?? '', /no se aplica/);
  await act(async () => { render(null, off); });
});

test('saving sends only the size, so a value another tab saved is never overwritten; it is read again on reload', async () => {
  appState.value = bothOn();
  defaults.value = { ...base(), contextLimit: 256_000 } as Defaults;
  const box = await draw({ capabilities: capable });
  const sel = box.querySelector('select')!;
  assert.equal(sel.value, '256000', 'what the view carries');
  await act(async () => { sel.value = '500000'; sel.dispatchEvent(new Event('change', { bubbles: true })); });
  await rounds();
  const posts = server.to('POST /api/defaults');
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0]!.body, { contextLimit: 500_000 }, 'only this field travels');
  assert.equal(sel.value, '500000', 'the chosen size stays');
  // A reload reads the view again: the new value, not the one this tab started with.
  defaults.value = (await (await fetch('/api/defaults')).json()) as Defaults;
  const again = await draw({ capabilities: capable });
  assert.equal(again.querySelector('select')!.value, '500000');
  await act(async () => { render(null, again); });

  // «Sin límite» saves null, which takes it off.
  const third = await draw({ capabilities: capable });
  const other = third.querySelector('select')!;
  await act(async () => { other.value = ''; other.dispatchEvent(new Event('change', { bubbles: true })); });
  await rounds();
  assert.deepEqual(server.to('POST /api/defaults')[1]!.body, { contextLimit: null });
  await act(async () => { render(null, third); });
});

test('the office profile, with no developer tools, sees it too: it is about spending, not development', async () => {
  appState.value = stateOf({
    lang: 'es', modules: { profile: 'office', start: 'office', on: [], ask: false },
    claudeCode: { on: true, chosen: true, forced: false },
    opencode: { on: false, allowed: true, why: 'allowed' },
  });
  defaults.value = base();
  const box = await draw({ capabilities: capable });
  assert.ok(box.querySelector('select'), 'the setting is there');
  assert.doesNotMatch(text(box), /OpenCode/, 'an assistant that is off is not named');
  await act(async () => { render(null, box); });
});

test('saving another setting (the favourites) leaves the size as it was', async () => {
  saved.contextLimit = 256_000;
  appState.value = bothOn();
  defaults.value = { ...base(), contextLimit: 256_000 } as Defaults;
  const box = await draw({ capabilities: capable });
  assert.equal(box.querySelector('select')!.value, '256000');
  await act(async () => { await api.setDefaults({ favorites: ['claude/opus'] }); });
  await rounds();
  const last = server.to('POST /api/defaults').at(-1)!;
  assert.deepEqual(last.body, { favorites: ['claude/opus'] }, 'the other save carries only its own field');
  assert.equal(saved.contextLimit, 256_000, 'the size on the server is untouched');
  defaults.value = (await (await fetch('/api/defaults')).json()) as Defaults;
  const again = await draw({ capabilities: capable });
  assert.equal(again.querySelector('select')!.value, '256000', 'and it is read again');
  await act(async () => { render(null, again); });
  await act(async () => { render(null, box); });
});
