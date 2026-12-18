import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';
import { until } from './until.ts';

/**
 * End to end in a real browser: a session opened from a routine's run, with «Ver el chat», keeps its
 * origin in the address — Sesiones with its column, the rail on Automatizar and «‹ the routine» —
 * across a tab and a reload, and the back link (on a phone, the arrow) returns to the routine;
 * «atrás» returns to the session with its origin. Skipped where there is no Chrome.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const sessionWith = (id: string, r: string, tab = '') => `#/session/${id}${tab}?from=routines:r-${r}`;
/** The session in Sesiones, with its back link and (on a computer) the rail on Automatizar. */
const onOrigin = (page: Page, sid: string, routineId: string, name: string, tab = '') =>
  page.waitFor(
    `decodeURIComponent(location.hash) === ${JSON.stringify(sessionWith(sid, routineId, tab))} && !document.querySelector('.bt-inbox-pane') &&
     [...document.querySelectorAll('.bt-rail-item[aria-current="page"]')].some((b) => b.getAttribute('aria-label') === 'Automatizar') &&
     (document.querySelector('a.bt-session-back')?.textContent ?? '').includes(${JSON.stringify(name)})`,
    `the session ${sid} in Sesiones, from the routine «${name}»`,
  );
/** The same on a phone: no rail, and the way back is the arrow. */
const onOriginPhone = (page: Page, sid: string, routineId: string, name: string) =>
  page.waitFor(
    `decodeURIComponent(location.hash) === ${JSON.stringify(sessionWith(sid, routineId))} && !document.querySelector('.bt-inbox-pane') &&
     (document.querySelector('a.bt-session-back')?.textContent ?? '').includes(${JSON.stringify(name)})`,
    `the session ${sid} in Sesiones, from the routine «${name}» (phone)`,
  );

async function routine(s: Awaited<ReturnType<typeof browserApp>>, proj: string, name: string): Promise<string> {
  const made = (await (await s.post('/api/routines', {
    draft: { projectPath: proj, name, schedule: '0 9 * * *', prompt: 'Resume el día' },
    choice: {},
  })).json()) as { id: string };
  return made.id;
}

/** Runs the routine once and waits for its session to be idle; the session's id. */
async function runOf(s: Awaited<ReturnType<typeof browserApp>>, rid: string): Promise<string> {
  await s.post(`/api/routines/${rid}/run`);
  let sid = '';
  await until(async () => {
    const v = await s.get<{ routines: { id: string; runs: { sessionId?: string }[] }[] }>('/api/routines');
    const run = v.routines.find((r) => r.id === rid)?.runs?.[0];
    if (!run?.sessionId) return false;
    const st = await s.get<{ summary: { state: string } }>(`/api/sessions/${run.sessionId}`);
    if (st.summary.state !== 'idle') return false;
    sid = run.sessionId;
    return true;
  }, `the routine «${rid}» to run`);
  return sid;
}

/** From the routine's canvas, unfold its run's «Qué hizo» and open the whole conversation. */
async function seeRun(page: Page, rid: string): Promise<void> {
  await goTo(page, `#/routines/r-${rid}?tab=runs`);
  await page.waitFor(`!!document.querySelector('.rc-run .rc-what-btn:not([disabled])')`, 'the routine’s run');
  await page.eval(`document.querySelector('.rc-run .rc-what-btn')?.click()`);
  await page.waitFor(`!!document.querySelector('.rc-run-what .rc-run-what-end button')`, 'what the run did');
  await page.eval(`document.querySelector('.rc-run-what .rc-run-what-end button')?.click()`);
}

test('a session from a routine: without the list, its tab and a reload keep the origin, and «atrás» comes back (1440)', { skip, timeout: 120_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  try {
    const proj = await s.project();
    const rid = await routine(s, proj, 'Informe diario');
    const sid = await runOf(s, rid);
    await signIn(b.page, s);

    await seeRun(b.page, rid);
    await onOrigin(b.page, sid, rid, 'Informe diario');
    assert.equal(await b.page.eval<string | null>(`document.querySelector('.bt-inbox-pane')`), null, 'no Bandeja list');
    await b.page.waitFor('document.activeElement?.className.includes("name-btn")', 'the keyboard on the session\'s title');

    // Another tab of the canvas writes the address and keeps the origin.
    await b.page.click('Ficheros');
    await b.page.waitFor(`decodeURIComponent(location.hash) === ${JSON.stringify(sessionWith(sid, rid, '/files'))}`, 'Ficheros with «from»');
    // A reload (a link, a copied address) draws the same.
    const reloadTo = `${s.base}/?reload=1${sessionWith(sid, rid, '/files')}`;
    await b.page.eval(`window.__beforeReload = true; setTimeout(() => { location.href = ${JSON.stringify(reloadTo)}; }, 0)`);
    await b.page.waitFor(`!window.__beforeReload && document.querySelector('.bt-app-shell')`, 'the app after the reload');
    await onOrigin(b.page, sid, rid, 'Informe diario', '/files');

    // «‹ the routine» goes to its detail, and the keyboard goes with it (not to «body»).
    await b.page.click('Volver a Informe diario');
    await b.page.waitFor(`location.hash === ${JSON.stringify(`#/routines/r-${rid}`)} && document.body.innerText.includes('Informe diario')`, 'the routine again');
    await b.page.waitFor('document.activeElement?.matches("h1, .ds-title, .ds-detail-title")', 'the focus on the routine\'s title');
    // «Atrás» returns to the session, with its origin.
    await b.page.eval('history.back()');
    await onOrigin(b.page, sid, rid, 'Informe diario', '/files');
    assert.deepEqual(b.page.errors, [], 'no exception in the page');
  } finally { await b.close(); await s.close(); }
});

test('a project’s Sesiones is a list; a row opens in Sesiones with the project, and the old link follows (1440)', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  try {
    const proj = await s.project();
    const one = await s.session(proj, 'hola');
    const two = await s.session(proj, 'dos');
    const list = await s.get<{ id: string; name: string }[]>('/api/sessions');
    const name = (id: string) => list.find((x) => x.id === id)!.name;
    const p = (await s.get<{ id: string; name: string; path: string }[]>('/api/projects')).find((x) => x.path === proj)!;
    await signIn(b.page, s);

    await goTo(b.page, `#/project/${p.id}`);
    // The project's own tab, not the rail's Sesiones (issue 189).
    await b.page.click('Sesiones', 'main');
    await b.page.waitFor(`decodeURIComponent(location.hash) === ${JSON.stringify(`#/project/${p.id}/sessions`)}`, 'the project’s Sesiones tab');
    await b.page.waitFor(`[...document.querySelectorAll('.bt-project-sessions .ds-row')].some((r) => r.textContent.includes(${JSON.stringify(name(one))}))`, 'the project’s sessions');
    const openRow = (id: string) => b.page.eval(`[...document.querySelectorAll('.bt-project-sessions .ds-row')].find((r) => r.textContent.includes(${JSON.stringify(name(id))}))?.click()`);

    await openRow(one);
    await b.page.waitFor(`decodeURIComponent(location.hash) === ${JSON.stringify(`#/session/${one}?from=project:${p.id}`)} && !document.querySelector('.bt-project-sessions') && (document.querySelector('a.bt-session-back')?.textContent ?? '').includes(${JSON.stringify(p.name)})`, 'the session in Sesiones, with its project to return to');

    // A reload or a link keeps the origin.
    await goTo(b.page, `#/session/${one}?from=project:${p.id}`);
    await b.page.waitFor(`(document.querySelector('a.bt-session-back')?.textContent ?? '').includes(${JSON.stringify(p.name)})`, 'the project still its way back');

    // The old address of the project's session goes to the session, with the project as origin.
    await b.page.eval(`location.hash = ${JSON.stringify(`#/project/${p.id}/sessions?session=${two}`)}`);
    await b.page.waitFor(`decodeURIComponent(location.hash) === ${JSON.stringify(`#/session/${two}?from=project:${p.id}`)} && (document.querySelector('a.bt-session-back')?.textContent ?? '').includes(${JSON.stringify(p.name)})`, 'the old link, translated');

    await b.page.mouseClick('a.bt-session-back');
    await b.page.waitFor(`decodeURIComponent(location.hash) === ${JSON.stringify(`#/project/${p.id}`)} && !!document.querySelector('.bt-project-page')`, 'back to the project');
    assert.deepEqual(b.page.errors, [], 'no exception in the page');
  } finally { await b.close(); await s.close(); }
});

test('on a phone the back arrow returns to the routine (390)', { skip, timeout: 120_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 390, 844);
  try {
    const proj = await s.project();
    const rid = await routine(s, proj, 'Repaso del día');
    const sid = await runOf(s, rid);
    await signIn(b.page, s);

    await seeRun(b.page, rid);
    await onOriginPhone(b.page, sid, rid, 'Repaso del día');
    await b.page.waitFor('document.activeElement?.className.includes("name-btn")', 'the keyboard on the session\'s title');
    // The text link gives way to the arrow, which carries the full name.
    assert.equal(
      await b.page.eval<string>(`getComputedStyle(document.querySelector('a.bt-session-back')).display`),
      'none',
      'the text link is hidden on a phone',
    );
    await b.page.click('Volver a Repaso del día');
    await b.page.waitFor(`location.hash === ${JSON.stringify(`#/routines/r-${rid}`)}`, 'the routine again');
    await b.page.waitFor('document.activeElement?.matches("h1, .ds-title, .ds-detail-title")', 'the focus on the routine\'s title');
    assert.deepEqual(b.page.errors, [], 'no exception in the page');
  } finally { await b.close(); await s.close(); }
});
