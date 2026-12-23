import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  fakeServer,
  button,
  failure,
  nextFrame,
  settle,
  stateOf,
  stubModule,
  summaryOf,
  text,
  EMPTY_STATE_ROUTES,
  type Call,
  type Routes,
} from './web-dom.ts';
import type {
  DeliverableRow,
  ProjectView,
  RepoTrustPendingView,
  RoutineView,
  RunView,
  ScheduledView,
  SessionSummary,
} from '../src/shared/api.ts';
import type { ModulesView } from '../src/shared/modules.ts';
import type { TaskProposalView } from '../src/shared/tasks.ts';
import { until } from './until.ts';

stubModule(
  '@xterm/xterm',
  `export class Terminal {
    constructor() { this.cols = 80; this.rows = 24; }
    loadAddon() {} open() {} focus() {} write() {} dispose() {}
    onData() { return { dispose() {} }; } onResize() { return { dispose() {} }; }
  }`,
);
stubModule('@xterm/addon-fit', 'export class FitAddon { fit() {} }');
stubModule(
  '/web/src/lib/editor.ts',
  'export function createEditor() { return { setText() {}, goTo() {}, spot: () => ({ anchor: 0, head: 0, top: 0 }), destroy() {} }; } export function createMerge() { return { text: () => "", left: () => 0, now: () => ({}), destroy() {} }; }',
);

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;

const devModules: ModulesView = {
  profile: 'development',
  start: 'development',
  on: [
    'sessions',
    'yourTurn',
    'projects',
    'files',
    'search',
    'outside',
    'remoteControl',
    'models',
    'usage',
    'notifications',
    'trash',
    'settings',
    'routines',
    'deliverables',
    'mail',
    'library',
    'recipes',
    'history',
    'documents',
    'calendar',
    'terminal',
    'vcs',
    'worktrees',
  ],
  ask: false,
};

let server!: ReturnType<typeof fakeServer>;

function resetServer(extra: Routes = {}) {
  server = fakeServer({
    ...EMPTY_STATE_ROUTES,
    'GET /api/sessions/*': (c: Call) => {
      const m = /^\/api\/sessions\/([^/]+)$/.exec(c.path);
      if (m) {
        const id = m[1]!;
        const s = sessions.value.find((x) => x.id === id) ?? summaryOf({ id });
        return {
          summary: s,
          items: [
            { kind: 'assistant', id: `msg-${id}`, text: `Respuesta de ${s.name}` },
            ...s.asks.map((a) => ({
              kind: 'ask' as const,
              id: a.id,
              ask: a.ask,
              toolName: a.toolName,
              input: a.input,
              rule: a.rule,
              acceptEdits: a.acceptEdits,
              status: 'waiting' as const,
            })),
          ],
          seq: 1,
        };
      }
      if (c.path.endsWith('/context')) return { context: { used: 20_000, max: 100_000, percent: 20 } };
      if (c.path.endsWith('/automation')) return { sessionId: 'x', draft: null, creations: [] };
      if (c.path.endsWith('/commands')) return [];
      if (c.path.endsWith('/usage')) return { turns: [] };
      return {};
    },
    'POST /api/sessions/*': () => ({}),
    'POST /api/runs/*': () => undefined,
    'POST /api/scheduled/*': () => undefined,
    'POST /api/unanswered/done-all': () => ({ entries: {} }),
    'POST /api/deliverables/state': () => ({ before: [] }),
    'POST /api/deliverables/restore': () => undefined,
    'POST /api/worktrees/*': () => ({ ok: true }),
    'POST /api/routines/repo-trust': () => ({}),
    'POST /api/settings/notifications': () => undefined,
    'GET /api/panel/*': (c: Call) => {
      if (c.path.endsWith('/git/status')) {
        return { writable: true, branch: 'main', upstream: null, ahead: 0, behind: 0, files: [] };
      }
      if (c.path.endsWith('/git/log')) return [];
      if (c.path.endsWith('/git/branches')) return [{ name: 'main', current: true }];
      if (c.path.endsWith('/fs/file')) {
        return {
          path: 'informe.md',
          text: '# Informe\n\nContenido editorial.',
          binary: false,
          tooBig: false,
          size: 32,
          etag: 'e1',
          preview: null,
          openable: false,
          sniffed: null,
          wrongType: false,
          encoding: 'utf-8',
          damaged: false,
        };
      }
      return { writable: true, empty: false, entries: [] };
    },
    'GET /api/deliverables': () => ({
      delivered: [],
      deliveredTotal: 0,
      suggested: [],
      projects: [],
      supersededTotal: 0,
    }),
    'GET /api/projects/*/placement': { busyBy: null, existing: [], git: true },
    'GET /api/projects/*/worktrees': [],
    ...extra,
  });
}

resetServer();

const { appState, now, route, routeId, tab, routeQuery, t, openFile, go } = await import('../web/src/store.ts');
const { sessions, chats, projects, parkedWorktrees, sessionsLoaded, externalLive } = await import('../web/src/sessions.ts');
const { routinesView, repoTrustPending } = await import('../web/src/routines.ts');
const { pendingDeliverables } = await import('../web/src/deliverables-turn.ts');
const { folderTrustAsk } = await import('../web/src/folder-trust.ts');
const { release } = await import('../web/src/release.ts');
const { cloudView } = await import('../web/src/usage.ts');
const { InboxWorkspace } = await import('../web/src/inbox/index.ts');
const { taskProposals } = await import('../web/src/tasks.ts');
const { MobileBar } = await import('../web/src/shell/MobileBar.tsx');
const { SessionsWorkspace } = await import('../web/src/screens/SessionsWorkspace.tsx');
const { GuideWelcome } = await import('../web/src/screens/GuideWelcome.tsx');
const { FolderTrustDialog } = await import('../web/src/components/FolderTrustDialog.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

const tr = t.value;
let box: HTMLDivElement;

const projectOf = (over: Partial<ProjectView> = {}): ProjectView => ({
  id: 'p1',
  path: '/w/demo',
  name: 'Proyecto Demo',
  exists: true,
  hidden: false,
  starred: false,
  worktrees: [],
  transcripts: 0,
  lastActivity: NOW,
  ...over,
});

beforeEach(() => {
  resetServer();
  box = document.createElement('div');
  document.body.append(box);
  now.value = NOW;
  sessions.value = [];
  chats.value = {};
  sessionsLoaded.value = true;
  projects.value = [projectOf()];
  externalLive.value = [];
  parkedWorktrees.value = [];
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [], later: [] };
  repoTrustPending.value = [];
  pendingDeliverables.value = [];
  taskProposals.value = [];
  folderTrustAsk.value = null;
  release.value = null;
  location.hash = '#/your-turn';
  route.value = 'your-turn';
  routeId.value = null;
  tab.value = 'chat';
  routeQuery.value = new URLSearchParams();
  appState.value = stateOf({
    lang: 'es',
    theme: 'light',
    ready: ['claude-code'],
    modules: devModules,
    ui: {
      sidebar: { collapsed: false, width: 216 },
      context: { width: 280 },
      keys: { letters: true },
      pins: [],
      recents: { hours: 20 },
      skin: { id: 'warm' },
    },
  });
});

afterEach(() => {
  render(null, box);
  box.remove();
});

describe('InboxWorkspace, GuideWelcome and YourTurnDetail', () => {
  it('1. En Bandeja > Te toca, seleccionar una sesion abre su ficha y una rutina de script o un worktree parado su detalle, sin llamar a api.session()', async () => {
    const askSess = summaryOf({
      id: 's-ask',
      name: 'Revisar factura',
      projectPath: '/w/demo',
      state: 'requires_action',
      asks: [
        {
          id: 'ask-1',
          ask: 'permission',
          toolName: 'Bash',
          input: { command: 'ls -la', description: 'Listar carpeta' },
          rule: null,
          acceptEdits: false,
          createdAt: NOW - 60_000,
        },
      ],
      updatedAt: NOW - 60_000,
    });
    const scriptRoutine: RoutineView = {
      id: 'r-script',
      name: 'Backup nocturno',
      projectPath: '/w/demo',
      kind: 'script',
      command: ['./backup.sh'],
      schedule: '0 3 * * *',
      missed: 'once',
      notify: 'files',
      paused: false,
      createdAt: NOW - 86_400_000,
      lastCheck: NOW - 10_000,
      next: NOW + 3_600_000,
      runs: [],
    };
    const failedRun: RunView = {
      id: 'run-fail-1',
      routineId: 'r-script',
      at: NOW - 30_000,
      status: 'failed',
      exitCode: 2,
      said: 'Permiso denegado en /tmp',
      recovered: false,
      seen: false,
    };
    sessions.value = [askSess];
    routinesView.value = {
      routines: [scriptRoutine],
      scheduled: [],
      proposals: [],
      attention: [failedRun],
      later: [],
    };
    parkedWorktrees.value = [
      {
        path: '/w/demo-wt',
        repo: '/w/demo',
        branch: 'feat/limpieza',
        locked: false,
        clean: true,
        merged: false,
        parked: true,
        trashedUntil: null,
        canMergeHere: true,
        mainProtected: false,
        changed: 0,
        ahead: 2,
        stoppedSince: NOW - 2 * HOUR,
        mergeBlock: null,
      },
    ];

    await act(async () => {
      render(h(InboxWorkspace, {}), box);
    });
    await settle(4);

    assert.equal(server.to('GET /api/sessions/s-ask').length, 0, 'al montar en bandeja no precarga api.session');

    // Click non-chat script run item
    const scriptRow = [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox .ds-row')].find((b) =>
      text(b).includes('Backup nocturno'),
    );
    assert.ok(scriptRow, 'rutina de script aparece en Bandeja > Te toca');
    await act(async () => {
      scriptRow.click();
    });
    await settle(4);

    assert.equal(server.to('GET /api/sessions/s-ask').length, 0, 'seleccionar rutina sin chat NO llama a api.session()');
    const detail = box.querySelector('.bt-turn-detail');
    assert.ok(detail, 'renderiza YourTurnDetail a la derecha');
    assert.match(text(detail), /Backup nocturno/);
    assert.match(text(detail), /Permiso denegado en \/tmp/);

    // Click parked worktree item
    const parkedRow = [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox .ds-row')].find((b) =>
      text(b).includes('worktree'),
    );
    assert.ok(parkedRow, 'worktree parado aparece en Bandeja > Te toca');
    await act(async () => {
      parkedRow.click();
    });
    await settle(4);

    assert.equal(server.to('GET /api/sessions/s-ask').length, 0, 'seleccionar worktree parado NO llama a api.session()');
    const wtDetail = box.querySelector('.bt-turn-detail');
    assert.ok(wtDetail, 'renderiza YourTurnDetail para worktree parado');
    assert.match(text(wtDetail), /feat\/limpieza/);
    assert.match(text(wtDetail), /Juntar con main/);

    // A session's row opens its sheet, never its chat: no api.session is fetched.
    const sessRow = [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox .ds-row')].find((b) =>
      text(b).includes('Revisar factura'),
    );
    assert.ok(sessRow, 'sesión con permiso aparece en Bandeja > Te toca');
    await act(async () => {
      sessRow.click();
    });
    await settle(6);

    assert.equal(server.to('GET /api/sessions/s-ask').length, 0, 'seleccionar sesión NO carga api.session()');
    const sheet = box.querySelector('.bt-session-turn');
    assert.ok(sheet, 'la ficha de sesión a la derecha');
    assert.match(text(sheet), /Revisar factura/);
    assert.ok([...sheet!.querySelectorAll<HTMLButtonElement>('button')].some((b) => text(b) === tr('ask.allowOnce')), 'la acción de la tarjeta');

    // «Ver en el chat →» sends it to Sesiones with the Bandeja as origin.
    const seeChat = [...sheet!.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('inbox.seeChat'))!;
    await act(async () => { seeChat.click(); });
    await settle(4);
    assert.equal(location.hash, '#/session/s-ask?from=inbox');
    await act(async () => { render(null, box); render(h(SessionsWorkspace, {}), box); });
    await settle(6);
    assert.ok(box.querySelector('.bt-sessions-col'), 'Sesiones with its column');
    assert.match(text(box.querySelector('.bt-session-pane')), /Revisar factura/);
  });

  it('2. Atajos J/K/A/D actuan en documento, se ignoran en textarea/input y con ui.keys.letters === false; Para luego funciona intacto', async () => {
    const permSess1 = summaryOf({
      id: 's-1',
      name: 'Permiso Uno',
      projectPath: '/w/demo',
      state: 'requires_action',
      asks: [{ id: 'a-1', ask: 'permission', toolName: 'Bash', input: { command: 'echo 1' }, rule: null, acceptEdits: false, createdAt: NOW - 30_000 }],
      updatedAt: NOW - 30_000,
    });
    const permSess2 = summaryOf({
      id: 's-2',
      name: 'Permiso Dos',
      projectPath: '/w/demo',
      state: 'requires_action',
      asks: [{ id: 'a-2', ask: 'permission', toolName: 'Bash', input: { command: 'echo 2' }, rule: null, acceptEdits: false, createdAt: NOW - 20_000 }],
      updatedAt: NOW - 20_000,
    });
    const laterSess = summaryOf({
      id: 's-later',
      name: 'Pendiente luego',
      projectPath: '/w/demo',
      unansweredSince: NOW - 10_000,
      lastTurnOk: true,
      lastTurnAt: NOW - 12_000,
      lastText: '¿Confirmas el envío?',
    });
    sessions.value = [permSess1, permSess2, laterSess];

    await act(async () => {
      render(h(InboxWorkspace, {}), box);
    });
    await settle(4);

    // Entering marks no row: «Hoy» in the second pane, and A, D, Intro and the numbers wait for a chosen row.
    assert.equal(box.querySelector('.bt-col-inbox .ds-row.is-selected'), null, 'no row marked on entering');
    assert.equal(box.querySelector('.bt-inbox-row--kbd'), null, 'nor marked for the keys');
    assert.ok(box.querySelector('.bt-today'), 'the cover with nothing open');
    assert.equal(box.querySelector('.bt-today h1'), null, 'the cover adds no second h1');
    assert.match(text(box.querySelector('.bt-turn-legend')), new RegExp(tr('keys.choose')), 'the legend promises only J and K');
    assert.doesNotMatch(text(box.querySelector('.bt-turn-legend')), new RegExp(tr('keys.allow')));
    await act(async () => {
      for (const key of ['a', 'd', 'Enter', '1']) window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
    await settle(4);
    assert.equal(server.to('POST /api/sessions/s-1/asks/a-1').length, 0, 'A, D and the numbers answer no row nobody chose');
    assert.equal(box.querySelector('.bt-session-pane'), null, 'Intro opens nothing');
    assert.equal(box.querySelector('.bt-col-inbox .ds-col-title')?.tagName, 'H1', 'with nothing open, «Bandeja» is the screen’s heading');

    // First J opens turnNav[0]'s sheet (Permiso Uno); second J moves to Permiso Dos.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    });
    await settle(4);
    assert.match(text(box.querySelector('.bt-session-turn')), /Permiso Uno/);
    assert.equal(box.querySelector('.bt-col-inbox .ds-col-title')?.tagName, 'H1', 'the list keeps the screen’s heading');
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    });
    await settle(6);
    assert.match(text(box.querySelector('.bt-session-turn')), /Permiso Dos/);

    // An <input> or a textarea is typing: A, D and K act on the field, never on the sheet.
    const extraInput = document.createElement('input');
    box.append(extraInput);
    extraInput.focus();
    await act(async () => {
      extraInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
    });
    await settle(4);
    extraInput.remove();
    assert.equal(server.to('POST /api/sessions/s-2/asks/a-2').length, 0, 'D dentro de input NO dispara triaje');
    assert.match(text(box.querySelector('.bt-session-turn')), /Permiso Dos/, 'K con foco en input NO cambia selección');

    // Cmd+J opens GuideWelcome and leaves the sheet.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true }));
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await settle(4);
    assert.ok(box.querySelector('.bt-guide-welcome'), 'Cmd+J abre GuideWelcome');
    assert.equal(box.querySelector('.bt-session-turn'), null, 'the sheet gives way to the Asistente');
    // Return to Permiso Dos via row click
    const s2Row = [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox .ds-row')].find((b) =>
      text(b).includes('Permiso Dos'),
    )!;
    await act(async () => {
      s2Row.click();
    });
    await settle(4);
    assert.match(text(box.querySelector('.bt-session-turn')), /Permiso Dos/, 'the row opens its sheet after the Asistente');

    // Move focus back to document body and press 'a' -> answers permission on s-2
    (document.activeElement as HTMLElement | null)?.blur();
    document.body.focus();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    });
    await settle(4);
    const ansCalls = server.to('POST /api/sessions/s-2/asks/a-2');
    assert.equal(ansCalls.length, 1, 'A con foco en documento aprueba permiso del ítem activo');
    assert.deepEqual(ansCalls[0]!.body, { kind: 'permission', decision: 'allow' });

    // Disable ui.keys.letters -> D and K must be ignored
    appState.value = {
      ...appState.value!,
      ui: { ...appState.value!.ui, keys: { letters: false } },
    };
    await settle(2);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }));
    });
    await settle(4);
    assert.equal(server.to('POST /api/sessions/s-1/asks/a-1').length, 0, 'con letters:false no dispara triaje');

    // Para luego intacto: «Ya está con todas»
    const laterAllBtn = [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox button')].find(
      (b) => text(b) === tr('yourTurn.allDone'),
    );
    assert.ok(laterAllBtn, 'botón Ya está con todas visible en bloque Para luego');
    await act(async () => {
      laterAllBtn.click();
    });
    await settle(4);
    assert.equal(server.to('POST /api/unanswered/done-all').length, 1);
  });

  it('J/K between sheets of the same kind take the focus to the new sheet title', async () => {
    const ask = (id: string, name: string, at: number) => summaryOf({
      id,
      name,
      projectPath: '/w/demo',
      state: 'requires_action',
      asks: [{ id: `${id}-ask`, ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, rule: null, acceptEdits: false, createdAt: at }],
      updatedAt: at,
    });
    sessions.value = [ask('s-1', 'Permiso Uno', NOW - 30_000), ask('s-2', 'Permiso Dos', NOW - 20_000)];
    await act(async () => { render(h(InboxWorkspace, {}), box); });
    await settle(4);

    // First J opens the first sheet; the focus goes to a button inside it, as after tabbing there.
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true })); });
    await settle(4);
    await nextFrame();
    const action = box.querySelector<HTMLButtonElement>('.bt-session-turn button')!;
    assert.ok(action, 'the first sheet has an action');
    await act(() => { action.focus(); });

    // Second J opens the next sheet: its title takes the focus, not the button that Preact reuses.
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true })); });
    await settle(4);
    await nextFrame();
    const title = box.querySelector<HTMLElement>('.bt-session-turn .ds-sheet-title')!;
    assert.ok(title, 'the second sheet has its title');
    assert.match(text(title), /Permiso Dos/);
    assert.equal(document.activeElement, title, 'the focus is on the new sheet title');
  });

  it('a task proposal keeps «Aceptar» focused when another sheet of the same kind opens', async () => {
    const proposal = (id: string, taskText: string, after: string, createdAt: number): TaskProposalView => ({
      id,
      mode: 'update',
      sessionId: 's-proposal',
      projectPath: '/w/demo',
      assistant: 'claude-code',
      createdAt,
      taskId: `task-${id}`,
      taskText,
      why: 'Quedó abierto.',
      changes: [{ field: 'text', before: taskText, after }],
    });
    taskProposals.value = [
      proposal('p1', 'Revisar los precios', 'Revisar los precios con IVA', NOW - 20_000),
      proposal('p2', 'Revisar los envíos', 'Revisar los envíos con IVA', NOW - 10_000),
    ];
    await act(async () => { render(h(InboxWorkspace, {}), box); });
    await settle(4);

    // The first J opens the first proposal: its detail asks for the focus on its primary action.
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true })); });
    await settle(4);
    await nextFrame();
    assert.equal((document.activeElement as HTMLElement | null)?.id, 'tpp-accept-p1', 'the first proposal focuses «Aceptar»');

    // The next J opens the second sheet, of the same kind: «Aceptar» takes the focus again.
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true })); });
    await settle(4);
    await nextFrame();
    assert.equal((document.activeElement as HTMLElement | null)?.id, 'tpp-accept-p2', 'the new proposal keeps its primary action focused');
  });

  it('after a task proposal, another row\'s sheet starts at its title', async () => {
    const proposal: TaskProposalView = {
      id: 'p1',
      mode: 'update',
      sessionId: 's-proposal',
      projectPath: '/w/demo',
      assistant: 'claude-code',
      createdAt: NOW - 20_000,
      taskId: 'task-p1',
      taskText: 'Revisar los precios',
      why: 'Quedó abierto.',
      changes: [{ field: 'text', before: 'Revisar los precios', after: 'Revisar los precios con IVA' }],
    };
    taskProposals.value = [proposal];
    sessions.value = [summaryOf({
      id: 's-1',
      name: 'Permiso',
      projectPath: '/w/demo',
      state: 'requires_action',
      asks: [{ id: 's-1-ask', ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, rule: null, acceptEdits: false, createdAt: NOW - 10_000 }],
      updatedAt: NOW - 10_000,
    })];
    await act(async () => { render(h(InboxWorkspace, {}), box); });
    await settle(4);
    const row = (has: string) => [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox .ds-row')].find((b) => text(b).includes(has))!;

    await act(() => { row('Revisar los precios').click(); });
    await settle(4);
    await nextFrame();
    assert.equal((document.activeElement as HTMLElement | null)?.id, 'tpp-accept-p1', 'the proposal focuses «Aceptar»');

    // A session's sheet does not claim the focus: it starts at its title, not at the old action.
    await act(() => { row('Permiso').click(); });
    await settle(4);
    await nextFrame();
    const title = box.querySelector<HTMLElement>('.bt-session-turn .ds-sheet-title')!;
    assert.match(text(title), /Permiso/);
    assert.equal(document.activeElement, title, 'the new sheet starts at its title');
  });

  it('the address opens and closes the Asistente while the Bandeja is mounted', async () => {
    sessions.value = [summaryOf({
      id: 'g1',
      name: 'Con Asistente',
      projectPath: '/w/demo',
      state: 'requires_action',
      asks: [{ id: 'g-ask', ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, rule: null, acceptEdits: false, createdAt: NOW }],
      updatedAt: NOW,
    })];
    await act(async () => { render(h(InboxWorkspace, {}), box); });
    await settle(4);

    await act(async () => {
      go('your-turn', undefined, undefined, { guide: '1' });
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await settle(4);
    });
    assert.ok(box.querySelector('.bt-guide-welcome'), 'the Asistente follows the address');
    assert.equal(box.querySelector('.bt-col-inbox .ds-col-title')?.tagName, 'H2', 'beside it, «Te toca» steps down');

    await act(async () => {
      go('your-turn');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await settle(4);
    });
    assert.equal(box.querySelector('.bt-guide-welcome'), null, 'without guide it closes');
    assert.equal(box.querySelector('.bt-col-inbox .ds-col-title')?.tagName, 'H1', 'and «Te toca» is the screen heading again');
  });

  it('3a. La Bandeja es solo Te toca: Correo tiene su sección y Sesiones la suya', async () => {
    await act(async () => {
      render(h(InboxWorkspace, {}), box);
    });
    await settle(4);
    const title = box.querySelector('.bt-inbox-pane .ds-col-title')!;
    assert.equal(text(title).replace(/\d+$/, '').trim(), tr('inbox.tabTurn'), 'the list is titled Te toca');
    assert.equal(box.querySelector('.bt-inbox-pane .bt-inbox-tabs'), null, 'no one-tab strip');
    assert.equal(box.querySelectorAll('.bt-inbox-pane [role="tab"]').length, 0, 'no tab at all');
  });

  it('4. GuideWelcome sin Mi Espacio ofrece elegir proyecto o crear Mi Espacio via api.firstTimeStart(), pasa por launchWithTrust y nunca envia cwd vacio', async () => {
    // Only a non-space existing project exists
    projects.value = [projectOf({ id: 'p-work', path: '/w/cliente', name: 'Cliente ACME' })];
    const createdIds: string[] = [];
    let firstLaunch = true;
    server.routes['POST /api/first-time'] = () => ({
      id: 'p-space',
      path: '/w/mi-espacio',
      name: 'Mi Espacio',
      exists: true,
      hidden: false,
      starred: false,
      space: true,
      worktrees: [],
      transcripts: 0,
      lastActivity: NOW,
      firstTime: { ask: false, parent: '/w', parentHasContent: false },
    });
    server.routes['POST /api/sessions'] = (c: Call) => {
      const body = c.body as { cwd: string; text: string };
      assert.ok(body.cwd && body.cwd.trim().length > 0, 'nunca debe enviar cwd vacío');
      if (firstLaunch) {
        firstLaunch = false;
        return failure(409, 'folder-trust', {
          trust: {
            folder: body.cwd,
            trusted: false,
            files: [{ file: `${body.cwd}/.claude/settings.json`, hash: 'h1', groups: { commands: ['echo ok'], mcp: [], permissions: [], env: [], plugins: [], other: [] } }],
            notLoaded: [],
          },
        });
      }
      return { id: 'sess-new-1' };
    };
    server.routes['POST /api/folder-trust'] = () => ({ trusted: true });

    await act(async () => {
      render(
        h('div', {}, [
          h(GuideWelcome, { onSessionCreated: (id) => createdIds.push(id) }),
          h(FolderTrustDialog, {}),
        ]),
        box,
      );
    });
    await settle(4);

    // Offers both choosing an existing project (the box's own project menu) AND 1-click creating Mi Espacio
    const projectBtn = box.querySelector<HTMLButtonElement>('.bt-launch-context button[aria-haspopup="menu"]');
    assert.ok(projectBtn, 'ofrece el selector de proyecto de la caja');
    assert.match(text(projectBtn), new RegExp(tr('launch.chooseProject')), 'sin Mi Espacio, ningún proyecto elegido');
    await act(async () => { projectBtn.click(); });
    await settle(4);
    assert.ok([...box.querySelectorAll('[role="menuitem"]')].some((o) => text(o).includes('Cliente ACME')));
    await act(async () => { projectBtn.click(); });
    await settle(2);

    const createSpaceBtn = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      text(b).includes(tr('guide.createMySpace')),
    );
    assert.ok(createSpaceBtn, 'ofrece botón 1-clic para crear Mi Espacio');

    // Typing text and trying to submit before selecting/creating MUST NOT call /api/sessions with empty cwd
    const input = box.querySelector<HTMLTextAreaElement>('textarea.bt-composer-textarea');
    assert.ok(input);
    await act(async () => {
      input.value = 'Prepara el acta semanal';
      input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    });
    const sendBtn = box.querySelector<HTMLButtonElement>('.bt-create-btn');
    assert.ok(sendBtn);
    await act(async () => {
      sendBtn.click();
    });
    await settle(4);
    assert.equal(server.to('POST /api/sessions').length, 0, 'no envía /api/sessions sin proyecto o Mi Espacio');

    // Click 1-click Crear Mi Espacio
    await act(async () => {
      createSpaceBtn.click();
    });
    await settle(4);
    assert.equal(server.to('POST /api/first-time').length, 1);
    assert.deepEqual(server.to('POST /api/first-time')[0]!.body, { action: 'start' });

    // Submit again -> passes through launchWithTrust (FolderTrustDialog opens!)
    const sendBtnAfter = box.querySelector<HTMLButtonElement>('.bt-create-btn')!;
    await act(async () => {
      sendBtnAfter.click();
    });
    await settle(4);

    const trustDialog = box.querySelector('[role="alertdialog"]');
    assert.ok(trustDialog, 'FolderTrustDialog aparece vía launchWithTrust');
    const trustBtn = [...trustDialog.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      text(b) === tr('folderTrust.trust'),
    )!;
    await act(async () => {
      trustBtn.click();
    });
    await settle(6);

    const createCalls = server.to('POST /api/sessions');
    assert.equal(createCalls.length, 2);
    assert.equal((createCalls[1]!.body as { cwd: string }).cwd, '/w/mi-espacio');
    assert.deepEqual(createdIds, ['sess-new-1']);
  });

  it('5. Abrir pestana document o git en una sesion oculta la lista de Bandeja (62%/38%) y el menu ... conserva todas las acciones de sesion', async () => {
    const sess = summaryOf({
      id: 's-split',
      name: 'Sesión con entregable',
      projectPath: '/w/demo',
      cwd: '/w/demo-wt',
      status: 'open',
      state: 'idle',
      remoteUrl: 'https://claude.ai/remote/123',
      parentId: 's-coord',
    });
    const coord = summaryOf({ id: 's-coord', name: 'Coordinadora', projectPath: '/w/demo' });
    const other = summaryOf({ id: 's-other', name: 'Otra abierta', projectPath: '/w/demo' });
    const deliv: DeliverableRow = {
      id: 'd-1',
      marked: true,
      path: '/w/demo/informe.md',
      rel: 'informe.md',
      name: 'informe.md',
      kind: 'file',
      at: NOW - 1000,
      caption: 'Informe final',
      origin: 'session',
      sessionId: 's-split',
      sessionName: 'Sesión con entregable',
      handedOut: null,
      routineId: null,
      routineName: null,
      projectPath: '/w/demo',
      exists: true,
      kept: true,
      notKept: null,
      state: null,
      downloadName: 'informe.md',
      open: { kind: 'deliverable', id: 'demo', path: 'informe.md' },
    };
    sessions.value = [sess, coord, other];
    route.value = 'session';
    routeId.value = 's-split';
    location.hash = '#/session/s-split';
    server.routes['GET /api/deliverables'] = () => ({
      delivered: [deliv],
      deliveredTotal: 1,
      suggested: [],
      projects: ['/w/demo'],
      supersededTotal: 0,
    });

    await act(async () => {
      render(h(SessionsWorkspace, {}), box);
    });
    await settle(6);

    assert.ok(box.querySelector('[data-pane="inbox"]'), 'Bandeja visible inicialmente cuando activeWork === null');
    assert.equal(box.querySelector('[data-pane="work"]'), null);
    assert.ok(box.querySelector('[data-pane="chat"]'));

    // Open `document` tab from session panel bar
    const docBtn = box.querySelector<HTMLButtonElement>(`.bt-session-panels button[aria-label="${tr('tabs.document')}"]`);
    assert.ok(docBtn, 'botón de pestaña Entregables (document) presente');
    await act(async () => {
      docBtn.click();
    });
    await settle(6);

    assert.equal(box.querySelector('[data-pane="inbox"]'), null, 'abrir document auto-oculta Bandeja (anti-4-columnas)');
    const workPane = box.querySelector<HTMLElement>('[data-pane="work"]');
    const chatPane = box.querySelector<HTMLElement>('[data-pane="chat"]');
    assert.ok(workPane && chatPane, 'muestra lienzo de trabajo (62%) + chat (38%)');
    assert.ok(workPane.style.flex.startsWith('62'), 'work flex 62%');
    assert.ok(chatPane.style.flex.startsWith('38'), 'chat flex 38%');
    assert.ok(workPane.querySelector('.bt-deliv-reader'), 'DeliverableReader montado en pestaña document');

    // Switch to `git` tab
    const gitTab = [...box.querySelectorAll<HTMLButtonElement>('[role="tab"][aria-label]')].find(
      (b) => b.getAttribute('aria-label') === tr('tabs.git'),
    );
    assert.ok(gitTab, 'pestaña git en barra de WorkspaceSplit');
    await act(async () => {
      gitTab.click();
    });
    await settle(6);
    assert.equal(box.querySelector('[data-pane="inbox"]'), null, 'Bandeja sigue oculta en git');

    // Open `···` menu in SessionPane and verify ALL session actions are preserved
    const moreBtn = box.querySelector<HTMLButtonElement>('.bt-session-more-btn');
    assert.ok(moreBtn, 'botón ··· de sesión presente');
    await act(async () => {
      moreBtn.click();
    });
    await settle(2);

    const menuPop = box.querySelector('[role="menu"]');
    assert.ok(menuPop, 'abre menú ···');
    const menuText = text(menuPop);
    for (const expectedLabel of [
      tr('life.rename'),
      tr('pins.pin'),
      tr('life.replyTo'),
      tr('life.stopReplying'),
      tr('life.coordinate'),
      tr('life.scheduleMessage'),
      tr('session.automatePropose'),
      tr('remote.offLong'),
      tr('outside.takeOutMenu'),
      tr('life.closeSession'),
      tr('life.archive'),
      tr('life.delete'),
    ]) {
      assert.ok(menuText.includes(expectedLabel), `menú ··· conserva acción: ${expectedLabel}`);
    }

    // Closing work panel via WorkspaceSplit restores Bandeja while keeping chat open
    const closeWorkBtn = box.querySelector<HTMLButtonElement>(
      `[aria-label="${tr('shell.closeWorkPanel')}"]`,
    );
    assert.ok(closeWorkBtn, 'botón cerrar work panel en WorkspaceSplit');
    await act(async () => {
      closeWorkBtn.click();
    });
    await settle(4);
    assert.ok(box.querySelector('[data-pane="inbox"]'), 'restaura Bandeja al cerrar work panel');
    assert.equal(box.querySelector('[data-pane="work"]'), null);
    assert.ok(box.querySelector('.bt-session-pane'), 'mantiene chat abierto a la derecha');
  });

  it('6. YourTurnDetail cubre failed-scheduled, repo-trust, release, notify-offer y shown sin api.session(); OutsidePane muestra sesiones externas', async () => {
    const otherProj = projectOf({ id: 'p2', path: '/w/otro', name: 'Proyecto Otro' });
    projects.value = [projectOf(), otherProj];
    sessions.value = [
      summaryOf({ id: 's-p1', name: 'Sesión P1', projectPath: '/w/demo', updatedAt: NOW - 1000, lastTurnAt: NOW - 1000 }),
      summaryOf({ id: 's-p2', name: 'Sesión P2', projectPath: '/w/otro', updatedAt: NOW - 1000, lastTurnAt: NOW - 1000 }),
    ];

    const shownRow: DeliverableRow = {
      id: 'del-shown-1',
      marked: true,
      path: '/w/demo/acta.pdf',
      rel: 'acta.pdf',
      name: 'acta.pdf',
      kind: 'file',
      at: NOW - 5000,
      caption: 'Acta semanal',
      origin: 'session',
      sessionId: null,
      sessionName: 'Sesión previa',
      handedOut: null,
      routineId: null,
      routineName: null,
      projectPath: '/w/demo',
      exists: true,
      kept: true,
      notKept: null,
      state: 'new',
      downloadName: 'acta.pdf',
      open: { kind: 'deliverable', id: 'demo', path: 'acta.pdf' },
    };
    const trustItem: RepoTrustPendingView = {
      trusted: false,
      projectPath: '/w/demo',
      fingerprint: 'fp1',
      routines: [{ id: 'r1', name: 'Linter diario' }],
      items: [{ kind: 'hook', name: 'pre-commit', detail: 'echo hi' }],
    };
    const schedItem: ScheduledView = {
      id: 'sc-1',
      sessionId: 's-p1',
      at: NOW - 15_000,
      text: 'Revisar entrega',
      createdAt: NOW - 20_000,
      attempts: 3,
      lastError: 'stopped',
      sending: false,
    };

    routinesView.value = { routines: [], scheduled: [schedItem], proposals: [], attention: [], later: [] };
    repoTrustPending.value = [trustItem];
    pendingDeliverables.value = [shownRow];
    release.value = {
      mode: 'app',
      enabled: true,
      off: null,
      running: '0.3.0',
      checkedAt: NOW,
      checking: false,
      result: 'found',
      canSwitch: true,
      available: {
        version: '0.3.1',
        date: '2026-11-26T10:00:00Z',
        url: 'https://github.com/saulete/battuta/releases/v0.3.1',
        notes: { es: 'Mejoras de bandeja', en: 'Inbox improvements' },
        action: 'update',
      },
      dismissed: null,
      failedHere: null,
      damaged: null,
      update: { enabled: true, phase: 'idle', version: null, error: null, waitingFor: [], last: null },
    };
    appState.value = { ...appState.value!, notifications: 'ask' };

    await act(async () => {
      render(h(InboxWorkspace, {}), box);
    });
    await settle(4);

    // Click each non-chat detail card and verify zero api.session calls
    const clickRowContaining = async (needle: string) => {
      const btn = [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox .ds-row')].find((b) =>
        text(b).includes(needle),
      );
      assert.ok(btn, `fila presente en bandeja: ${needle}`);
      await act(async () => {
        btn.click();
      });
      await settle(4);
    };

    const schedBtn = [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox .ds-row')].find(
      (b) => text(b).includes('Sesión P1') && text(b).includes(tr('routines.cls.scheduled')),
    );
    assert.ok(schedBtn, 'fila failed-scheduled en Bandeja');
    await act(async () => {
      schedBtn.click();
    });
    await settle(3);
    assert.match(text(box.querySelector('.bt-turn-detail')), /Revisar entrega/);

    await clickRowContaining('Linter diario');
    assert.match(text(box.querySelector('.bt-turn-detail')), /Linter diario/);

    await clickRowContaining('0.3.1');
    assert.match(text(box.querySelector('.bt-turn-detail')), /0\.3\.1/);

    await clickRowContaining(tr('inbox.notifyOfferTitle'));
    assert.match(text(box.querySelector('.bt-turn-detail')), /Activar avisos/);

    await clickRowContaining('Sesión previa');
    assert.match(text(box.querySelector('.bt-turn-detail')), /acta\.pdf/);
    assert.equal(server.to('GET /api/sessions/').length, 0, 'ningún detalle sin chat llama api.session');

    // External session via OutsidePane
    externalLive.value = [{ id: 'ext-1', name: 'Sesión en VS Code', cwd: '/w/demo', pid: 123, status: 'idle', pending: null, entrypoint: 'claude-vscode' }];
    server.routes['GET /api/external/ext-1'] = () => ({
      view: {
        id: 'ext-1',
        name: 'Sesión en VS Code',
        cwd: '/w/demo',
        projectPath: '/w/demo',
        entrypoint: 'claude-vscode',
        provider: 'claude',
        alive: true,
        status: 'idle',
        archived: false,
        handedOut: null,
        forbidden: false,
      },
      items: [{ kind: 'assistant', id: 'm1', text: 'Trabajando desde IDE' }],
      pending: null,
      waitingToAdopt: false,
    });
    route.value = 'outside';
    routeId.value = 'ext-1';
    render(null, box);
    await act(async () => {
      render(h(SessionsWorkspace, {}), box);
    });
    await settle(6);
    assert.match(text(box.querySelector('.bt-session-pane')), /Sesión en VS Code/);
    assert.match(text(box.querySelector('.bt-session-pane')), /Trabajando desde IDE/);
    assert.match(text(box.querySelector('.bt-session-pane')), new RegExp(tr('outside.follow')));
  });

  it('7. Fix Round 1: PopoverMenu bloquea J/A/Cmd+J; abrir GuideWelcome/YourTurnDetail desde sesión actualiza hash; J tras responder abre turnNav[0]; Descartar último shown limpia el detalle', async () => {
    const s1 = summaryOf({
      id: 's-1',
      name: 'Permiso Uno',
      projectPath: '/w/demo',
      state: 'requires_action',
      asks: [{ id: 'a-1', ask: 'permission', toolName: 'Bash', input: { command: 'echo 1' }, rule: null, acceptEdits: false, createdAt: NOW - 40_000 }],
      updatedAt: NOW - 40_000,
    });
    const s2 = summaryOf({
      id: 's-2',
      name: 'Permiso Dos',
      projectPath: '/w/demo',
      state: 'requires_action',
      asks: [{ id: 'a-2', ask: 'permission', toolName: 'Bash', input: { command: 'echo 2' }, rule: null, acceptEdits: false, createdAt: NOW - 30_000 }],
      updatedAt: NOW - 30_000,
    });
    const s3 = summaryOf({
      id: 's-3',
      name: 'Permiso Tres',
      projectPath: '/w/demo',
      state: 'requires_action',
      asks: [{ id: 'a-3', ask: 'permission', toolName: 'Bash', input: { command: 'echo 3' }, rule: null, acceptEdits: false, createdAt: NOW - 20_000 }],
      updatedAt: NOW - 20_000,
    });
    const row1: DeliverableRow = {
      id: 'del-1',
      marked: true,
      path: '/w/demo/uno.md',
      rel: 'uno.md',
      name: 'uno.md',
      kind: 'file',
      at: NOW - 10_000,
      caption: 'Archivo uno',
      origin: 'session',
      sessionId: 's-gone',
      sessionName: 'Grupo entregables',
      handedOut: null,
      routineId: null,
      routineName: null,
      projectPath: '/w/demo',
      exists: true,
      kept: true,
      notKept: null,
      state: 'new',
      downloadName: 'uno.md',
      open: { kind: 'deliverable', id: 'demo', path: 'uno.md' },
    };
    const row2: DeliverableRow = {
      ...row1,
      id: 'del-2',
      path: '/w/demo/dos.md',
      rel: 'dos.md',
      name: 'dos.md',
      caption: 'Archivo dos',
      downloadName: 'dos.md',
    };
    sessions.value = [s1, s2, s3];
    pendingDeliverables.value = [row1];
    server.routes['POST /api/deliverables/remove'] = () => ({ trashId: 'tr-1', trashIds: ['tr-1'] });

    await act(async () => {
      render(h(InboxWorkspace, {}), box);
    });
    await settle(6);

    // A session row opens its sheet; its action answers without leaving the Bandeja.
    const rowS1 = [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox .ds-row')].find((b) =>
      text(b).includes('Permiso Uno'),
    )!;
    await act(async () => {
      rowS1.click();
    });
    await settle(6);
    assert.equal(location.hash, '#/your-turn', 'the row stays in the Bandeja');
    assert.match(text(box.querySelector('.bt-session-turn')), /Permiso Uno/);
    await act(async () => {
      button(box.querySelector('.bt-session-turn')!, tr('ask.allowOnce')).click();
    });
    await settle(4);
    assert.equal(server.to('POST /api/sessions/s-1/asks/a-1').length, 1, 'the sheet answers the permission');

    // Answered, the next one that waits is already open; J goes on from it.
    assert.match(text(box.querySelector('.bt-session-turn')), /Permiso Dos/, 'the next one that waits');
    sessions.value = [s2, s3];
    await settle(4);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    });
    await settle(6);
    assert.match(text(box.querySelector('.bt-session-turn')), /Permiso Tres/, 'J goes on from the open row');

    // The shown deliverable has its own sheet, and discarding the last file closes it.
    pendingDeliverables.value = [row1, row2];
    await settle(4);
    const groupRow = [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox .ds-row')].find((b) =>
      text(b).includes('uno.md') || text(b).includes('dos.md') || text(b).includes('Grupo entregables'),
    )!;
    await act(async () => {
      groupRow.click();
    });
    await settle(4);
    assert.equal(location.hash, '#/your-turn', 'a deliverable stays in the Bandeja');
    assert.ok(box.querySelector('.bt-turn-detail'), 'its detail is visible');

    // Discard first file -> uno.md disappears, dos.md remains
    const firstDiscard = box.querySelector<HTMLButtonElement>(
      `.bt-turn-detail button[aria-label="${tr('yourTurn.discardLabel', { name: 'uno.md' })}"]`,
    )!;
    assert.ok(firstDiscard);
    await act(async () => {
      firstDiscard.click();
    });
    await settle(4);
    assert.equal(
      box.querySelector(`.bt-turn-detail button[aria-label="${tr('yourTurn.discardLabel', { name: 'uno.md' })}"]`),
      null,
      'uno.md desaparece de ShownDeliverablesDetail tras descartar',
    );
    assert.ok(
      box.querySelector(`.bt-turn-detail button[aria-label="${tr('yourTurn.discardLabel', { name: 'dos.md' })}"]`),
      'dos.md sigue visible',
    );

    // Discard last file -> onDone() clears detail pane
    const secondDiscard = box.querySelector<HTMLButtonElement>(
      `.bt-turn-detail button[aria-label="${tr('yourTurn.discardLabel', { name: 'dos.md' })}"]`,
    )!;
    await act(async () => {
      secondDiscard.click();
    });
    await settle(4);
    assert.equal(box.querySelector('.bt-inbox-sheet'), null, 'descartar último archivo limpia ShownDeliverablesDetail del panel');
    assert.ok(box.querySelector('.bt-today'), 'y vuelve la portada de Hoy');
  });

  it('a waiting question answers from the sheet with its numbers', async () => {
    sessions.value = [summaryOf({
      id: 'q1',
      name: 'Pregunta',
      projectPath: '/w/demo',
      state: 'requires_action',
      asks: [{
        id: 'q-ask',
        ask: 'question',
        toolName: 'AskUserQuestion',
        input: { questions: [{ question: '¿Qué hago?', options: [{ label: 'Sí' }, { label: 'No' }] }] },
        rule: null,
        acceptEdits: false,
        createdAt: NOW,
      } as never],
      updatedAt: NOW,
    })];
    server.routes['POST /api/sessions/q1/asks/q-ask'] = () => ({});
    await act(async () => { render(h(InboxWorkspace, {}), box); });
    await settle(4);

    const row = [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox .ds-row')].find((b) => text(b).includes('Pregunta'))!;
    await act(async () => { row.click(); });
    await settle(4);
    assert.ok(box.querySelector('.bt-session-turn [data-ask="q-ask"]'), 'the question is in the sheet');
    assert.equal(box.querySelector('.bt-session-turn .wait-phrase')?.textContent, '¿Qué hago?', 'and what it asks is read there');
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true })); });
    await settle(4);
    const calls = server.to('POST /api/sessions/q1/asks/q-ask');
    assert.equal(calls.length, 1, '1 answers the first option');
    assert.deepEqual(calls[0]!.body, { kind: 'question', answers: { '¿Qué hago?': ['Sí'] } });
  });

  it('on a phone the sheet is the whole screen and «‹ Te toca» goes back to the list', async () => {
    const before = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...before(query), matches: /max-width/.test(query) })) as typeof window.matchMedia;
    try {
      sessions.value = [summaryOf({
        id: 'm1',
        name: 'En el móvil',
        projectPath: '/w/demo',
        state: 'requires_action',
        asks: [{ id: 'm-ask', ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, rule: null, acceptEdits: false, createdAt: NOW }],
        updatedAt: NOW,
      })];
      await act(async () => { render(h(InboxWorkspace, {}), box); });
      await settle(4);
      const row = [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox .ds-row')].find((b) => text(b).includes('En el móvil'))!;
      await act(async () => { row.click(); });
      await settle(4);
      assert.ok(box.querySelector('.bt-session-turn'), 'the sheet, full screen');
      assert.equal(box.querySelector('.bt-inbox-pane'), null, 'the list gives way to it');
      const back = box.querySelector<HTMLButtonElement>('.bt-inbox-sheet-back')!;
      assert.ok(back, 'its way back');
      await act(async () => { back.click(); });
      await settle(4);
      assert.equal(box.querySelector('.bt-session-turn'), null);
      assert.ok(box.querySelector('.bt-inbox-pane'), 'the list again');
    } finally {
      window.matchMedia = before;
    }
  });

  it('on a phone «Bandeja» closes the open sheet, returns the focus to its row and adds no step', async () => {
    const before = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...before(query), matches: /max-width/.test(query) })) as typeof window.matchMedia;
    try {
      sessions.value = [summaryOf({
        id: 'm2',
        name: 'En la ficha',
        projectPath: '/w/demo',
        state: 'requires_action',
        asks: [{ id: 'm2-ask', ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, rule: null, acceptEdits: false, createdAt: NOW }],
        updatedAt: NOW,
      })];
      await act(async () => { render(h('div', {}, h(InboxWorkspace, {}), h(MobileBar, { onOpenGuide: () => {} })), box); });
      await settle(4);
      // With a project filter on: the sheet closes and the list keeps that filter.
      await act(() => { go('your-turn', undefined, undefined, { project: 'p1' }); });
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await settle(4);
      assert.ok(box.querySelector('.ds-chip'), 'the project filter is on');
      const row = [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox .ds-row')].find((b) => text(b).includes('En la ficha'))!;
      await act(() => { row.click(); });
      await settle(4);
      await nextFrame();
      assert.ok(box.querySelector('.bt-session-turn'), 'the sheet takes the screen');
      const steps = history.length;

      await act(() => { button(box.querySelector('.bt-mobile-bar')!, tr('shell.inbox')).click(); });
      await settle(4);
      await nextFrame();
      assert.equal(box.querySelector('.bt-session-turn'), null, 'the sheet closes');
      assert.ok(box.querySelector('.bt-inbox-pane'), 'the list is back');
      assert.ok(box.querySelector('.ds-chip'), 'the project filter stays on');
      assert.equal(history.length, steps, 'no new step in the history');
      assert.equal((document.activeElement as HTMLElement | null)?.dataset.turnKey, row.dataset.turnKey, 'the focus returns to its row');
    } finally {
      window.matchMedia = before;
    }
  });

  it('on a phone «Bandeja» leaves the Asistente', async () => {
    const before = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...before(query), matches: /max-width/.test(query) })) as typeof window.matchMedia;
    try {
      await act(async () => { render(h('div', {}, h(InboxWorkspace, {}), h(MobileBar, { onOpenGuide: () => {} })), box); });
      await settle(4);
      await act(() => { go('your-turn', undefined, undefined, { guide: '1' }); });
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await settle(4);
      assert.ok(box.querySelector('.bt-guide-welcome'), 'the Asistente is open');

      await act(() => { button(box.querySelector('.bt-mobile-bar')!, tr('shell.inbox')).click(); });
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await settle(4);
      assert.equal(location.hash, '#/your-turn', 'the address drops guide');
      assert.equal(box.querySelector('.bt-guide-welcome'), null, 'the Asistente closes');
      assert.ok(box.querySelector('.bt-inbox-pane'), 'the list is back');
    } finally {
      window.matchMedia = before;
    }
  });

  it('on a phone «Bandeja» removes a project filter when no sheet is open', async () => {
    const before = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...before(query), matches: /max-width/.test(query) })) as typeof window.matchMedia;
    try {
      await act(async () => { render(h('div', {}, h(InboxWorkspace, {}), h(MobileBar, { onOpenGuide: () => {} })), box); });
      await settle(4);
      await act(() => { go('your-turn', undefined, undefined, { project: 'p1' }); });
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await settle(4);
      assert.ok(box.querySelector('.ds-chip'), 'the project filter is on');

      await act(() => { button(box.querySelector('.bt-mobile-bar')!, tr('shell.inbox')).click(); });
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await settle(4);
      assert.equal(location.hash, '#/your-turn', 'the address drops project');
      assert.equal(box.querySelector('.ds-chip'), null, 'the filter is gone');
      assert.ok(box.querySelector('.bt-inbox-pane'), 'the list is back');
    } finally {
      window.matchMedia = before;
    }
  });

  it('an outside session opens its sheet, and «Ver en el chat» leads to Sesiones with «‹ Te toca»', async () => {
    externalLive.value = [{ id: 'ext-1', name: 'Sesión en VS Code', cwd: '/w/demo', pid: 123, status: 'waiting', pending: null, entrypoint: 'claude-vscode' }];
    await act(async () => { render(h(InboxWorkspace, {}), box); });
    await settle(4);
    const row = [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox .ds-row')].find((b) => text(b).includes('Sesión en VS Code'))!;
    await act(async () => { row.click(); });
    await settle(4);
    assert.ok(box.querySelector('.bt-session-turn'), 'its sheet');
    assert.match(text(box.querySelector('.bt-session-turn')), new RegExp(tr('outside.askedInIde')));
    const seeChat = [...box.querySelectorAll<HTMLButtonElement>('.bt-session-turn button')].find((b) => text(b) === tr('inbox.seeChat'))!;
    await act(async () => { seeChat.click(); });
    await settle(4);
    assert.equal(location.hash, '#/outside/ext-1?from=inbox');
  });
});

describe('the session: tabs once, documents on a sheet', () => {
  const workTablists = () => [...box.querySelectorAll('.ds-work-tabs[role="tablist"]')];
  const openSession = async (tabName: string) => {
    sessions.value = [summaryOf({ id: 's1', name: 'Informe semanal', projectPath: '/w/demo', status: 'open', state: 'idle' })];
    route.value = 'session';
    routeId.value = 's1';
    tab.value = tabName as typeof tab.value;
    location.hash = tabName === 'chat' ? '#/session/s1' : `#/session/s1/${tabName}`;
    await act(async () => {
      render(h(SessionsWorkspace, {}), box);
    });
    await settle(6);
  };

  it('shows the work tabs once when the work canvas is open', async () => {
    // A tool tab: it shows whatever is in it (Entregables, empty here, would not).
    await openSession('files');
    assert.ok(box.querySelector('[data-pane="work"]'), 'the work canvas is open');
    assert.equal(workTablists().length, 1, 'one row of work tabs on the page');
    assert.ok(box.querySelector('[data-pane="work"] .ds-work-tabs'), 'above the work canvas');
    assert.equal(box.querySelector('.bt-session-head .ds-work-tabs'), null, 'not again in the chat header');
    assert.ok(box.querySelector('.bt-session-head .bt-session-more-btn'), 'the header keeps its ···');
    assert.equal(box.querySelector('.bt-session-head .bt-session-project'), null, 'no project name: the session name gets the room');
    assert.match(box.querySelector('.bt-session-head-title')?.getAttribute('title') ?? '', /Proyecto Demo \/ Informe semanal/, 'the project stays in the tooltip');
  });

  it('one «Ampliar» in the session: the work bar\'s, not the reader\'s', async () => {
    const deliv: DeliverableRow = {
      id: 'd-1', marked: true, path: '/w/demo/informe.md', rel: 'informe.md', name: 'informe.md', kind: 'file',
      at: NOW - 1000, caption: 'Informe', origin: 'session', sessionId: 's1', sessionName: 'Informe semanal',
      handedOut: null, routineId: null, routineName: null, projectPath: '/w/demo', exists: true, kept: true,
      notKept: null, state: null, downloadName: 'informe.md', open: { kind: 'deliverable', id: 'demo', path: 'informe.md' },
    };
    server.routes['GET /api/deliverables'] = () => ({ delivered: [deliv], deliveredTotal: 1, suggested: [], projects: ['/w/demo'], supersededTotal: 0 });
    await openSession('document');
    const reader = () => box.querySelector('[data-pane="work"] .bt-reader');
    // The file view hands its actions to the reader's bar once the file is read: «Ver como texto» in «···» says so.
    await until(async () => {
      await act(async () => { await settle(); });
      return [...(reader()?.querySelectorAll('[role="menuitem"]') ?? [])].some((b) => text(b) === tr('files.source'));
    }, 'the file read and its actions in the reader');
    assert.ok(reader()?.querySelector('.ds-sheet article.doc'), 'the document on its sheet');
    const names = [...box.querySelectorAll<HTMLElement>('button, [role="button"]')].map((b) => b.getAttribute('aria-label') ?? text(b));
    assert.deepEqual(names.filter((n) => n.startsWith('Ampliar')), [tr('design.geometryFull')], 'only the work bar\'s');
  });

  it('the chat header carries the tabs when no work canvas is open', async () => {
    await openSession('chat');
    assert.equal(box.querySelector('[data-pane="work"]'), null);
    assert.equal(workTablists().length, 1);
    assert.ok(box.querySelector('.bt-session-head .ds-work-tabs[role="tablist"]'), 'in the chat header');
    assert.ok(box.querySelector('.bt-session-head .bt-session-project'), 'the project name, in the header');
  });

  it('on a phone, the chat shown alone still offers the work tabs', async () => {
    const before = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...before(query), matches: /max-width/.test(query) })) as typeof window.matchMedia;
    try {
      await openSession('files');
      assert.equal(box.querySelector('[data-pane="chat"]'), null, 'the work pane alone first');
      const back = [...box.querySelectorAll<HTMLButtonElement>('[data-pane="work"] button')].find((b) => text(b) === tr('shell.backToChat'));
      assert.ok(back, 'a way back to the chat');
      await act(async () => {
        back.click();
      });
      await settle(4);
      assert.equal(box.querySelector('[data-pane="work"]'), null);
      assert.ok(box.querySelector('[data-pane="chat"] .bt-session-head .ds-work-tabs[role="tablist"]'), 'the chat header offers the tabs');
    } finally {
      window.matchMedia = before;
    }
  });

  it('a rendered Markdown file sits on a sheet, code does not', async () => {
    resetServer({
      'GET /api/panel/*': (c: Call) => {
        if (c.path.endsWith('/git/status')) return { writable: true, branch: 'main', upstream: null, ahead: 0, behind: 0, files: [] };
        if (c.path.endsWith('/fs/file')) {
          const path = c.query.get('path') ?? '';
          const textOf = path.endsWith('.md') ? '# Informe\n\nContenido editorial.' : 'export const a = 1;\n';
          return { path, text: textOf, binary: false, tooBig: false, size: textOf.length, etag: 'e1', preview: null, openable: false, sniffed: null, wrongType: false, encoding: 'utf-8', damaged: false };
        }
        return { writable: true, empty: false, entries: [] };
      },
    });
    await openSession('files');
    await act(async () => {
      openFile.value = { path: 'informe.md' };
    });
    await settle(6);
    const view = box.querySelector('[data-pane="work"] .files-view');
    assert.ok(view?.querySelector('article.doc'), 'the Markdown file, rendered');
    assert.ok(view?.querySelector('.ds-sheet .ds-reading article.doc'), 'on a sheet, set for reading');
    const fileExpand = () => box.querySelector(`[data-pane="work"] .files-view .bt-reader-head [aria-label="${tr('files.expand')}"]`);
    assert.equal(fileExpand(), null, 'no «Ampliar» of its own: the work bar\'s enlarges it');

    await act(async () => {
      openFile.value = { path: 'app.ts' };
    });
    await settle(6);
    assert.ok(view?.querySelector('.editor-box'), 'code in the editor');
    assert.equal(box.querySelector('[data-pane="work"] .ds-sheet'), null, 'code is not on a sheet');
    assert.ok(fileExpand(), 'the editor keeps «Ampliar» (the file without the tree)');
    openFile.value = null;
  });
});

describe('Te toca: legend, empty state, cut turns and orphan sessions', () => {
  const askOf = (id: string) =>
    summaryOf({
      id,
      name: 'Revisar factura',
      projectPath: '/w/demo',
      state: 'requires_action',
      asks: [{ id: `ask-${id}`, ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, rule: null, acceptEdits: false, createdAt: NOW - 60_000 }],
      updatedAt: NOW - 60_000,
    });
  const drawInbox = async () => {
    await act(async () => {
      render(h(InboxWorkspace, {}), box);
    });
    await settle(4);
  };
  const legend = () => box.querySelector('.bt-inbox-pane .bt-turn-legend');

  it('Te toca shows the key legend', async () => {
    sessions.value = [askOf('s1')];
    await drawInbox();
    // No row chosen yet: only J and K act, and the legend promises nothing more.
    assert.deepEqual([...(legend()?.querySelectorAll('kbd') ?? [])].map((k) => text(k)), ['J', 'K'], 'J and K, to choose a row');
    assert.match(text(legend()), new RegExp(tr('keys.choose')));
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true })); });
    await settle(4);
    const keys = [...(legend()?.querySelectorAll('kbd') ?? [])].map((k) => text(k));
    assert.deepEqual(keys, ['J', 'K', 'A', 'D', '1', '9', '↵'], 'the keys, each in a kbd');
    for (const k of ['keys.move', 'keys.allow', 'keys.deny', 'keys.answer', 'keys.open'] as const) {
      assert.match(text(legend()), new RegExp(tr(k)), k);
    }
    // One-letter keys off: no legend for keys that do nothing.
    appState.value = { ...appState.value!, ui: { ...appState.value!.ui, keys: { letters: false } } };
    await settle(2);
    assert.equal(legend(), null, 'no legend with the letters off');
    appState.value = { ...appState.value!, ui: { ...appState.value!.ui, keys: { letters: true } } };
    // Nothing in the list: nothing to move through.
    sessions.value = [];
    await settle(2);
    assert.equal(legend(), null, 'no legend on an empty list');
  });

  it('the key legend is not on a phone', async () => {
    const before = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...before(query), matches: /max-width/.test(query) })) as typeof window.matchMedia;
    try {
      sessions.value = [askOf('s1')];
      await drawInbox();
      assert.ok(box.querySelector('.bt-inbox-pane .ds-row'), 'the list is there');
      assert.equal(legend(), null);
    } finally {
      window.matchMedia = before;
    }
  });

  it('the empty state says what is working and the next routine, with its shortcuts', async () => {
    const next = NOW + 2 * HOUR;
    sessions.value = [summaryOf({ id: 'busy', name: 'Trabajando', state: 'running', busySince: NOW - 60_000, updatedAt: NOW })];
    routinesView.value = {
      routines: [
        { id: 'r1', name: 'Informe diario', projectPath: '/w/demo', kind: 'ai', prompt: 'Resume', schedule: '0 9 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1, next, runs: [] } as unknown as RoutineView,
      ],
      scheduled: [],
      proposals: [],
      attention: [],
      later: [],
    };
    await drawInbox();
    const empty = box.querySelector('.bt-inbox-pane .bt-turn-empty');
    assert.ok(empty, 'the empty state, in the list');
    assert.match(text(empty), new RegExp(tr('inbox.turnEmpty')), 'a calm line');
    assert.match(text(empty), new RegExp(tr('yourTurn.emptyWorkingOne', { n: 1 })), 'what is working');
    const time = new Intl.DateTimeFormat('es', { timeStyle: 'short' }).format(next);
    assert.ok(text(empty).includes(tr('yourTurn.emptyNext', { name: 'Informe diario', time })), 'the next routine and its time');
    const labels = [...empty!.querySelectorAll('button')].map((b) => text(b));
    assert.deepEqual(labels, [tr('yourTurn.seeWorking'), tr('inbox.openAllRoutines'), tr('recipes.tryOne'), tr('rail.newSession')], 'what comes next leads to Rutinas, the one list of what is scheduled');
    assert.equal(legend(), null, 'no key legend on an empty list');
    await act(async () => {
      button(empty!, tr('rail.newSession')).click();
    });
    assert.equal(location.hash, '#/new');
    await act(async () => {
      button(box.querySelector('.bt-turn-empty')!, tr('yourTurn.seeWorking')).click();
    });
    assert.equal(location.hash, '#/sessions', 'what works is in Sesiones');

    // Recetas off and nothing working: what comes next (Rutinas) and «Nueva sesión».
    appState.value = { ...appState.value!, modules: { ...devModules, on: devModules.on.filter((m) => m !== 'recipes') } };
    sessions.value = [];
    await settle(2);
    const quiet = box.querySelector('.bt-turn-empty')!;
    assert.deepEqual([...quiet.querySelectorAll('button')].map((b) => text(b)), [tr('inbox.openAllRoutines'), tr('rail.newSession')]);
    assert.doesNotMatch(text(quiet), new RegExp(tr('yourTurn.emptyWorkingOne', { n: 1 })));
  });

  it('the empty state never sits above rows: with only a parked worktree, it is not there', async () => {
    parkedWorktrees.value = [
      {
        path: '/w/demo-wt', repo: '/w/demo', branch: 'feat/limpieza', locked: false, clean: true, merged: false, parked: true,
        trashedUntil: null, canMergeHere: true, mainProtected: false, changed: 0, ahead: 2, stoppedSince: NOW - 2 * HOUR, mergeBlock: null,
      },
    ];
    await drawInbox();
    assert.ok([...box.querySelectorAll('.bt-col-inbox .ds-row')].some((r) => text(r).includes('worktree')), 'the parked row is listed');
    assert.equal(box.querySelector('.bt-turn-empty'), null);
    assert.doesNotMatch(text(box.querySelector('.bt-inbox-pane')), new RegExp(tr('inbox.turnEmpty')));
  });

  it('the empty state names a cloud routine when it is the next one', async () => {
    const next = NOW + 3 * HOUR;
    cloudView.value = {
      routines: [{ id: 'trig_A1', name: 'Resumen en la nube', schedule: '0 12 * * *', runOnceAt: null, enabled: true, next, ended: null }],
      at: NOW, busy: false, incomplete: false,
    };
    try {
      await drawInbox();
      const time = new Intl.DateTimeFormat('es', { timeStyle: 'short' }).format(next);
      assert.ok(text(box.querySelector('.bt-turn-empty')).includes(tr('yourTurn.emptyNext', { name: 'Resumen en la nube', time })));
    } finally {
      cloudView.value = { routines: [], at: null, busy: false, incomplete: false };
    }
  });

  it('a cut turn says what it cut', async () => {
    sessions.value = [
      summaryOf({
        id: 'cut1',
        name: 'Migrar datos',
        projectPath: '/w/demo',
        interrupted: 'Pasa la migración a producción',
        cutTasks: ['npm run watch'],
        cutCrons: [{ prompt: 'Mira el correo', schedule: 'cada hora' }],
        updatedAt: NOW - 30_000,
      }),
    ];
    await drawInbox();
    const row = [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox .ds-row')].find((b) => text(b).includes('Migrar datos'));
    assert.ok(row, 'the cut turn waits in Te toca');
    await act(async () => {
      row.click();
    });
    await settle(4);
    const strip = box.querySelector('.bt-session-turn .bt-cut-strip');
    assert.ok(strip, 'the cut strip in its sheet');
    assert.match(text(strip), new RegExp(tr('card.cut')));
    assert.match(text(strip), /Pasa la migración a producción/, 'the message it cut');
    assert.ok(text(strip).includes(tr('card.cutTask', { description: 'npm run watch' })), 'the background task it cut');
    assert.ok(text(strip).includes(tr('card.cutCron', { prompt: 'Mira el correo', schedule: 'cada hora' })), 'the scheduled task it cut');
    assert.ok(button(strip!, tr('card.resend')));
  });

  it('an orphan session offers to wait until it ends', async () => {
    sessions.value = [summaryOf({ id: 'orph', name: 'Huérfana', projectPath: '/w/demo', state: 'orphan', orphanPid: 42, updatedAt: NOW })];
    route.value = 'session';
    routeId.value = 'orph';
    location.hash = '#/session/orph';
    await act(async () => {
      render(h(SessionsWorkspace, {}), box);
    });
    await settle(4);
    const strip = () => box.querySelector('.bt-session-banners .bt-orphan-strip')!;
    assert.match(text(strip()), new RegExp(tr('life.orphanTitle')));
    assert.ok(button(strip(), tr('life.stopAndResumeMenu')));
    await act(async () => {
      button(strip(), tr('life.waitForIt')).click();
    });
    assert.match(text(strip()), new RegExp(tr('life.orphanTitleWaiting')), 'it says it waits');
    assert.ok(text(strip()).includes(tr('life.orphanWaitingText')));
    assert.equal([...strip().querySelectorAll('button')].some((b) => text(b) === tr('life.waitForIt')), false, 'no second «Esperar»');
    assert.ok(button(strip(), tr('life.stopAndResumeMenu')), 'it can still be stopped');
  });
});
