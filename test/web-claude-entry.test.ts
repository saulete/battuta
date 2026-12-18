import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { StartupView } from '../src/shared/api.ts';

/**
 * How Claude Code is entered from Ajustes › Asistentes y proveedores (account or key), after the first
 * time: the key saved, a first key from the account mode, a refused key said as such in both
 * languages, and a container whose keys only come from variables. Made-up keys only.
 */
const st = (o: Partial<StartupView> = {}): StartupView => ({
  code: 'no-credentials', ready: false, block: true, warnings: [],
  engine: { source: 'path', path: '/bin/claude', version: '2.1.320', reference: '2.1.316', forced: false, needsShell: false },
  auth: { known: true, kind: 'none', method: 'none', provider: null }, claudeAuth: 'account', claudeKey: false,
  provider: null, server: false, secretsEnvOnly: false, terminal: true, limit: null, ...o,
});
const readyKey = st({ code: 'ready-key', ready: true, block: false, claudeAuth: 'key', claudeKey: true, auth: { known: true, kind: 'key', method: 'key', provider: null } });

const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'POST /api/claude-auth': { startup: readyKey, claudeKey: true },
});
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { EntrySection, ProvidersSection, ModelsSection } = await import('../web/src/screens/SettingsModels.tsx');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
async function click(el: Element): Promise<void> {
  await act(async () => { (el as HTMLElement).click(); });
  await act(() => settle(20));
}
async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); });
}
async function entry(): Promise<void> {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(EntrySection, { entry: undefined }), box); });
  await act(() => settle(20));
}

test('the key enters from Ajustes › Proveedores', async () => {
  appState.value = stateOf({ lang: 'es', startup: st({ code: 'claude-key', claudeAuth: 'key', claudeKey: false }) });
  await entry();
  server.calls.length = 0;
  await type(box.querySelector<HTMLInputElement>('input[type="password"]')!, 'sk-ant-entry');
  await click(button(box, tr('settings.entrySave')));
  assert.deepEqual(server.to('POST /api/claude-auth').map((c) => c.body), [{ mode: 'key', key: 'sk-ant-entry' }]);
  assert.equal(appState.value?.startup?.code, 'ready-key');
});

test('Ajustes › Proveedores can set a first key from the account mode', async () => {
  appState.value = stateOf({ lang: 'es', startup: st({ code: 'no-credentials', claudeAuth: 'account', claudeKey: false }) });
  await entry();
  server.calls.length = 0;
  await click(button(box, tr('settings.entryKey')));
  assert.equal(server.to('POST /api/claude-auth').length, 0, 'choosing the key does not save yet');
  const key = box.querySelector<HTMLInputElement>('input[type="password"]')!;
  assert.ok(key, 'the field appears after choosing the key');
  await type(key, 'sk-ant-first');
  await click(button(box, tr('settings.entrySave')));
  assert.deepEqual(server.to('POST /api/claude-auth').map((c) => c.body), [{ mode: 'key', key: 'sk-ant-first' }]);
});

test('a key Anthropic refuses says so in Ajustes, in both languages, never «type a key»', async () => {
  const { makeT } = await import('../src/shared/i18n/t.ts');
  server.routes['POST /api/claude-auth/test'] = { ok: false, error: 'rejected' };
  for (const lang of ['es', 'en'] as const) {
    const say = makeT(lang);
    appState.value = stateOf({ lang, startup: st({ code: 'claude-key', claudeAuth: 'key', claudeKey: false }) });
    await entry();
    await type(box.querySelector<HTMLInputElement>('input[type="password"]')!, 'sk-ant-made-up');
    await click(button(box, say('settings.entryTest')));
    assert.ok(text(box).includes(say('settings.entryKeyRejected')), `${lang}: Ajustes names the refusal`);
    assert.equal(text(box).includes(say('settings.entryNoKey')), false, `${lang}: a key was typed`);
  }
  delete server.routes['POST /api/claude-auth/test'];
});

test('the entry block lives in Claude Code\'s card of Ajustes › Asistentes y proveedores, not in Modelos', async () => {
  appState.value = stateOf({ lang: 'es', startup: st() });
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ProvidersSection, { entry: undefined }), box); });
  await act(() => settle(20));
  assert.ok(box.querySelector('.asst-card .entry-body'));
  // One name for the way in: the row's «Cómo entra», which the choice carries for screen readers.
  const card = box.querySelector<HTMLElement>('.asst-card')!;
  const how = tr('settings.assistantHow');
  assert.equal(text(card).split(how).length - 1, 1, 'the card says «Cómo entra» once');
  assert.ok(card.querySelector(`.entry-body [aria-label="${how}"]`), 'the choice is named by it');
  // The entry's rows are Field rows in a stack, each with its own label column, never in a 150 px grid cell.
  const rows = [...card.querySelectorAll<HTMLElement>('.entry-body .ds-field--row')];
  assert.ok(rows.length > 0, 'the account row is a Field row');
  for (const row of rows) assert.ok(row.parentElement!.classList.contains('prov-fields'), 'a Field row sits in the stack');
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ModelsSection, {}), box); });
  await act(() => settle(20));
  assert.equal(box.querySelector('.entry-body'), null);
});

test('Ajustes › Proveedores does not offer saving a key the variable store does not have', async () => {
  const showEntry = async (claudeKey: boolean): Promise<string> => {
    appState.value = stateOf({ lang: 'es', startup: st({ code: 'key-env-only', secretsEnvOnly: true, claudeAuth: 'key', claudeKey }) });
    await entry();
    return text(box);
  };
  const missing = await showEntry(false);
  assert.ok(missing.includes('BATTUTA_SECRET_CLAUDE_KEY'));
  assert.equal(missing.includes(tr('settings.entrySave')), false, 'nothing to save yet');
  assert.ok((await showEntry(true)).includes(tr('settings.entrySave')), 'with the variable, saving it is offered');
  await act(async () => { render(null, box); });
});
