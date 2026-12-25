import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { button, failure, fakeServer, later, nextFrame, settle, text } from './web-dom.ts';
import { MAIL, nameOf, settingsRoutes, settingsState } from './support/settings-world.ts';

/**
 * Ajustes takes the person to what was asked for: past what loads later or is folded, into a form that is
 * closed, to a block's title; it never moves who has already moved, and it does not lose what is half written.
 */

const server = fakeServer(settingsRoutes());
const { appState, t } = await import('../web/src/store.ts');
const { loadModelSettings } = await import('../web/src/models.ts');
const { catalog } = await import('../web/src/catalog.ts');
const sections = await import('../web/src/screens/settings-sections.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Settings } = await import('../web/src/screens/Settings.tsx');
const { confirmState } = await import('../web/src/confirm.ts');
const { toast } = await import('../web/src/toast.ts');
const { demoView } = await import('../web/src/demo-project.ts');

const box = document.createElement('div');
document.body.append(box);
/** What the page scrolled to, in order. */
let scrolled: Element[] = [];
HTMLElement.prototype.scrollIntoView = function scroll(this: HTMLElement) { scrolled.push(this); };
const wide = globalThis.matchMedia;

const quiet = () => act(async () => { await settle(); await nextFrame(); await nextFrame(); });
/** Goes to an address as a link does, and waits for the page. */
const visit = async (hash: string) => { await act(async () => { location.hash = hash; await nextFrame(); }); await quiet(); };
async function start(hash: string, over: object = {}) {
  await act(async () => { render(null, box); });
  window.confirm = () => true;
  appState.value = settingsState('everything', over);
  sections.tracingEnabled.value = true;
  catalog.value = await (await fetch('/api/catalog')).json();
  await loadModelSettings();
  scrolled = [];
  await visit(hash);
  await act(async () => { render(h(Settings, {}), box); });
  await quiet();
}
/** Long enough without anything new for the page to be taken as done. */
const done = () => act(async () => { await new Promise((r) => { setTimeout(r, 800); }); });
const focused = () => document.activeElement as HTMLElement;
const typeIn = (el: HTMLInputElement, v: string) => act(async () => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); await settle(); });
const field = (label: string) => [...box.querySelectorAll<HTMLInputElement>('input')].find((x) => nameOf(x).startsWith(label))!;

beforeEach(() => { server.routes = { ...settingsRoutes() }; globalThis.matchMedia = wide; demoView.value = null; });

test('«Entrar en Claude Code» shows the key\'s field, goes to it and gives it the keyboard, each time', async () => {
  await start('#/settings/providers', { ready: [] });
  assert.equal(box.querySelector('#entry-key'), null, 'it enters with the account');
  const press = async () => { await act(async () => { button(box, t.value('settings.defaultModelSignIn')).click(); await nextFrame(); }); await quiet(); };
  await press();
  const key = box.querySelector<HTMLInputElement>('#entry-key')!;
  assert.equal(key.type, 'password');
  assert.equal(focused(), key);
  assert.ok(scrolled.includes(key));
  // Changed by hand and asked for again, at the same address.
  await act(async () => { [...box.querySelectorAll<HTMLElement>('[role="radio"]')].find((x) => text(x) === t.value('settings.entryAccount'))!.click(); });
  assert.equal(box.querySelector('#entry-key'), null);
  await press();
  assert.equal(focused(), box.querySelector('#entry-key'));
});

test('Papelera stays in view although the block above comes later', async () => {
  const backup = later<unknown>();
  const view = server.routes['GET /api/backup'];
  server.routes['GET /api/backup'] = () => backup.promise;
  await start('#/settings/trash');
  const title = box.querySelector<HTMLElement>('#st-trash-title')!;
  assert.equal(focused(), title);
  const before = scrolled.length;
  await done();
  await act(async () => { backup.resolve(view); await settle(); });
  assert.ok(scrolled.length > before, 'it goes to it again once what is above is drawn');
  assert.equal(scrolled.at(-1), title);
  assert.equal(focused(), title);
});

test('whoever has moved already is not moved again', async () => {
  const backup = later<unknown>();
  const view = server.routes['GET /api/backup'];
  server.routes['GET /api/backup'] = () => backup.promise;
  await start('#/settings/trash');
  window.dispatchEvent(new Event('wheel'));
  const before = scrolled.length;
  await act(async () => { backup.resolve(view); await settle(); });
  await done();
  assert.equal(scrolled.length, before);
});

test('every block that is not the first of its page is opened on its title, whoever draws it', async () => {
  for (const id of ['trash', 'firstSteps', 'trust', 'providerKeys', 'models', 'notifications', 'devTools', 'demo']) {
    await start(`#/settings/${id}`);
    await done();
    assert.ok(box.querySelector(`#st-${id}`)!.contains(focused()), id);
    assert.match(focused().tagName, /^H[23]$/, id);
    assert.equal(scrolled.at(-1), focused(), id);
  }
});

test('an option in a fold of Niveles is unfolded and takes the keyboard', async () => {
  await start('#/settings/levels?option=levels.permissions');
  await done();
  assert.equal(nameOf(focused()), t.value('levels.permissions'));
  assert.equal(focused().closest('[hidden]'), null);
});

test('«Nueva etiqueta» and «Crear filtro» keep the keyboard when their list comes', async () => {
  for (const [route, address, name] of [
    ['GET /api/mail/tags', '#/settings/mailTags?option=settingsMail.tagNew', 'settingsMail.tagNew'],
    ['GET /api/mail/filters', '#/settings/mailFilters?option=settingsMail.filters.add', 'settingsMail.filters.add'],
  ] as const) {
    const slow = later<unknown>();
    const answer = server.routes[route];
    server.routes[route] = () => slow.promise;
    await start(address);
    await done();
    await act(async () => { slow.resolve(answer); await settle(); });
    await done();
    assert.equal(nameOf(focused()), t.value(name));
    assert.ok(focused().isConnected && focused().closest('.st-found, :has(> .st-found)') !== null, `${name} is marked`);
  }
});

test('an account\'s own option opens the form of the only account; with several, it goes to theirs', async () => {
  await start('#/settings/mail?option=settingsMail.password');
  await done();
  assert.equal(focused().getAttribute('type'), 'password');
  assert.equal(field(t.value('settingsMail.address')).value, 'ana@example.com', 'that account, not a new one');
  // In the fold of the form, from the search on the same page.
  await start('#/settings/mail');
  assert.equal(box.querySelector('.mst-account-form'), null);
  await visit('#/settings/mail?option=settingsMail.imapHost');
  await done();
  assert.equal(focused(), field(t.value('settingsMail.imapHost')));
  server.routes['GET /api/mail/settings'] = { ...MAIL, accounts: [MAIL.accounts[0], { ...MAIL.accounts[0]!, id: 'a2', name: 'Casa' }] };
  await start('#/settings/mail?option=settingsMail.password');
  await done();
  assert.equal(box.querySelector('.mst-account-form'), null);
  assert.equal(text(focused()), t.value('settingsMail.editAccount'));
});

test('an account half written asks before leaving; opening its form is not writing', async () => {
  const asks: string[] = [];
  await start('#/settings/mail?add=1');
  window.confirm = (m) => { asks.push(String(m)); return false; };
  await visit('#/settings/providers');
  assert.equal(asks.length, 0, 'nothing written yet');
  assert.equal(location.hash, '#/settings/providers');
  await start('#/settings/mail?add=1');
  window.confirm = (m) => { asks.push(String(m)); return false; };
  await typeIn(field(t.value('settingsMail.name')), 'Casa');
  await visit('#/settings/providers');
  assert.deepEqual(asks, [t.value('settings.leaveUnsaved')]);
  assert.equal(field(t.value('settingsMail.name')).value, 'Casa', 'what was written stays');
  // Two forms of the page not saved: one that is cancelled leaves the other's question.
  await typeIn(box.querySelector<HTMLInputElement>('textarea')!, 'Facturas');
  await act(async () => { button(box, t.value('settingsMail.cancel')).click(); await nextFrame(); });
  await visit('#/settings/providers');
  assert.equal(asks.length, 2);
  window.confirm = () => true;
  await visit('#/settings/providers');
  assert.equal(location.hash, '#/settings/providers');
});

test('on the phone, the picker says the page it is on when leaving is refused, and the search is next to it', async () => {
  globalThis.matchMedia = ((query: string) => ({ ...wide(query), matches: true })) as typeof matchMedia;
  await start('#/settings/mail?add=1');
  await typeIn(field(t.value('settingsMail.name')), 'Casa');
  const picker = box.querySelector<HTMLSelectElement>('#st-mobile-section')!;
  const pick = (v: string) => act(async () => { picker.value = v; picker.dispatchEvent(new Event('change', { bubbles: true })); await nextFrame(); await settle(); });
  window.confirm = () => false;
  await pick('general');
  assert.equal(picker.value, 'mail');
  assert.equal(location.hash, '#/settings/mail?add=1');
  window.confirm = () => true;
  await pick('general');
  assert.equal(picker.value, 'general');
  // What it finds gives way to the page that was chosen, and is there again on the way back.
  const bar = box.querySelector<HTMLElement>('.st-mobile-nav')!;
  await typeIn(bar.querySelector<HTMLInputElement>('input[type="search"]')!, 'modo oscuro');
  const row = bar.querySelector<HTMLAnchorElement>('a.ds-row')!;
  assert.equal(row.getAttribute('href'), '#/settings/appearance?option=status.theme');
  await act(async () => { row.click(); await nextFrame(); });
  if (location.hash !== row.getAttribute('href')) await visit(row.getAttribute('href')!);
  await quiet();
  assert.equal(bar.querySelector('a.ds-row'), null);
  await visit('#/settings/appearance');
  assert.ok(bar.querySelector('a.ds-row'));
  await visit('#/settings/advanced');
  assert.equal(box.querySelectorAll('.st-mobile-nav input[type="search"]').length, 0, '«Avanzado» has its own');
  assert.equal(box.querySelectorAll('.st-body input[type="search"]').length, 1);
});

test('the rules of the mail say what goes out to the model, and what a free one does with it', async () => {
  await start('#/settings/mailRules');
  const body = () => text(box.querySelector('#st-mailRules'));
  assert.ok(body().includes(t.value('settingsMail.whatLeavesBody')));
  assert.ok(!body().includes(t.value('settingsMail.freeTitle')));
  server.routes['GET /api/mail/settings'] = { ...MAIL, classify: { ...MAIL.classify, model: 'opencode/big-pickle' } };
  await start('#/settings/mailRules');
  assert.ok(body().includes(t.value('settingsMail.freeTitle')));
});

test('developer tools half on say which one is missing, and one that does not turn off is said so', async () => {
  const all = settingsState('development').modules!;
  await start('#/settings/devTools', { modules: { ...all, on: all.on.filter((id) => id !== 'terminal') } });
  const block = () => box.querySelector<HTMLElement>('#st-devTools')!;
  assert.match(text(block()), /Falta Terminal\. Se enciende en Módulos y aplicaciones/);
  assert.equal(block().querySelector('[role="switch"]')!.getAttribute('aria-checked'), 'true');
  await start('#/settings/devTools', { modules: { ...all } });
  assert.doesNotMatch(text(block()), /Falta/);
  // Off, and the server refuses.
  server.routes['POST /api/modules'] = () => failure(500, 'failed');
  await act(async () => { block().querySelector<HTMLElement>('[role="switch"]')!.click(); await settle(); });
  await act(async () => { await (confirmState.value!.onYes as () => unknown)(); await settle(); });
  assert.match(toast.value!.text, /^No se pudo apagar: /);
});
