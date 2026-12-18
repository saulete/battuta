import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';

/**
 * End to end in a real browser (Chrome): a routine from «Automatizar» — proposal, «Probar», «Crear»
 * staying in the session, «Editar» from its detail with its session and without one. At every step
 * no exception in the page. Skipped where there is no Chrome.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const panelText = (page: Page) => page.eval<string>(`(document.querySelector('.automate') ?? document.body).innerText`);
/** In the session, with its «Automatizar» form in view (on a phone, its own tab: `/automate`). */
const inSession = (page: Page, id: string) => page.waitFor(`location.hash.startsWith('#/session/${id}') && !!document.querySelector('.automate')`, `the session ${id} with its «Automatizar» form`);

/** A routine proposed in a session: tried, created, then «Editar» from its detail. */
async function routinePath(page: Page, s: Awaited<ReturnType<typeof browserApp>>, proj: string, o: { text: string; name: string; result: RegExp; narrow?: boolean }) {
  const sid = await s.session(proj, o.text);
  await goTo(page, `#/session/${sid}${o.narrow ? '/automate' : ''}`);
  await page.waitFor(`(document.querySelector('.automate')?.innerText ?? '').includes(${JSON.stringify(o.name)}) || [...document.querySelectorAll('.automate input')].some((i) => i.value === ${JSON.stringify(o.name)})`, `the proposal «${o.name}» in the form`);
  await page.click('Probar');
  await page.waitFor(`${o.result}.test(document.querySelector('.automate')?.innerText ?? '')`, `the trial's result for «${o.name}»`, 30_000);
  await page.click('Crear la rutina');
  await page.waitFor(`document.body.innerText.includes(${JSON.stringify(`Rutina creada: ${o.name}`)}) && document.body.innerText.includes('Ver la rutina')`, `the notice of «${o.name}» with «Ver la rutina»`);
  await inSession(page, sid);
  await page.waitFor(`/creado en esta sesión/i.test(document.querySelector('.automate')?.innerText ?? '')`, 'the tab stays in the session, the draft gone, what was made listed');
  assert.match(await panelText(page), new RegExp(o.name), 'what was made, listed in the session');
  const routines = (await s.get<{ routines: { id: string; name: string }[] }>('/api/routines')).routines;
  const r = routines.find((x) => x.name === o.name);
  assert.ok(r, `the routine «${o.name}» was created`);
  // «Editar» from its detail: the session that made it, with the routine's form loaded. Ajustes has
  // the ✦ door; the header no longer has a second one.
  await goTo(page, `#/routines/r-${r.id}`);
  await page.click('Ajustes');
  await page.click(o.text.includes('script') ? 'Cambiarlo con IA' : 'Mejorarla con IA');
  if (o.narrow) {
    // A phone shows one pane: the chat first, its tabs open the element's canvas (the form).
    await page.waitFor(`/^#\\/session\\//.test(location.hash) && !!document.querySelector('.bt-session-pane [role="tab"]')`, 'the session on a phone');
  } else {
    await page.waitFor(`/^#\\/session\\//.test(location.hash) && !!document.querySelector('.bt-session-canvas')`, 'the session with the routine canvas');
  }
  await page.click('Editar');
  await inSession(page, sid);
  await page.waitFor(`/Cambio de rutina/.test(document.querySelector('.automate')?.innerText ?? '')`, 'the change form loaded');
  assert.deepEqual(page.errors, [], `no exception in the page along «${o.name}»`);
}

test('a script routine and an AI routine from «Automatizar», end to end in the browser (1440)', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  try {
    const proj = await s.project();
    await signIn(b.page, s);
    await routinePath(b.page, s, proj, { text: 'propose script', name: 'Disk check', result: /código 1/ });
    await routinePath(b.page, s, proj, { text: 'propose', name: 'Daily summary', result: /terminó bien/ });
  } finally { await b.close(); await s.close(); }
});

test('the same path on a phone (390)', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 390, 844);
  try {
    const proj = await s.project();
    await signIn(b.page, s);
    await routinePath(b.page, s, proj, { text: 'propose script', name: 'Disk check', result: /código 1/, narrow: true });
  } finally { await b.close(); await s.close(); }
});

test('«Editar» of a routine with no session opens a session that waits: nothing starts, the form is loaded', { skip, timeout: 120_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  try {
    const proj = await s.project();
    const made = await (await s.post('/api/routines', { draft: { projectPath: proj, name: 'Informe a mano', schedule: '0 9 * * *', prompt: 'Resume el día' }, choice: {} })).json() as { id: string };
    await signIn(b.page, s);
    const launched = s.engine.sessions.length;
    await goTo(b.page, `#/routines/r-${made.id}`);
    await b.page.click('Ajustes');
    await b.page.click('Mejorarla con IA');
    const sid = await b.page.waitFor<string>(`/^#\\/session\\/[^/]+/.test(location.hash) && document.querySelector('.bt-session-canvas') ? location.hash.split('/')[2] : ''`, 'a new session with its canvas');
    await b.page.click('Editar');
    await b.page.waitFor(`/Cambio de rutina/.test(document.querySelector('.automate')?.innerText ?? '')`, 'the change form loaded');
    assert.ok([...await b.page.eval<string[]>(`[...document.querySelectorAll('.automate input')].map((i) => i.value)`)].includes('Informe a mano'), 'the routine in the form');
    assert.equal(s.engine.sessions.length, launched, 'no assistant started: nothing spent');
    assert.ok(sid);
    assert.deepEqual(b.page.errors, [], 'no exception in the page');
  } finally { await b.close(); await s.close(); }
});
