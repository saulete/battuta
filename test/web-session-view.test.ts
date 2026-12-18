import './support/with-example-app.ts';
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';
import type { SessionTarget } from '../web/src/screens/SessionView.tsx';

/**
 * `SessionView` (4C): the session as a piece. It hosts the canvas tab, the phone's pane and the
 * route of its tab; Te toca, a project, Automatizar or Entregables pass what is open and, if
 * they have one, the list beside it.
 */

const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, go, route, routeId, tab, t } = await import('../web/src/store.ts');
await import('../web/src/apps/index.ts'); // the page's apps, then the ones its build brings (the example app), as main.tsx does
await import('../web/src/apps/installed.ts');
const { sessions, projects, externalLive, chats } = await import('../web/src/sessions.ts');
const { automationTab } = await import('../web/src/automation.ts');
const { MODULES } = await import('../src/shared/modules.ts');
const { SessionView } = await import('../web/src/screens/SessionView.tsx');
const { SessionsWorkspace } = await import('../web/src/screens/SessionsWorkspace.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

const project = (over: Partial<ProjectView> & { id: string; name: string; path: string }): ProjectView => ({
  exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: Date.now(), space: true, ...over,
});

const box = document.createElement('div');
document.body.append(box);
/** A phone's width, as `useIsMobile` reads it. */
const narrow = (on: boolean) => {
  const mm = ((q: string) => ({
    matches: on && q.includes('899.98'),
    media: q,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  (window as unknown as { matchMedia: typeof window.matchMedia }).matchMedia = mm;
  (globalThis as unknown as { matchMedia: typeof window.matchMedia }).matchMedia = mm;
};
beforeEach(async () => {
  await act(async () => { render(null, box); });
  narrow(false);
  sessions.value = [];
  chats.value = {};
  projects.value = [project({ id: 'p1', name: 'Proyecto Demo', path: '/w/demo' })];
  externalLive.value = [];
  automationTab.value = null;
  appState.value = stateOf({ lang: 'es' });
});
const draw = async (node: Parameters<typeof render>[0]) => {
  await act(async () => { render(node, box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
};
const clear = async () => { await act(async () => { render(null, box); }); };
async function at(hash: string) {
  location.hash = hash;
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await settle();
}
function open(s: SessionSummary) {
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items: [], seq: 1 };
}
const back = { label: 'Rutinas', href: '#/routines', go() {} };

describe('SessionView, the session as a piece', () => {
  it('draws the session and hands the list what is open', async () => {
    const s = summaryOf({ id: 's1', name: 'Informe semanal', projectPath: '/w/demo' });
    open(s);
    await at('#/session/s1');
    const seen: SessionTarget[] = [];
    await draw(h(SessionView, {
      target: { kind: 'session', id: 's1' },
      list: (open) => { seen.push(open); return h('div', { class: 'the-list' }, 'Sesiones'); },
      syncRoute: true,
      onOpenSession() {},
      onGone() {},
    }));
    assert.deepEqual(seen.at(-1), { kind: 'session', id: 's1' }, 'the list is called with what is open');
    assert.ok(box.querySelector('.bt-col-inbox .the-list'), 'the list is the column beside it');
    assert.match(text(box.querySelector('.bt-session-pane')), /Informe semanal/);
    assert.ok(box.querySelector('[data-pane="chat"]'));
  });

  it('without a list, the session takes the room and there is no Te toca column', async () => {
    const s = summaryOf({ id: 's1', name: 'De una rutina', projectPath: '/w/demo' });
    open(s);
    await at('#/session/s1?from=routines%3Ar-a');
    await draw(h(SessionView, {
      target: { kind: 'session', id: 's1' },
      back,
      syncRoute: true,
      onOpenSession() {},
      onGone() {},
    }));
    assert.equal(box.querySelector('.bt-col-inbox'), null);
    assert.ok(box.querySelector('[data-pane="chat"]'));
    const mark = box.querySelector<HTMLAnchorElement>('a.bt-session-back');
    assert.equal(mark?.getAttribute('href'), '#/routines');
    const arrow = box.querySelector<HTMLButtonElement>('.bt-mobile-back-btn');
    assert.equal(arrow?.getAttribute('aria-label'), 'Volver a Rutinas', 'the phone carries the same way back');
  });

  it('changing the canvas tab writes the address, keeping the origin', async () => {
    const s = summaryOf({ id: 's1', name: 'Con pestañas', projectPath: '/w/demo' });
    open(s);
    await at('#/session/s1?from=routines%3Ar-a');
    await draw(h(SessionView, {
      target: { kind: 'session', id: 's1' },
      back,
      syncRoute: true,
      onOpenSession() {},
      onGone() {},
    }));
    const files = box.querySelector<HTMLButtonElement>(`.bt-session-panel button[aria-label="${t.value('tabs.files')}"]`)
      ?? [...box.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.getAttribute('aria-label') === t.value('tabs.files'));
    assert.ok(files, 'the Ficheros tab');
    await act(async () => { files.click(); });
    await settle();
    assert.equal(location.hash, '#/session/s1/files?from=routines%3Ar-a');
    await act(async () => { go('session', 's1', 'chat'); });
    await act(async () => { await settle(); });
    assert.equal(box.querySelector('[data-pane="work"]'), null, 'back to the chat');
  });

  it('a canvas of the element replaces the session tabs, keeps the address and its × leaves the chat', async () => {
    const s = summaryOf({ id: 's1', name: 'Editar informe', projectPath: '/w/demo' });
    open(s);
    await at('#/session/s1?from=routines%3Ar-a');
    let picked = 'vista';
    const seen: string[] = [];
    const canvas = {
      tabs: [{ value: 'vista', label: 'Vista' }, { value: 'edit', label: 'Editar' }],
      get active() { return picked; },
      onSelect: (v: string) => { picked = v; seen.push(v); },
      render: (v: string) => h('div', { class: 'the-canvas' }, `Lienzo ${v}`),
    };
    const view = () => h(SessionView, {
      target: { kind: 'session', id: 's1' },
      back,
      syncRoute: true,
      canvas,
      onOpenSession() {},
      onGone() {},
    });
    await draw(view());
    assert.match(text(box.querySelector('.bt-session-canvas')), /Lienzo vista/, 'the element\'s document, not the session\'s tabs');
    const workTabs = [...box.querySelectorAll<HTMLButtonElement>('.bt-work-toolbar [role="tab"]')];
    assert.equal(workTabs.length, 2, 'Vista and Editar');
    await act(async () => { workTabs[1]!.click(); });
    assert.deepEqual(seen, ['edit']);
    await draw(view());
    assert.match(text(box.querySelector('.bt-session-canvas')), /Lienzo edit/);
    assert.equal(location.hash, '#/session/s1?from=routines%3Ar-a', 'the canvas keeps the session address, with its origin');
    const close = box.querySelector<HTMLButtonElement>(`.bt-work-toolbar [aria-label="${t.value('shell.closeWorkPanel')}"]`)!;
    await act(async () => { close.click(); });
    await settle();
    assert.equal(box.querySelector('[data-pane="work"]'), null, 'the canvas is gone');
    assert.ok(box.querySelector('[data-pane="chat"]'), 'the chat stays');
    const reopen = [...box.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => (b.getAttribute('aria-label') ?? text(b)) === 'Vista');
    assert.ok(reopen, 'the chat keeps the way back to the canvas');
  });

  it('on a phone the element canvas is one pane, opened from the chat\'s tabs', async () => {
    narrow(true);
    const s = summaryOf({ id: 's1', name: 'Editar en el móvil', projectPath: '/w/demo' });
    open(s);
    await at('#/session/s1?from=routines%3Ar-a');
    const canvas = {
      tabs: [{ value: 'vista', label: 'Vista' }, { value: 'edit', label: 'Editar' }],
      active: 'vista',
      onSelect: () => {},
      render: (v: string) => h('div', { class: 'the-canvas' }, `Lienzo ${v}`),
    };
    await draw(h(SessionView, { target: { kind: 'session', id: 's1' }, back, syncRoute: true, canvas, onOpenSession() {}, onGone() {} }));
    assert.ok(box.querySelector('[data-pane="chat"]'), 'the chat first');
    const tab = [...box.querySelectorAll<HTMLButtonElement>('.bt-session-pane [role="tab"]')].find((b) => (b.getAttribute('aria-label') ?? text(b)) === 'Vista');
    assert.ok(tab, 'the element canvas, in the chat\'s tabs');
    await act(async () => { tab!.click(); });
    await settle();
    assert.ok(box.querySelector('[data-pane="work"] .bt-session-canvas'), 'its document in the work pane');
    assert.equal(box.querySelector('[data-pane="chat"]'), null, 'one column at a time');
  });

  it('with syncRoute off (a project), a tab does not touch the address', async () => {
    const s = summaryOf({ id: 's1', name: 'Dentro del proyecto', projectPath: '/w/demo' });
    open(s);
    await at('#/project/p1/sessions');
    await draw(h(SessionView, {
      target: { kind: 'session', id: 's1' },
      list: () => h('div', { class: 'the-list' }, 'Sesiones'),
      syncRoute: false,
      onOpenSession() {},
      onGone() {},
    }));
    const files = [...box.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.getAttribute('aria-label') === t.value('tabs.files'));
    assert.ok(files, 'the Ficheros tab');
    await act(async () => { files.click(); });
    await settle();
    assert.equal(location.hash, '#/project/p1/sessions', 'the project keeps its address');
    assert.ok(box.querySelector('[data-pane="work"]'), 'and the canvas opens');
  });

  it('closing the session closes its canvas and gives the phone back to the list', async () => {
    const s = summaryOf({ id: 's1', name: 'Con el lienzo', projectPath: '/w/demo' });
    open(s);
    await at('#/session/s1/files');
    await draw(h(SessionView, {
      target: { kind: 'session', id: 's1' },
      list: () => h('div', { class: 'the-list' }, 'Sesiones'),
      empty: h('div', { class: 'the-empty' }, 'Elige una sesión'),
      syncRoute: true,
      onOpenSession() {},
      onGone() {},
    }));
    assert.ok(box.querySelector('[data-pane="work"]'), 'the canvas is open');
    await act(async () => {
      render(h(SessionView, {
        target: null,
        list: () => h('div', { class: 'the-list' }, 'Sesiones'),
        empty: h('div', { class: 'the-empty' }, 'Elige una sesión'),
        syncRoute: true,
        onOpenSession() {},
        onGone() {},
      }), box);
    });
    await settle();
    assert.equal(box.querySelector('[data-pane="work"]'), null, 'no canvas without a session');
    assert.ok(box.querySelector('.bt-col-inbox .the-list'), 'the list is back');
    assert.match(text(box.querySelector('[data-pane="chat"]')), /Elige una sesión/);
  });

  it('with nothing open it draws what the caller puts there', async () => {
    await at('#/your-turn');
    await draw(h(SessionView, {
      target: null,
      list: () => h('div', { class: 'the-list' }, 'Sesiones'),
      empty: h('div', { class: 'the-empty' }, 'Elige una sesión'),
      syncRoute: true,
      onOpenSession() {},
      onGone() {},
    }));
    assert.ok(box.querySelector('.bt-col-inbox .the-list'));
    assert.match(text(box.querySelector('[data-pane="chat"]')), /Elige una sesión/);
  });

  it('on a phone, a phone with nothing open shows the list or the empty side as asked', async () => {
    narrow(true);
    await at('#/your-turn');
    const view = (emptyOnPhone: boolean) => h(SessionView, {
      target: null,
      list: () => h('div', { class: 'the-list' }, 'Sesiones'),
      empty: h('div', { class: 'the-empty' }, 'Elige una sesión'),
      emptyOnPhone,
      syncRoute: true,
      onOpenSession() {},
      onGone() {},
    });
    await draw(view(false));
    assert.ok(box.querySelector('.bt-col-inbox .the-list'), 'the list');
    assert.equal(box.querySelector('[data-pane="chat"]'), null);
    await act(async () => { render(view(true), box); await settle(); });
    assert.ok(box.querySelector('[data-pane="chat"] .the-empty'), 'what the caller put there');
    assert.equal(box.querySelector('.bt-col-inbox'), null);
  });

  it('on a phone, the arrow of a session from Te toca goes back to Te toca', async () => {
    narrow(true);
    const s = summaryOf({
      id: 's1', name: 'La abierta', projectPath: '/w/demo', updatedAt: Date.now(), lastTurnAt: Date.now(), state: 'requires_action',
      asks: [{ id: 'a1', ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, rule: null, acceptEdits: false, createdAt: Date.now() }],
    });
    open(s);
    await at('#/session/s1?from=inbox');
    await draw(h(SessionsWorkspace, {}));
    assert.ok(box.querySelector('.bt-session-pane'), 'the chat');
    const arrow = box.querySelector<HTMLButtonElement>('.bt-mobile-back-btn');
    assert.ok(arrow, 'the arrow to Te toca');
    assert.equal(arrow.getAttribute('aria-label'), 'Volver a Te toca');
    await act(async () => { arrow.click(); });
    await settle();
    assert.equal(location.hash, '#/your-turn', 'Sesiones hands the session back to Te toca');
  });

  it('on a phone, the arrow of an outside session from Te toca goes back to Te toca', async () => {
    narrow(true);
    externalLive.value = [{ id: 'ext-1', name: 'Sesión en VS Code', cwd: '/w/demo', pid: 123, status: 'waiting', pending: null, entrypoint: 'claude-vscode' }];
    server.routes['GET /api/external/ext-1'] = {
      view: {
        id: 'ext-1', name: 'Sesión en VS Code', cwd: '/w/demo', projectPath: '/w/demo', entrypoint: 'claude-vscode',
        provider: 'claude', alive: true, status: 'waiting', archived: false, handedOut: null, forbidden: false,
      },
      items: [], pending: null, waitingToAdopt: false,
    };
    await at('#/outside/ext-1?from=inbox');
    await draw(h(SessionsWorkspace, {}));
    assert.ok(box.querySelector('.bt-session-pane'), 'the outside chat');
    const arrow = box.querySelector<HTMLButtonElement>('.bt-mobile-back-btn');
    assert.ok(arrow);
    assert.equal(arrow.getAttribute('aria-label'), 'Volver a Te toca');
    await act(async () => { arrow.click(); });
    await settle();
    assert.equal(location.hash, '#/your-turn');
  });

  it('«Ampliar» stays when another tab opens, and another session starts whole', async () => {
    const s1 = summaryOf({ id: 's1', name: 'Con pestañas', projectPath: '/w/demo' });
    const s2 = summaryOf({ id: 's2', name: 'La siguiente', projectPath: '/w/demo' });
    open(s1);
    await at('#/session/s1/files');
    await draw(h(SessionView, {
      target: { kind: 'session', id: 's1' },
      syncRoute: true,
      onOpenSession() {},
      onGone() {},
    }));
    const expand = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === t.value('design.geometryFull'));
    assert.ok(expand, '«Ampliar»');
    await act(async () => { expand.click(); });
    await settle();
    assert.ok(box.querySelector('.bt-col-work.is-full'));
    const terminal = [...box.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) => b.getAttribute('aria-label') === t.value('tabs.terminal'));
    assert.ok(terminal, 'the Terminal tab');
    await act(async () => { terminal.click(); });
    await settle();
    assert.ok(box.querySelector('.bt-col-work.is-full'), 'still full on another tab');

    sessions.value = [s1, s2];
    server.routes['GET /api/sessions/s2'] = { summary: s2, items: [], seq: 1 };
    await act(async () => {
      render(h(SessionView, {
        target: { kind: 'session', id: 's2' },
        syncRoute: true,
        onOpenSession() {},
        onGone() {},
      }), box);
      await settle();
    });
    assert.equal(box.querySelector('.bt-col-work.is-full'), null, 'another session starts whole');
  });

  it('one opening starts at the chat, not at the canvas of the session before', async () => {
    const s1 = summaryOf({ id: 's1', name: 'La primera', projectPath: '/w/demo' });
    const s2 = summaryOf({ id: 's2', name: 'La segunda', projectPath: '/w/demo' });
    open(s1);
    await at('#/session/s1/files');
    await draw(h(SessionView, {
      target: { kind: 'session', id: 's1' },
      syncRoute: true,
      openSeq: 0,
      onOpenSession() {},
      onGone() {},
    }));
    assert.ok(box.querySelector('[data-pane="work"]'), 'the first one shows its canvas');
    sessions.value = [s1, s2];
    server.routes['GET /api/sessions/s2'] = { summary: s2, items: [], seq: 1 };
    await act(async () => {
      render(h(SessionView, {
        target: { kind: 'session', id: 's2' },
        syncRoute: true,
        openSeq: 1,
        onOpenSession() {},
        onGone() {},
      }), box);
      await settle();
    });
    assert.equal(box.querySelector('[data-pane="work"]'), null, 'the new one starts at its chat');
    assert.match(text(box.querySelector('.bt-session-pane')), /La segunda/);
  });

  it('with syncRoute off, opening the same session again closes its canvas', async () => {
    const s = summaryOf({ id: 's1', name: 'Dentro del proyecto', projectPath: '/w/demo' });
    open(s);
    await at('#/project/p1/sessions');
    const view = (openSeq: number) => h(SessionView, {
      target: { kind: 'session', id: 's1' },
      list: () => h('div', { class: 'the-list' }, 'Sesiones'),
      syncRoute: false,
      openSeq,
      onOpenSession() {},
      onGone() {},
    });
    await draw(view(0));
    const files = [...box.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) => b.getAttribute('aria-label') === t.value('tabs.files'));
    assert.ok(files);
    await act(async () => { files.click(); });
    await settle();
    assert.ok(box.querySelector('[data-pane="work"]'), 'the canvas opened');
    await act(async () => { render(view(1), box); await settle(); });
    assert.equal(box.querySelector('[data-pane="work"]'), null, 'opening the row again closes it');
  });

  it('tells the caller when a canvas covers the list', async () => {
    const s = summaryOf({ id: 's1', name: 'Con lienzo', projectPath: '/w/demo' });
    open(s);
    await at('#/session/s1');
    const seen: boolean[] = [];
    await draw(h(SessionView, {
      target: { kind: 'session', id: 's1' },
      onWorkOpen: (open) => seen.push(open),
      syncRoute: true,
      onOpenSession() {},
      onGone() {},
    }));
    assert.deepEqual(seen, [false]);
    const files = [...box.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) => b.getAttribute('aria-label') === t.value('tabs.files'));
    await act(async () => { files!.click(); });
    await settle();
    assert.equal(seen.at(-1), true, 'the canvas covers the list');
    const close = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === t.value('shell.closeWorkPanel'));
    await act(async () => { close!.click(); });
    await settle();
    assert.equal(seen.at(-1), false, 'and it uncovers it');
  });

  it('an outside session is the piece too', async () => {
    externalLive.value = [{ id: 'ext-1', name: 'Sesión en VS Code', cwd: '/w/demo', pid: 123, status: 'idle', pending: null, entrypoint: 'claude-vscode' }];
    server.routes['GET /api/external/ext-1'] = {
      view: {
        id: 'ext-1', name: 'Sesión en VS Code', cwd: '/w/demo', projectPath: '/w/demo', entrypoint: 'claude-vscode',
        provider: 'claude', alive: true, status: 'idle', archived: false, handedOut: null, forbidden: false,
      },
      items: [], pending: null, waitingToAdopt: false,
    };
    await at('#/outside/ext-1?from=deliverables%3Ad-1');
    await draw(h(SessionView, {
      target: { kind: 'outside', id: 'ext-1' },
      back: { label: 'Entregables', href: '#/deliverables', go() {} },
      syncRoute: true,
      onOpenSession() {},
      onGone() {},
    }));
    assert.match(text(box.querySelector('.bt-session-pane')), /Sesión en VS Code/);
    assert.equal(box.querySelector('.bt-col-inbox'), null);
    const arrow = box.querySelector<HTMLButtonElement>('.bt-mobile-back-btn');
    assert.equal(arrow?.getAttribute('aria-label'), 'Volver a Entregables');
  });

  it('«Automatizar» comes forward when it waits for this session', async () => {
    const s = summaryOf({ id: 's1', name: 'La de la rutina', projectPath: '/w/demo' });
    open(s);
    await at('#/session/s1');
    await draw(h(SessionView, {
      target: { kind: 'session', id: 's1' },
      syncRoute: true,
      onOpenSession() {},
      onGone() {},
    }));
    assert.equal(box.querySelector('[data-pane="work"]'), null);
    await act(async () => {
      automationTab.value = { sessionId: 's1', tab: 'automate' };
      await settle();
    });
    assert.ok(box.querySelector('[data-pane="work"] .automate-tab'), 'the Automatizar canvas');
  });

  it('a session of an app\'s project opens with the app\'s panel beside the chat, never Automatizar, also coming from another session; another session opens at the chat', async () => {
    appState.value = stateOf({ lang: 'es', modules: { profile: 'office', start: 'office', on: [...MODULES.map((m) => m.id), 'example'], ask: false } });
    projects.value = [(({ space: _space, ...p }) => p)(project({ id: 'k', name: 'Caso de prueba', path: '/datos/Ejemplos/caso', app: 'example' })), project({ id: 'p1', name: 'Proyecto Demo', path: '/w/demo' })];
    const inCase = summaryOf({ id: 'c1', name: 'En el caso', projectPath: '/datos/Ejemplos/caso', cwd: '/datos/Ejemplos/caso' });
    const plain = summaryOf({ id: 's1', name: 'Otra', projectPath: '/w/demo' });
    sessions.value = [inCase, plain];
    for (const s of [inCase, plain]) server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items: [], seq: 1 };
    const caseFirst = () => {
      assert.ok(box.querySelector('[data-pane="work"] .example-panel'), 'the app\'s panel beside the chat');
      assert.equal(box.querySelector('.automate-tab'), null, 'not Automatizar');
      const tabs = [...box.querySelectorAll('[role="tab"]')].map((x) => text(x));
      assert.match(tabs[0] ?? '', /^Notas/, 'the app\'s tab first');
    };
    await at('#/session/c1');
    await draw(h(SessionsWorkspace, {}));
    caseFirst();
    await at('#/session/s1');
    for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
    assert.equal(box.querySelector('[data-pane="work"]'), null, 'another session: the chat alone, as before');
    await at('#/session/c1');
    for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
    caseFirst();
  });
});
