import './web-dom.ts';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, later, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES, type Call, type Routes } from './web-dom.ts';
import { until } from './until.ts';
import type { ModulesView, ProfileId } from '../src/shared/modules.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';

const NOW = 1_700_000_000_000;

const devModules: ModulesView = {
  profile: 'development',
  start: 'development',
  on: ['sessions', 'yourTurn', 'projects', 'files', 'search', 'outside', 'remoteControl', 'models', 'usage', 'notifications', 'trash', 'settings', 'routines', 'deliverables', 'library', 'recipes', 'history', 'documents', 'calendar', 'terminal', 'vcs', 'worktrees'],
  ask: false,
};

const officeModules: ModulesView = {
  profile: 'office',
  start: 'office',
  on: ['sessions', 'yourTurn', 'projects', 'files', 'search', 'outside', 'remoteControl', 'models', 'usage', 'notifications', 'trash', 'settings', 'routines', 'deliverables', 'library', 'recipes', 'history', 'documents', 'calendar'],
  ask: false,
};

let server!: ReturnType<typeof fakeServer>;

function resetServer() {
  const routes: Routes = {
    ...EMPTY_STATE_ROUTES,
    'POST /api/modules/profile': (c: Call) => {
      const profile = (c.body as { profile: ProfileId }).profile;
      return profile === 'office' ? officeModules : devModules;
    },
    'POST /api/general': {},
    'POST /api/settings/general': {},
    'GET /api/usage': {
      range: 'today',
      from: 0,
      totals: { costUsd: 1.25, tokens: 12000, turns: 4, unpriced: 0, plan: 0, untokened: 0 },
      byProject: [],
      bySession: [],
      byProvider: [],
      byAssistant: [],
      choices: [],
      outside: { tokens: 0, sessions: 0 },
      bySubagent: [],
      series: [],
      limits: [],
    },
    'GET /api/sessions/*': (c: Call) => {
      if (c.path.endsWith('/context')) return { context: { used: 32000, max: 100000, percent: 32 } };
      return {};
    },
    'POST /api/sessions/*': {},
    'POST /api/ui': {},
  };
  server = fakeServer(routes);
}

resetServer();

const { appState, now, route, routeId, t, tab } = await import('../web/src/store.ts');
const { sessions, trialSessions, projects, externalLive } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { limits } = await import('../web/src/usage.ts');
const { Topbar } = await import('../web/src/shell/Topbar.tsx');
const { NavRail } = await import('../web/src/shell/NavRail.tsx');
const { WorkspaceSplit } = await import('../web/src/shell/WorkspaceSplit.tsx');
const { DetailsDrawer } = await import('../web/src/shell/DetailsDrawer.tsx');
const { MobileBar } = await import('../web/src/shell/MobileBar.tsx');
const { render, h } = await import('preact');
const { useState } = await import('preact/hooks');
const { act } = await import('preact/test-utils');

let box: HTMLDivElement;

beforeEach(() => {
  resetServer();
  box = document.createElement('div');
  document.body.append(box);
  now.value = NOW;
  sessions.value = [];
  trialSessions.value = {};
  projects.value = [];
  externalLive.value = [];
  limits.value = [];
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
  location.hash = '#/your-turn';
  route.value = 'your-turn';
  routeId.value = null;
  tab.value = 'chat';
  appState.value = stateOf({
    lang: 'es',
    theme: 'light',
    modules: devModules,
    capabilities: { openLocal: true, close: true },
    ui: { sidebar: { collapsed: false, width: 216 }, context: { width: 280 }, skin: { id: 'warm' } },
  });
});

afterEach(() => {
  render(null, box);
  box.remove();
});

describe('spatial shell components', () => {
  it('Topbar oculta En marcha cuando no hay actividad y la muestra con contador, Parar, × y enlace a Sesiones cuando > 0', async () => {
    await act(async () => {
      render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box);
    });
    await settle(2);

    assert.equal(box.querySelector('.bt-topbar-running'), null, 'En marcha oculta con 0 sesiones corriendo');

    const activeSession: SessionSummary = summaryOf({
      id: 's-run-1',
      name: 'Revisar contrato Q4',
      projectPath: '/tmp/legal-docs',
      state: 'running',
      status: 'open',
      busySince: NOW - 120_000,
      tasks: [{ id: 'task-1', description: 'Exportar PDF', startedAt: NOW - 30_000 }],
    });
    sessions.value = [activeSession];
    externalLive.value = [
      { id: 'ext-1', pid: 444, status: 'busy', cwd: '/tmp/legal-docs', name: 'CLI externa', entrypoint: 'cli', pending: null },
    ];

    await act(async () => {
      render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box);
    });
    await settle(2);

    const pill = box.querySelector<HTMLButtonElement>('.bt-topbar-running');
    assert.ok(pill, 'En marcha visible cuando hay sesiones corriendo');
    assert.match(text(pill).toLowerCase(), /trabajando/);
    assert.match(text(pill), /2/);

    await act(async () => {
      pill.click();
    });
    await settle(2);

    const pop = box.querySelector('[role="dialog"][aria-label*="En marcha"]');
    assert.ok(pop, 'Abre popover de En marcha');
    assert.match(text(pop), /Revisar contrato Q4/);
    assert.match(text(pop), /CLI externa/);
    assert.match(text(pop), /Exportar PDF/);
    const runningLink = pop.querySelector<HTMLAnchorElement>('a[href="#/sessions"]');
    assert.ok(runningLink, 'Incluye enlace a Sesiones (#/sessions)');

    const stopBtn = [...pop.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Parar');
    assert.ok(stopBtn, 'Incluye botón Parar');
    await act(async () => {
      stopBtn.click();
    });
    await settle(2);
    assert.equal(server.to('POST /api/sessions/s-run-1/interrupt').length, 1);

    const stopTaskBtn = pop.querySelector<HTMLButtonElement>('button[aria-label*="Parar este trabajo"]');
    assert.ok(stopTaskBtn, 'Incluye botón × para tarea en segundo plano');
    await act(async () => {
      stopTaskBtn.click();
    });
    await settle(2);
    assert.equal(server.to('POST /api/sessions/s-run-1/tasks/task-1/stop').length, 1);
  });

  it('the top bar has no profile switch', async () => {
    appState.value = stateOf({ lang: 'es', theme: 'light', modules: devModules, capabilities: { openLocal: true, close: true } });
    await act(async () => {
      render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box);
    });
    await settle(2);
    const noSwitch = (where: Element, label: string) => {
      assert.equal(where.querySelector('[role="radiogroup"][aria-label="Perfil"]'), null, `${label}: no profile group`);
      assert.ok(![...where.querySelectorAll('[role="radio"]')].some((b) => /^(Simple|Avanzado)$/.test(text(b))), `${label}: no Simple | Avanzado`);
    };
    noSwitch(box, 'the bar');
    await act(async () => {
      box.querySelector<HTMLButtonElement>('button[aria-label="Cuenta y preferencias"]')!.click();
    });
    await settle(2);
    noSwitch(box.querySelector('[role="dialog"][aria-label="Cuenta y preferencias"]')!, 'the account menu');
    assert.equal(server.to('POST /api/modules/profile').length, 0);
  });

  it('Topbar expone Asistente como icono, búsqueda, Te toca, Uso con porcentaje y Cuenta', async () => {
    let guideCalls = 0;
    let paletteCalls = 0;
    limits.value = [
      { type: 'five_hour', status: 'allowed', utilization: 0.42, resetsAt: NOW + 3_600_000, at: NOW },
      { type: 'seven_day', status: 'allowed_warning', utilization: 0.81, resetsAt: NOW + 86_400_000, at: NOW },
    ];
    sessions.value = [
      summaryOf({
        id: 's-ask',
        name: 'Aprobar borrador',
        projectPath: '/tmp/acme',
        asks: [{ id: 'ask-1', ask: 'permission', toolName: 'Write', input: { file_path: 'doc.md' }, rule: null, acceptEdits: true, createdAt: NOW - 5_000 }],
      }),
    ];
    appState.value = stateOf({
      lang: 'es',
      theme: 'light',
      modules: devModules,
      brand: {
        name: 'Acme Studio',
        logoSvg: '<svg viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="5"/></svg>',
      },
      capabilities: { openLocal: true, close: true },
    });

    await act(async () => {
      render(h(Topbar, { onOpenGuide: () => { guideCalls++; }, onOpenPalette: () => { paletteCalls++; } }), box);
    });
    await settle(2);

    assert.match(text(box.querySelector('.bt-brand-btn')), /Acme Studio/);
    assert.ok(box.querySelector('.bt-brand-logo svg'));

    const assistantBtn = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === 'Guía');
    assert.ok(assistantBtn, 'Botón permanente Asistente presente');
    assert.equal(text(assistantBtn), '', 'the assistant is an icon with its accessible name');
    await act(async () => {
      assistantBtn.click();
    });
    assert.equal(guideCalls, 1);

    const searchTrigger = box.querySelector<HTMLButtonElement>('.bt-search-trigger');
    assert.ok(searchTrigger, 'Disparador ⌘K presente');
    await act(async () => {
      searchTrigger.click();
    });
    assert.equal(paletteCalls, 1);

    // Bell popover (Te toca)
    const bellBtn = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? '').includes('Te toca'));
    assert.ok(bellBtn);
    await act(async () => {
      bellBtn.click();
    });
    await settle(2);
    const turnDialog = box.querySelector('[role="dialog"][aria-label="Te toca"]');
    assert.ok(turnDialog);
    assert.match(text(turnDialog), /Aprobar borrador/);
    assert.ok(turnDialog.querySelector('a[href="#/your-turn"]'));

    // Usage, with its percentage, to the left of the account icon.
    const usageBtn = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith('Uso'));
    assert.ok(usageBtn, 'Uso is back in the top bar');
    assert.match(text(usageBtn!), /42\s*%/, 'the percentage stays on the icon');

    // Account popover
    const accountBtn = box.querySelector<HTMLButtonElement>('button[aria-label="Cuenta y preferencias"]');
    assert.ok(usageBtn!.compareDocumentPosition(accountBtn!) & Node.DOCUMENT_POSITION_FOLLOWING, 'Uso sits to the left of the account icon');
    assert.ok(accountBtn);
    await act(async () => {
      accountBtn.click();
    });
    await settle(2);
    const accountDialog = box.querySelector('[role="dialog"][aria-label="Cuenta y preferencias"]');
    assert.ok(accountDialog);
    assert.equal(accountDialog.querySelector('a[href="#/design"]'), null, 'the design scheme lives in Ajustes › Apariencia');
    assert.ok(accountDialog.querySelector('a[href="#/settings"]'));
    assert.ok(accountDialog.querySelector('a[href="#/status"]'));
    assert.match(text(accountDialog), /Cerrar Battuta/);
  });

  it('the account button carries the number of problems', async () => {
    await act(async () => {
      render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box);
    });
    await settle(2);
    const account = () => box.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"][aria-label^="Cuenta y preferencias"]')!;
    assert.equal(account().getAttribute('aria-label'), 'Cuenta y preferencias', 'no problems: the plain name');
    assert.equal(account().querySelector('.ds-topbar-count'), null, 'no problems: no mark');

    await act(async () => {
      appState.value = { ...appState.value!, sessionsDamage: { copy: '/tmp/copy', at: NOW }, dataAside: { sessions: 1, routines: 0 } };
    });
    await settle(2);
    assert.equal(account().getAttribute('aria-label'), 'Cuenta y preferencias · 2 avisos');
    assert.equal(text(account().querySelector('.ds-topbar-count')), '2');

    await act(async () => {
      appState.value = { ...appState.value!, dataAside: undefined };
    });
    await settle(2);
    assert.equal(account().getAttribute('aria-label'), 'Cuenta y preferencias · 1 aviso');
  });

  it('a new version is announced outside the account menu', async () => {
    const { release } = await import('../web/src/release.ts');
    release.value = {
      mode: 'app', enabled: true, off: null, running: '1.0.0', checkedAt: NOW, checking: false, result: 'found',
      available: { version: '1.2.0', date: '2026-11-20', notes: { es: '', en: '' }, url: 'https://example.invalid/r', action: 'update' },
      dismissed: null,
    } as never;
    try {
      await act(async () => {
        appState.value = { ...appState.value!, dataAside: { sessions: 1, routines: 0 } };
        render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box);
      });
      await settle(2);
      const account = box.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"][aria-label^="Cuenta y preferencias"]')!;
      assert.equal(account.getAttribute('aria-label'), 'Cuenta y preferencias · 1 aviso · Battuta 1.2.0 disponible', 'the gear says both');
      assert.ok(account.querySelector('.ds-topbar-marker'), 'a visible mark on the gear, without opening the menu');

      await act(async () => {
        account.click();
      });
      await settle(2);
      const menu = box.querySelector('[role="dialog"][aria-label="Cuenta y preferencias"]')!;
      const entry = menu.querySelector<HTMLAnchorElement>('a[href="#/settings/about"]');
      assert.ok(entry, 'and its entry in the menu');
      assert.match(text(entry), /Battuta 1\.2\.0 disponible/);
    } finally {
      release.value = null;
    }
  });

  it('NavRail es navegación pura sin árboles de sesiones ni rutas p.path visibles, respetando isOn(...)', async () => {
    projects.value = [
      { id: 'p-space', path: '/Users/demo/MiEspacio', name: 'Mi Espacio', exists: true, hidden: false, starred: false, space: true, worktrees: [], transcripts: 2, lastActivity: NOW - 1000 },
      { id: 'p-secret', path: '/Users/demo/clientes/acme-corp-secret-path', name: 'Acme Corp', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 5, lastActivity: NOW - 2000 },
    ] satisfies ProjectView[];
    sessions.value = [
      summaryOf({ id: 'root-1', name: 'Sesión raíz oculta en rail', projectPath: '/Users/demo/clientes/acme-corp-secret-path', state: 'running', status: 'open' }),
      summaryOf({ id: 'child-1', name: 'Subsesión hija prohibida', parentId: 'root-1', projectPath: '/Users/demo/clientes/acme-corp-secret-path', state: 'idle', status: 'open' }),
    ];

    let toggled = 0;
    await act(async () => {
      render(h(NavRail, { collapsed: false, onToggle: () => { toggled++; } }), box);
    });
    await settle(2);

    const rail = box.querySelector<HTMLElement>('aside.bt-rail');
    assert.ok(rail);
    assert.equal(rail.style.width, '216px');

    const fullText = text(rail);
    assert.match(fullText, /Nueva sesión/);
    assert.match(fullText, /Te toca/);
    assert.match(fullText, /Entregables/);
    assert.match(fullText, /Automatizar/);
    assert.match(fullText, /Mi Espacio/);
    assert.match(fullText, /Acme Corp/);
    assert.match(fullText, /Proyectos/);
    assert.doesNotMatch(fullText, /Añadir proyecto/);
    assert.doesNotMatch(fullText, /\bUso\b|\bAjustes\b|\bEstado\b/);

    // Zero session trees & zero p.path visible
    assert.doesNotMatch(fullText, /Sesión raíz oculta en rail/);
    assert.doesNotMatch(fullText, /Subsesión hija prohibida/);
    assert.doesNotMatch(fullText, /acme-corp-secret-path/);
    assert.doesNotMatch(fullText, /\/Users\/demo/);
    assert.equal(rail.querySelectorAll('.rail-session, .rail-children').length, 0);
    for (const el of rail.querySelectorAll('*')) {
      assert.ok(!(el.getAttribute('title') ?? '').includes('/Users/demo'), 'Sin rutas absolutas en title');
    }

    // Folded state + module filtering
    appState.value = stateOf({
      modules: { profile: 'custom', start: 'office', on: ['sessions', 'yourTurn', 'projects'], ask: false },
    });
    await act(async () => {
      render(h(NavRail, { collapsed: true, onToggle: () => { toggled++; } }), box);
    });
    await settle(2);

    assert.equal(rail.style.width, '56px');
    assert.doesNotMatch(text(rail), /Entregables/);
    assert.doesNotMatch(text(rail), /Automatizar/);

    const toggleBtn = rail.querySelector<HTMLButtonElement>('button[aria-label="Desplegar la barra"]');
    assert.ok(toggleBtn);
    await act(async () => {
      toggleBtn.click();
    });
    assert.equal(toggled, 1);
  });

  it('WorkspaceSplit cumple invariante anti-4-columnas, muestra texto solo en pestaña activa y restaura inbox con ☰ o ×', async () => {
    const workTabs = [
      { id: 'document' as const, label: 'Entregables', icon: 'deliverables' as const },
      { id: 'files' as const, label: 'Ficheros', icon: 'folder' as const },
      { id: 'git' as const, label: 'Versiones', icon: 'git-branch' as const },
    ];

    function Harness() {
      const [activeWork, setActiveWork] = useState<'document' | 'files' | 'git' | null>('document');
      const [fullscreen, setFullscreen] = useState(false);
      return h(WorkspaceSplit, {
        inbox: h('div', { 'data-testid': 'inbox-slot' }, 'Lista Te toca'),
        work: h('div', { 'data-testid': 'work-slot' }, `Lienzo: ${activeWork}`),
        chat: h('div', { 'data-testid': 'chat-slot' }, 'Chat estable'),
        workTabs,
        activeWork,
        onSelectWork: (t) => setActiveWork(t as 'document' | 'files' | 'git'),
        onCloseWork: () => { setActiveWork(null); setFullscreen(false); },
        fullscreen,
        onToggleFullscreen: () => setFullscreen((v) => !v),
      });
    }

    await act(async () => {
      render(h(Harness, {}), box);
    });
    await settle(2);

    // State B: activeWork="document" -> inbox unmounted, work + chat mounted
    assert.equal(box.querySelector('[data-testid="inbox-slot"]'), null, 'inbox desmontado con work abierto');
    assert.ok(box.querySelector('[data-testid="work-slot"]'), 'work montado');
    assert.ok(box.querySelector('[data-testid="chat-slot"]'), 'chat montado a la derecha');

    const tabs = [...box.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    assert.equal(tabs.length, 3);
    assert.equal(tabs[0]!.getAttribute('aria-selected'), 'true');
    assert.equal(text(tabs[0]), 'Entregables', 'pestaña activa muestra texto');
    assert.equal(text(tabs[1]), '', 'pestaña inactiva es solo icono');
    assert.equal(tabs[1]!.getAttribute('data-tip'), 'Ficheros', 'pestaña inactiva tiene data-tip');
    // The tooltip layer floats above the scroll container: no native title on top of it.
    assert.equal(tabs[1]!.getAttribute('title'), null, 'sin un segundo tooltip nativo');
    assert.equal(tabs[1]!.getAttribute('aria-label'), 'Ficheros', 'su nombre');
    assert.equal(text(tabs[2]), '', 'tercera pestaña inactiva es solo icono');
    assert.equal(tabs[2]!.getAttribute('data-tip'), 'Versiones');
    assert.equal(tabs[2]!.getAttribute('title'), null);

    // Toggle 100% fullscreen -> hides chat
    const fullBtn = box.querySelector<HTMLButtonElement>('button[aria-label="Ampliar 100%"]');
    assert.ok(fullBtn);
    await act(async () => {
      fullBtn.click();
    });
    await settle(2);
    assert.equal(box.querySelector('[data-testid="chat-slot"]'), null, 'chat oculto en modo 100%');
    assert.ok(box.querySelector('[data-testid="work-slot"]'));

    // Click ☰ restores inbox and keeps chat
    const backBtn = box.querySelector<HTMLButtonElement>('button[aria-label="Volver a Te toca"]');
    assert.ok(backBtn);
    await act(async () => {
      backBtn.click();
    });
    await settle(2);
    assert.ok(box.querySelector('[data-testid="inbox-slot"]'), 'inbox restaurado con ☰');
    assert.equal(box.querySelector('[data-testid="work-slot"]'), null, 'work desmontado al cerrar');
    assert.ok(box.querySelector('[data-testid="chat-slot"]'), 'chat se mantiene a la derecha');

    // Unmount and mount a fresh Harness to test the × close button as well
    await act(async () => {
      render(null, box);
      render(h(Harness, {}), box);
    });
    await settle(2);
    const closeBtn = box.querySelector<HTMLButtonElement>('button[aria-label="Cerrar panel"]');
    assert.ok(closeBtn);
    await act(async () => {
      closeBtn.click();
    });
    await settle(2);
    assert.ok(box.querySelector('[data-testid="inbox-slot"]'), 'inbox restaurado con ×');
    assert.equal(box.querySelector('[data-testid="work-slot"]'), null);
    assert.ok(box.querySelector('[data-testid="chat-slot"]'));

    // Also verify background tasks alone trigger En marcha pill, and canClose()=false hides Cerrar Battuta
    sessions.value = [
      summaryOf({
        id: 's-bg-only',
        name: 'Sesión ociosa con tarea',
        state: 'idle',
        status: 'open',
        tasks: [{ id: 'bg-1', description: 'Compilar índice', startedAt: NOW - 10_000 }],
      }),
    ];
    appState.value = stateOf({
      lang: 'es',
      theme: 'light',
      modules: devModules,
      capabilities: { openLocal: true, close: false },
    });
    await act(async () => {
      render(null, box);
      render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box);
    });
    await settle(2);
    assert.ok(box.querySelector('.bt-topbar-running'), 'En marcha visible con solo tareas en segundo plano');
    const accountBtn2 = box.querySelector<HTMLButtonElement>('button[aria-label="Cuenta y preferencias"]');
    assert.ok(accountBtn2);
    await act(async () => {
      accountBtn2.click();
    });
    await settle(2);
    const accountDialog2 = box.querySelector('[role="dialog"][aria-label="Cuenta y preferencias"]');
    assert.ok(accountDialog2);
    assert.doesNotMatch(text(accountDialog2), /Cerrar Battuta/, 'Cerrar Battuta oculto si canClose() === false');
  });

  it('DetailsDrawer muestra coste, contexto %, asistente/modelo, árbol coordinadora/hijas y tareas con ×', async () => {
    const parent = summaryOf({ id: 'p-coord', name: 'Coordinadora Central', state: 'running', status: 'open' });
    const current = summaryOf({
      id: 's-cur',
      name: 'Análisis financiero',
      parentId: 'p-coord',
      assistant: 'claude-code',
      modelRef: 'claude/sonnet-4-6',
      totalCostUsd: 0.42,
      lastTurnCostUsd: 0.08,
      tasks: [{ id: 'bg-9', description: 'Indexando anexos', startedAt: NOW - 45_000 }],
    });
    const child = summaryOf({ id: 'c-sub', name: 'Subtarea tablas', parentId: 's-cur', state: 'idle', status: 'open' });
    sessions.value = [parent, current, child];

    let closed = 0;
    await act(async () => {
      render(h(DetailsDrawer, { session: current, open: true, onClose: () => { closed++; } }), box);
    });
    await settle(4);

    const drawer = box.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]');
    assert.ok(drawer);
    assert.equal(drawer.style.width, '320px');

    const body = text(drawer);
    assert.match(body, /0,42\s*\$|0\.42/);
    assert.match(body, /32\s*%/);
    assert.match(body, /Claude Code/);
    assert.match(body, /Coordinadora Central/);
    assert.match(body, /Subtarea tablas/);
    assert.match(body, /Indexando anexos/);

    const stopTaskBtn = drawer.querySelector<HTMLButtonElement>('button[aria-label*="Parar este trabajo"]');
    assert.ok(stopTaskBtn);
    await act(async () => {
      stopTaskBtn.click();
    });
    await settle(2);
    assert.equal(server.to('POST /api/sessions/s-cur/tasks/bg-9/stop').length, 1);

    const closeBtn = drawer.querySelector<HTMLButtonElement>('.ds-drawer-head button');
    assert.ok(closeBtn);
    await act(async () => {
      closeBtn.click();
    });
    assert.equal(closed, 1);
  });

  it('MobileBar muestra Te toca, Sesiones, +, Entregables y Más con acciones adicionales (Proyectos, en Más)', async () => {
    let guideCalls = 0;
    await act(async () => {
      render(h(MobileBar, { onOpenGuide: () => { guideCalls++; } }), box);
    });
    await settle(2);

    const nav = box.querySelector('nav.bt-mobile-bar');
    assert.ok(nav);
    const items = [...nav.querySelectorAll('.bt-mobile-item')].map((i) => text(i)).filter(Boolean);
    assert.deepEqual(items, ['Te toca', 'Sesiones', 'Entregables', 'Más'], 'Sesiones in the place of Proyectos');
    const sessionsBtn = [...nav.querySelectorAll<HTMLButtonElement>('.bt-mobile-item')].find((b) => text(b) === 'Sesiones')!;
    await act(async () => { sessionsBtn.click(); });
    assert.equal(location.hash, '#/sessions');
    // Icons of 20 px, as the rail's.
    assert.deepEqual([...nav.querySelectorAll('.bt-mobile-item')].map((i) => i.querySelector('svg')?.getAttribute('width')), ['20', '20', '20', '20', '20']);

    // «+»: a menu with a new session and the Asistente (the phone's header has no room for it).
    const plusBtn = nav.querySelector<HTMLButtonElement>('button[aria-label="Nueva sesión o Guía"]');
    assert.ok(plusBtn);
    assert.equal(plusBtn.getAttribute('aria-haspopup'), 'menu');
    assert.ok(plusBtn.querySelector('.ds-ai-spark'), 'it starts a session: the AI rule’s ✦');
    await act(async () => {
      plusBtn.click();
    });
    await settle(2);
    const plusMenu = box.querySelector('[role="menu"][aria-label="Nueva sesión o Guía"]');
    assert.ok(plusMenu);
    assert.deepEqual([...plusMenu.querySelectorAll('[role="menuitem"]')].map((b) => text(b)), ['Nueva sesión', 'Guía']);
    await act(async () => {
      [...plusMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')][1]!.click();
    });
    assert.equal(guideCalls, 1);
    assert.equal(box.querySelector('[role="menu"][aria-label="Nueva sesión o Guía"]'), null, 'closed after the choice');

    const moreBtn = [...nav.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b).includes('Más'));
    assert.ok(moreBtn);
    await act(async () => {
      moreBtn.click();
    });
    await settle(2);

    const menu = box.querySelector('[role="dialog"][aria-label="Más"]');
    assert.ok(menu);
    assert.equal([...menu.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b).includes('Asistente')), undefined, 'the Guía moved to «+»');
    assert.equal([...menu.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b).includes('En marcha')), undefined, 'En marcha is Sesiones now');
    const projectsRow = [...menu.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Proyectos');
    assert.ok(projectsRow, 'the projects, in «Más»');
    await act(async () => { projectsRow!.click(); });
    assert.equal(location.hash, '#/projects');
  });

  it('NavRail shows Correo with its unread count, in both profiles', async () => {
    const tr = t.value;
    const { mailUnread } = await import('../web/src/mail.ts');
    server.routes['GET /api/mail/inbox'] = { unread: 2 } as never;
    const withMail = (base: ModulesView) => stateOf({
      lang: 'es', theme: 'light',
      modules: { ...base, on: [...base.on, 'mail'] },
      capabilities: { openLocal: true, close: true },
      ui: { sidebar: { collapsed: false, width: 216 }, context: { width: 280 }, skin: { id: 'warm' } },
    });
    try {
      for (const base of [devModules, officeModules]) {
        appState.value = withMail(base);
        mailUnread.value = 0;
        await act(async () => { render(h(NavRail, { collapsed: false, onToggle() {} }), box); });
        await until(() => mailUnread.value === 2, 'the rail reads the unread count itself');
        await settle(2);
        const mail = [...box.querySelectorAll<HTMLButtonElement>('.bt-rail-item')].find((b) => text(b.querySelector('.bt-rail-item-label')) === tr('mail.tab'))!;
        assert.ok(mail, 'Correo, in the rail');
        assert.equal(mail.getAttribute('aria-label'), tr('mail.navUnread', { n: 2 }));
        assert.ok(mail.getAttribute('aria-label')!.includes(tr('mail.tab')), 'the visible name stays in its accessible name');
        assert.equal(text(mail.querySelector('.bt-rail-count')), '2');
        await act(async () => { mail.click(); });
        assert.equal(location.hash, '#/mail');
        // Folded, the tip says the same as the accessible name.
        await act(async () => { render(null, box); render(h(NavRail, { collapsed: true, onToggle() {} }), box); });
        await settle(2);
        const folded = [...box.querySelectorAll<HTMLButtonElement>('.bt-rail-item')]
          .find((b) => b.getAttribute('aria-label') === tr('mail.navUnread', { n: 2 }))!;
        assert.ok(folded, 'Correo, folded');
        assert.equal(folded.getAttribute('data-tip'), tr('mail.navUnread', { n: 2 }));
        await act(async () => { render(null, box); });
      }
    } finally {
      mailUnread.value = 0;
    }
  });

  it('MobileBar: with mail on, Correo takes Deliverables’ place and Deliverables goes to Más; with it off, Deliverables returns', async () => {
    const tr = t.value;
    const { mailUnread } = await import('../web/src/mail.ts');
    server.routes['GET /api/mail/inbox'] = { unread: 3 } as never;
    const withMail = stateOf({
      lang: 'es',
      theme: 'light',
      modules: { ...devModules, on: [...devModules.on, 'mail'] },
      capabilities: { openLocal: true, close: true },
      ui: { sidebar: { collapsed: false, width: 216 }, context: { width: 280 }, skin: { id: 'warm' } },
    });
    const withoutMail = stateOf({
      lang: 'es',
      theme: 'light',
      modules: devModules,
      capabilities: { openLocal: true, close: true },
      ui: { sidebar: { collapsed: false, width: 216 }, context: { width: 280 }, skin: { id: 'warm' } },
    });
    try {
      appState.value = withMail;
      mailUnread.value = 0;
      await act(async () => { render(h(MobileBar, { onOpenGuide() {} }), box); });
      await until(() => mailUnread.value === 3, 'the bar reads the unread count itself');
      await settle(2);
      const nav = box.querySelector('nav.bt-mobile-bar')!;
      const labels = (bar: Element): string[] => [...bar.querySelectorAll('.bt-mobile-item')]
        .map((i) => [...i.querySelectorAll('span')].filter((s) => !s.classList.contains('bt-mobile-count')).map((s) => text(s)).join(''))
        .filter(Boolean);
      assert.deepEqual(labels(nav), ['Te toca', 'Sesiones', 'Correo', 'Más']);
      const mail = [...nav.querySelectorAll<HTMLButtonElement>('.bt-mobile-item')].find((b) => text(b.querySelector('span')) === 'Correo')!;
      assert.equal(mail.getAttribute('aria-label'), tr('mail.navUnread', { n: 3 }));
      assert.ok(mail.getAttribute('aria-label')!.includes(tr('mail.tab')), 'the visible name stays in its accessible name');
      assert.equal(text(mail.querySelector('.bt-mobile-count')), '3');
      await act(async () => { mail.click(); });
      assert.equal(location.hash, '#/mail');
      const more = [...nav.querySelectorAll<HTMLButtonElement>('.bt-mobile-item')].find((b) => text(b) === 'Más')!;
      await act(async () => { more.click(); });
      await settle(2);
      const menu = box.querySelector('[role="dialog"][aria-label="Más"]')!;
      const deliverables = [...menu.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('rail.deliverables'))!;
      assert.ok(deliverables, 'Deliverables, in Más');
      await act(async () => { deliverables.click(); });
      assert.equal(location.hash, '#/deliverables');

      appState.value = withoutMail;
      mailUnread.value = 0;
      await act(async () => { render(null, box); render(h(MobileBar, { onOpenGuide() {} }), box); });
      await settle(2);
      const navWithout = box.querySelector('nav.bt-mobile-bar')!;
      assert.deepEqual(labels(navWithout), ['Te toca', 'Sesiones', 'Entregables', 'Más']);
      const moreWithout = [...navWithout.querySelectorAll<HTMLButtonElement>('.bt-mobile-item')].find((b) => text(b) === 'Más')!;
      await act(async () => { moreWithout.click(); });
      await settle(2);
      const menuWithout = box.querySelector('[role="dialog"][aria-label="Más"]')!;
      assert.equal([...menuWithout.querySelectorAll<HTMLButtonElement>('button')].some((b) => text(b) === tr('rail.deliverables')), false, 'not repeated in Más');
    } finally {
      mailUnread.value = 0;
    }
  });

  it('MobileBar marks Más and the open row once; the design scheme leaves Más and counts as Ajustes', async () => {
    await settle(2);
    location.hash = '#/projects';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await settle(2);
    assert.equal(route.value, 'projects');
    routeId.value = null;
    await act(async () => { render(h(MobileBar, { onOpenGuide: () => {} }), box); });
    await settle(2);
    const more = [...box.querySelectorAll<HTMLButtonElement>('.bt-mobile-item')].find((b) => text(b) === 'Más')!;
    assert.ok(more.classList.contains('is-active'), 'Más is marked while a destination of its menu is on screen');
    assert.equal(more.getAttribute('aria-current'), 'page');
    await act(async () => { more.click(); });
    await settle(2);
    assert.equal(more.getAttribute('aria-current'), null, 'the open row is the current item');
    const menu = box.querySelector('[role="dialog"][aria-label="Más"]')!;
    const projectsRow = [...menu.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Proyectos')!;
    assert.ok(projectsRow.classList.contains('is-active'));
    assert.equal(projectsRow.getAttribute('aria-current'), 'page');
    assert.equal([...menu.querySelectorAll('[aria-current="page"]')].length, 1, 'one destination, not two');
    assert.equal(text(menu).includes('Esquema de diseño'), false, 'the design scheme lives in Ajustes › Apariencia');

    await act(async () => { render(null, box); });
    location.hash = '#/design';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await settle(2);
    assert.equal(route.value, 'design');
    await act(async () => { render(h(MobileBar, { onOpenGuide: () => {} }), box); });
    await settle(2);
    const moreDesign = [...box.querySelectorAll<HTMLButtonElement>('.bt-mobile-item')].find((b) => text(b) === 'Más')!;
    assert.ok(moreDesign.classList.contains('is-active'));
    await act(async () => { moreDesign.click(); });
    await settle(2);
    const designMenu = box.querySelector('[role="dialog"][aria-label="Más"]')!;
    const settingsRow = [...designMenu.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Ajustes')!;
    assert.equal(settingsRow.getAttribute('aria-current'), 'page', 'the design scheme is Ajustes › Apariencia');
  });

  it('Topbar Te toca clasifica cards stopped fallidas/denegadas/rutinas, muestra ítems sin chat, abre trials en automatizar y evita doble envío en Permitir una vez', async () => {
    const answerDeferred = later<Record<string, never>>();
    server.routes['POST /api/sessions/*'] = (c: Call) => {
      if (c.path.endsWith('/asks/ask-perm')) return answerDeferred.promise;
      return {};
    };

    sessions.value = [
      summaryOf({
        id: 's-fail',
        name: 'Turno fallido',
        projectPath: '/tmp/p',
        unseen: true,
        lastTurnOk: false,
        updatedAt: NOW - 10_000,
      }),
      summaryOf({
        id: 's-denied',
        name: 'Turno denegado',
        projectPath: '/tmp/p',
        unseen: true,
        lastTurnOk: false,
        lastTurnDenied: true,
        updatedAt: NOW - 8_000,
      }),
      summaryOf({
        id: 's-routine-fail',
        name: 'Rutina rota',
        projectPath: '/tmp/p',
        origin: 'routine',
        unseen: true,
        lastTurnOk: false,
        updatedAt: NOW - 6_000,
      }),
      summaryOf({
        id: 's-perm',
        name: 'Ejecutar comando',
        projectPath: '/tmp/p',
        asks: [{ id: 'ask-perm', ask: 'permission', toolName: 'Bash', input: { command: 'rm -rf build' }, rule: null, acceptEdits: false, createdAt: NOW - 4_000 }],
      }),
    ];
    trialSessions.value = {
      's-trial': summaryOf({
        id: 's-trial',
        name: 'Prueba borrador',
        projectPath: '/tmp/p',
        automation: { kind: 'routine', role: 'trial', sessionId: 'coord-99', trialId: 'tr-1' },
        asks: [{ id: 'ask-trial', ask: 'question', toolName: 'AskUserQuestion', input: { questions: [{ question: '¿Confirmar?' }] }, rule: null, acceptEdits: false, createdAt: NOW - 2_000 }],
      }),
    };

    await act(async () => {
      render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box);
    });
    await settle(2);

    const bellBtn = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? '').includes('Te toca'));
    assert.ok(bellBtn);
    await act(async () => {
      bellBtn.click();
    });
    await settle(2);

    const turnDialog = box.querySelector('[role="dialog"][aria-label="Te toca"]');
    assert.ok(turnDialog);
    const popText = text(turnDialog);
    assert.match(popText, /Falló/);
    assert.match(popText, /Permiso denegado/);
    assert.match(popText, /Rutina que falló/);
    assert.doesNotMatch(popText, /Terminó/);
    assert.match(popText, /rm -rf build/, 'muestra el objetivo de la orden antes de aprobar');

    const allowBtn = [...turnDialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Permitir una vez');
    assert.ok(allowBtn);
    await act(async () => {
      allowBtn.click();
      allowBtn.click();
    });
    await settle(2);
    assert.equal(allowBtn.disabled, true, 'deshabilitado mientras responde');
    assert.equal(server.to('POST /api/sessions/s-perm/asks/ask-perm').length, 1, 'evita doble envío mientras está en curso');

    answerDeferred.resolve({});
    await settle(3);

    const trialBtn = [...turnDialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Prueba borrador');
    assert.ok(trialBtn);
    await act(async () => {
      trialBtn.click();
    });
    await settle(2);
    assert.equal(location.hash, '#/session/coord-99/automate');

    // Non-session counts.yourTurn > 0 (e.g. script routine run without sessionId)
    sessions.value = [];
    trialSessions.value = {};
    routinesView.value = {
      routines: [],
      scheduled: [],
      proposals: [],
      attention: [{ id: 'run-script-1', routineId: 'r-1', at: NOW - 1000, status: 'failed', recovered: false, seen: false }],
    };

    await act(async () => {
      render(null, box);
      render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box);
    });
    await settle(2);

    const bellBtn2 = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? '').includes('Te toca'));
    assert.ok(bellBtn2);
    assert.match(text(bellBtn2), /1/);
    await act(async () => {
      bellBtn2.click();
    });
    await settle(2);

    const turnDialog2 = box.querySelector('[role="dialog"][aria-label="Te toca"]');
    assert.ok(turnDialog2);
    assert.doesNotMatch(text(turnDialog2), /Nada te espera/);
    assert.match(text(turnDialog2), /Te espera 1 cosa en Te toca/);
    assert.ok(turnDialog2.querySelector('a[href="#/your-turn"]'));
  });

  it('DetailsDrawer mantiene contexto % visible sin parpadear a — al actualizar updatedAt y NavRail plegado añade title sin rutas', async () => {
    const delayedCtx = later<{ context: { used: number; max: number; percent: number } }>();
    let ctxCalls = 0;
    server.routes['GET /api/sessions/*'] = (c: Call) => {
      if (c.path.endsWith('/context')) {
        ctxCalls++;
        return ctxCalls === 1 ? { context: { used: 32000, max: 100000, percent: 32 } } : delayedCtx.promise;
      }
      return {};
    };

    const s1 = summaryOf({ id: 's-ctx', name: 'Sesión contexto', state: 'idle', status: 'open', updatedAt: NOW - 5000 });
    sessions.value = [s1];

    await act(async () => {
      render(h(DetailsDrawer, { session: s1, open: true, onClose: () => {} }), box);
    });
    await settle(4);
    assert.match(text(box), /32\s*%/);

    // Bump updatedAt: previous 32% must remain visible while second request is pending
    const s1Updated = { ...s1, updatedAt: NOW };
    await act(async () => {
      render(h(DetailsDrawer, { session: s1Updated, open: true, onClose: () => {} }), box);
    });
    await settle(2);
    assert.match(text(box), /32\s*%/, 'no parpadea a — mientras refresca');

    delayedCtx.resolve({ context: { used: 55000, max: 100000, percent: 55 } });
    await settle(4);
    assert.match(text(box), /55\s*%/);

    // Collapsed NavRail: each project's tooltip (the layer's, opening to the right) and name, without leaking p.path
    projects.value = [
      { id: 'p-1', path: '/Users/demo/secret/alpha', name: 'Proyecto Alpha', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 1, lastActivity: Date.now() },
    ];
    await act(async () => {
      render(null, box);
      render(h(NavRail, { collapsed: true, onToggle: () => {} }), box);
    });
    await settle(2);

    const alphaBtn = [...box.querySelectorAll<HTMLButtonElement>('.bt-rail-projects button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith('Proyecto Alpha'));
    assert.ok(alphaBtn);
    assert.equal(alphaBtn.getAttribute('data-tip'), 'Proyecto Alpha · fijada');
    assert.equal(alphaBtn.getAttribute('title'), null, 'no native tooltip on top of the layer');
    assert.equal(alphaBtn.closest('[data-tip-side]')?.getAttribute('data-tip-side'), 'right', 'its tooltip opens to the right');
    assert.ok(!(alphaBtn.getAttribute('aria-label') ?? '').includes('/Users/demo'));
  });
});
