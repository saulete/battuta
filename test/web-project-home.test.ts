import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  failure,
  fakeServer,
  settle,
  stateOf,
  stubModule,
  summaryOf,
  text,
  EMPTY_STATE_ROUTES,
  type Call,
  type Routes,
} from './web-dom.ts';
import { until } from './until.ts';
import type { DeliverableRow, ProjectView, RoutineView, SessionSummary } from '../src/shared/api.ts';
import type { ModulesView } from '../src/shared/modules.ts';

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

const NON_GIT_PROJECT: ProjectView = {
  id: 'p-plain',
  path: '/w/plan-negocio',
  name: 'Plan de Negocio',
  exists: true,
  hidden: false,
  starred: false,
  worktrees: [],
  transcripts: 2,
  lastActivity: NOW,
};

const GIT_PROJECT: ProjectView = {
  id: 'p-git',
  path: '/w/app-web',
  name: 'App Web',
  exists: true,
  hidden: false,
  starred: true,
  worktrees: ['/w/app-web/.claude/worktrees/feat-auth'],
  transcripts: 4,
  lastActivity: NOW,
};

const HIDDEN_PROJECT: ProjectView = {
  id: 'p-hidden',
  path: '/w/oculto',
  name: 'Proyecto Oculto',
  exists: true,
  hidden: true,
  starred: false,
  worktrees: [],
  transcripts: 0,
  lastActivity: NOW - 10_000,
};

const MISSING_PROJECT: ProjectView = {
  id: 'p-missing',
  path: '/w/no-existe',
  name: 'Carpeta Perdida',
  exists: false,
  hidden: false,
  starred: false,
  worktrees: [],
  transcripts: 0,
  lastActivity: NOW - 10_000,
};

const DELIVERABLE_PLAIN: DeliverableRow = {
  id: 'deliv-1',
  marked: true,
  path: '/w/plan-negocio/out/resumen.md',
  rel: 'out/resumen.md',
  kind: 'file',
  at: NOW - 1_200_000,
  caption: 'Resumen ejecutivo Q4',
  origin: 'session',
  sessionId: 's-plain-1',
  sessionName: 'Estrategia Q4',
  handedOut: null,
  routineId: null,
  routineName: null,
  projectPath: NON_GIT_PROJECT.path,
  exists: true,
  kept: true,
  notKept: null,
  state: 'new',
  open: { kind: 'deliverable', id: 'deliv-1', path: 'resumen.md' },
};

const ROUTINE_PLAIN: RoutineView = {
  id: 'r-plain',
  name: 'Resumen semanal',
  projectPath: NON_GIT_PROJECT.path,
  kind: 'ai',
  prompt: 'Resume avances',
  schedule: '0 9 * * 1',
  missed: 'skip',
  notify: 'always',
  paused: false,
  createdAt: NOW - 86_400_000,
  lastCheck: NOW - 3_600_000,
  next: NOW + 3_600_000,
  runs: [],
  assistant: 'claude-code',
  permissionMode: 'default',
};

function setupServer(extra: Routes = {}) {
  server = fakeServer({
    ...EMPTY_STATE_ROUTES,
    'GET /api/projects/p-plain/placement': { busyBy: null, existing: [], git: false },
    'GET /api/projects/p-git/placement': {
      busyBy: null,
      existing: [{ path: '/w/app-web/.claude/worktrees/feat-auth', branch: 'feat-auth' }],
      git: true,
    },
    'GET /api/panel/project/p-plain/git/status': () =>
      new Response(JSON.stringify({ error: 'not-a-repo' }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      }),
    'GET /api/panel/project/p-git/git/status': {
      writable: true,
      branch: 'main',
      files: [{ path: 'src/index.ts', status: 'M' }],
      runners: null,
      push: null,
    },
    'GET /api/projects/p-plain/worktrees': [],
    'GET /api/projects/p-git/worktrees': [
      {
        repo: GIT_PROJECT.path,
        path: '/w/app-web/.claude/worktrees/feat-auth',
        branch: 'feat-auth',
        head: 'abc123',
        dirty: false,
        changed: 1,
        ahead: 2,
        clean: false,
        merged: false,
        locked: false,
        parked: false,
        stoppedSince: null,
        trashedUntil: null,
        mainProtected: false,
        canMergeHere: true,
        mergeBlock: null,
        foreign: false,
        owner: 'battuta',
      },
    ],
    'GET /api/projects/p-plain/sizes': { main: { bytes: 1024, complete: true }, worktrees: {} },
    'GET /api/projects/p-git/sizes': { main: { bytes: 2048, complete: true }, worktrees: {} },
    'GET /api/projects/p-plain/automatic': { total: 0, bytes: 0, old: [], oldBytes: 0 },
    'GET /api/projects/p-git/automatic': { total: 0, bytes: 0, old: [], oldBytes: 0 },
    'GET /api/projects/p-plain/delete-plan': {
      id: 'p-plain',
      name: 'Plan de Negocio',
      path: '/w/plan-negocio',
      refused: null,
      inside: [],
      to: 'system-trash',
      git: false,
      dirty: [],
      unpushed: [],
      worktrees: [],
      sessions: [],
      detached: [],
      stashes: 0,
      branchesCut: false,
      unchecked: [],
      total: 0,
      routines: [],
      outside: [],
      fingerprint: 'fp-1',
    },
    'GET /api/projects/p-plain/description': { description: null },
    'GET /api/projects/p-git/description': { description: null },
    'GET /api/panel/project/p-plain/fs/list': { entries: [{ name: 'README.md', path: 'README.md', kind: 'file', size: 120 }], truncated: false },
    'GET /api/panel/project/p-git/fs/list': { entries: [{ name: 'README.md', path: 'README.md', kind: 'file', size: 120 }], truncated: false },
    'GET /api/panel/project/p-plain/instructions': { files: [], common: null },
    'GET /api/panel/project/p-git/instructions': { files: [], common: null },
    'GET /api/panel/deliverable/deliv-1/fs/file': {
      path: 'resumen.md',
      text: '# Resumen Q4\n\nContenido clave.',
      binary: false,
      tooBig: false,
      size: 30,
      etag: 'e1',
      preview: null,
      openable: false,
      sniffed: null,
      wrongType: false,
      encoding: 'utf-8',
      damaged: false,
    },
    'GET /api/deliverables/bundle': { bundle: null },
    'POST /api/panel/deliverable/deliv-1/fs/meta': { gone: [] },
    'GET /api/deliverables': (c: Call) => {
      const p = c.query.get('project');
      if (p === NON_GIT_PROJECT.path) {
        return { delivered: [DELIVERABLE_PLAIN], deliveredTotal: 1, suggested: [], projects: [NON_GIT_PROJECT.path] };
      }
      return { delivered: [], deliveredTotal: 0, suggested: [], projects: [] };
    },
    'GET /api/library': { layers: [], proposals: [], conflicts: [] },
    'GET /api/recipes': { recipes: [], proposals: [] },
    'GET /api/projects/forbidden': { count: 0, projects: [] },
    'GET /api/projects/loose': [],
    ...extra,
  });
}

setupServer();

const { appState, now, route, routeId, routeRest, routeQuery, tab, t } = await import('../web/src/store.ts');
const { projects, sessions, externalLive, sessionsLoaded } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { confirmState, resetConfirms } = await import('../web/src/confirm.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ProjectHome } = await import('../web/src/screens/ProjectHome.tsx');
const { forgetProjectDocs } = await import('../web/src/screens/project-home/last-doc.ts');
const { NewSessionScreen } = await import('../web/src/screens/NewSessionScreen.tsx');
const { Projects } = await import('../web/src/screens/Projects.tsx');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');

const tr = t.value;

let box!: HTMLDivElement;

async function flush(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await settle();
    });
  }
}

async function click(el: Element) {
  await act(async () => {
    (el as HTMLElement).click();
  });
  await flush();
}

describe('Task 7: ProjectHome, NewSessionScreen and Projects', () => {
  beforeEach(() => {
    box = document.createElement('div');
    document.body.append(box);
    setupServer();
    forgetProjectDocs();
    now.value = NOW;
    appState.value = stateOf({
      lang: 'es',
      ready: ['claude-code'],
      modules: devModules,
      capabilities: { openLocal: true },
    });
    projects.value = [NON_GIT_PROJECT, GIT_PROJECT, HIDDEN_PROJECT, MISSING_PROJECT];
    sessions.value = [
      summaryOf({
        id: 's-plain-1',
        name: 'Estrategia Q4',
        projectPath: NON_GIT_PROJECT.path,
        cwd: NON_GIT_PROJECT.path,
        status: 'open',
        state: 'idle',
        createdAt: NOW - 120_000,
        lastTurnAt: NOW - 60_000,
        updatedAt: NOW - 60_000,
      }),
      summaryOf({
        id: 's-plain-child',
        name: 'Análisis competencia',
        projectPath: NON_GIT_PROJECT.path,
        cwd: NON_GIT_PROJECT.path,
        parentId: 's-plain-1',
        status: 'open',
        state: 'running',
        createdAt: NOW - 90_000,
        busySince: NOW - 30_000,
        updatedAt: NOW - 30_000,
      }),
      summaryOf({
        id: 's-git-1',
        name: 'Refactor auth',
        projectPath: GIT_PROJECT.path,
        cwd: '/w/app-web/.claude/worktrees/feat-auth',
        worktree: 'feat-auth',
        status: 'open',
        state: 'requires_action',
        asks: [
          {
            id: 'ask-1',
            ask: 'permission',
            toolName: 'Bash',
            input: { command: 'npm test' },
            rule: null,
            acceptEdits: false,
            createdAt: NOW,
          },
        ],
        createdAt: NOW - 60_000,
        lastTurnAt: NOW - 10_000,
        updatedAt: NOW - 10_000,
      }),
    ];
    routinesView.value = { routines: [ROUTINE_PLAIN], scheduled: [], proposals: [], attention: [], later: [] };
  });

  afterEach(async () => {
    await act(async () => {
      render(null, box);
    });
    box.remove();
  });

  it('Review Focus #5: non-Git project with vcs & worktrees enabled NEVER shows Versiones tab, git branch badge, or Worktrees section', async () => {
    route.value = 'project';
    routeId.value = NON_GIT_PROJECT.id;
    tab.value = 'chat';
    routeRest.value = '';
    location.hash = `#/project/${NON_GIT_PROJECT.id}`;

    await act(async () => {
      render(h(ProjectHome, {}), box);
    });
    await flush();

    const tabLabels = [...box.querySelectorAll('[role="tab"]')].map((el) => text(el.querySelector('span') ?? el));
    const hasTab = (label: string) => tabLabels.includes(label);
    assert.ok(hasTab(tr('tabs.summary')), 'Resumen tab visible');
    assert.ok(hasTab(tr('inbox.tabSessions')), 'Sesiones tab visible');
    assert.ok(hasTab(tr('tabs.files')), 'Ficheros tab visible');
    assert.ok(hasTab(tr('tabs.document')), 'Entregables tab visible');
    assert.ok(hasTab(tr('tabs.instructions')), 'Instrucciones tab visible');
    assert.equal(hasTab(tr('tabs.git')), false, 'Versiones tab MUST NOT show on non-Git project');
    assert.ok(hasTab(tr('tabs.terminal')), 'Terminal tab visible when module enabled');

    const bodyText = text(box);
    assert.equal(bodyText.includes(tr('worktree.title')), false, 'Worktrees section MUST NOT show on non-Git project');
    assert.equal(box.querySelector('.bt-fact-branch'), null, 'Git branch MUST NOT show on non-Git project');
    assert.ok(bodyText.includes('Estrategia Q4'), 'coordinator session shown');
    assert.ok(bodyText.includes('Análisis competencia'), 'child session shown');
    assert.ok(bodyText.includes('Resumen ejecutivo Q4') || bodyText.includes('resumen.md'), 'latest deliverable shown');
    assert.ok(bodyText.includes('Resumen semanal'), 'project routine shown');

    // Even if URL hash asks for /git on non-Git project, GitPanel is never shown
    tab.value = 'git';
    routeRest.value = 'git';
    await flush();
    assert.equal(box.querySelector('.git'), null, 'GitPanel never mounted on non-Git project');
  });

  it('Git project with vcs+terminal+worktrees enabled shows Versiones, Terminal and Worktrees; disabling terminal hides only Terminal', async () => {
    route.value = 'project';
    routeId.value = GIT_PROJECT.id;
    tab.value = 'chat';
    routeRest.value = '';
    location.hash = `#/project/${GIT_PROJECT.id}`;

    await act(async () => {
      render(h(ProjectHome, {}), box);
    });
    await flush();

    let tabLabels = [...box.querySelectorAll('[role="tab"]')].map((el) => text(el.querySelector('span') ?? el));
    const hasTab = (label: string) => tabLabels.includes(label);
    assert.ok(hasTab(tr('tabs.git')), 'Versiones tab visible on Git project');
    assert.ok(hasTab(tr('tabs.terminal')), 'Terminal tab visible');
    assert.ok(text(box).includes(tr('worktree.title')), 'Worktrees section visible on Git project');
    assert.ok(text(box).includes('feat-auth'), 'worktree entry visible');
    assert.ok(text(box.querySelector('.bt-fact-branch')).includes('main'), 'Git branch in the head\'s line of facts');

    // Disable only terminal module
    appState.value = stateOf({
      lang: 'es',
      ready: ['claude-code'],
      modules: {
        ...devModules,
        profile: 'custom',
        on: devModules.on.filter((m) => m !== 'terminal'),
      },
      capabilities: { openLocal: true },
    });
    await flush();

    tabLabels = [...box.querySelectorAll('[role="tab"]')].map((el) => text(el.querySelector('span') ?? el));
    assert.equal(hasTab(tr('tabs.terminal')), false, 'Terminal tab hidden when terminal module is off');
    assert.ok(hasTab(tr('tabs.git')), 'Versiones tab remains visible');
    assert.ok(text(box).includes(tr('worktree.title')), 'Worktrees section remains visible');
  });

  it('Sesiones tab is one list of the project’s sessions, each opening in Sesiones; Entregables mounts the reader', async () => {
    await showProject(NON_GIT_PROJECT);
    const sessionsTab = [...box.querySelectorAll('[role="tab"]')].find((el) => text(el) === tr('inbox.tabSessions'))!;
    await click(sessionsTab);
    assert.equal(location.hash, `#/project/${NON_GIT_PROJECT.id}/sessions`);
    const list = box.querySelector('.bt-project-sessions')!;
    assert.ok(list, 'the project’s list, not the Bandeja inside it');
    const rows = text(list);
    assert.ok(rows.includes('Estrategia Q4'), 'its own session');
    assert.ok(rows.includes('Análisis competencia'), 'its child too');
    assert.equal(rows.includes('Refactor auth'), false, 'another project’s session does not leak in');
    const delivTab = [...box.querySelectorAll('[role="tab"]')].find((el) => text(el.querySelector('span') ?? el) === tr('tabs.document'))!;
    await click(delivTab);
    assert.ok(box.querySelector('.bt-deliv-reader'), 'DeliverableReader mounted in Entregables tab');
    assert.ok(text(box.querySelector('.bt-deliv-reader')).includes('Resumen Q4'), 'deliverable content rendered');

    const backToSessions = [...box.querySelectorAll('[role="tab"]')].find((el) => text(el) === tr('inbox.tabSessions'))!;
    await click(backToSessions);
    const row = [...box.querySelectorAll<HTMLButtonElement>('.bt-project-sessions .ds-row')].find((b) => text(b.querySelector('.ds-row-title')) === 'Estrategia Q4')!;
    await click(row);
    assert.equal(location.hash, '#/session/s-plain-1?from=project%3Ap-plain', 'it opens in Sesiones, with the project as origin');
  });

  it('the list puts what waits first and marks it, as Sesiones does', async () => {
    const waiting = summaryOf({
      id: 's-wait', name: 'Espera respuesta', projectPath: NON_GIT_PROJECT.path, status: 'open', state: 'requires_action',
      asks: [{ id: 'ask-wait', ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, rule: null, acceptEdits: false, createdAt: NOW - 1000 }],
      lastTurnAt: NOW - 1000, updatedAt: NOW - 1000,
    });
    sessions.value = [...sessions.value, waiting];
    try {
      await showProject(NON_GIT_PROJECT);
      const sessionsTab = [...box.querySelectorAll('[role="tab"]')].find((el) => text(el) === tr('inbox.tabSessions'))!;
      await click(sessionsTab);
      const rows = [...box.querySelectorAll('.bt-project-sessions .ds-row')];
      assert.equal(text(rows[0]!.querySelector('.ds-row-title')), 'Espera respuesta', 'what waits, first');
      assert.ok(rows[0]!.querySelector('.bt-inbox-dot--amber'), 'with the same «te espera» mark as Sesiones');
      assert.equal([...box.querySelectorAll('.bt-project-sessions .ds-row')].filter((r) => r.classList.contains('is-unread')).length, 1);
    } finally {
      sessions.value = sessions.value.filter((s) => s.id !== 's-wait');
    }
  });

  it('the list keeps the person’s live outside sessions, what waits first and marked', async () => {
    const waiting = {
      id: 'ext-wait', name: 'Espera en el IDE', cwd: NON_GIT_PROJECT.path, projectPath: NON_GIT_PROJECT.path,
      entrypoint: 'claude-vscode', automatic: false, handedOut: false, provider: 'claude', alive: true, status: 'waiting', pid: 123, lastActivity: NOW - 500,
    };
    const idle = {
      id: 'ext-idle', name: 'Terminal tranquila', cwd: NON_GIT_PROJECT.path, projectPath: NON_GIT_PROJECT.path,
      entrypoint: 'claude-cli', automatic: false, handedOut: false, provider: 'claude', alive: true, status: 'idle', pid: 124, lastActivity: NOW - 3000,
    };
    const externalBefore = server.routes['GET /api/external'];
    server.routes['GET /api/external'] = [waiting, idle];
    try {
      await showProject(NON_GIT_PROJECT);
      const sessionsTab = [...box.querySelectorAll('[role="tab"]')].find((el) => text(el) === tr('inbox.tabSessions'))!;
      await click(sessionsTab);
      const rows = [...box.querySelectorAll('.bt-project-sessions .ds-row')];
      assert.equal(text(rows[0]!.querySelector('.ds-row-title')), 'Espera en el IDE', 'the outside one that waits, first');
      assert.ok(rows[0]!.querySelector('.bt-inbox-dot--amber'), 'with the same mark as Sesiones');
      assert.ok(rows[0]!.classList.contains('is-unread'), 'and read as waiting');
      assert.ok(rows.some((r) => text(r.querySelector('.ds-row-title')) === 'Terminal tranquila'), 'the other live outside one, in its place');
    } finally {
      server.routes['GET /api/external'] = externalBefore;
    }
  });

  it('NewSessionScreen is minimal: recent projects, Guía link and the launch box with Crear', async () => {
    route.value = 'new';
    routeId.value = '';
    routeQuery.value = new URLSearchParams();
    location.hash = '#/new';

    await act(async () => {
      render(h(NewSessionScreen, {}), box);
    });
    await flush();

    const pageText = text(box);
    assert.ok(pageText.includes(tr('inbox.guideCardTitle')), 'link to the Guía is visible');
    assert.ok(pageText.includes(tr('launch.recentProjects')), 'the last projects are offered');
    assert.ok(pageText.includes('Plan de Negocio'), 'visible project in the recent list');
    assert.ok(pageText.includes('App Web'), 'visible git project in the recent list');
    assert.equal(pageText.includes('Proyecto Oculto'), false, 'hidden project excluded');
    assert.equal(pageText.includes('Carpeta Perdida'), false, 'missing project excluded');
    assert.ok(box.querySelector('.bt-launch-card'), 'the launch box rendered');
    assert.ok(text(box.querySelector('.bt-create-btn')).includes(tr('composer.create')), 'Crear button rendered');

    // Pick Plan de Negocio from the recent projects
    const pickBtn = [...box.querySelectorAll('.bt-new-recents button')].find((el) => text(el).includes('Plan de Negocio'))!;
    await click(pickBtn);
    const projectButton = [...box.querySelectorAll<HTMLButtonElement>('.bt-launch-card button[aria-haspopup="menu"]')].find((b) => text(b).includes('Plan de Negocio'));
    assert.ok(projectButton, 'the project selector shows the chosen project');

    // Clicking Guía link navigates to guide
    const guideLink = [...box.querySelectorAll('button')].find((el) => text(el).includes(tr('inbox.guideCardTitle')))!;
    await click(guideLink);
    assert.ok(location.hash.includes('guide=1'), 'navigates to guided assistant');
  });

  it('Projects screen hides p.path from primary card text while keeping it in title tooltip', async () => {
    route.value = 'projects';
    routeId.value = '';
    location.hash = '#/projects';

    await act(async () => {
      render(h(Projects, {}), box);
    });
    await flush();

    const card = [...box.querySelectorAll<HTMLElement>('.pcard')].find((el) => text(el).includes('Plan de Negocio'))!;
    assert.ok(card, 'project card rendered');
    assert.equal(card.getAttribute('title'), NON_GIT_PROJECT.path, 'full path preserved in tooltip');
    assert.equal(text(card).includes(NON_GIT_PROJECT.path), false, 'full path hidden from primary card text');
    assert.equal(card.querySelector('.pcard-path'), null, 'no visible .pcard-path element');
  });

  it('ProjectHome has zero nested <button> elements and trailing actions in autoTotal and ArchivedView do not bubble', async () => {
    const oldAt = NOW - 45 * 86_400_000;
    sessions.value = [
      ...sessions.value,
      summaryOf({
        id: 's-auto-old',
        name: 'Rutina antigua',
        projectPath: NON_GIT_PROJECT.path,
        cwd: NON_GIT_PROJECT.path,
        origin: 'routine',
        status: 'closed',
        closedAt: oldAt,
        createdAt: oldAt,
        updatedAt: oldAt,
      }),
      summaryOf({
        id: 's-arch-1',
        name: 'Sesión archivada',
        projectPath: NON_GIT_PROJECT.path,
        cwd: NON_GIT_PROJECT.path,
        status: 'archived',
        closedAt: oldAt,
        createdAt: oldAt,
        updatedAt: oldAt,
      }),
    ];

    route.value = 'project';
    routeId.value = NON_GIT_PROJECT.id;
    tab.value = 'chat';
    routeRest.value = '';
    location.hash = `#/project/${NON_GIT_PROJECT.id}`;

    await act(async () => {
      render(h(ProjectHome, {}), box);
    });
    await flush();

    assert.equal(box.querySelectorAll('button button').length, 0, 'no nested <button> in Resumen');

    // Clicking Borrar las antiguas should open confirm without expanding automatic runs
    const deleteOldBtn = [...box.querySelectorAll('button')].find((b) => text(b) === tr('projects.deleteOld'))!;
    assert.ok(deleteOldBtn, 'deleteOld button rendered');
    await click(deleteOldBtn);
    assert.ok(confirmState.value, 'confirm dialog opened for deleteOld');
    assert.equal(text(box).includes('Rutina antigua'), false, 'clicking deleteOld did not toggle autoOpen');
    resetConfirms();

    // Open ArchivedView
    const archivedDoor = [...box.querySelectorAll('button')].find((b) =>
      text(b).includes(tr('life.archived', { n: 1 })),
    )!;
    await click(archivedDoor);
    assert.equal(box.querySelectorAll('button button').length, 0, 'no nested <button> in ArchivedView');

    // Clicking Borrar in ArchivedView should open confirm without navigating to session
    const deleteArchBtn = [...box.querySelectorAll('button')].find((b) => text(b) === tr('life.delete'))!;
    assert.ok(deleteArchBtn, 'delete button rendered in ArchivedView');
    await click(deleteArchBtn);
    assert.ok(confirmState.value, 'confirm dialog opened for archived session delete');
    assert.equal(location.hash, `#/project/${NON_GIT_PROJECT.id}`, 'clicking Borrar did not bubble to go(session)');
    resetConfirms();

    // Clicking Reabrir waits for api.reopen before navigating (does not bubble immediately)
    let resolveReopen!: (v: unknown) => void;
    server.routes['POST /api/sessions/s-arch-1/reopen'] = () =>
      new Promise((r) => {
        resolveReopen = r;
      });
    const reopenBtn = [...box.querySelectorAll('button')].find((b) => text(b) === tr('life.reopen'))!;
    await click(reopenBtn);
    assert.equal(location.hash, `#/project/${NON_GIT_PROJECT.id}`, 'clicking Reabrir did not bubble to go(session) before reopen resolves');
    resolveReopen({});
    await flush();
    assert.equal(location.hash, '#/session/s-arch-1?from=project%3Ap-plain', 'navigates only after reopen resolves, from the project');
  });
  it('«Recetas y rutinas» lists its recipes; its skills are not on the summary (they live in Automatizar)', async () => {
    server.routes['GET /api/library'] = {
      layers: [{ id: 'project:/w/plan-negocio', kind: 'project', project: { path: NON_GIT_PROJECT.path, name: NON_GIT_PROJECT.name }, pieces: [{ kind: 'skill', name: 'informe-mensual' }] }],
      proposals: [],
      conflicts: [],
    };
    server.routes['GET /api/recipes'] = {
      recipes: [{ layer: 'project:/w/plan-negocio', name: 'acta', title: 'Acta de reunión', project: { path: NON_GIT_PROJECT.path, name: NON_GIT_PROJECT.name }, fields: [{ id: 'a' }, { id: 'b' }] }],
      proposals: [],
    };
    server.routes['GET /api/usage'] = { byProject: [{ key: NON_GIT_PROJECT.path, tokens: 12_345, costUsd: 1.5 }] };
    route.value = 'project';
    routeId.value = NON_GIT_PROJECT.id;
    tab.value = 'chat';
    routeRest.value = '';
    location.hash = `#/project/${NON_GIT_PROJECT.id}`;
    await act(async () => {
      render(h(ProjectHome, {}), box);
    });
    await flush();

    const body = text(box);
    assert.equal(body.includes('informe-mensual'), false, 'no skills panel on the summary');
    const panel = sheetTitled(tr('projects.panels.automation'))!;
    assert.ok(panel, '«Recetas y rutinas»');
    assert.ok(text(panel).includes('Acta de reunión'), 'recipe listed');
    await click([...panel.querySelectorAll('button')].find((b) => text(b).includes('Acta de reunión'))!);
    assert.equal(location.hash, `#/recipes/acta?project=${NON_GIT_PROJECT.id}`, 'it opens the recipe, where it is launched');

    // Modules off: the block goes away.
    route.value = 'project';
    routeId.value = NON_GIT_PROJECT.id;
    routeRest.value = '';
    appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: { ...devModules, on: devModules.on.filter((m) => m !== 'routines' && m !== 'recipes') }, capabilities: { openLocal: true } });
    await flush();
    assert.equal(sheetTitled(tr('projects.panels.automation')), undefined, 'no «Recetas y rutinas» with both off');
  });

  it('«N worktrees» in the head, pressed from another tab, goes to the summary\'s Worktrees panel', async () => {
    await showProject(GIT_PROJECT);
    await click(box.querySelector('[role="tab"][id$="-files"]') ?? [...box.querySelectorAll<HTMLElement>('[role="tab"]')].find((x) => text(x) === tr('tabs.files'))!);
    assert.notEqual(location.hash, `#/project/${GIT_PROJECT.id}`, 'on Ficheros');
    const wt = [...box.querySelectorAll<HTMLButtonElement>('.bt-project-facts button')].find((b) => text(b).includes(tr('projects.head.worktreesOne', { n: 1 })))!;
    await click(wt);
    assert.equal(location.hash, `#/project/${GIT_PROJECT.id}`, 'back on the summary');
    await until(async () => { await flush(1); return document.getElementById('bt-project-worktrees'); }, 'the Worktrees panel');
  });

  it('Entregables off: no «Últimos entregables» panel either', async () => {
    appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: { ...devModules, on: devModules.on.filter((m) => m !== 'deliverables') }, capabilities: { openLocal: true } });
    await showProject(NON_GIT_PROJECT);
    assert.equal(sheetTitled(tr('projects.panels.deliverables')), undefined);
  });

  it('the waiting figure counts what the panel lists: permissions and questions, not an unread reply', async () => {
    sessions.value = sessions.value.map((s) => (s.id === 's-plain-1' ? { ...s, unseen: true, asks: [] } : s));
    await showProject(NON_GIT_PROJECT);
    const first = box.querySelector('.bt-project-figures button')!;
    assert.ok(text(first).includes(tr('projects.figures.nothingWaits')), text(first));
    assert.equal(sheetTitled(tr('projects.panels.waiting')), undefined, 'nothing waits: no card');
  });

  it('«te toca» only for what asks: a finished turn is «para ver», with the same numbers in the project, Sesiones and Te toca', async () => {
    const path = NON_GIT_PROJECT.path;
    const one = (id: string, over: Partial<SessionSummary>) =>
      summaryOf({ id, name: id, projectPath: path, cwd: path, status: 'open', state: 'idle', createdAt: NOW - 600_000, updatedAt: NOW - 60_000, ...over });
    sessions.value = [
      one('pide-permiso', {
        state: 'requires_action', lastTurnAt: NOW - 1000,
        asks: [{ id: 'ask-c', ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, rule: null, acceptEdits: false, createdAt: NOW - 1000 }],
      }),
      one('acabada-sin-ver', { unseen: true, lastTurnOk: true, lastText: 'Hecho', lastTurnAt: NOW - 60_000 }),
      one('acabada-vista', { lastTurnOk: true, lastText: 'Hecho', lastTurnAt: NOW - 120_000 }),
      one('ociosa', {}),
    ];
    await showProject(NON_GIT_PROJECT);
    const waitsOne = tr('projects.figures.waitingOne', { n: 1 });
    // The project page: its figure, its head and «Lo que espera» say one, the one that asks.
    assert.ok(text(box.querySelector('.bt-project-figures button')).includes(waitsOne), text(box.querySelector('.bt-project-figures button')));
    assert.equal(text(box.querySelector('.bt-project-waiting')), waitsOne);
    const waitingPanel = sheetTitled(tr('projects.panels.waiting'))!;
    assert.deepEqual([...waitingPanel.querySelectorAll('.ds-row-title')].map(text), ['pide-permiso']);
    // Its permission said as Te toca says it, not «Pide permiso: Bash».
    const { askPhrase } = await import('../web/src/components/AskCard.tsx');
    const asked = sessions.value.find((x) => x.id === 'pide-permiso')!;
    assert.equal(text(waitingPanel.querySelector('.ds-row-sub')), askPhrase(asked.asks[0]!, path));
    const card = (name: string) => [...box.querySelectorAll<HTMLElement>('.bt-project-session-btn')].find((b) => text(b.querySelector('.bt-project-session-name')) === name)!;
    assert.ok(card('pide-permiso').classList.contains('is-waiting'), 'the one that asks is amber');
    assert.ok(!card('acabada-sin-ver').classList.contains('is-waiting'), 'a finished turn is not «te toca»');
    assert.ok(card('acabada-sin-ver').querySelector('.bt-new-dot--idle'), 'its dot is calm');
    assert.match(text(card('acabada-sin-ver').querySelector('.bt-project-session-sub')), /para ver/);
    assert.equal(box.querySelectorAll('.bt-project-session-btn.is-waiting').length, 1);
    // Te toca, for this project and for all: one waits, one is to see.
    const { projectCounts, counts } = await import('../web/src/sessions.ts');
    assert.deepEqual([projectCounts(path).yourTurn, projectCounts(path).toSee], [1, 1]);
    assert.equal(counts.value.yourTurn, 1, 'the bell and the tab title count only what asks');
    // Sesiones: the column's head of the project and its summary, and the room's counts.
    const { roomCounts, roomTiles } = await import('../web/src/control-room.ts');
    assert.deepEqual(roomCounts(roomTiles(path)), { waiting: 1, done: 1, working: 0 });
    const { SessionsColumn } = await import('../web/src/components/SessionsColumn.tsx');
    await act(async () => { render(h(SessionsColumn, { level: 1 }), box); });
    await flush();
    const head = [...box.querySelectorAll('.bt-sc-project')].find((x) => text(x.querySelector('.ds-group-head-label')) === NON_GIT_PROJECT.name)!;
    assert.match(head.querySelector('.ds-group-head')?.getAttribute('aria-label') ?? text(head), /1 sesión te espera/);
    assert.doesNotMatch(head.querySelector('.ds-group-head')?.getAttribute('aria-label') ?? text(head), /[02-9] sesiones te esperan/);
    const row = (name: string) => [...head.querySelectorAll<HTMLElement>('.bt-sc-row')].find((r) => text(r.querySelector('.ds-row-title')) === name)!;
    assert.ok(row('pide-permiso').querySelector('.bt-inbox-dot--amber'));
    assert.ok(row('acabada-sin-ver').querySelector('.bt-inbox-dot--neutral'), 'grey, as the room\'s tile to read');
    assert.ok(!row('acabada-sin-ver').classList.contains('is-unread'));
    assert.match(text(row('acabada-sin-ver').querySelector('.ds-row-sub')), /para ver/);
  });

  it('a routine\'s run that ended well is not amber either; one that failed is', async () => {
    const path = NON_GIT_PROJECT.path;
    const run = (id: string, ok: boolean) => summaryOf({
      id, name: id, projectPath: path, cwd: path, status: 'open', state: 'idle', origin: 'routine', routineId: 'r1',
      unseen: true, lastTurnOk: ok, lastText: 'Hecho', createdAt: NOW - 600_000, updatedAt: NOW - 60_000, lastTurnAt: NOW - 60_000,
    });
    sessions.value = [run('informe-bien', true), run('informe-mal', false)];
    await showProject(NON_GIT_PROJECT);
    const card = (name: string) => [...box.querySelectorAll<HTMLElement>('.bt-project-session-btn')].find((b) => text(b.querySelector('.bt-project-session-name')) === name)!;
    assert.ok(card('informe-bien'), 'shown while it is to see');
    assert.ok(!card('informe-bien').classList.contains('is-waiting'), 'ended well: to see, not «te toca»');
    assert.equal(card('informe-bien').querySelector('.ds-badge--amber, .ds-status--amber'), null);
    assert.ok(card('informe-mal').classList.contains('is-waiting'), 'failed: it waits for you');
  });

  it('a folded «Últimos entregables» reads no pictures', async () => {
    const IMG: DeliverableRow = { ...DELIVERABLE_PLAIN, id: 'deliv-img', kind: 'image', path: '/w/plan-negocio/out/g.png', open: { kind: 'deliverable', id: 'deliv-img', path: 'g.png' } };
    server.routes['GET /api/deliverables'] = { delivered: [IMG], deliveredTotal: 1, suggested: [], projects: [NON_GIT_PROJECT.path] };
    server.routes['GET /api/panel/deliverable/deliv-img/fs/raw'] = () => new Response('png', { status: 200 });
    appState.value = { ...appState.value!, ui: { ...appState.value!.ui, projectFolds: { 'p-plain': ['deliverables'] } } };
    await showProject(NON_GIT_PROJECT);
    assert.equal(server.to('GET /api/panel/deliverable/deliv-img/fs/raw').length, 0);
  });

  it('the compact box sits in the main column', async () => {
    await showProject(NON_GIT_PROJECT);
    assert.ok(box.querySelector('.bt-project-col-main .bt-composer-wrap.is-compact'), 'one line, the width of the main column');
  });

  it('a panel folds with its title, and Battuta remembers it per project', async () => {
    server.routes['POST /api/ui'] = undefined;
    await showProject(NON_GIT_PROJECT);
    const fold = () => [...box.querySelectorAll<HTMLButtonElement>('.ds-sheet-fold')].find((b) => text(b).includes(tr('projects.panels.deliverables')))!;
    assert.equal(fold().getAttribute('aria-expanded'), 'true');
    const body = document.getElementById(fold().getAttribute('aria-controls')!)!;
    assert.ok(body && !body.hidden, 'its body, named by the button');
    await click(fold());
    assert.equal(fold().getAttribute('aria-expanded'), 'false');
    assert.ok(document.getElementById(fold().getAttribute('aria-controls')!)!.hidden, 'folded');
    assert.deepEqual(server.to('POST /api/ui').at(-1)?.body, { projectFolds: { 'p-plain': ['deliverables'] } });
    server.routes['GET /api/deliverables'] = { delivered: [DELIVERABLE_PLAIN], deliveredTotal: 1, suggested: [], projects: [] };
    await showProject(GIT_PROJECT);
    assert.equal(fold().getAttribute('aria-expanded'), 'true', 'another project keeps its own');
    await showProject(NON_GIT_PROJECT);
    assert.equal(fold().getAttribute('aria-expanded'), 'false', 'and this one is remembered');
  });

  it('«Lo que espera en este proyecto» lists its permissions and questions, each opening its session', async () => {
    sessions.value = sessions.value.map((s) =>
      s.id === 's-plain-1' ? { ...s, asks: [{ id: 'a1', ask: 'permission', toolName: 'Bash', input: {}, rule: null, acceptEdits: false, createdAt: NOW }] } : s,
    );
    await showProject(NON_GIT_PROJECT);
    const panel = sheetTitled(tr('projects.panels.waiting'))!;
    assert.ok(text(panel).includes('Estrategia Q4'));
    assert.ok(!text(panel).includes('Análisis competencia'), 'only what waits');
    await click([...panel.querySelectorAll('button')].find((b) => text(b).includes('Estrategia Q4'))!);
    assert.equal(location.hash, '#/session/s-plain-1?from=project%3Ap-plain');
    sessions.value = sessions.value.map((s) => ({ ...s, asks: [] }));
    await showProject(NON_GIT_PROJECT);
    assert.equal(sheetTitled(tr('projects.panels.waiting')), undefined, 'nothing waits: no card');
  });

  it('the project’s open deliverable lives in the address: the tab reopens it, a row replaces, reload and «Atrás» keep it', async () => {
    const SECOND: DeliverableRow = {
      ...DELIVERABLE_PLAIN,
      id: 'deliv-2',
      at: NOW,
      path: '/w/plan-negocio/out/notas.md',
      rel: 'out/notas.md',
      caption: 'Notas de la ronda',
      open: { kind: 'deliverable', id: 'deliv-2', path: 'notas.md' },
    };
    server.routes['GET /api/deliverables'] = {
      delivered: [SECOND, DELIVERABLE_PLAIN],
      deliveredTotal: 2,
      suggested: [],
      projects: [NON_GIT_PROJECT.path],
    };
    server.routes['GET /api/panel/deliverable/deliv-2/fs/file'] = {
      path: 'notas.md',
      text: '# Notas de la ronda\n\nPendiente de cerrar.',
      binary: false,
      tooBig: false,
      size: 40,
      etag: 'e2',
      preview: null,
      openable: false,
      sniffed: null,
      wrongType: false,
      encoding: 'utf-8',
      damaged: false,
    };
    server.routes['POST /api/panel/deliverable/deliv-2/fs/meta'] = { gone: [] };

    route.value = 'project';
    routeId.value = NON_GIT_PROJECT.id;
    tab.value = 'chat';
    routeRest.value = '';
    routeQuery.value = new URLSearchParams();
    location.hash = `#/project/${NON_GIT_PROJECT.id}`;
    await act(async () => {
      render(h(ProjectHome, {}), box);
    });
    await flush();

    // A row of «Últimos entregables» opens the tab with its document: a new step, as before.
    const steps = history.length;
    const panelRow = [...sheetTitled(tr('projects.panels.deliverables'))!.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      text(b).includes('Resumen ejecutivo Q4'),
    )!;
    await click(panelRow);
    assert.equal(location.hash, `#/project/${NON_GIT_PROJECT.id}/document?doc=deliv-1`);
    assert.equal(history.length, steps + 1, 'from the summary it is a new step');
    assert.match(text(box.querySelector('.bt-deliv-reader')), /Resumen Q4/, 'its document, read');

    // Back on the tab from another one, it reopens the last document chosen, not the first.
    const openTab = async (label: string) => {
      const tabButton = [...box.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) => text(el.querySelector('span') ?? el) === label)!;
      await click(tabButton);
    };
    await openTab(tr('tabs.summary'));
    await openTab(tr('tabs.document'));
    assert.equal(location.hash, `#/project/${NON_GIT_PROJECT.id}/document?doc=deliv-1`, 'the tab reopens the last document chosen');
    assert.match(text(box.querySelector('.bt-deliv-reader')), /Resumen Q4/, 'and reads it');

    // Another row replaces the step, and is read.
    const tabSteps = history.length;
    const other = [...box.querySelectorAll<HTMLButtonElement>('.bt-project-deliv-list .ds-row')].find((b) => text(b).includes('notas.md'))!;
    await click(other);
    assert.equal(location.hash, `#/project/${NON_GIT_PROJECT.id}/document?doc=deliv-2`);
    assert.equal(history.length, tabSteps, 'a row replaces the address, it does not stack');
    assert.match(text(box.querySelector('.bt-deliv-reader')), /Notas de la ronda/, 'the chosen one, read');

    // A link (or a reload) to the address opens it again.
    await act(async () => {
      render(null, box);
    });
    route.value = 'project';
    routeId.value = NON_GIT_PROJECT.id;
    tab.value = 'document';
    routeRest.value = 'document';
    routeQuery.value = new URLSearchParams('doc=deliv-2');
    location.hash = `#/project/${NON_GIT_PROJECT.id}/document?doc=deliv-2`;
    await act(async () => {
      render(h(ProjectHome, {}), box);
    });
    await flush();
    assert.match(text(box.querySelector('.bt-deliv-reader')), /Notas de la ronda/, 'the address alone reopens it');

    // «Atrás» from another tab: the browser's own back returns to that address, with the chosen document.
    await openTab(tr('tabs.summary'));
    assert.equal(location.hash, `#/project/${NON_GIT_PROJECT.id}`, 'on the summary');
    const docAddress = `#/project/${NON_GIT_PROJECT.id}/document?doc=deliv-2`;
    await act(async () => {
      history.back();
    });
    await until(async () => {
      await flush(1);
      return location.hash === docAddress;
    }, '«atrás» to the document');
    await flush();
    assert.match(text(box.querySelector('.bt-deliv-reader')), /Notas de la ronda/, '«Atrás» keeps it open');

    // A document that is gone leaves the address, and the first is read with no error.
    await act(async () => {
      render(null, box);
    });
    route.value = 'project';
    routeId.value = NON_GIT_PROJECT.id;
    tab.value = 'document';
    routeRest.value = 'document';
    routeQuery.value = new URLSearchParams('doc=deliv-gone');
    location.hash = `#/project/${NON_GIT_PROJECT.id}/document?doc=deliv-gone`;
    await act(async () => {
      render(h(ProjectHome, {}), box);
    });
    await until(async () => {
      await flush(1);
      return location.hash === `#/project/${NON_GIT_PROJECT.id}/document`;
    }, 'the gone document leaves the address');
    await flush();
    assert.match(text(box.querySelector('.bt-deliv-reader')), /Notas de la ronda/, 'the first, with no error');
  });

  it('«Abrir chat» in the project’s Entregables opens the session’s document tab with the project as origin', async () => {
    route.value = 'project';
    routeId.value = NON_GIT_PROJECT.id;
    tab.value = 'document';
    routeRest.value = 'document';
    routeQuery.value = new URLSearchParams('doc=deliv-1');
    location.hash = `#/project/${NON_GIT_PROJECT.id}/document?doc=deliv-1`;
    await act(async () => { render(null, box); });
    await act(async () => { render(h(ProjectHome, {}), box); });
    await until(async () => { await flush(1); return !!box.querySelector('.bt-deliv-reader'); }, 'the document read');
    const chat = [...box.querySelectorAll<HTMLButtonElement>('.bt-deliv-reader button')]
      .find((b) => b.getAttribute('aria-label') === tr('deliverables.openChatRight'))!;
    await click(chat);
    assert.equal(location.hash, `#/session/s-plain-1/document?doc=deliv-1&from=project%3A${NON_GIT_PROJECT.id}`);
  });

  it('the other links of the project open its session with from=project', async () => {
    await showProject(NON_GIT_PROJECT);
    const card = [...box.querySelectorAll<HTMLButtonElement>('.bt-project-session-btn')].find((b) => text(b).includes('Estrategia Q4'))!;
    await click(card);
    assert.equal(location.hash, '#/session/s-plain-1?from=project%3Ap-plain');
  });

  it('the list keeps closed sessions and the automatic group, and filters by name', async () => {
    const closed = summaryOf({ id: 's-closed', name: 'Informe cerrado', projectPath: NON_GIT_PROJECT.path, status: 'closed', state: 'closed', closedAt: NOW - 1000, updatedAt: NOW - 1000 });
    const archived = summaryOf({ id: 's-archived', name: 'Informe archivado', projectPath: NON_GIT_PROJECT.path, status: 'archived', state: 'closed', closedAt: NOW - 10_000, updatedAt: NOW - 10_000 });
    const run = summaryOf({ id: 's-run', name: 'Rutina diaria', projectPath: NON_GIT_PROJECT.path, status: 'open', state: 'idle', origin: 'routine', createdAt: NOW - 5000, updatedAt: NOW - 5000 });
    const automatic = {
      id: 'ext-auto', name: 'Automática del IDE', cwd: NON_GIT_PROJECT.path, projectPath: NON_GIT_PROJECT.path,
      entrypoint: 'sdk-cli', automatic: true, handedOut: false, provider: null, alive: true, status: 'idle', pid: null, lastActivity: NOW - 2000,
    };
    sessions.value = [...sessions.value, closed, archived, run];
    const externalBefore = server.routes['GET /api/external'];
    const automaticBefore = server.routes['GET /api/projects/p-plain/automatic'];
    server.routes['GET /api/external'] = [automatic];
    server.routes['GET /api/projects/p-plain/automatic'] = { total: 1, bytes: 0, old: [], oldBytes: 0 };
    try {
      await showProject(NON_GIT_PROJECT);
      const sessionsTab = [...box.querySelectorAll('[role="tab"]')].find((el) => text(el) === tr('inbox.tabSessions'))!;
      await click(sessionsTab);
      const list = () => box.querySelector('.bt-project-sessions')!;
      assert.match(text(list()), /Informe cerrado/, 'the closed one is still there');
      assert.doesNotMatch(text(list()), /Informe archivado/, 'the archived ones stay in «Todas las sesiones»');
      const automaticHead = [...list().querySelectorAll('button')].find((b) => text(b) === tr('rail.automaticN', { n: 2 }))!;
      assert.ok(automaticHead, 'the automatic group, with the run and the outside one');
      await click(automaticHead);
      assert.match(text(list()), /Automática del IDE/);
      assert.match(text(list()), /Rutina diaria/);

      const filter = list().querySelector('input')!;
      await act(async () => { filter.value = 'cerrado'; filter.dispatchEvent(new Event('input', { bubbles: true })); });
      await flush();
      assert.match(text(list()), /Informe cerrado/);
      assert.doesNotMatch(text(list()), /Estrategia Q4/, 'the others give way to the filter');
      await act(async () => { filter.value = 'zzz'; filter.dispatchEvent(new Event('input', { bubbles: true })); });
      await flush();
      assert.match(text(list()), new RegExp(tr('projects.sessionsNoMatch')));
      await act(async () => { filter.value = ''; filter.dispatchEvent(new Event('input', { bubbles: true })); });
      await flush();
      const outsideRow = [...list().querySelectorAll<HTMLButtonElement>('.ds-row')].find((b) => text(b).includes('Automática del IDE'))!;
      await click(outsideRow);
      assert.equal(location.hash, '#/outside/ext-auto?from=project%3Ap-plain', 'an outside row comes back to the project too');
    } finally {
      server.routes['GET /api/external'] = externalBefore;
      server.routes['GET /api/projects/p-plain/automatic'] = automaticBefore;
      sessions.value = sessions.value.filter((s) => !['s-closed', 's-archived', 's-run'].includes(s.id));
    }
  });

  it('«Últimos entregables»: a picture shows a thumbnail, other files their icon', async () => {
    const was = URL.createObjectURL;
    URL.createObjectURL = () => 'blob:thumb';
    const IMG: DeliverableRow = { ...DELIVERABLE_PLAIN, id: 'deliv-img', path: '/w/plan-negocio/out/grafico.png', rel: 'out/grafico.png', kind: 'image', open: { kind: 'deliverable', id: 'deliv-img', path: 'grafico.png' } };
    server.routes['GET /api/deliverables'] = { delivered: [IMG, DELIVERABLE_PLAIN], deliveredTotal: 2, suggested: [], projects: [NON_GIT_PROJECT.path] };
    server.routes['GET /api/panel/deliverable/deliv-img/fs/raw'] = () => new Response('png', { status: 200, headers: { 'content-type': 'image/png' } });
    try {
      await showProject(NON_GIT_PROJECT);
      const panel = sheetTitled(tr('projects.panels.deliverables'))!;
      await until(async () => { await flush(1); return panel.querySelector('img'); }, 'the thumbnail');
      const img = panel.querySelector('img')!;
      assert.equal(img.getAttribute('loading'), 'lazy');
      assert.equal(img.getAttribute('alt'), '', 'its name is beside it');
      assert.equal(panel.querySelectorAll('img').length, 1, 'only the picture has one');
    } finally {
      URL.createObjectURL = was;
    }
  });

  it('«Recetas y rutinas»: a routine launches in one click, with ✦ when the AI runs it', async () => {
    server.routes['POST /api/routines/r-plain/run'] = { id: 'run-1', at: NOW, status: 'running' };
    await showProject(NON_GIT_PROJECT);
    const panel = sheetTitled(tr('projects.panels.automation'))!;
    const run = [...panel.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b).includes(tr('routines.runNow')))!;
    assert.ok(run, '«Lanzar ahora» on the row');
    assert.ok(run.classList.contains('ds-btn--ai'), 'an AI routine: accent and ✦');
    await click(run);
    assert.equal(server.to('POST /api/routines/r-plain/run').length, 1);
    routinesView.value = { ...routinesView.value!, routines: [{ ...ROUTINE_PLAIN, kind: 'script', command: ['true'] } as RoutineView] };
    await showProject(NON_GIT_PROJECT);
    const plain = [...sheetTitled(tr('projects.panels.automation'))!.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b).includes(tr('routines.runNow')))!;
    assert.ok(!plain.classList.contains('ds-btn--ai'), 'a script runs no AI: no ✦');
  });

  it('«Versiones»: only with git and Versiones on, its last five commits and the way to the tab', async () => {
    server.routes['GET /api/panel/project/p-git/git/log'] = Array.from({ length: 7 }, (_, i) => ({ graph: '*', hash: `h${i}`, subject: `Commit ${i}`, author: 'Ana', at: NOW - i * 3_600_000, refs: '' }));
    await showProject(GIT_PROJECT);
    const panel = sheetTitled(tr('tabs.git'))!;
    assert.ok(panel, 'the panel');
    await until(async () => { await flush(1); return text(panel).includes('Commit 0'); }, 'the commits');
    assert.ok(text(panel).includes('Commit 4') && !text(panel).includes('Commit 5'), 'five at most');
    await click([...panel.querySelectorAll('button')].find((b) => text(b) === tr('projects.panels.seeVersions'))!);
    assert.equal(location.hash, `#/project/${GIT_PROJECT.id}/git`);
    await showProject(NON_GIT_PROJECT);
    assert.equal(sheetTitled(tr('tabs.git')), undefined, 'no git, no Versiones');
  });

  const sheetTitled = (title: string) =>
    [...box.querySelectorAll<HTMLElement>('.ds-sheet')].find((s) => text(s.querySelector('.ds-sheet-title')).includes(title));
  const showProject = async (p: ProjectView) => {
    route.value = 'project';
    routeId.value = p.id;
    tab.value = 'chat';
    routeRest.value = '';
    location.hash = `#/project/${p.id}`;
    await act(async () => { render(null, box); });
    await act(async () => { render(h(ProjectHome, {}), box); });
    await flush();
  };
  const WEEK = (tokens: number) => ({
    totals: { tokens, costUsd: 0.4, turns: 3, unpriced: 0, plan: 0, untokened: 0 },
    series: Array.from({ length: 7 }, (_, i) => ({ at: NOW - (6 - i) * 864e5, tokens: i * 1000, costUsd: 0, turns: 1, usage: null, unknown: 0 })),
    byProject: [],
  });

  it('the head: avatar, name, ★, the description in grey with «Editar», «✦ Nueva sesión» and «···»', async () => {
    server.routes['GET /api/projects/p-plain/description'] = { description: 'Plan para **inversores** de la ronda semilla.' };
    await showProject(NON_GIT_PROJECT);
    const head = box.querySelector('.ds-page-head')!;
    assert.ok(head.querySelector('.bt-project-head-avatar'), 'avatar');
    assert.equal(text(head.querySelector('h1')), 'Plan de Negocio');
    assert.ok(head.querySelector('.bt-project-star'), '★');
    const desc = head.querySelector('.bt-project-head-desc')!;
    assert.match(text(desc), /inversores/, 'the description, in the head');
    assert.equal(box.querySelector('.bt-project-summary .project-description'), null, 'no longer hanging loose under the tabs');
    const edit = desc.querySelector<HTMLButtonElement>(`button[aria-label="${tr('projects.head.editDescription')}"]`)!;
    assert.ok(edit, '«Editar», with its whole name');
    await click(edit);
    assert.ok(box.querySelector('[role="dialog"]'), 'it opens the description dialog');
    // Closed before the «···»: the dialog moves the focus to its field once its text arrives, and on a
    // loaded machine that could land after the menu opened, closing it.
    await click([...box.querySelectorAll<HTMLButtonElement>('.description-dialog button')].find((b) => text(b) === tr('life.cancel'))!);
    await until(async () => { await flush(1); return !box.querySelector('.description-dialog'); }, 'the description dialog closed');
    const ai = head.querySelector('.bt-project-head-actions .ds-btn--ai')!;
    assert.match(text(ai), new RegExp(tr('rail.newSession')), '«✦ Nueva sesión», with the AI mark');
    assert.ok(head.querySelector(`button[aria-label="${tr('projects.more')}"]`), '«···»');
    // The «···» draws the shared menu rows: «Quitar de la lista» keeps its warning in its tooltip.
    await click(head.querySelector<HTMLButtonElement>(`button[aria-label="${tr('projects.more')}"]`)!);
    const removeItem = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b) === tr('projects.remove'));
    await until(async () => { await flush(1); return removeItem(); }, '«Quitar de la lista» in the open menu');
    const remove = removeItem()!;
    assert.equal(remove.dataset.tip, tr('projects.removeTip'));

    await showProject(GIT_PROJECT);
    const add = box.querySelector('.bt-project-head-desc button')!;
    assert.equal(text(add), tr('projects.head.addDescription'), 'none written: an invitation, in grey');
  });

  it('«N te esperan» in the head opens Te toca filtered by the project; with 0 it is not there', async () => {
    await showProject(GIT_PROJECT);
    const link = box.querySelector<HTMLButtonElement>('.bt-project-waiting');
    assert.ok(link, 'the waiting link, with a permission waiting');
    assert.match(text(link), /1 te espera/);
    assert.equal(link.getAttribute('aria-label'), tr('projects.head.waitingOpen', { name: GIT_PROJECT.name, count: '1 te espera' }));
    assert.ok(link.getAttribute('aria-label')!.includes(text(link)), 'the name contains its visible text');
    await click(link);
    assert.equal(location.hash, `#/your-turn?project=${GIT_PROJECT.id}`);

    await showProject(NON_GIT_PROJECT);
    assert.equal(box.querySelector('.bt-project-waiting'), null, 'nothing waits: no link');
  });

  it('the data line with git: branch · changes · worktrees · this week · size, each number leading to its view', async () => {
    server.routes['GET /api/usage'] = (c: Call) => (c.query.get('project') === GIT_PROJECT.path ? WEEK(12_345) : failure(400, 'no-project'));
    await showProject(GIT_PROJECT);
    const facts = box.querySelector('.bt-project-facts')!;
    assert.ok(facts, 'one line of facts under the name');
    const line = text(facts);
    assert.match(line, /main/);
    assert.ok(line.includes(tr('projects.head.changesOne', { n: 1 })), line);
    assert.ok(line.includes(tr('projects.head.worktreesOne', { n: 1 })), line);
    assert.match(line, /12/, 'this week\'s tokens');
    assert.match(line, /2 KB|2,0 KB|2 kB/, 'its size');
    // A chart of the week was tried and left out: with real use it read as a line of dashes.
    assert.equal(facts.querySelector('.bt-week-bars'), null, 'no chart in the line');
    await click([...facts.querySelectorAll('button')].find((b) => text(b).includes(tr('projects.head.changesOne', { n: 1 })))!);
    assert.equal(location.hash, `#/project/${GIT_PROJECT.id}/git`, 'the changes lead to Versiones');
    await showProject(GIT_PROJECT);
    await click(box.querySelector('.bt-project-week')!);
    assert.equal(location.hash, `#/usage?project=${GIT_PROJECT.id}`, 'this week leads to its Uso');
  });

  it('the data line without git: only this week and size, though vcs and worktrees are on', async () => {
    await showProject(NON_GIT_PROJECT);
    const line = text(box.querySelector('.bt-project-facts'));
    assert.doesNotMatch(line, /main/);
    assert.ok(!line.includes(tr('projects.head.changesOne', { n: 1 })) && !line.includes('worktree'), line);
    assert.match(line, /1 KB|1,0 KB|1 kB/);
    const titles = [...box.querySelectorAll('.ds-sheet-title')].map((x) => text(x));
    assert.ok(!titles.includes('Esta semana') && !titles.includes('Tamaño'), '«Esta semana» and «Tamaño» are no longer panels');
  });

  it('the figures: active and waiting, new deliverables, next routine; each leads to its view; modules respected', async () => {
    sessions.value = sessions.value.map((s) =>
      s.id === 's-plain-1'
        ? { ...s, asks: [{ id: 'a1', ask: 'permission', toolName: 'Bash', input: {}, rule: null, acceptEdits: false, createdAt: NOW }] }
        : s.id === 's-plain-child'
          ? { ...s, asks: [{ id: 'a2', ask: 'question', toolName: 'AskUserQuestion', input: {}, rule: null, acceptEdits: false, createdAt: NOW }] }
          : s,
    );
    await showProject(NON_GIT_PROJECT);
    const figs = () => [...box.querySelectorAll<HTMLButtonElement>('.bt-project-figures button')];
    assert.equal(figs().length, 3);
    const [active, delivs, routine] = figs();
    assert.match(text(active!), /2/);
    assert.ok(text(active!).includes(tr('projects.figures.waitingN', { n: 2 })), text(active!));
    assert.ok(text(active!).includes(tr('projects.figures.permissionsOne', { n: 1 })) && text(active!).includes(tr('projects.figures.questionsOne', { n: 1 })));
    assert.match(text(delivs!), /1/, 'the one new deliverable');
    assert.match(text(routine!), /Resumen semanal/);
    await click(active!);
    assert.equal(location.hash, `#/project/${NON_GIT_PROJECT.id}/sessions`);
    await showProject(NON_GIT_PROJECT);
    await click(figs()[1]!);
    assert.equal(location.hash, `#/project/${NON_GIT_PROJECT.id}/document`);
    await showProject(NON_GIT_PROJECT);
    await click(figs()[2]!);
    assert.match(location.hash, new RegExp(`^#/routines/.+\\?project=${NON_GIT_PROJECT.id}$`));

    appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: { ...devModules, on: devModules.on.filter((m) => m !== 'routines' && m !== 'deliverables') }, capabilities: { openLocal: true } });
    await showProject(NON_GIT_PROJECT);
    assert.equal(figs().length, 1, 'without Rutinas and Entregables, only the sessions');
  });

  it('«Esta semana» says «—» while it loads and when it could not be read, not 0', async () => {
    const week = () => text(box.querySelector('.bt-project-week'));
    const show = async () => {
      route.value = 'project';
      routeId.value = NON_GIT_PROJECT.id;
      tab.value = 'chat';
      routeRest.value = '';
      location.hash = `#/project/${NON_GIT_PROJECT.id}`;
      await act(async () => { render(null, box); });
      await act(async () => { render(h(ProjectHome, {}), box); });
      await flush();
    };
    let answer!: (v: unknown) => void;
    server.routes['GET /api/usage'] = () => new Promise((r) => { answer = r; });
    await show();
    assert.match(week(), /^esta semana —$/, `loading: ${week()}`);
    assert.doesNotMatch(week(), /\b0\b/);
    answer({ totals: { tokens: 0, costUsd: 0 }, series: [], byProject: [] });
    await flush();
    assert.match(week(), /\b0\b/, 'read, and nothing this week: 0');
    // The week's tokens are the cost's tooltip and description, not a fold inside the line of facts.
    const cost = box.querySelector<HTMLElement>('.bt-project-week')!;
    assert.equal(cost.getAttribute('data-tip'), '0 tokens esta semana');
    assert.equal(text(document.getElementById(cost.getAttribute('aria-describedby')!)), '0 tokens esta semana');
    assert.equal(box.querySelector('.bt-project-facts .ds-sheet'), null, 'no sheet inside the header\'s line');

    server.routes['GET /api/usage'] = () => failure(500, 'boom');
    await show();
    assert.match(week(), /^esta semana —$/, `failed: ${week()}`);

    // The page's body is the open tab's panel, labelled by a tab that is drawn.
    const panel = box.querySelector('.bt-project-panel[role="tabpanel"]')!;
    assert.ok(panel, 'a tab panel');
    const tabEl = box.querySelector(`[id="${panel.getAttribute('aria-labelledby')}"]`);
    assert.equal(tabEl?.getAttribute('role'), 'tab');
    assert.equal(tabEl?.getAttribute('aria-selected'), 'true');
    assert.equal(tabEl?.getAttribute('aria-controls'), panel.id);
  });
});

describe('The offer of developer tools in a git project', () => {
  const OFFER = 'Este proyecto usa git. ¿Encender las herramientas de desarrollo?';
  const TECH = ['vcs', 'worktrees', 'terminal'];
  const OTHER_GIT: ProjectView = { ...GIT_PROJECT, id: 'p-git2', path: '/w/otra-app', name: 'Otra App', worktrees: [] };
  let on: string[] = [];
  const offTech: ModulesView = { ...devModules, profile: 'office', start: 'office', on: devModules.on.filter((m) => !TECH.includes(m)) };
  const banners = () => [...document.querySelectorAll('.bt-git-offer')];
  const buttonIn = (el: Element, label: string) => [...el.querySelectorAll('button')].find((b) => text(b) === label)!;
  const pane = () => h(SessionPane, { sessionId: 's-git-1', activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} });
  const showProject = async (p: ProjectView, where = box) => {
    route.value = 'project';
    routeId.value = p.id;
    tab.value = 'chat';
    routeRest.value = '';
    await act(async () => { render(h(ProjectHome, {}), where); });
    await flush();
  };

  beforeEach(() => {
    box = document.createElement('div');
    document.body.append(box);
    on = [...offTech.on];
    setupServer({
      'GET /api/projects/p-git2/placement': { busyBy: null, existing: [], git: true },
      'POST /api/modules': (c: Call) => {
        const { id, on: turnOn } = c.body as { id: string; on: boolean };
        on = turnOn ? [...new Set([...on, id])] : on.filter((m) => m !== id);
        return { view: { profile: 'custom', start: 'office', on, ask: false }, carried: [] };
      },
      'POST /api/ui': {},
      'GET /api/sessions/s-git-1': () => ({ summary: sessions.value.find((s) => s.id === 's-git-1'), items: [], seq: 1 }),
    });
    now.value = NOW;
    appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: offTech, capabilities: { openLocal: true } });
    projects.value = [NON_GIT_PROJECT, GIT_PROJECT, OTHER_GIT];
    sessions.value = [summaryOf({ id: 's-git-1', name: 'Refactor auth', projectPath: GIT_PROJECT.path, cwd: GIT_PROJECT.path, status: 'open', state: 'idle', createdAt: NOW - 60_000, updatedAt: NOW - 10_000 })];
  });

  afterEach(async () => {
    await act(async () => { render(null, box); });
    box.remove();
  });

  it('a git project with developer tools off offers them once; No, gracias is remembered per project', async () => {
    // Not a git project: nothing to offer.
    await showProject(NON_GIT_PROJECT);
    assert.equal(banners().length, 0, 'no git, no offer');

    await showProject(GIT_PROJECT);
    assert.equal(banners().length, 1);
    const banner = banners()[0]!;
    assert.ok(text(banner).includes(OFFER), text(banner));
    assert.ok(buttonIn(banner, 'Encender') && buttonIn(banner, 'No, gracias'), 'two answers');

    await click(buttonIn(banner, 'No, gracias'));
    assert.deepEqual(server.to('POST /api/ui').map((c) => c.body), [{ gitOfferDismissed: ['p-git'] }]);
    assert.deepEqual(appState.value?.ui.gitOfferDismissed, ['p-git']);
    assert.equal(banners().length, 0, 'gone at once');
    assert.equal(server.to('POST /api/modules').length, 0, 'nothing turned on');
    await act(async () => { render(null, box); });
    await showProject(GIT_PROJECT);
    assert.equal(banners().length, 0, 'not asked again for this project');

    // Another git project still offers it; «Encender» turns on the three technical modules.
    await showProject(OTHER_GIT);
    assert.equal(banners().length, 1, 'remembered per project');
    await click(buttonIn(banners()[0]!, 'Encender'));
    assert.deepEqual(server.to('POST /api/modules').map((c) => c.body), TECH.map((id) => ({ id, on: true })));
    assert.ok(TECH.every((m) => appState.value?.modules?.on.includes(m)), String(appState.value?.modules?.on));
    assert.equal(banners().length, 0, 'with version control on, no offer');
    assert.ok([...box.querySelectorAll('[role="tab"]')].some((b) => text(b).includes(tr('tabs.git'))), 'Versiones comes in');
  });

  it('the offer is on the project page only: a session of that project never shows it', async () => {
    const side = document.createElement('div');
    document.body.append(side);
    await act(async () => { render(pane(), side); });
    await flush();
    assert.equal(side.querySelector('.bt-git-offer'), null, 'not in the session');
    await showProject(GIT_PROJECT);
    assert.equal(banners().length, 1, 'on the project page');
    await click(buttonIn(banners()[0]!, 'No, gracias'));
    assert.deepEqual(appState.value?.ui.gitOfferDismissed, ['p-git']);
    assert.equal(banners().length, 0, 'answered: gone');
    await act(async () => { render(null, side); });
    side.remove();
  });

  it('«Encender» that fails halfway names what did not turn on and leads to Ajustes › Módulos', async () => {
    const { toast } = await import('../web/src/toast.ts');
    toast.value = null;
    const turnOn = server.routes['POST /api/modules'] as (c: Call) => unknown;
    server.routes['POST /api/modules'] = (c: Call) => ((c.body as { id: string }).id === 'terminal'
      ? new Response(JSON.stringify({ error: 'nope' }), { status: 500, headers: { 'content-type': 'application/json' } })
      : turnOn(c));
    await showProject(GIT_PROJECT);
    await click(buttonIn(banners()[0]!, 'Encender'));
    assert.deepEqual(server.to('POST /api/modules').map((c) => (c.body as { id: string }).id), TECH, 'each one tried');
    assert.ok(appState.value?.modules?.on.includes('vcs') && appState.value?.modules?.on.includes('worktrees'), 'what did turn on stays on');
    const said = toast.value!;
    assert.ok(said.text.includes(tr('modules.name.terminal')), said.text);
    assert.ok(said.text.includes('Ajustes › Avanzado › Módulos y aplicaciones'), said.text);
    assert.ok(!said.text.includes(tr('modules.name.vcs')), 'only what failed is named');
    assert.equal(appState.value?.ui.gitOfferDismissed, undefined, 'not answered: it failed');
    const goTo = said.actions?.find((a) => a.label === tr('modules.gitOffer.go'));
    assert.ok(goTo, 'a way to Ajustes › Módulos');
    await act(async () => { await goTo.run(); });
    assert.equal(location.hash, '#/settings/modules');
    toast.value = null;
    // Back where the next test starts: the address drives the route.
    location.hash = `#/project/${GIT_PROJECT.id}`;
    await flush();
  });

  it('no git offer on a server', async () => {
    appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: offTech, capabilities: { openLocal: false, server: true } });
    await showProject(GIT_PROJECT);
    assert.equal(banners().length, 0);
    assert.ok(text(box).includes(GIT_PROJECT.name), 'the project is there');
  });

  it('with developer tools on, nothing is offered', async () => {
    appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: devModules, capabilities: { openLocal: true } });
    await showProject(GIT_PROJECT);
    assert.equal(banners().length, 0);
  });
});
