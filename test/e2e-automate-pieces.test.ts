import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';

/**
 * End to end in a real browser (Chrome): a recipe and a skill from «Automatizar» — proposal,
 * «Probar», «Crear» staying in the session, «Editar» from their screen with their session and without
 * one, and turning the recipe into a skill with its confirmation, then «Deshacer». At every step no
 * exception in the page. Skipped where there is no Chrome.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const RECIPE = { name: 'resumen-reunion', title: 'Resumen de una reunión', description: 'Resume las notas de una reunión. Se lanza desde Recetas.', instructions: '# Resumen\n\nLee las notas y escribe cinco líneas.', fields: [] };
const automate = (page: Page) => page.eval<string>(`(document.querySelector('.automate') ?? document.body).innerText`);
const inSession = (page: Page, id: string) => page.waitFor(`location.hash.startsWith('#/session/${id}') && !!document.querySelector('.automate')`, `the session ${id} with its «Automatizar» form`);
/** From a piece's canvas, «Editar con IA» opens its session; the canvas's Editar tab shows the form. */
async function openChange(page: Page): Promise<void> {
  await page.click('Editar con IA');
  await page.waitFor(`/^#\\/session\\//.test(location.hash) && !!document.querySelector('.bt-session-canvas')`, 'the session with the piece canvas');
  await page.click('Editar');
}
/**
 * The proposal is in the session's draft on the server. The page opens «Automatizar» by itself only
 * for a draft already there when it first reads the session; one that comes later is said with «Hay
 * un borrador nuevo» instead (it never takes the screen). So the page is opened once it is there.
 */
async function proposed(s: Awaited<ReturnType<typeof browserApp>>, sid: string): Promise<void> {
  const by = Date.now() + 30_000;
  while (!(await s.get<{ draft: { pieceProposal?: unknown } | null }>(`/api/sessions/${sid}/automation`)).draft?.pieceProposal) {
    assert.ok(Date.now() < by, 'the session proposed its piece');
    await new Promise((r) => setTimeout(r, 100));
  }
}
const recipeNames = async (s: Awaited<ReturnType<typeof browserApp>>) => (await s.get<{ recipes: { name: string; layerKind?: string }[] }>('/api/recipes')).recipes.filter((r) => r.layerKind !== 'kit').map((r) => r.name);

test('a recipe from «Automatizar»: tried, created staying in the session, «Editar», turned into a skill and back with «Deshacer»', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({ 'haz una receta': [{ proposeRecipe: RECIPE }] });
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  const page = b.page;
  try {
    const proj = await s.project();
    await signIn(page, s);
    const sid = await s.session(proj, 'haz una receta');
    await proposed(s, sid);
    // A full load with the proposal already on the server: «Automatizar» opens by itself only for a
    // draft that is there when the page first reads the session. Through about:blank, which is a real
    // navigation (a hash change alone is not, and the load event never comes).
    await page.goto('about:blank');
    await page.goto(`${s.base}/#/session/${sid}`);
    await page.waitFor('document.querySelector(".bt-app-shell")', 'the app shell');
    await page.waitFor(`/Borrador de receta/.test(document.querySelector('.automate')?.innerText ?? '')`, 'the recipe proposal in the form');
    // «Para probarla»: a model picked in the options row is the one the trial starts with.
    await page.waitFor(`(() => { const b = document.querySelector('.automate .ds-field--group button.pill[aria-haspopup="dialog"]'); if (!b) return false; b.click(); return true; })()`, 'the trial\'s model pill');
    await page.waitFor(`(() => { const b = [...document.querySelectorAll('.automate .model-menu .model-item')].find((x) => /haiku/i.test(x.textContent)); if (!b) return false; b.click(); return true; })()`, 'Haiku in the trial\'s model menu');
    const before = s.engine.sessions.length;
    await page.click('Probar');
    await page.waitFor(`/terminó bien/.test(document.querySelector('.automate')?.innerText ?? '')`, 'the recipe trial ended well', 30_000);
    const trialRun = s.engine.sessions.slice(before).at(-1);
    assert.ok(trialRun, 'the trial started a session');
    assert.match(trialRun.opts.model ?? '', /haiku/, 'the trial runs with the model picked');
    await page.click('Crear la receta');
    await page.waitFor(`document.body.innerText.includes('Ver la receta')`, 'the «Ver la receta» notice');
    await inSession(page, sid);
    await page.waitFor(`/creado en esta sesión/i.test(document.querySelector('.automate')?.innerText ?? '')`, 'the tab stays in the session with what was made');
    assert.ok((await recipeNames(s)).includes(RECIPE.name), 'the recipe was created');
    // «Editar» from its screen: the session that made it, with its form loaded.
    await page.click('Ver la receta');
    await page.waitFor(`location.hash.startsWith('#/recipes')`, 'the recipe in Recetas');
    await openChange(page);
    await inSession(page, sid);
    await page.waitFor(`/Cambio de receta/.test(document.querySelector('.automate')?.innerText ?? '')`, 'the recipe change loaded');
    // Turned into a skill: the confirmation, saved, then «Deshacer» brings the recipe back as it was.
    await page.click('Skill');
    await page.waitFor(`/Una skill no tiene formulario/.test(document.querySelector('.automate')?.innerText ?? '')`, 'the form turned into a skill');
    // The server keeps the draft as a skill before «Guardar» goes (the page shows it before it is stored).
    const kindBy = Date.now() + 15_000;
    while ((await s.get<{ draft: { kind?: string } | null }>(`/api/sessions/${sid}/automation`)).draft?.kind !== 'skill') {
      assert.ok(Date.now() < kindBy, 'the server keeps the draft as a skill');
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.match(await page.eval<string>(`document.querySelector('.automate')?.innerText ?? ''`), /Una skill no tiene formulario/, 'still a skill right before «Guardar»');
    await page.click('Guardar');
    await page.waitFor(`document.body.innerText.includes('pasará a ser una skill')`, 'the confirmation before turning it into a skill');
    await page.click('Guardar en Skills');
    await page.waitFor(`document.body.innerText.includes('Deshacer')`, 'the notice with «Deshacer»');
    assert.ok(!(await recipeNames(s)).includes(RECIPE.name), 'it is a skill now, no longer a recipe');
    await page.click('Deshacer');
    await page.waitFor('true', 'undo');
    const deadline = Date.now() + 15_000;
    while (!(await recipeNames(s)).includes(RECIPE.name)) {
      assert.ok(Date.now() < deadline, '«Deshacer» brought the recipe back');
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.deepEqual(page.errors, [], 'no exception in the page');
  } finally { await b.close(); await s.close(); }
});

test('a skill from «Automatizar»: tried with a sample task, created staying in the session, «Editar» with its session and without one', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  const page = b.page;
  try {
    const proj = await s.project();
    await signIn(page, s);
    const sid = await s.session(proj, 'proposeskill');
    await proposed(s, sid);
    await goTo(page, `#/session/${sid}`);
    await page.waitFor(`/Borrador de skill/.test(document.querySelector('.automate')?.innerText ?? '')`, 'the skill proposal in the form');
    await page.type('Encargo de ejemplo', 'Resume la semana del proyecto');
    // The trial's model, picked as the person can: the fake session's own model is not in the
    // catalogue the launch is checked against, and a model the assistant serves is.
    await page.waitFor(`(() => { const b = document.querySelector('.automate .ds-field--group button.pill[aria-haspopup="dialog"]'); if (!b) return false; b.click(); return true; })()`, 'the trial\'s model pill');
    await page.waitFor(`(() => { const b = [...document.querySelectorAll('.automate .model-menu .model-item')].find((x) => /haiku/i.test(x.textContent)); if (!b) return false; b.click(); return true; })()`, 'Haiku in the trial\'s model menu');
    const before = s.engine.sessions.length;
    await page.click('Probar');
    await page.waitFor(`/terminó bien/.test(document.querySelector('.automate')?.innerText ?? '')`, 'the skill trial ended well', 30_000);
    const trialRun = s.engine.sessions.slice(before).at(-1);
    assert.ok(trialRun, 'the trial started a session');
    assert.match(trialRun.opts.model ?? '', /haiku/, 'the trial runs with the model picked');
    await page.click('Crear la skill');
    await page.waitFor(`document.body.innerText.includes('Ver la skill')`, 'the «Ver la skill» notice');
    await inSession(page, sid);
    await page.waitFor(`/creado en esta sesión/i.test(document.querySelector('.automate')?.innerText ?? '')`, 'the tab stays in the session with what was made');
    // «Editar» from its screen: the session that made it, with its form loaded.
    await page.click('Ver la skill');
    await page.waitFor(`!location.hash.startsWith('#/session/')`, 'the skill in Skills');
    await openChange(page);
    await inSession(page, sid);
    await page.waitFor(`/Cambio de skill/.test(document.querySelector('.automate')?.innerText ?? '')`, 'the skill change loaded');
    // A skill made by hand, with no session: «Editar» opens one that waits, nothing spent.
    const made = await s.post('/api/library/save', { mode: 'new', kind: 'skill', name: 'notas-a-mano', description: 'Toma notas de una reunión. Úsala cuando pidan notas.', instructions: 'Toma notas.' });
    assert.equal(made.status, 200, await made.clone().text());
    const launched = s.engine.sessions.length;
    await goTo(page, '#/library/notas-a-mano');
    await page.waitFor(`document.body.innerText.includes('notas-a-mano')`, 'the hand-made skill in Skills');
    await openChange(page);
    await page.waitFor(`/^#\\/session\\//.test(location.hash) && !location.hash.startsWith('#/session/${sid}') && /Cambio de skill/.test(document.querySelector('.automate')?.innerText ?? '')`, 'a new waiting session with the skill loaded');
    assert.equal(s.engine.sessions.length, launched, 'no assistant started: nothing spent');
    assert.deepEqual(page.errors, [], 'no exception in the page');
  } finally { await b.close(); await s.close(); }
});
