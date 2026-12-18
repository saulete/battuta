import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';

/**
 * End to end in a real browser: a link to a session with no origin opens it in Sesiones,
 * with the column and its row marked, and a reload keeps it; «‹ Sesiones» goes back in one step;
 * what is opened from Te toca is a sheet, and «Ver en el chat» opens it in Sesiones with «‹ Te toca»;
 * an old link to En marcha lands in Sesiones; on a phone the column is the whole screen and the
 * arrow returns to it. The fake engine: no assistant runs. Skipped where there is no Chrome.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

/** Which of the rail's destinations is marked (0 Bandeja, 1 Sesiones…), folded or not. */
const railMarked = `[...document.querySelectorAll('.bt-rail-nav .bt-rail-item')].findIndex((b) => b.getAttribute('aria-current') === 'page')`;

/** The session in Sesiones: the column, its row marked, the chat with its name. */
const inSessions = (page: Page, id: string, name: string) =>
  page.waitFor(
    `decodeURIComponent(location.hash) === ${JSON.stringify(`#/session/${id}`)} && !!document.querySelector('.bt-sessions-col') &&
     [...document.querySelectorAll('.bt-sessions-col .bt-sc-row[aria-current]')].some((r) => r.textContent.includes(${JSON.stringify(name)})) &&
     (document.querySelector('.bt-session-pane')?.innerText ?? '').includes(${JSON.stringify(name)})`,
    `the session «${name}» in Sesiones`,
  );

test('a session without an origin opens in Sesiones; a reload keeps it; «‹ Sesiones» is one step back (1440)', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  try {
    const proj = await s.project();
    const one = await s.session(proj, 'hola');
    const two = await s.session(proj, 'dos');
    const list = await s.get<{ id: string; name: string }[]>('/api/sessions');
    const name = (id: string) => list.find((x) => x.id === id)!.name;
    await signIn(b.page, s);

    // A link, as a notice or ⌘K opens it.
    await goTo(b.page, `#/session/${one}`);
    await inSessions(b.page, one, name(one));
    assert.equal(await b.page.eval<number>(railMarked), 1, 'the rail on Sesiones');
    const reloadTo = `${s.base}/?reload=1#/session/${one}`;
    await b.page.eval(`window.__beforeReload = true; setTimeout(() => { location.href = ${JSON.stringify(reloadTo)}; }, 0)`);
    await b.page.waitFor(`!window.__beforeReload && document.querySelector('.bt-app-shell')`, 'the app after the reload');
    await inSessions(b.page, one, name(one));

    // From the section: its page, a row, then «‹ Sesiones» one step back.
    await goTo(b.page, '#/sessions');
    await b.page.waitFor(`!!document.querySelector('.bt-sessions-col') && !document.querySelector('.bt-session-pane') && !!document.querySelector('.bt-room')`, 'Sesiones with nothing open: the control room');
    const steps = await b.page.eval<number>('history.length');
    await b.page.eval(`[...document.querySelectorAll('.bt-sessions-col .bt-sc-row')].find((r) => r.textContent.includes(${JSON.stringify(name(two))}))?.click()`);
    await inSessions(b.page, two, name(two));
    await b.page.click('Volver a Sesiones');
    await b.page.waitFor(`location.hash === '#/sessions' && !document.querySelector('.bt-session-pane')`, 'back in Sesiones');
    assert.equal(await b.page.eval<number>('history.length'), steps + 1, 'one step forward, then back: no new entry');

    // An old link to En marcha lands in Sesiones, with no step of its own.
    await b.page.eval(`location.hash = '#/running'`);
    await b.page.waitFor(`location.hash === '#/sessions' && !!document.querySelector('.bt-sessions-col')`, 'En marcha is Sesiones');
    assert.deepEqual(b.page.errors, [], 'no exception in the page');
  } finally { await b.close(); await s.close(); }
});

test('what Te toca opens is a sheet; «Ver en el chat» opens it in Sesiones with «‹ Te toca» (1440)', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  try {
    const proj = await s.project();
    const one = await s.session(proj, 'hola');
    const list = await s.get<{ id: string; name: string }[]>('/api/sessions');
    const name = list.find((x) => x.id === one)!.name;
    await signIn(b.page, s);

    await goTo(b.page, '#/your-turn');
    // Its finished turn is «Para ver» in Te toca: its row opens the sheet, never the chat.
    await b.page.waitFor(`[...document.querySelectorAll('.bt-inbox-pane .ds-row')].some((r) => r.textContent.includes(${JSON.stringify(name)}))`, 'the session in Te toca');
    await b.page.eval(`[...document.querySelectorAll('.bt-inbox-pane .ds-row')].find((r) => r.textContent.includes(${JSON.stringify(name)}))?.click()`);
    await b.page.waitFor(
      `location.hash === '#/your-turn' && !!document.querySelector('.bt-session-turn') && !document.querySelector('.bt-sessions-col')`,
      'its sheet in Te toca',
    );
    assert.equal(await b.page.eval<number>(railMarked), 0, 'the rail on Te toca');

    // «Ver en el chat →»: Sesiones with its column and «‹ Te toca».
    await b.page.eval(`[...document.querySelectorAll('.bt-session-turn button')].find((x) => x.textContent.includes('Ver en el chat'))?.click()`);
    await b.page.waitFor(
      `decodeURIComponent(location.hash) === ${JSON.stringify(`#/session/${one}?from=inbox`)} && !!document.querySelector('.bt-sessions-col') && (document.querySelector('a.bt-session-back')?.textContent ?? '').includes('Te toca')`,
      'the session in Sesiones, with «‹ Te toca»',
    );
    assert.equal(await b.page.eval<number>(railMarked), 1, 'the rail on Sesiones');
    // «Atrás» returns to Te toca; «adelante», to the same session.
    await b.page.eval('history.back()');
    await b.page.waitFor(`location.hash === '#/your-turn' && !!document.querySelector('.bt-inbox-pane')`, 'back in Te toca');
    await b.page.eval('history.forward()');
    await b.page.waitFor(`decodeURIComponent(location.hash) === ${JSON.stringify(`#/session/${one}?from=inbox`)}`, 'forward to the session again');

    // A reload keeps the session, its column and its way back.
    const reloadTo = `${s.base}/?reload=1#/session/${one}?from=inbox`;
    await b.page.eval(`window.__beforeReload = true; setTimeout(() => { location.href = ${JSON.stringify(reloadTo)}; }, 0)`);
    await b.page.waitFor(`!window.__beforeReload && document.querySelector('.bt-app-shell')`, 'the app after the reload');
    await b.page.waitFor(
      `decodeURIComponent(location.hash) === ${JSON.stringify(`#/session/${one}?from=inbox`)} && !!document.querySelector('.bt-sessions-col') && (document.querySelector('a.bt-session-back')?.textContent ?? '').includes('Te toca')`,
      'the session after the reload',
    );
    await b.page.click('Volver a Te toca');
    await b.page.waitFor(`location.hash === '#/your-turn' && !!document.querySelector('.bt-inbox-pane')`, 'back to Te toca');
    assert.deepEqual(b.page.errors, [], 'no exception in the page');
  } finally { await b.close(); await s.close(); }
});

test('on a phone the column is the whole screen, and the arrow returns to it (390)', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 390, 844);
  try {
    const proj = await s.project();
    const one = await s.session(proj, 'hola');
    const list = await s.get<{ id: string; name: string }[]>('/api/sessions');
    const name = list.find((x) => x.id === one)!.name;
    await signIn(b.page, s);

    await goTo(b.page, '#/sessions');
    await b.page.waitFor(`[...document.querySelectorAll('.bt-sessions-col .bt-sc-row')].some((r) => r.textContent.includes(${JSON.stringify(name)}))`, 'the column, whole');
    // Targets of 44 px on a phone.
    const h = await b.page.eval<number>(`document.querySelector('.bt-sessions-col .bt-sc-row').getBoundingClientRect().height`);
    assert.ok(h >= 44, `a row of ${h} px`);
    await b.page.eval(`[...document.querySelectorAll('.bt-sessions-col .bt-sc-row')].find((r) => r.textContent.includes(${JSON.stringify(name)}))?.click()`);
    await b.page.waitFor(`decodeURIComponent(location.hash) === ${JSON.stringify(`#/session/${one}`)} && (document.querySelector('.bt-session-pane')?.innerText ?? '').includes(${JSON.stringify(name)})`, 'the session, full screen');
    await b.page.click('Volver a Sesiones');
    await b.page.waitFor(`location.hash === '#/sessions' && [...document.querySelectorAll('.bt-sessions-col .bt-sc-row')].some((r) => r.getBoundingClientRect().height > 0)`, 'the column again');
    assert.deepEqual(b.page.errors, [], 'no exception in the page');
  } finally { await b.close(); await s.close(); }
});

test('every tile shows its name, a long one cut with «…» but never gone: children a level down too (1440 and 390)', { skip, timeout: 180_000 }, async () => {
  // A call left without its result keeps a session working; the turn holds.
  const hold = (id: string) => [
    { event: { type: 'assistant', messageId: `m-${id}`, parentToolUseId: null, blocks: [{ kind: 'tool_use', id: `t-${id}`, name: 'Read', input: { file_path: 'a.ts' } }] } },
    { hold: true },
  ];
  const s = await browserApp({ 'trabaja jefa': hold('j'), 'trabaja hija': hold('h'), 'trabaja nieta': hold('n') } as never);
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  try {
    const cwd = await s.project();
    const start = async (text: string, name: string, parentId?: string) =>
      ((await (await s.post('/api/sessions', { cwd, text, name, permissionMode: 'default', ...(parentId ? { parentId } : {}) })).json()) as { id: string }).id;
    const long = 'Coordinación de conectores y del correo de la oficina, segunda parte';
    const jefa = await start('trabaja jefa', `${long} · jefa`);
    const hija = await start('trabaja hija', `${long} · hija`, jefa);
    await start('trabaja nieta', `${long} · nieta`, hija);
    await signIn(b.page, s);
    // Each name button inside its title: not pushed out by «↳», where the title's «…» would hide it whole.
    const fits = `(() => { const names = [...document.querySelectorAll('.bt-room-tile-name')].filter((n) => n.offsetParent !== null);
      return names.length >= 3 && names.every((n) => { const r = n.getBoundingClientRect(), t = n.closest('.bt-room-tile-title').getBoundingClientRect();
        return r.width > 40 && r.left >= t.left - 1 && r.right <= t.right + 1; }); })()`;
    await goTo(b.page, '#/sessions');
    await b.page.waitFor(fits, 'every tile\'s name, whole or cut, inside its title (desktop)');
    await b.page.setViewport(390, 844);
    await b.page.waitFor(`!!document.querySelector('.bt-room-strip')`, 'the strip on a phone');
    await b.page.waitFor(fits, 'every tile\'s name inside its title (phone)');
    assert.deepEqual(b.page.errors, [], 'no exception in the page');
  } finally { await b.close(); await s.close(); }
});
