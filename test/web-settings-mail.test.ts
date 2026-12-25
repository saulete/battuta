import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { failure, fakeServer, settle, stateOf, text } from './web-dom.ts';
import { until } from './until.ts';
import type { MailSettingsView } from '../src/shared/mail.ts';

const view: MailSettingsView = {
  state: 'on',
  secretsReadOnly: false,
  accounts: [{
    id: 'a1', name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'gmail',
    imap: { host: 'imap.gmail.com', port: 993, tls: 'implicit' }, hiddenFolders: [], keepImported: 5_000,
    folderCatalog: [
      { account: 'a1', name: 'INBOX', display: 'INBOX', role: 'inbox', parent: null, depth: 0, selectable: true, synced: true, unread: 0 },
      { account: 'a1', name: 'Trabajo', display: 'Trabajo', role: null, parent: null, depth: 0, selectable: true, synced: true, unread: 0 },
      { account: 'a1', name: 'Trabajo/Clientes', display: 'Clientes', role: null, parent: 'Trabajo', depth: 1, selectable: true, synced: true, unread: 0 },
    ],
    aliases: [], signatures: {}, password: 'present', status: { state: 'idle', at: 1 },
  }],
  limits: { accounts: 20, folders: 200, perFolder: 1_000, bodyDays: 30 },
  rules: { auto: true, spam: true, auth: true, blocked: true, self: true, serviceToModel: true, written: true, blockedSenders: [{ value: '@spam.example', kind: 'domain' }] },
  corrections: [{ value: 'no-reply@example.com', important: true }, { value: 'news@example.com', important: false }],
  criteria: 'Facturas y clientes.',
  classify: { model: 'provider/model', budget: { maxTokens: 120_000, maxUsd: null }, ask: 'normal', reviewDays: 14 },
  classifyError: 'provider: 400 MissingSessionID: Request is missing x-opencode-session.',
  signIn: { redirectUrl: 'http://localhost/api/connectors/callback', server: false },
  reply: { model: null, instructions: '', burstSeconds: 15, perSenderPerHour: 10, maxTokens: 200_000, auto: true, saveSent: true },
};

const server = fakeServer({
  'GET /api/mail/settings': view,
  'POST /api/mail/accounts/check': { receive: { ok: true }, send: { ok: true } },
  'POST /api/mail/settings': (c: { body: unknown }) => ({ ...view, ...(c.body as object) }),
  'POST /api/mail/accounts/a1/check-now': { account: 'a1', state: 'ok', fetched: 1 },
  'POST /api/mail/accounts/a1/edit': (c: { body: { account: Record<string, unknown> } }) => ({
    ...view, accounts: [{ ...view.accounts[0]!, ...c.body.account }],
  }),
  'POST /api/mail/accounts': (c: { body: { account: { name: string } } }) => ({
    ...view,
    accounts: [...view.accounts, { ...view.accounts[0]!, id: 'a2', name: c.body.account.name, address: 'nueva@example.com', password: 'present' }],
  }),
});

/** Another page of Ajustes drawn apart: what was one long page is now Correo and its pages in «Avanzado». */
async function page(section: () => preact.JSX.Element | null): Promise<HTMLElement> {
  const root = document.createElement('div');
  document.body.append(root);
  render(h(section, {}), root);
  await settle();
  await until(() => !!root.querySelector('.mst-card'), 'the page');
  return root;
}

test('Ajustes › Correo shows accounts, keeps the servers folded and saves the criteria; its rules are saved in Avanzado', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  await until(() => /Trabajo/.test(text(root)), 'the account');
  assert.match(text(root), /Entra bien/, 'the sync got in');
  const check = [...root.querySelectorAll('[data-mail-account="a1"] button')].find((b) => text(b) === 'Comprobar') as HTMLButtonElement | undefined;
  assert.ok(check, 'the per-account check button');
  check.click();
  await settle();
  assert.equal(server.to('POST /api/mail/accounts/a1/check-now').length, 1);
  assert.match(text(root), /Qué sale de Battuta/);
  assert.doesNotMatch(text(root), /Modelo gratuito/, 'the warning is not shown for a normal model');
  assert.match(text(root), /La última clasificación del correo falló\. El proveedor no respondió\. Prueba otra vez más tarde\./, 'the notice says why in words and what to do');
  const tech = root.querySelector('details.tech-detail');
  assert.ok(tech, 'the provider reason is under Detalle técnico');
  assert.equal(tech.hasAttribute('open'), false, 'folded');
  assert.match(text(tech.querySelector('pre')!), /provider: 400 MissingSessionID: Request is missing x-opencode-session/, 'the provider reason reaches the fold');

  const edit = [...root.querySelectorAll('button')].find((b) => text(b) === 'Editar') as HTMLButtonElement;
  await act(async () => { edit.click(); });
  await until(() => !!root.querySelector('.mst-account-form') && root.querySelector('.mst-account-form')!.contains(document.activeElement), 'the form focus');
  const modelButton = root.querySelector('.mst-model button') as HTMLButtonElement;
  await act(async () => { modelButton.click(); });
  await settle();
  assert.match(text(root), /Ninguno: solo reglas/, 'the model list offers rules only');
  await act(async () => { modelButton.click(); });
  const details = root.querySelector('details.mst-advanced') as HTMLDetailsElement;
  assert.equal(details.open, false, 'the servers stay folded for a known account');
  const { MailRulesSection } = await import('../web/src/screens/settings-mail-rules.tsx');
  const rules = await page(MailRulesSection);
  const auto = [...rules.querySelectorAll('button[role="switch"]')].find((b) => b.getAttribute('aria-label')?.startsWith('Automáticos')) as HTMLButtonElement;
  assert.ok(auto);
  await act(async () => { auto.click(); });
  const service = [...rules.querySelectorAll('button[role="switch"]')].find((b) => b.getAttribute('aria-label') === 'Mandar los avisos de servicios al modelo') as HTMLButtonElement;
  assert.ok(service, 'the service notices switch');
  await act(async () => { service.click(); });
  const written = [...rules.querySelectorAll('button[role="switch"]')].find((b) => b.getAttribute('aria-label') === 'Gente a la que he escrito y sus hilos') as HTMLButtonElement;
  assert.ok(written, 'the free rule switch');
  assert.equal(written.getAttribute('aria-checked'), 'true', 'the free rule is on by default');
  await act(async () => { written.click(); });
  const ask = [...rules.querySelectorAll('select')].find((s) => text(s).includes('Mucho: ante la duda, te pregunto')) as HTMLSelectElement;
  assert.ok(ask, '«Cuánto preguntarme» is there');
  assert.equal(ask.value, 'normal', 'Normal is the value of the fixture and the default');
  await act(async () => { ask.value = 'much'; ask.dispatchEvent(new Event('change', { bubbles: true })); });
  const expiry = [...rules.querySelectorAll('select')].find((s) => text(s).includes('30 días')) as HTMLSelectElement;
  assert.equal(expiry.value, '14', 'fourteen days is the value of the fixture');
  await act(async () => { expiry.value = '30'; expiry.dispatchEvent(new Event('change', { bubbles: true })); });
  const criteria = root.querySelector('textarea') as HTMLTextAreaElement;
  await act(async () => { criteria.value = 'Facturas, plazos y clientes.'; criteria.dispatchEvent(new Event('input', { bubbles: true })); });
  const save = [...root.querySelectorAll('button')].find((b) => text(b) === 'Guardar') as HTMLButtonElement;
  assert.equal(save.disabled, false);
  await act(async () => { save.click(); });
  await settle();
  assert.deepEqual(server.to('POST /api/mail/settings')[0]!.body, {
    criteria: 'Facturas, plazos y clientes.', classify: { model: 'provider/model' }, reply: { model: null, instructions: '', auto: true },
  }, 'Correo saves what it shows and nothing of the pages in Avanzado');
  const saveRules = [...rules.querySelectorAll('button')].find((b) => text(b) === 'Guardar') as HTMLButtonElement;
  await act(async () => { saveRules.click(); });
  await settle();
  const sent = server.to('POST /api/mail/settings')[1]!.body as { rules: { auto: boolean; serviceToModel: boolean; written: boolean; blockedSenders: unknown[] }; classify: { ask: string; reviewDays: number } };
  assert.equal(sent.rules.auto, false);
  assert.equal(sent.rules.serviceToModel, false, 'the service notices switch is saved');
  assert.equal(sent.rules.written, false, 'the free rule switch is saved');
  assert.deepEqual(sent.rules.blockedSenders, [{ value: '@spam.example', kind: 'domain' }]);
  assert.equal(sent.classify.ask, 'much', '«Cuánto preguntarme» is saved');
  assert.equal(sent.classify.reviewDays, 30, 'the review expiry is saved');
  assert.deepEqual((sent as unknown as { corrections: unknown[] }).corrections, [
    { value: 'no-reply@example.com', important: true },
    { value: 'news@example.com', important: false },
  ], 'each correction keeps its own important flag');
});

test('Topes, gasto y carpetas saves the four caps and hides a folder', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const { MailLimitsSection } = await import('../web/src/screens/settings-mail-limits.tsx');
  const root = await page(MailLimitsSection);

  // The folders of the account: one is unchecked and the pass stops reading it.
  const folders = root.querySelector<HTMLDetailsElement>('details.mst-account-folders')!;
  assert.ok(folders, 'the folders of the account');
  folders.open = true;
  const clients = [...root.querySelectorAll<HTMLInputElement>('.mst-folder-check input[type="checkbox"]')]
    .find((box) => box.closest('label')?.textContent?.includes('Clientes'))!;
  assert.equal(clients.checked, true, 'the pass reads it now');
  await act(async () => { clients.click(); });
  await settle();
  const edit = server.to('POST /api/mail/accounts/a1/edit').at(-1)!.body as { account: { hiddenFolders: string[] } };
  assert.deepEqual(edit.account.hiddenFolders, ['Trabajo/Clientes']);

  // The four caps, in their own card.
  const inputFor = (name: string): HTMLInputElement => {
    const label = [...root.querySelectorAll('label')].find((one) => text(one).trim() === name)!;
    return label.closest('.ds-field')!.querySelector<HTMLInputElement>('input')!;
  };
  for (const [name, value] of [['Cuentas', '20'], ['Carpetas por cuenta', '100'], ['Mensajes por carpeta', '500'], ['Días de contenido', '60']] as const) {
    const input = inputFor(name);
    await act(async () => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); });
  }
  const save = [...root.querySelectorAll('button')].find((b) => text(b) === 'Guardar') as HTMLButtonElement;
  await act(async () => { save.click(); });
  await settle();
  const sent = server.to('POST /api/mail/settings').at(-1)!.body as { limits: { accounts: number; folders: number; perFolder: number; bodyDays: number } };
  assert.deepEqual(sent.limits, { accounts: 20, folders: 100, perFolder: 500, bodyDays: 60 });
  render(null, root);
  root.remove();
});

test('Ajustes › Correo checks one account without losing the focus or sending twice', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const shared = globalThis.fetch;
  let release: (() => void) | null = null;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const local = fakeServer({
    'GET /api/mail/settings': view,
    'POST /api/mail/accounts/a1/check-now': async () => { await gate; return { account: 'a1', state: 'ok', fetched: 1 }; },
  });
  const { toast } = await import('../web/src/toast.ts');
  toast.value = null;
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  await until(() => /Trabajo/.test(text(root)), 'the account');
  const check = [...root.querySelectorAll('[data-mail-account="a1"] button')].find((b) => text(b) === 'Comprobar') as HTMLButtonElement;
  check.focus();
  check.click();
  check.click();
  await settle();
  assert.equal(local.to('POST /api/mail/accounts/a1/check-now').length, 1, 'two clicks are one request');
  assert.equal(check.getAttribute('aria-busy'), 'true');
  assert.equal(check.getAttribute('aria-disabled'), 'true');
  assert.equal(document.activeElement, check, 'the focus stays');
  release!();
  await until(() => toast.value?.text === 'Llegó 1 mensaje nuevo.', 'the one result');
  assert.equal(local.to('POST /api/mail/accounts/a1/check-now').length, 1);
  render(null, root);
  root.remove();
  toast.value = null;
  globalThis.fetch = shared;
});

test('the add form asks for the basic fields and sends the account with its password', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  await until(() => /Añadir cuenta/.test(text(root)), 'the add button');
  const add = [...root.querySelectorAll('button')].find((b) => text(b) === 'Añadir cuenta') as HTMLButtonElement;
  await act(async () => { add.click(); });
  const fields = [...root.querySelectorAll('.mst-account-form .ds-field')];
  const input = (label: string): HTMLInputElement => {
    const field = fields.find((f) => text(f.querySelector('.ds-field-label')) === label);
    assert.ok(field, `the field ${label}`);
    return field.querySelector('input') as HTMLInputElement;
  };
  const type = async (label: string, value: string) => {
    const el = input(label);
    await act(async () => { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); });
  };
  await type('Nombre', 'Casa');
  await type('Dirección', 'ana@casa.example');
  await type('Usuario', 'ana');
  await type('Contraseña', 'secreto');
  const save = [...root.querySelectorAll('button')].find((b) => text(b) === 'Guardar cuenta') as HTMLButtonElement;
  assert.ok(save);
  await act(async () => { save.click(); });
  await settle();
  await until(() => server.to('POST /api/mail/accounts').length === 1, 'the save after the check');
  const checked = server.to('POST /api/mail/accounts/check')[0]!.body as { account: { address: string }; password: string };
  assert.equal(checked.account.address, 'ana@casa.example', 'it was checked before saving');
  assert.equal(checked.password, 'secreto');
  const sent = server.to('POST /api/mail/accounts')[0]!.body as { account: { name: string; address: string }; password: string };
  assert.equal(sent.account.name, 'Casa');
  assert.equal(sent.account.address, 'ana@casa.example');
  assert.equal(sent.password, 'secreto');
  await until(() => /Casa/.test(text(root)), 'the new account');
});

/** Opens the add form and gives the typing helpers of its fields. */
async function addForm(root: HTMLElement) {
  await until(() => /Añadir cuenta/.test(text(root)), 'the add button');
  const add = [...root.querySelectorAll('button')].find((b) => text(b) === 'Añadir cuenta') as HTMLButtonElement;
  await act(async () => { add.click(); });
  const input = (label: string): HTMLInputElement => {
    const field = [...root.querySelectorAll('.mst-account-form .ds-field')].find((f) => text(f.querySelector('.ds-field-label')) === label);
    assert.ok(field, `the field ${label}`);
    return field.querySelector('input, select') as HTMLInputElement;
  };
  const type = async (label: string, value: string) => {
    const el = input(label);
    await act(async () => { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  const blur = async (label: string) => { await act(async () => { input(label).dispatchEvent(new Event('blur')); }); };
  return { input, type, blur };
}

test('«Añadir cuenta» of Correo without accounts comes straight to the form; with the keys read-only, to the notice', async () => {
  const { appState, routeQuery } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const kept = server.routes['GET /api/mail/settings'];
  for (const secretsReadOnly of [false, true]) {
    server.routes['GET /api/mail/settings'] = { ...view, accounts: [], secretsReadOnly };
    routeQuery.value = new URLSearchParams('add=1');
    const root = document.createElement('div');
    document.body.append(root);
    await act(async () => { render(h(MailSettingsSection, {}), root); });
    await until(() => /Qué sale de Battuta/.test(text(root)), 'the section');
    assert.equal(!!root.querySelector('.mst-account-form'), !secretsReadOnly);
    await act(async () => { render(null, root); });
    root.remove();
  }
  routeQuery.value = new URLSearchParams();
  server.routes['GET /api/mail/settings'] = kept!;
});

test('a refused check says why, saves nothing, and «Guardar igual» saves knowing it does not get in', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const local = fakeServer({
    'GET /api/mail/settings': view,
    'POST /api/mail/accounts/check': { receive: { ok: false, reason: 'rejected' }, send: { ok: false, reason: 'unreachable' } },
    'POST /api/mail/accounts': view,
  });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  const f = await addForm(root);
  await f.type('Nombre', 'Casa');
  await f.type('Dirección', 'ana@casa.example');
  await f.type('Usuario', 'ana');
  await f.type('Contraseña', 'mala');
  const save = [...root.querySelectorAll('button')].find((b) => text(b) === 'Guardar cuenta') as HTMLButtonElement;
  await act(async () => { save.click(); });
  await until(() => !!root.querySelector('[data-mail-check="failed"]'), 'the failed check');
  const panel = root.querySelector('[data-mail-check="failed"]') as HTMLElement;
  assert.match(text(panel), /La cuenta no entra/);
  assert.match(text(panel), /Recibir: El servidor rechazó la entrada/);
  assert.match(text(panel), /Enviar: El servidor no responde o su nombre no existe/);
  assert.doesNotMatch(text(root), /Falta la contraseña/, 'never «missing» when the server refused it');
  // The focus moves on the next frame: waited for, not assumed.
  await until(() => document.activeElement === panel, 'the reason gets the focus');
  assert.equal(local.to('POST /api/mail/accounts').length, 0, 'nothing is saved');
  const anyway = [...root.querySelectorAll('button')].find((b) => text(b) === 'Guardar igual') as HTMLButtonElement;
  await act(async () => { anyway.click(); });
  await until(() => local.to('POST /api/mail/accounts').length === 1, 'the save anyway');
  assert.equal(local.to('POST /api/mail/accounts/check').length, 1, 'saving anyway does not check again');
});

test('the address’s MX picks the provider, and a provider that does not match it is warned about', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const local = fakeServer({
    'GET /api/mail/settings': view,
    'GET /api/mail/provider': (c: { query: URLSearchParams }) => ({
      found: c.query.get('address') === 'ana@zoho.example' ? { provider: 'zoho-eu', mx: 'mx.zoho.eu' } : { provider: 'microsoft365', mx: 'example-com.mail.protection.outlook.com' },
    }),
  });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  const f = await addForm(root);
  await f.type('Dirección', 'ana@zoho.example');
  await f.blur('Dirección');
  await until(() => /Tu correo está en Zoho \(UE\): lo hemos elegido/.test(text(root)), 'the picked provider');
  assert.equal(f.input('Proveedor').value, 'zoho-eu');

  // The person picks Zoho by hand; the domain says Microsoft 365.
  await f.type('Proveedor', 'zoho');
  await f.type('Dirección', 'ana@example.com');
  await f.blur('Dirección');
  await until(() => !!root.querySelector('[data-mail-mx="mismatch"]'), 'the mismatch');
  const note = text(root.querySelector('[data-mail-mx="mismatch"]'));
  assert.match(note, /Tu correo parece estar en Microsoft 365, no en Zoho\./);
  assert.match(note, /Microsoft ya no deja entrar con contraseña/);
  assert.equal(f.input('Proveedor').value, 'zoho', 'a provider the person chose is not changed for them');
  assert.deepEqual(local.to('GET /api/mail/provider').map((c) => c.query.get('address')), ['ana@zoho.example', 'ana@example.com']);
});

test('checking a saved account against a new server asks for the password instead of sending the stored one', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const local = fakeServer({
    'GET /api/mail/settings': view,
    'POST /api/mail/accounts/check': () => failure(400, 'password-needed'),
    'POST /api/mail/accounts/a1/edit': view,
  });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  await until(() => /Trabajo/.test(text(root)), 'the account');
  const edit = [...root.querySelectorAll('button')].find((b) => text(b) === 'Editar') as HTMLButtonElement;
  await act(async () => { edit.click(); });
  const save = [...root.querySelectorAll('button')].find((b) => text(b) === 'Guardar cuenta') as HTMLButtonElement;
  await act(async () => { save.click(); });
  await until(() => /Escribe la contraseña: cambiaste el usuario o un servidor/.test(text(root)), 'the password request');
  assert.equal(local.to('POST /api/mail/accounts/a1/edit').length, 0, 'nothing is saved');
  assert.equal([...root.querySelectorAll('button')].some((b) => text(b) === 'Guardar igual'), false, 'saving anyway would send the stored password to the new server');
  // The focus moves on the next frame: wait for it instead of reading it at once.
  await until(() => document.activeElement === root.querySelector('input[type="password"]'), 'the password field gets the focus');
});

test('Microsoft 365: no password, the application fields, the guide with the callback, and «Entrar con la cuenta» opens Microsoft', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const signedOut: MailSettingsView = {
    ...view,
    accounts: [{ id: 'm1', name: 'Trabajo', address: 'ana@example.com', user: 'ana@example.com', provider: 'microsoft365', hiddenFolders: [], keepImported: 5_000, aliases: [], signatures: {}, password: 'missing', oauth: { clientId: 'client-0001', tenant: 'organizations', hasSecret: false } }],
  };
  const local = fakeServer({
    'GET /api/mail/settings': view,
    'POST /api/mail/accounts': signedOut,
    'POST /api/mail/accounts/m1/sign-in': { url: 'https://login.example.com/authorize?state=x' },
  });
  const opened: string[] = [];
  const open = globalThis.open;
  globalThis.open = ((u: string) => { opened.push(u); return null; }) as typeof globalThis.open;
  try {
    const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
    const root = document.createElement('div');
    document.body.append(root);
    render(h(MailSettingsSection, {}), root);
    await settle();
    const f = await addForm(root);
    await f.type('Proveedor', 'microsoft365');
    await settle();
    const labels = [...root.querySelectorAll('.mst-account-form .ds-field .ds-field-label')].map((l) => text(l));
    assert.ok(!labels.includes('Contraseña'), 'no password with Microsoft');
    assert.ok(labels.includes('Id. de la aplicación') && labels.includes('Id. de la organización'));
    assert.ok(!labels.includes('Secreto de la aplicación'), 'the secret is a server\'s only');
    assert.match(text(root.querySelector('.mst-redirect')), /http:\/\/localhost\/api\/connectors\/callback/);
    const guide = root.querySelector('details.mst-guide') as HTMLDetailsElement;
    assert.equal(guide.open, true, 'the guide is open for a new account');
    assert.match(text(guide), /Registra una aplicación/);
    assert.match(text(guide), /IMAP\.AccessAsUser\.All/);
    assert.match(text(guide), /A comprobar en una organización real/);
    assert.doesNotMatch(text(guide), /Crea el secreto/, 'the secret step is a server\'s only');
    assert.equal(guide.querySelectorAll('svg').length > 0 && [...guide.querySelectorAll('.mst-sketch')].every((s) => s.getAttribute('aria-hidden') === 'true'), true);
    await f.type('Nombre', 'Trabajo');
    await f.type('Dirección', 'ana@example.com');
    await f.type('Usuario', 'ana@example.com');
    await f.type('Id. de la aplicación', 'client-0001');
    const go = [...root.querySelectorAll('button')].find((b) => text(b) === 'Entrar con la cuenta') as HTMLButtonElement;
    await act(async () => { go.click(); });
    await until(() => opened.length === 1, 'Microsoft opened');
    assert.equal(opened[0], 'https://login.example.com/authorize?state=x');
    const sent = local.to('POST /api/mail/accounts')[0]!.body as { account: { oauth: { clientId: string }; imap?: unknown }; password?: string };
    assert.equal(sent.account.oauth.clientId, 'client-0001');
    assert.equal(sent.password, undefined, 'no password is sent');
    assert.equal(sent.account.imap, undefined, 'the servers are Microsoft\'s, not the page\'s');
    assert.equal(local.to('POST /api/mail/accounts/check').length, 0, 'nothing to check with a password');
    await until(() => /Pide entrar con la cuenta/.test(text(root)), 'the account asks to sign in');
    render(null, root);
    root.remove();
  } finally { globalThis.open = open; }
});

test('on a server the form asks for the application\'s secret and its expiry, and warns before it expires', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const soon = Date.now() + 5 * 24 * 3600_000;
  fakeServer({
    'GET /api/mail/settings': {
      ...view, signIn: { redirectUrl: 'https://battuta.example.com/api/connectors/callback', server: true },
      accounts: [{ id: 'm1', name: 'Trabajo', address: 'ana@example.com', user: 'ana@example.com', provider: 'microsoft365', hiddenFolders: [], keepImported: 5_000, aliases: [], signatures: {}, password: 'present', status: { state: 'idle' }, oauth: { clientId: 'client-0001', tenant: 'organizations', hasSecret: true, secretExpiresAt: soon } }],
    } satisfies MailSettingsView,
  });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  await until(() => !!root.querySelector('[data-mail-secret="soon"]'), 'the expiry notice');
  assert.match(text(root), /Salir de la cuenta/);
  const edit = [...root.querySelectorAll('button')].find((b) => text(b) === 'Editar') as HTMLButtonElement;
  await act(async () => { edit.click(); });
  await settle();
  const labels = [...root.querySelectorAll('.mst-account-form .ds-field .ds-field-label')].map((l) => text(l));
  assert.ok(labels.includes('Secreto de la aplicación') && labels.includes('El secreto caduca el'));
  assert.match(text(root.querySelector('details.mst-guide')), /Crea el secreto/);
  assert.match(text(root.querySelector('.mst-redirect')), /https:\/\/battuta\.example\.com\/api\/connectors\/callback/);
  render(null, root);
  root.remove();
});

test('the form cannot be saved until what it needs is there, says what is missing, and every field has its help', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const local = fakeServer({ 'GET /api/mail/settings': view, 'POST /api/mail/accounts/check': { receive: { ok: true }, send: { ok: true } }, 'POST /api/mail/accounts': view });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  const f = await addForm(root);
  const save = () => [...root.querySelectorAll('button')].find((b) => text(b) === 'Guardar cuenta') as HTMLButtonElement;
  const missing = () => text(root.querySelector('#mst-missing'));
  await settle();
  assert.equal(save().disabled, true);
  assert.equal(save().getAttribute('aria-describedby'), 'mst-missing');
  assert.equal(missing(), 'Para guardar falta: Nombre, Dirección, Usuario, Contraseña.');
  // Every field says what to put and where to find it, tied to the field.
  for (const label of ['Nombre', 'Dirección', 'Usuario', 'Contraseña']) {
    const input = f.input(label);
    const ids = (input.getAttribute('aria-describedby') ?? '').split(' ');
    const help = ids.map((id) => root.querySelector(`#${id}`)).find((e) => e?.classList.contains('mst-hint'));
    assert.ok(help && text(help).length > 20, `${label} has its help`);
  }
  assert.match(text(root.querySelector('#mst-hint-user')), /Casi siempre es la dirección completa/);
  await f.type('Nombre', 'Casa');
  await f.type('Dirección', 'ana@casa.example');
  await f.type('Usuario', 'ana@casa.example');
  assert.equal(missing(), 'Para guardar falta: Contraseña.');
  await f.type('Contraseña', 'xxxx');
  await settle();
  assert.equal(root.querySelector('#mst-missing'), null);
  assert.equal(save().disabled, false);

  // «Otro»: the servers are needed too, and Avanzado opens with their help.
  await f.type('Proveedor', 'custom');
  await settle();
  assert.equal(save().disabled, true);
  assert.equal(missing(), 'Para guardar falta: Servidor de entrada (IMAP), Servidor de salida (SMTP).');
  assert.equal((root.querySelector('details.mst-advanced') as HTMLDetailsElement).open, true);
  assert.match(text(root.querySelector('#mst-hint-imapHost')), /Suele estar en su ayuda/);
  assert.match(text(root.querySelector('#mst-hint-imapPort')), /993/);
  assert.match(text(root.querySelector('#mst-hint-imapTls')), /TLS es lo normal/);
  assert.match(text(root.querySelector('#mst-hint-authserv')), /Authentication-Results/);
  await f.type('Servidor de entrada (IMAP)', 'imap.casa.example');
  await f.type('Servidor de salida (SMTP)', 'smtp.casa.example');
  await settle();
  assert.equal(save().disabled, false);

  // Microsoft: the application's id instead of a password.
  await f.type('Proveedor', 'microsoft365');
  await settle();
  assert.equal(missing(), 'Para guardar falta: Id. de la aplicación.');
  assert.equal(local.to('POST /api/mail/accounts').length, 0, 'nothing was saved on the way');
  render(null, root);
  root.remove();
});

test('a provider that takes an app password says so under the password, with its official link', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  fakeServer({ 'GET /api/mail/settings': view });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  const f = await addForm(root);
  const note = () => root.querySelector('#mst-app-password') as HTMLElement | null;
  // Gmail, the provider a new account starts on.
  await settle();
  assert.ok(note(), 'the note for Gmail');
  assert.match(text(note()), /Gmail pide una contraseña de aplicación/);
  assert.match(text(note()), /No es tu contraseña de siempre/);
  assert.match(text(note()), /verificación en dos pasos/);
  assert.match(text(note()), /cuenta de empresa/);
  const link = note()!.querySelector('a') as HTMLAnchorElement;
  assert.equal(link.getAttribute('href'), 'https://myaccount.google.com/apppasswords');
  assert.equal(link.getAttribute('target'), '_blank');
  assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
  assert.match(f.input('Contraseña').getAttribute('aria-describedby') ?? '', /mst-app-password/, 'the password field is described by the note');

  // Fastmail: its own page, and no two-step verification asked for.
  await f.type('Proveedor', 'fastmail');
  await settle();
  assert.equal(note()?.querySelector('a')?.getAttribute('href'), 'https://www.fastmail.help/hc/articles/360058752854');
  assert.doesNotMatch(text(note()), /verificación en dos pasos/);
  await f.type('Proveedor', 'icloud');
  await settle();
  assert.equal(note()?.querySelector('a')?.getAttribute('href'), 'https://support.apple.com/102654');
  await f.type('Proveedor', 'yahoo');
  await settle();
  assert.equal(note()?.querySelector('a')?.getAttribute('href'), 'https://help.yahoo.com/kb/SLN15241.html');

  // A provider with a normal password, or one that signs in with the account: no note.
  await f.type('Proveedor', 'custom');
  await settle();
  assert.equal(note(), null);
  assert.equal(f.input('Contraseña').getAttribute('aria-describedby'), 'mst-hint-password', 'only the field\'s own help');
  await f.type('Proveedor', 'microsoft365');
  await settle();
  assert.equal(note(), null);
  render(null, root);
  root.remove();
});

test('an account the server refused says so in Ajustes, never «missing», and «Reintentar» starts it again', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const refused: MailSettingsView = { ...view, accounts: [{ ...view.accounts[0]!, status: { state: 'needs-action', reason: 'rejected' } }] };
  const local = fakeServer({ 'GET /api/mail/settings': refused, 'POST /api/mail/accounts/a1/retry': { ok: true } });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  await until(() => /Entrada rechazada/.test(text(root)), 'the refused chip');
  assert.match(text(root), /El servidor rechazó la entrada a Trabajo\. La contraseña está guardada\./);
  assert.doesNotMatch(text(root), /Falta la contraseña/);
  const retry = [...root.querySelectorAll('button')].find((b) => text(b) === 'Reintentar') as HTMLButtonElement;
  await act(async () => { retry.click(); });
  await until(() => local.to('POST /api/mail/accounts/a1/retry').length === 1, 'the retry');
});

test('the rich editor gives every change to its caller', async () => {
  const { RichEditor } = await import('../web/src/components/mail/RichEditor.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  let value = '';
  render(h(RichEditor, { value: '', onChange: (html: string) => { value = html; }, label: 'Texto' }), root);
  await settle();
  const area = root.querySelector<HTMLElement>('[role="textbox"]')!;
  area.innerHTML = '<p>Hola</p>';
  area.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  assert.equal(value, '<p>Hola</p>');
});

test('the rich editor losing the focus before it paints a text from outside does not bring the old one back', async () => {
  const { RichEditor } = await import('../web/src/components/mail/RichEditor.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  const seen: string[] = [];
  const draw = (value: string) => render(h(RichEditor, { value, onChange: (html: string) => { seen.push(html); }, label: 'Texto' }), root);
  await act(async () => { draw('<p>Firma</p>'); });
  const editor = root.querySelector<HTMLElement>('.bt-mail-rich-text')!;
  // The model's text is given to the editor, and the focus leaves before its effect paints it.
  await act(async () => {
    draw('<p>Lo que escribió el modelo</p><p>Firma</p>');
    editor.dispatchEvent(new Event('focusout', { bubbles: true }));
  });
  assert.deepEqual(seen, [], 'nothing changed in the editor: there is nothing to say');
  assert.match(editor.innerHTML, /Lo que escribió el modelo/);
  // What an IME left in the text is still taken when the focus leaves.
  editor.innerHTML = '<p>Hola</p>';
  await act(async () => { editor.dispatchEvent(new Event('focusout', { bubbles: true })); });
  assert.deepEqual(seen, ['<p>Hola</p>']);
  await act(async () => { render(null, root); });
  root.remove();
});

test('the signature of each address is edited with the basic format and saved alone in its account', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const withAlias: MailSettingsView = {
    ...view,
    accounts: [{ ...view.accounts[0]!, aliases: ['ventas@example.com'], signatures: {} }],
  };
  const local = fakeServer({
    'GET /api/mail/settings': withAlias,
    'POST /api/mail/accounts/a1/signatures': (c: { body: { signatures: Record<string, string> } }) => ({
      ...withAlias, accounts: [{ ...withAlias.accounts[0]!, signatures: c.body.signatures }],
    }),
  });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await until(() => !!root.querySelector('.mst-account-signature'), 'the signature block');
  const details = root.querySelector<HTMLDetailsElement>('.mst-account-signature')!;
  details.open = true;
  const address = details.querySelector<HTMLSelectElement>('select')!;
  assert.deepEqual([...address.options].map((o) => o.value), ['ana@example.com', 'ventas@example.com']);
  await act(async () => {
    address.value = 'ventas@example.com';
    address.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
  const area = root.querySelector<HTMLElement>('.mst-account-signature [role="textbox"]')!;
  await act(async () => {
    area.focus();
    area.innerHTML = '<p>Ventas <b>Norte</b></p>';
    area.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: 'Ventas' }));
  });
  await settle();
  assert.match(area.innerHTML, /Ventas/, 'the editor keeps what was typed');
  const save = [...root.querySelectorAll<HTMLButtonElement>('.mst-account-signature button')].find((b) => text(b) === 'Guardar la firma')!;
  save.click();
  await until(() => local.to('POST /api/mail/accounts/a1/signatures').length === 1, 'the signature saved');
  assert.deepEqual(local.to('POST /api/mail/accounts/a1/signatures')[0]!.body, { signatures: { 'ventas@example.com': '<p>Ventas <b>Norte</b></p>' } });
  assert.ok(local.to('GET /api/mail/settings').length >= 1, 'its own light save, the settings read again');
});

test('an account saved with POP says it is no longer supported, and «Pasar a IMAP» proposes, says why it fails, and switches', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const pop = { ...view.accounts[0]!, id: 'p1', provider: 'custom', imap: undefined, pop: { host: 'pop.example.org', port: 995, tls: 'implicit' as const }, status: { state: 'needs-action', reason: 'pop' as const } };
  const before: MailSettingsView = { ...view, accounts: [pop] };
  const after: MailSettingsView = { ...view, accounts: [{ ...pop, pop: undefined, imap: { host: 'imap.example.org', port: 993, tls: 'implicit' }, status: { state: 'syncing' } }] };
  let answer: { ok: boolean; reason?: string } = { ok: false, reason: 'rejected' };
  const local = fakeServer({
    'GET /api/mail/settings': before,
    'GET /api/mail/accounts/p1/imap': { imap: { host: 'imap.example.org', port: 993, tls: 'implicit' } },
    'POST /api/mail/accounts/p1/imap': () => ({ result: { ...answer, imap: { host: 'imap.example.org', port: 993, tls: 'implicit' } }, settings: answer.ok ? after : before }),
  });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  await until(() => /POP ya no se admite/.test(text(root)), 'the chip');
  const card = root.querySelector('[data-mail-account="p1"]')!;
  assert.match(text(card), /Trabajo: esta cuenta usa POP, que ya no se admite\./);
  const buttons = [...card.querySelectorAll('button')].map((b) => text(b)).filter(Boolean);
  assert.deepEqual(buttons, ['Pasar a IMAP', 'Borrar cuenta', 'Guardar la firma'], 'passing it, removing it, and its signature');
  await act(async () => { (card.querySelector('button') as HTMLButtonElement).click(); });
  const dialog = await until(() => document.querySelector('.ds-dialog'), 'the dialog');
  assert.match(text(dialog), /Pasar Trabajo a IMAP/);
  const host = dialog.querySelector('input.mono') as HTMLInputElement;
  assert.equal(host.value, 'imap.example.org', 'the proposed server');
  const confirm = () => [...dialog.querySelectorAll('.ds-dialog-actions button, button')].filter((b) => text(b) === 'Pasar a IMAP').at(-1) as HTMLButtonElement;
  await act(async () => { confirm().click(); });
  await until(() => dialog.querySelector('[data-mail-to-imap="error"]'), 'the reason');
  assert.match(text(dialog), /El servidor rechazó la entrada/);
  assert.deepEqual(local.to('POST /api/mail/accounts/p1/imap')[0]!.body, { imap: { host: 'imap.example.org', port: 993, tls: 'implicit' } });
  answer = { ok: true };
  await act(async () => { confirm().click(); });
  await until(() => !document.querySelector('.ds-dialog'), 'the dialog closed');
  await until(() => /IMAP imap\.example\.org/.test(text(root)), 'the account reads by IMAP');
  assert.doesNotMatch(text(root), /POP ya no se admite/);
});

test('a Microsoft account saved with POP: the server is not editable, and a refused sign-in offers «Entrar con la cuenta»', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const ms = {
    id: 'm9', name: 'Empresa', address: 'ana@example.com', user: 'ana@example.com', provider: 'microsoft365', hiddenFolders: [], keepImported: 5_000, aliases: [], signatures: {},
    password: 'present' as const, pop: { host: 'outlook.office365.com', port: 995, tls: 'implicit' as const }, status: { state: 'needs-action', reason: 'pop' as const },
    oauth: { clientId: 'client-0001', tenant: 'organizations', hasSecret: false },
  };
  const before: MailSettingsView = { ...view, accounts: [ms] };
  const imap = { host: 'outlook.office365.com', port: 993, tls: 'implicit' };
  const local = fakeServer({
    'GET /api/mail/settings': before,
    'GET /api/mail/accounts/m9/imap': { imap },
    'POST /api/mail/accounts/m9/imap': { result: { ok: false, reason: 'needs-sign-in', imap }, settings: before },
    'POST /api/mail/accounts/m9/sign-in': { url: 'https://login.example.com/authorize?state=z' },
  });
  const opened: string[] = [];
  const open = globalThis.open;
  globalThis.open = ((u: string) => { opened.push(u); return null; }) as typeof globalThis.open;
  try {
    const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
    const root = document.createElement('div');
    document.body.append(root);
    render(h(MailSettingsSection, {}), root);
    await settle();
    const card = await until(() => root.querySelector('[data-mail-account="m9"]'), 'the card');
    await act(async () => { (card.querySelector('button') as HTMLButtonElement).click(); });
    const dialog = await until(() => document.querySelector('.ds-dialog'), 'the dialog');
    await until(() => dialog.querySelector('[data-mail-to-imap="server"]'), 'the provider’s server, as text');
    assert.equal(dialog.querySelectorAll('input').length, 0, 'nothing to edit: the token only goes to its provider');
    const pass = [...dialog.querySelectorAll('button')].filter((b) => text(b) === 'Pasar a IMAP').at(-1) as HTMLButtonElement;
    await act(async () => { pass.click(); });
    await until(() => /vuelve a entrar con la cuenta/.test(text(dialog)), 'sign in again');
    assert.deepEqual(local.to('POST /api/mail/accounts/m9/imap')[0]!.body, { imap });
    const signIn = [...dialog.querySelectorAll('button')].find((b) => text(b) === 'Entrar con la cuenta') as HTMLButtonElement;
    await act(async () => { signIn.click(); });
    await until(() => opened.length === 1, 'Microsoft opened');
    render(null, root);
    root.remove();
  } finally { globalThis.open = open; }
});

test('a POP account on a Battuta that cannot save passwords: the dialog offers neither another server nor a password', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const pop = { ...view.accounts[0]!, id: 'p2', provider: 'custom', imap: undefined, pop: { host: 'pop.example.org', port: 995, tls: 'implicit' as const }, status: { state: 'needs-action', reason: 'pop' as const } };
  const imap = { host: 'imap.example.org', port: 993, tls: 'implicit' };
  const before: MailSettingsView = { ...view, secretsReadOnly: true, accounts: [pop] };
  const local = fakeServer({
    'GET /api/mail/settings': before,
    'GET /api/mail/accounts/p2/imap': { imap },
    'POST /api/mail/accounts/p2/imap': { result: { ok: false, reason: 'rejected', imap }, settings: before },
  });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  const card = await until(() => root.querySelector('[data-mail-account="p2"]'), 'the card');
  await act(async () => { (card.querySelector('button') as HTMLButtonElement).click(); });
  const dialog = await until(() => document.querySelector('.ds-dialog'), 'the dialog');
  await until(() => dialog.querySelector('[data-mail-to-imap="server"]'), 'the proposed server, as text');
  assert.equal(dialog.querySelectorAll('input, select').length, 0, 'nothing to type: the stored password only goes to the proposed server');
  assert.match(text(dialog), /Este Battuta no guarda contraseñas/);
  const pass = [...dialog.querySelectorAll('button')].filter((b) => text(b) === 'Pasar a IMAP').at(-1) as HTMLButtonElement;
  await act(async () => { pass.click(); });
  await until(() => dialog.querySelector('[data-mail-to-imap="error"]'), 'the reason');
  assert.deepEqual(local.to('POST /api/mail/accounts/p2/imap')[0]!.body, { imap }, 'no password sent');
  render(null, root);
  root.remove();
});

test('the free-model warning appears only when a free model is chosen', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  fakeServer({ 'GET /api/mail/settings': { ...view, classify: { ...view.classify, model: 'opencode/free-model' } } });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  await until(() => /Modelo gratuito/.test(text(root)), 'the free-model warning');
});

test('Respuestas: no model by default, the person\'s voice, the switch and the caps are saved; a cap out of range is said', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const local = fakeServer({
    'GET /api/mail/settings': view,
    'POST /api/mail/settings': (c: { body: unknown }) => ({ ...view, reply: { ...view.reply, ...(c.body as { reply: object }).reply } }),
  });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  await until(() => !!root.querySelector('[data-mail-settings="reply"]'), 'the Respuestas card');
  const card = root.querySelector('[data-mail-settings="reply"]')!;
  assert.match(text(card), /Ninguno: sin borradores automáticos/, 'no model is chosen for the person');
  assert.match(text(card), /Necesita un modelo/);
  assert.match(text(card), /Nunca el HTML/);
  const voice = card.querySelector('textarea') as HTMLTextAreaElement;
  await act(async () => { voice.value = 'Breve, de tú. Firma: Ana.'; voice.dispatchEvent(new Event('input', { bubbles: true })); });
  const auto = card.querySelector('button[role="switch"]') as HTMLButtonElement;
  assert.equal(auto.getAttribute('aria-checked'), 'true');
  await act(async () => { auto.click(); });
  const save = [...root.querySelectorAll('button')].find((b) => text(b) === 'Guardar') as HTMLButtonElement;
  await act(async () => { save.click(); });
  await until(() => local.to('POST /api/mail/settings').length === 1, 'the save');
  assert.deepEqual((local.to('POST /api/mail/settings')[0]!.body as { reply: unknown }).reply, { model: null, instructions: 'Breve, de tú. Firma: Ana.', auto: false });

  // How they are paced and what they may spend: Avanzado › Topes, gasto y carpetas.
  const { MailLimitsSection } = await import('../web/src/screens/settings-mail-limits.tsx');
  const limits = await page(MailLimitsSection);
  const pace = limits.querySelector('[data-mail-settings="reply"]')!;
  const keep = [...pace.querySelectorAll<HTMLButtonElement>('button[role="switch"]')].find((b) => b.getAttribute('aria-label') === 'Guardar una copia de lo que envío')!;
  assert.equal(keep.getAttribute('aria-checked'), 'true');
  await act(async () => { keep.click(); });
  const perSender = pace.querySelector('input[type="number"]') as HTMLInputElement;
  await act(async () => { perSender.value = '0'; perSender.dispatchEvent(new Event('input', { bubbles: true })); });
  const saveLimits = [...limits.querySelectorAll('button')].find((b) => text(b) === 'Guardar') as HTMLButtonElement;
  await act(async () => { saveLimits.click(); });
  await settle();
  assert.equal(local.to('POST /api/mail/settings').length, 1, 'a cap out of range is not sent');
  assert.match(text(pace), /Escribe un número entre 1 y 100/);
  await act(async () => { perSender.value = '4'; perSender.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { saveLimits.click(); });
  await until(() => local.to('POST /api/mail/settings').length === 2, 'the save of the caps');
  const sent = local.to('POST /api/mail/settings')[1]!.body as { reply: unknown };
  assert.deepEqual(sent.reply, { saveSent: false, perSenderPerHour: 4, burstSeconds: 15, maxTokens: 200_000 });
  render(null, limits);
  limits.remove();
  render(null, root);
  root.remove();
});

test('Respuestas warns when a free model writes the drafts', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  fakeServer({ 'GET /api/mail/settings': { ...view, classify: { ...view.classify, model: null }, reply: { ...view.reply, model: 'opencode/free-model' } } });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  await until(() => /Modelo gratuito/.test(text(root.querySelector('[data-mail-settings="reply"]'))), 'the free-model warning in Respuestas');
  assert.match(text(root.querySelector('[data-mail-settings="reply"]')), /Cuando llega un correo importante/);
  render(null, root);
  root.remove();
});

test('per-account notices: Importantes by default, and «Ninguno» saves at once without the Guardar card', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const local = fakeServer({
    'GET /api/mail/settings': view,
    'POST /api/mail/accounts/a1/notices': (c: { body: { notices: string } }) => ({ ...view, accounts: [{ ...view.accounts[0]!, notices: c.body.notices }] }),
  });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  await until(() => /Trabajo/.test(text(root)), 'the account');
  const picker = [...root.querySelectorAll('select')].find((s) => s.getAttribute('aria-label') === 'Avisos de Trabajo') as HTMLSelectElement;
  assert.ok(picker, 'the account has its notices picker');
  assert.equal(picker.value, 'important', 'important mail is announced by default');
  assert.match(text(root), /nunca el cuerpo/, 'the card says what a notice carries');
  await act(async () => { picker.value = 'none'; picker.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle();
  await until(() => local.to('POST /api/mail/accounts/a1/notices').length === 1, 'the notices save');
  assert.deepEqual(local.to('POST /api/mail/accounts/a1/notices')[0]!.body, { notices: 'none' });
  assert.equal(picker.value, 'none', 'the picker keeps what was chosen');
  assert.equal(local.to('POST /api/mail/accounts/a1/edit').length, 0, 'the account’s connection is not touched');
  assert.equal(local.to('POST /api/mail/settings').length, 0, 'the other cards are not saved');
  render(null, root);
  root.remove();
});

test('per-account notices: a save that fails puts the saved level back and says so', async () => {
  const { appState, t } = await import('../web/src/store.ts');
  const { toast } = await import('../web/src/toast.ts');
  appState.value = stateOf({ lang: 'es' });
  // A level saved before that is not the default, so going back to it is going back to what was saved.
  const saved = { ...view, accounts: [{ ...view.accounts[0]!, notices: 'all' as const }] };
  const local = fakeServer({
    'GET /api/mail/settings': saved,
    'POST /api/mail/accounts/a1/notices': () => failure(500, 'failed'),
  });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  await until(() => /Trabajo/.test(text(root)), 'the account');
  const picker = [...root.querySelectorAll('select')].find((s) => s.getAttribute('aria-label') === 'Avisos de Trabajo') as HTMLSelectElement;
  assert.equal(picker.value, 'all', 'the saved level');
  await act(async () => { picker.value = 'none'; picker.dispatchEvent(new Event('change', { bubbles: true })); });
  await until(() => local.to('POST /api/mail/accounts/a1/notices').length === 1, 'the refused save');
  await until(async () => { await settle(); return toast.value?.text === t.value('settingsMail.noticesFailed'); }, 'the failure toast');
  assert.equal(toast.value?.alert, true, 'said as an alert');
  await until(async () => { await settle(); return picker.value === 'all' && !picker.disabled; }, 'the saved level back');
  render(null, root);
  root.remove();
  toast.value = null;
});

test('with a read-only secret store the screen says so and cannot add an account', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  fakeServer({ 'GET /api/mail/settings': { ...view, secretsReadOnly: true } });
  const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await settle();
  await until(() => /Las contraseñas no se guardan aquí/.test(text(root)), 'the read-only notice');
  const add = [...root.querySelectorAll('button')].find((b) => text(b) === 'Añadir cuenta') as HTMLButtonElement;
  assert.equal(add.disabled, true);
});
