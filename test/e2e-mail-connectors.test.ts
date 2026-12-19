import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn } from './browser.ts';
import { until } from './until.ts';

/**
 * Correo and Conectores in a real browser with the real server: an account the server refuses is not
 * saved and the password never comes back to the page; a connector with a key exists in the server
 * with that key kept, and the key is never in the page or in the API's JSON.
 */
const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';
const SECRET = 'secreto-e2e-9f3a';
const KEY = 'clave-e2e-71c2';

interface AddAnswer { status: number; body: { error?: string } | null }
interface ProjectRow { id: string; path: string }
interface ConnectorRow {
  name: string;
  auth: 'none' | 'oauth' | 'key';
  keys?: { field: string; set: boolean }[];
  onInProject: boolean | null;
}

const accounts = (s: { get: <T>(path: string) => Promise<T> }) =>
  s.get<{ accounts: unknown[] }>('/api/mail/settings').then((v) => v.accounts);
const connectors = (s: { get: <T>(path: string) => Promise<T> }, project?: string) =>
  s.get<{ connectors: ConnectorRow[] }>(`/api/connectors${project ? `?project=${encodeURIComponent(project)}` : ''}`).then((v) => v.connectors);

test('an account the server refuses is not saved; once right, its password is not in the page again', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({}, { mailOn: true });
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const first = { name: 'Primera', address: 'repetida@example.com', user: 'repetida@example.com', provider: 'gmail' };
    const added = await s.post('/api/mail/accounts', { account: first, password: 'primera' });
    assert.equal(added.status, 200, 'the first account is there');

    await signIn(page, s);
    await goTo(page, '#/settings/mail');
    await page.click('Añadir cuenta');
    await page.waitFor('document.querySelector(".mst-account-form")', 'the account form');
    // No network in the test: the connection check is answered as good, so the server's own refusal
    // of the repeated address is what the test sees. The save itself goes to the real server, and
    // the page keeps its exact answer for the test.
    await page.eval(`(() => {
      const orig = window.fetch;
      window.__e2eAdd = null;
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url.includes('/api/mail/accounts/check')) return new Response(JSON.stringify({ receive: { ok: true }, send: { ok: true } }), { status: 200, headers: { 'content-type': 'application/json' } });
        const method = (init?.method ?? (typeof input === 'string' ? 'GET' : input.method) ?? 'GET').toUpperCase();
        const res = await orig(input, init);
        if (method === 'POST' && new URL(url, location.href).pathname === '/api/mail/accounts') {
          window.__e2eAdd = { status: res.status, body: await res.clone().json().catch(() => null) };
        }
        return res;
      };
    })()`);
    await page.type('Nombre', 'Cuenta de prueba');
    await page.type('Dirección', 'repetida@example.com');
    await page.type('Usuario', 'repetida@example.com');
    await page.type('Contraseña', SECRET);
    await page.click('Guardar cuenta');
    await page.waitFor('document.body.innerText.includes("No se pudo guardar la cuenta.")', 'the server error');
    const refused = await page.eval<AddAnswer | null>('window.__e2eAdd');
    assert.equal(refused?.status, 409, 'the server refuses the repeated address with 409');
    assert.equal(refused?.body?.error, 'exists', 'the server says the address already exists');
    assert.equal((await accounts(s)).length, 1, 'the repeated account is not saved');
    assert.equal(JSON.stringify(await s.get('/api/mail/settings')).includes(SECRET), false, 'the password is not in the API JSON');

    await page.type('Dirección', 'nueva@example.com');
    await page.click('Guardar cuenta');
    const saved = await until(async () => {
      const last = await page.eval<AddAnswer | null>('window.__e2eAdd');
      return (await accounts(s)).length === 2 && last?.status === 200 ? last : null;
    }, 'the corrected account, saved in the server');
    assert.equal(saved.body?.error, undefined, 'the corrected account has no error');

    // A mark on the old page: it is gone once the reloaded one answers, never mistaken for it.
    await page.eval('window.__beforeReload = true; setTimeout(() => location.reload(), 0); true');
    await page.waitFor(`!window.__beforeReload && [...document.querySelectorAll('.mst-account')].some((r) => (r.textContent || '').includes('nueva@example.com'))`, 'the accounts again');
    const html = await page.eval<string>('document.documentElement.outerHTML');
    assert.equal(html.includes(SECRET), false, 'the password does not come back to the page');
    assert.equal(await page.eval(`(() => {
      const row = [...document.querySelectorAll('.mst-account')].find((r) => (r.textContent || '').includes('nueva@example.com'));
      if (row) row.setAttribute('data-e2e-account', 'new'); else return false;
      return true;
    })()`), true, 'the corrected account is on screen');
    await page.click('Editar', '[data-e2e-account="new"]');
    await page.waitFor('document.querySelector(".mst-account-form")', 'the account form again');
    const password = await page.eval<string>(`(() => {
      const input = [...document.querySelectorAll('.mst-account-form input')].find((i) => i.type === 'password');
      return input ? input.value : 'missing';
    })()`);
    assert.equal(password, '', 'the password field comes back empty');
  } finally {
    await b.close();
    await s.close();
  }
});

test('a connector with a key keeps it in the server, and the key is not in the page or the API', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  const markProjectRow = () => page.eval<boolean>(`(() => {
    const row = [...document.querySelectorAll('.cn-project-row')].find((r) => (r.textContent || '').includes('conector-e2e'));
    if (!row) return false;
    row.setAttribute('data-e2e-row', 'connector');
    return true;
  })()`);
  try {
    await signIn(page, s);
    await goTo(page, '#/settings/connectors');
    await page.click('Añadir por dirección u orden');
    await page.waitFor('document.querySelector(".cn-pane")', 'the add form');
    await page.type('Nombre', 'conector-e2e');
    await page.type('Dirección', 'https://example.com/mcp');
    await page.click('Con una clave');
    await page.type('Clave', KEY);
    await page.click('Añadir', '.cn-pane');
    // The address is added first and the key after it: wait for the connector with its key, not for
    // its name alone, or the test could read the moment in between.
    const saved = await until(async () => {
      const c = (await connectors(s)).find((c) => c.name === 'conector-e2e');
      return c?.auth === 'key' && c.keys?.some((k) => k.field === 'header:Authorization' && k.set) ? c : null;
    }, 'the connector with its key, in the server');
    assert.equal(saved.auth, 'key', 'its way in is a key');
    assert.deepEqual(saved.keys, [{ field: 'header:Authorization', set: true }], 'the server keeps the header key');
    assert.equal(JSON.stringify(await s.get('/api/connectors')).includes(KEY), false, 'the key is not in the API JSON');

    await page.waitFor(`[...document.querySelectorAll('.cn-row')].some((r) => (r.textContent || '').includes('conector-e2e'))`, 'the connector row');
    let html = await page.eval<string>('document.documentElement.outerHTML');
    assert.equal(html.includes(KEY), false, 'the key is not in the page');
    await page.eval('window.__beforeReload = true; setTimeout(() => location.reload(), 0); true');
    await page.waitFor(`!window.__beforeReload && [...document.querySelectorAll('.cn-row')].some((r) => (r.textContent || '').includes('conector-e2e'))`, 'the connector row after reload');
    html = await page.eval<string>('document.documentElement.outerHTML');
    assert.equal(html.includes(KEY), false, 'the key is not in the page after reload');

    const path = await s.project();
    const project = (await s.get<ProjectRow[]>('/api/projects')).find((p) => p.path === path);
    assert.ok(project, 'the project is in the server');
    await goTo(page, `#/project/${project.id}`);
    await page.waitFor(`[...document.querySelectorAll('.cn-project-row')].some((r) => (r.textContent || '').includes('conector-e2e'))`, 'the connector switch in the project');
    assert.equal(await markProjectRow(), true, 'the connector row is marked');
    assert.equal(await page.eval<string>(`document.querySelector('[data-e2e-row="connector"] [role="switch"]')?.getAttribute('aria-checked')`), 'true', 'the connector starts on in the project');
    await page.mouseClick('[data-e2e-row="connector"] [role="switch"]');
    await until(async () => (await connectors(s, path)).find((c) => c.name === 'conector-e2e')?.onInProject === false, 'the connector off in the project');
    await page.waitFor(`document.querySelector('[data-e2e-row="connector"] [role="switch"]')?.getAttribute('aria-checked') === 'false'`, 'the switch off');
    assert.equal(await markProjectRow(), true, 'the connector row is marked again');
    await page.mouseClick('[data-e2e-row="connector"] [role="switch"]');
    await until(async () => (await connectors(s, path)).find((c) => c.name === 'conector-e2e')?.onInProject === true, 'the connector on again in the project');
  } finally {
    await b.close();
    await s.close();
  }
});
