import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, later, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';
import type { WorktreeView } from '../web/src/api.ts';

/**
 * «Todas las sesiones» (`#/sessions/all`): the rows with their buttons, the filters and their counts
 * by project, choosing several, what a batch does, the focus when a row goes, and coming back from a
 * session to the same place. Drawn in jsdom; made-up sessions.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, go, now } = await import('../web/src/store.ts');
const { sessions, projects, sessionsLoaded, parkedWorktrees } = await import('../web/src/sessions.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { AllSessionsScreen } = await import('../web/src/screens/AllSessionsScreen.tsx');
const tr = (...a: Parameters<typeof t.value>) => t.value(...a);

const NOW = Date.now();
const MIN = 60_000;
const project = (id: string, name: string): ProjectView => ({ id, path: `/w/${name}`, name, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: NOW });
const at = (id: string, minutes: number, over: Partial<SessionSummary> = {}) => summaryOf({ id, name: id, projectPath: '/w/tienda', cwd: '/w/tienda', createdAt: 1, lastTurnAt: NOW - minutes * MIN, ...over });
const team = () => [
  at('checkout', 5, { state: 'running', busySince: NOW - MIN }),
  at('precios', 10),
  at('envios', 20, { status: 'closed' }),
  at('acta', 30, { projectPath: '/w/notas', cwd: '/w/notas', status: 'archived' }),
  at('informe', 40, { projectPath: '/w/notas', cwd: '/w/notas', origin: 'routine', status: 'closed' }),
];

const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 3; i++) await act(async () => { await settle(); }); };
async function open(hash = '#/sessions/all') {
  location.hash = hash;
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await settle();
  await act(async () => { render(h(AllSessionsScreen, {}), box); });
  await flush();
}
const rows = () => [...box.querySelectorAll<HTMLElement>('.bt-sl-row')];
const nameOf = (r: Element) => text(r.querySelector('.ds-row-title'));
const names = () => rows().map(nameOf);
const row = (name: string) => rows().find((r) => nameOf(r) === name)!;
const acts = (r: Element) => [...r.querySelectorAll<HTMLButtonElement>('.bt-sl-actions button')];
const press = async (el: Element | null | undefined) => { assert.ok(el, 'something to press'); await act(async () => { (el as HTMLElement).focus(); (el as HTMLElement).click(); }); await flush(); };
const rowAct = (name: string, word: string) => press(acts(row(name)).find((b) => text(b) === word));
const check = (name: string) => press(row(name).querySelector('input[type="checkbox"]'));
const bar = () => box.querySelector<HTMLElement>('.bt-sl-bar');
const barAct = (label: RegExp) => press([...bar()!.querySelectorAll('button')].find((b) => label.test(text(b))));
const radio = (label: string) => press([...box.querySelectorAll('[role="radio"]')].find((b) => text(b).startsWith(label)));
const yes = async () => { const c = confirmState.value!; assert.ok(c, 'a question'); confirmState.value = null; await act(async () => { await c.onYes(); }); await flush(); };
const search = async (q: string) => {
  const input = box.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => { input.value = q; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await flush();
};

beforeEach(async () => {
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  server.routes = { ...EMPTY_STATE_ROUTES };
  now.value = NOW;
  appState.value = stateOf({ lang: 'es' });
  sessions.value = team();
  sessionsLoaded.value = true;
  projects.value = [project('p1', 'tienda'), project('p2', 'notas')];
  parkedWorktrees.value = [];
  toast.value = null;
  // Closing and the like move the session as the server's event would.
  for (const s of team()) {
    const move = (status: SessionSummary['status']) => () => { sessions.value = sessions.value.map((x) => (x.id === s.id ? { ...x, status, state: 'closed' as const } : x)); return undefined; };
    server.routes[`POST /api/sessions/${s.id}/close`] = move('closed');
    server.routes[`POST /api/sessions/${s.id}/archive`] = move('archived');
    server.routes[`POST /api/sessions/${s.id}/remove`] = () => undefined;
    server.routes[`POST /api/sessions/${s.id}/reopen`] = () => { sessions.value = sessions.value.map((x) => (x.id === s.id ? { ...x, status: 'open' as const, state: 'idle' as const } : x)); return undefined; };
  }
});

describe('the page', () => {
  it('every session of every project, newest first, with «proyecto · estado · cuándo»', async () => {
    await open();
    assert.equal(text(box.querySelector('h1')), 'Todas las sesiones · 5');
    assert.deepEqual(names(), ['checkout', 'precios', 'envios', 'acta', 'informe']);
    assert.match(text(row('precios').querySelector('.ds-row-sub')), /^tienda · libre · hace 10 min$/);
    assert.match(text(row('envios').querySelector('.ds-row-sub')), /^tienda · cerrada · /);
    assert.match(text(row('acta').querySelector('.ds-row-sub')), /^notas · archivada · /);
    assert.match(text(row('informe').querySelector('.ds-row-sub')), /^notas · rutina · cerrada · /);
    const back = box.querySelector<HTMLAnchorElement>('.ds-page-back')!;
    assert.equal(text(back), tr('sessions.title'));
    assert.equal(back.getAttribute('href'), '#/sessions');
  });

  it('the project changes what is listed and every count; the address keeps it', async () => {
    await open();
    const select = box.querySelector<HTMLSelectElement>('.bt-sl-place select')!;
    assert.deepEqual([...select.options].map((o) => o.textContent), ['Todos los proyectos', 'notas', 'tienda']);
    await act(async () => { select.value = 'p2'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();
    assert.deepEqual(names(), ['acta', 'informe']);
    assert.equal(text(box.querySelector('h1')), 'Todas las sesiones · 2');
    assert.deepEqual([...box.querySelectorAll('[role="radio"]')].map((r) => text(r)), ['Todas · 2', 'Abiertas · 0', 'Cerradas · 0', 'Archivadas · 1', 'De rutina · 1', 'Inactivas · 0']);
    assert.match(location.hash, /^#\/sessions\/all\?project=p2$/);
  });

  it('its address brings back the project, the filter and the search; an unknown one is ignored', async () => {
    await open('#/sessions/all?project=p1&only=open&q=prec');
    assert.deepEqual(names(), ['precios']);
    assert.equal(box.querySelector<HTMLInputElement>('input[type="search"]')!.value, 'prec');
    await act(async () => { render(null, box); });
    await open('#/sessions/all?project=nadie&only=raro');
    assert.equal(rows().length, 5);
  });

  it('nothing with that filter is said; no sessions at all, too', async () => {
    await open();
    await search('zzz');
    assert.match(text(box.querySelector('.bt-sl-empty')), new RegExp(tr('sessions.list.empty')));
    sessions.value = [];
    await search('');
    assert.match(text(box.querySelector('.bt-sl-empty')), new RegExp(tr('sessions.list.none')));
  });

  it('«con cambios sin juntar»: only with what the page already knows of its worktree; Oficina says it in its words', async () => {
    const wt = (path: string, over: Partial<WorktreeView> = {}) => ({ path, branch: 'battuta/x', clean: true, merged: true, ahead: 0, changed: 0, parked: true, ...over }) as WorktreeView;
    const inCopy = (n: string) => ({ cwd: `/w/tienda/.battuta-worktrees/${n}` });
    sessions.value = [at('con', 1, { status: 'closed', ...inCopy('con') }), at('limpia', 2, { status: 'closed', ...inCopy('limpia') }), at('raiz', 3)];
    parkedWorktrees.value = [wt('/w/tienda/.battuta-worktrees/con', { merged: false, ahead: 2 }), wt('/w/tienda/.battuta-worktrees/limpia')];
    await open();
    assert.match(text(row('con')), /con cambios sin juntar/);
    assert.doesNotMatch(text(row('limpia')), /sin juntar/);
    assert.doesNotMatch(text(row('raiz')), /sin juntar/);
    await act(async () => { appState.value = stateOf({ lang: 'es', modules: { profile: 'office', start: 'office', on: ['sessions'], ask: false } as never }); });
    assert.match(text(row('con')), /con cambios que falta llevar al proyecto/);
    assert.equal(server.calls.some((c) => /worktree|git/.test(c.path)), false, 'no git asked for');
  });

  it('what its last answer cost, last in its line and only when there is some; the whole date behind «when»', async () => {
    const cwd = '/w/tienda/.battuta-worktrees/con';
    const old = new Date(NOW - 40 * 24 * 60 * MIN);
    sessions.value = [at('con', 1, { status: 'closed', cwd, lastTurnCostUsd: 0.21 }), at('gratis', 2, { lastTurnCostUsd: 0 }), at('vieja', 0, { status: 'archived', lastTurnAt: old.getTime() })];
    parkedWorktrees.value = [{ path: cwd, branch: 'battuta/x', clean: true, merged: false, ahead: 2, changed: 0, parked: true } as WorktreeView];
    await open();
    assert.match(text(row('con')), /hace 1 min · con cambios sin juntar · 0,21\s\$/);
    assert.doesNotMatch(text(row('gratis')), /\$/);
    const when = row('vieja').querySelector('time')!;
    assert.match(text(when), new RegExp(`^${old.getDate()} [a-z]{3}`), 'the day and the month');
    assert.match(when.title, new RegExp(`${old.getDate()} de [a-z]+ de ${old.getFullYear()}`), 'the whole date');
    assert.equal(when.dateTime, old.toISOString());
  });

  it('many: a stretch and «Ver más»; the search and the counts are over all of them', async () => {
    sessions.value = Array.from({ length: 1009 }, (_, i) => at(`s-${i}`, i + 1));
    await open();
    assert.equal(rows().length, 100);
    assert.equal(text(box.querySelector('h1')), 'Todas las sesiones · 1.009');
    const more = box.querySelector<HTMLButtonElement>('.bt-sl-more')!;
    assert.equal(text(more), 'Ver 100 más');
    await press(more);
    assert.equal(rows().length, 200);
    assert.equal(document.activeElement, row('s-100').querySelector('.bt-sl-open'), 'the focus on the first new one');
    await search('s-1008');
    assert.deepEqual(names(), ['s-1008'], 'found past what is drawn');
    assert.equal(box.querySelector('.bt-sl-more'), null);
  });
});

describe('the buttons of a row', () => {
  it('open: Cerrar · Archivar · Borrar; closed: Retomar · Archivar · Borrar; archived: Retomar · Borrar; finishing outside: none', async () => {
    sessions.value = [...team(), at('fuera', 50, { state: 'orphan', orphanPid: 9 })];
    await open();
    const words = (n: string) => acts(row(n)).map((b) => text(b));
    assert.deepEqual(words('precios'), ['Cerrar', 'Archivar', 'Borrar']);
    assert.deepEqual(words('envios'), ['Retomar', 'Archivar', 'Borrar']);
    assert.deepEqual(words('acta'), ['Retomar', 'Borrar']);
    assert.deepEqual(words('fuera'), []);
    assert.equal(box.querySelectorAll('button button').length, 0, 'none inside the row\'s own button');
    assert.equal(acts(row('precios'))[0]!.getAttribute('aria-label'), 'Cerrar precios');
  });

  it('Cerrar a stopped one: done at once, with Deshacer, and the list stays; the focus stays on the row', async () => {
    await open();
    acts(row('precios'))[0]!.focus();
    await rowAct('precios', 'Cerrar');
    assert.equal(confirmState.value, null, 'nothing to confirm');
    assert.match(text(row('precios')), /cerrada/);
    assert.equal(location.hash, '#/sessions/all');
    assert.ok(row('precios').contains(document.activeElement), 'its button went: the focus is on its row');
    await act(async () => { await toast.value!.undo!(); });
    assert.equal(server.to('POST /api/sessions/precios/reopen').length, 1);
  });

  it('Cerrar one that works asks first, as its menu does', async () => {
    await open();
    await rowAct('checkout', 'Cerrar');
    assert.equal(server.to('POST /api/sessions/checkout/close').length, 0);
    await yes();
    assert.equal(server.to('POST /api/sessions/checkout/close').length, 1);
  });

  it('Borrar an open one: closed first by the server, the list stays, and the focus goes to the row in its place', async () => {
    await open();
    acts(row('precios'))[2]!.focus();
    await rowAct('precios', 'Borrar');
    assert.match(confirmState.value!.body, /primero se cierra/);
    await yes();
    assert.deepEqual(server.to('POST /api/sessions/precios/remove')[0]!.body, { close: true });
    assert.deepEqual(names(), ['checkout', 'envios', 'acta', 'informe']);
    assert.equal(location.hash, '#/sessions/all');
    assert.equal(document.activeElement, row('envios').querySelector('.bt-sl-open'));
  });

  it('while one is being deleted its row says so and its buttons do nothing more', async () => {
    const wait = later<undefined>();
    server.routes['POST /api/sessions/precios/remove'] = () => wait.promise;
    await open();
    await rowAct('precios', 'Borrar');
    const c = confirmState.value!;
    confirmState.value = null;
    let going!: void | Promise<void>;
    await act(async () => { going = c.onYes(); await settle(); });
    assert.match(text(row('precios')), /borrando…/);
    assert.ok(acts(row('precios')).every((b) => b.getAttribute('aria-disabled') === 'true'));
    await rowAct('precios', 'Cerrar');
    assert.equal(server.to('POST /api/sessions/precios/close').length, 0);
    wait.resolve(undefined);
    await act(async () => { await going; });
    await flush();
    assert.equal(row('precios'), undefined);
  });

  it('a clock tick never takes the focus: nobody had it in the list', async () => {
    await open();
    (document.activeElement as HTMLElement | null)?.blur();
    await act(async () => { sessions.value = [...sessions.value]; });
    assert.equal(document.activeElement, document.body);
  });

  it('Retomar reopens it and opens it, once it is reopened', async () => {
    await open();
    await rowAct('envios', 'Retomar');
    assert.equal(server.to('POST /api/sessions/envios/reopen').length, 1);
    assert.equal(location.hash, '#/session/envios?from=sessions');
  });

  it('Retomar that fails is said, and nobody moves', async () => {
    server.routes['POST /api/sessions/envios/reopen'] = () => failure(500, 'boom');
    await open();
    await rowAct('envios', 'Retomar');
    assert.ok(toast.value);
    assert.equal(location.hash, '#/sessions/all');
  });
});

describe('several at once', () => {
  it('the bar: how many, each action with the ones it can be done to, and Retomar only with none open', async () => {
    await open();
    assert.equal(bar(), null);
    await check('precios');
    assert.match(text(bar()), /1 elegida/);
    await check('envios');
    assert.match(text(bar()), /2 elegidas/);
    const words = () => [...bar()!.querySelectorAll('button')].map((b) => text(b));
    assert.deepEqual(words(), ['Cerrar 1', 'Archivar', 'Borrar', 'Marcar todas', 'Quitar selección']);
    await check('precios');
    assert.deepEqual(words(), ['Retomar', 'Archivar', 'Borrar', 'Marcar todas', 'Quitar selección']);
    await barAct(/^Quitar/);
    assert.equal(bar(), null);
    assert.ok(box.querySelector('.bt-sl-rows')!.contains(document.activeElement), 'the focus stays in the list');
  });

  it('one question for all, those it cannot be done to stay, and one notice at the end with Deshacer', async () => {
    await open();
    for (const n of ['checkout', 'precios', 'envios']) await check(n);
    await barAct(/^Cerrar 2/);
    assert.match(confirmState.value!.title, /¿Cerrar 2 sesiones\?/);
    assert.match(confirmState.value!.body, /1 está trabajando/);
    await yes();
    assert.equal(server.to('POST /api/sessions/envios/close').length, 0);
    assert.equal(toast.value?.text, '2 sesiones cerradas');
    assert.equal(bar(), null, 'nothing chosen after');
    await act(async () => { await toast.value!.undo!(); });
    assert.deepEqual(server.calls.filter((c) => c.path.endsWith('/reopen')).map((c) => c.path), ['/api/sessions/checkout/reopen', '/api/sessions/precios/reopen']);
  });

  it('Archivar several: Deshacer is the one of «Archivar inactivas»', async () => {
    server.routes['POST /api/sessions/inactive/undo'] = (c: { body: unknown }) => ({ unarchived: (c.body as { ids: string[] }).ids });
    await open();
    for (const n of ['precios', 'envios', 'acta']) await check(n);
    await barAct(/^Archivar 2/);
    await yes();
    await act(async () => { await toast.value!.undo!(); });
    assert.deepEqual(server.to('POST /api/sessions/inactive/undo')[0]!.body, { ids: ['precios', 'envios'] });
  });

  it('Retomar several: none opens, nothing is asked', async () => {
    await open();
    await check('envios');
    await check('acta');
    await barAct(/^Retomar/);
    assert.equal(confirmState.value, null);
    assert.equal(location.hash, '#/sessions/all');
    assert.equal(toast.value?.text, '2 sesiones retomadas');
  });

  it('«Marcar todas»: only what is seen; another filter lets go of what is not seen any more', async () => {
    await open();
    await check('precios');
    await radio('Cerradas');
    assert.equal(bar(), null, 'the open one is not seen: not chosen');
    await radio('Todas');
    assert.equal(bar(), null, 'nor back when it is seen again');
    await radio('Abiertas');
    await check('precios');
    await barAct(/^Marcar/);
    assert.match(text(bar()), /2 elegidas/);
    await search('checkout');
    assert.match(text(bar()), /1 elegida/);
    await barAct(/^Borrar/);
    await yes();
    assert.deepEqual(server.calls.filter((c) => c.path.endsWith('/remove')).map((c) => c.path), ['/api/sessions/checkout/remove']);
  });

  it('one deleted from another tab is not chosen any more', async () => {
    await open();
    await check('precios');
    await check('envios');
    await act(async () => { sessions.value = sessions.value.filter((s) => s.id !== 'precios'); });
    await flush();
    assert.match(text(bar()), /1 elegida/);
  });
});

describe('opening one and coming back', () => {
  it('a row opens its session, which says «‹ Todas las sesiones»; back, the same place', async () => {
    sessions.value = Array.from({ length: 300 }, (_, i) => at(`s-${i}`, i + 1));
    const panel = document.createElement('main');
    panel.innerHTML = '<div class="screen"></div>';
    document.body.append(panel);
    try {
      panel.firstElementChild!.append(box);
      await open('#/sessions/all?project=p1&only=open');
      await press(box.querySelector('.bt-sl-more'));
      const screen = panel.querySelector<HTMLElement>('.screen')!;
      screen.scrollTop = 640;
      await press(row('s-150').querySelector('.bt-sl-open'));
      assert.equal(location.hash, '#/session/s-150?from=sessions');
      await act(async () => { render(null, box); });
      screen.scrollTop = 0;
      const back = new Promise((r) => window.addEventListener('popstate', r, { once: true }));
      history.back();
      await back;
      await settle();
      assert.equal(location.hash, '#/sessions/all?project=p1&only=open');
      await act(async () => { render(h(AllSessionsScreen, {}), box); });
      await flush();
      assert.equal(rows().length, 200, 'as many as were drawn');
      assert.equal(screen.scrollTop, 640);
      assert.equal(document.activeElement, row('s-150').querySelector('.bt-sl-open'), 'the focus on the one it came from');
    } finally { document.body.append(box); panel.remove(); }
  });

  it('what is typed is in the address before the session opens', async () => {
    await open();
    const input = box.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => { input.value = 'prec'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    await press(row('precios').querySelector('.bt-sl-open'));
    const back = new Promise((r) => window.addEventListener('popstate', r, { once: true }));
    history.back();
    await back;
    await settle();
    assert.equal(location.hash, '#/sessions/all?q=prec');
  });
  it('the address follows the page even while the screen is open (atrás inside the visit)', async () => {
    await open('#/sessions/all?only=closed');
    await act(async () => { go('sessions', 'all'); await settle(); });
    await flush();
    assert.equal(rows().length, 5);
  });
});
