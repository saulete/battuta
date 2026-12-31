import { readFileSync } from 'node:fs';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES, type Call, type Routes } from './web-dom.ts';
import { until } from './until.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { CommandOption, ProjectView, SessionSummary } from '../src/shared/api.ts';
import { pageCapabilities, type AssistantId } from '../src/shared/assistants.ts';

const ALL_MODULES = MODULES.map((m) => m.id);
const DEV_MODULES = { profile: 'development' as const, start: 'development' as const, on: ALL_MODULES, ask: false };

const SESSION_COMMANDS: CommandOption[] = [
  { name: 'battuta:kit-quote', title: 'Presupuesto', description: 'Prepara un presupuesto', argumentHint: '', group: 'recipe' },
  { name: 'battuta:resumen', description: 'Resume la semana', argumentHint: '', group: 'skill' },
  { name: 'compact', description: '', descriptionKey: 'commands.builtin.claude.compact', argumentHint: '', group: 'assistant' },
];

const TEST_CATALOG = {
  models: [
    { value: 'default', displayName: 'Default', description: 'Sonnet 4.5 · Balanced', efforts: ['low', 'medium', 'high'], auto: true },
    { value: 'opus-4-6', displayName: 'Opus 4.6', description: 'Most capable', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], auto: true },
    { value: 'sonnet-4-6', displayName: 'Sonnet 4.6', description: 'Fast and smart', efforts: ['low', 'medium', 'high'], auto: true },
    { value: 'sonnet-x', displayName: 'Sonnet 4.7', description: 'Extended reasoning', efforts: ['low', 'medium', 'high', 'xhigh'], auto: true },
    { value: 'haiku-4-5', displayName: 'Haiku 4.5', description: 'Fastest', efforts: [], auto: false },
  ],
  account: null,
};

let server!: ReturnType<typeof fakeServer>;
let placementReply: { busyBy: string | null; existing: { path: string; branch: string | null }[]; git?: boolean } = {
  busyBy: null,
  existing: [],
  git: true,
};

function resetServer() {
  const noContent = () => undefined;
  const routes: Routes = {
    ...EMPTY_STATE_ROUTES,
    'GET /api/sessions/s1/commands': SESSION_COMMANDS,
    'GET /api/sessions/s1/context': { context: { used: 28_000, max: 100_000, percent: 28 } },
    'GET /api/sessions/s1/find': ['README.md', 'src/index.ts'],
    'POST /api/sessions/s1/messages': noContent,
    'POST /api/sessions/s1/interrupt': noContent,
    'POST /api/sessions/s1/model': noContent,
    'POST /api/sessions/s1/effort': noContent,
    'POST /api/sessions/s1/mode': noContent,
    'POST /api/drafts/s1': noContent,
    'POST /api/scheduled': { id: 'sched-1', sessionId: 's1', text: 'hola', at: Date.now() + 60_000, createdAt: Date.now(), attempts: 0 },
    'GET /api/projects/p1/placement': () => placementReply,
    'GET /api/projects/p1/commands': SESSION_COMMANDS,
    'GET /api/projects/p1/find': { files: ['docs/plan.md'], branches: [] },
    'POST /api/sessions': { id: 'created-1' },
    'GET /api/sessions/created-1': (c: Call) => ({
      summary: summaryOf({ id: 'created-1', name: 'Nueva sesión', projectPath: '/w/demo', cwd: '/w/demo' }),
      items: [],
      seq: 1,
      _q: c.path,
    }),
  };
  server = fakeServer(routes);
}

resetServer();

const { appState, t } = await import('../web/src/store.ts');
const { catalog, drafts, flushDraft } = await import('../web/src/catalog.ts');
const { defaults, setProviders } = await import('../web/src/models.ts');
const { sessions, projects, chats } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { useState } = await import('preact/hooks');
const { act } = await import('preact/test-utils');

const { EngineSelectors } = await import('../web/src/components/EngineSelectors.tsx');
const { Composer } = await import('../web/src/components/composer/Composer.tsx');
const { laterFor } = await import('../web/src/components/composer/session-state.ts');

const project: ProjectView = {
  id: 'p1',
  path: '/w/demo',
  name: 'Demo',
  exists: true,
  hidden: false,
  starred: false,
  worktrees: [],
  transcripts: 1,
  lastActivity: 1,
};

let box: HTMLDivElement;

beforeEach(() => {
  resetServer();
  placementReply = { busyBy: null, existing: [], git: true };
  box = document.createElement('div');
  document.body.append(box);
  catalog.value = TEST_CATALOG;
  drafts.value = {};
  chats.value = {};
  sessions.value = [];
  projects.value = [project];
  setProviders([]);
  defaults.value = { model: null, effort: null, ultracode: false, permissionMode: 'default', allowBypass: false, favorites: [] };
  appState.value = stateOf({
    lang: 'es',
    ready: ['claude-code'],
    modules: DEV_MODULES,
    capabilities: { openLocal: true },
  });
});

afterEach(async () => {
  // A box that typed text saves its draft on a timer; wait for it so it lands before the next test resets the drafts.
  await flushDraft('s1');
  await act(async () => {
    render(null, box);
  });
  box.remove();
});

const flush = async (rounds = 4) => {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await settle();
    });
  }
};

const click = async (el: Element) => {
  await act(async () => {
    (el as HTMLElement).click();
  });
  await flush(3);
};

const typeText = async (value: string) => {
  const ta = box.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => {
    ta.value = value;
    ta.setSelectionRange(value.length, value.length);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await flush(6);
};

/** A `matchMedia` whose queries can change while the page is drawn, as the window is resized. */
function changeableMedia(initial: Record<string, boolean>) {
  const was = globalThis.matchMedia;
  const listeners = new Map<string, Set<() => void>>();
  const values = new Map(Object.entries(initial));
  globalThis.matchMedia = ((q: string) => {
    const set = listeners.get(q) ?? new Set<() => void>();
    listeners.set(q, set);
    return {
      get matches() { return values.get(q) ?? false; },
      media: q,
      addEventListener(_: string, fn: () => void) { set.add(fn); },
      removeEventListener(_: string, fn: () => void) { set.delete(fn); },
      addListener(fn: () => void) { set.add(fn); },
      removeListener(fn: () => void) { set.delete(fn); },
      onchange: null,
      dispatchEvent: () => false,
    } as unknown as MediaQueryList;
  }) as typeof matchMedia;
  return {
    set(q: string, value: boolean) {
      values.set(q, value);
      for (const fn of listeners.get(q) ?? []) fn();
    },
    restore() { globalThis.matchMedia = was; },
  };
}

describe('Task 5 unified composers & EngineSelectors', () => {
  it('en una sesión el asistente no ocupa la fila: el nombre del modelo y la cabecera de su menú lo dicen', async () => {
    const baseSession: SessionSummary = summaryOf({
      id: 's1', name: 'Sesión activa', assistant: 'claude-code', modelRef: 'claude/opus-4-6', effort: 'high',
      permissionMode: 'default', state: 'idle', status: 'open',
    });
    const opencode = { on: true, allowed: true, why: 'allowed' as const, freeModels: true, ready: true };
    // With one assistant ready and with two: the session's row never shows the assistant selector.
    const readyLists: AssistantId[][] = [['claude-code'], ['claude-code', 'opencode']];
    for (const ready of readyLists) {
      appState.value = stateOf({ lang: 'es', ready, opencode });
      await act(async () => { render(null, box); render(h(Composer, { mode: 'session', session: baseSession, splitNarrow: false }), box); });
      await flush();
      assert.equal(box.querySelector('.bt-engine-btn'), null, `${ready.length} assistants: no assistant selector in the row`);
      const modelBtn = box.querySelector<HTMLButtonElement>('.bt-model-btn')!;
      assert.match(modelBtn.getAttribute('aria-label') ?? '', /Opus 4\.6 · alto · Claude Code$/, 'the model button still names the assistant');
      await click(modelBtn);
      const dialog = box.querySelector('[role="dialog"]')!;
      assert.ok([...dialog.querySelectorAll('.menu-assistant')].some((s) => text(s) === 'Claude Code'), 'the model menu says whose models these are');
    }

    // A closed session: the same row, active selectors.
    await act(async () => { render(null, box); render(h(Composer, { mode: 'session', session: { ...baseSession, state: 'closed', status: 'closed' }, splitNarrow: false }), box); });
    await flush();
    assert.equal(box.querySelector('.bt-engine-btn'), null, 'closed: no assistant selector either');
    assert.match(box.querySelector('.bt-model-btn')!.getAttribute('aria-label') ?? '', /Claude Code$/, 'closed: the model button still names the assistant');

    // The launch card keeps the model menu as it was: no assistant header there.
    await act(async () => { render(null, box); render(h(Composer, { mode: 'launch', project, fixedProject: true }), box); });
    await flush();
    await click(box.querySelector<HTMLButtonElement>('.bt-model-btn')!);
    const launchDialog = box.querySelector('[role="dialog"]')!;
    assert.equal(launchDialog.querySelector('.menu-assistant'), null, 'the launcher menu has no assistant header');
  });

  it('Selector combinado Modelo · Esfuerzo muestra esfuerzo + UC, no cierra al elegir modelo y oculta esfuerzo + apaga ultracode en modelo rápido', async () => {
    function Harness() {
      const [model, setModel] = useState<string | null>('claude/opus-4-6');
      const [effort, setEffort] = useState<string | null>('medium');
      const [ultracode, setUltracode] = useState(true);
      const [perm, setPerm] = useState('default');
      return h(EngineSelectors, {
        assistant: 'claude-code',
        model,
        effort,
        ultracode,
        permissionMode: perm,
        onModel: setModel,
        onEffort: setEffort,
        onUltracode: setUltracode,
        onPermission: setPerm,
      });
    }

    await act(async () => {
      render(h(Harness, {}), box);
    });
    await flush();

    const modelBtn = box.querySelector<HTMLButtonElement>('.bt-model-btn')!;
    assert.ok(modelBtn, 'Botón combinado de modelo');
    assert.match(text(modelBtn), /Opus 4\.6/i);
    assert.match(text(modelBtn), /medio/i);
    assert.match(text(modelBtn), /UC/);

    await click(modelBtn);
    const dialog = box.querySelector('[role="dialog"]');
    assert.ok(dialog, 'Abre popover combinado');
    assert.ok(dialog.matches('.ds-popover.bt-popover'), 'Popover de modelo expone .ds-popover.bt-popover');
    assert.ok(box.querySelector('.ds-popover.bt-popover .model-menu-body'), 'El selector CSS .bt-popover .model-menu-body coincide con el DOM');

    // El esfuerzo va bajo la búsqueda, fuera de la lista; los modelos, después
    const listEl = dialog.querySelector('.model-list')!;
    const effortSection = dialog.querySelector('.bt-effort-section')!;
    assert.ok(listEl && effortSection);
    assert.ok(
      Boolean(effortSection.compareDocumentPosition(listEl) & Node.DOCUMENT_POSITION_FOLLOWING),
      'Esfuerzo bajo la búsqueda, modelos después',
    );
    assert.equal(listEl.querySelector('.bt-effort-section'), null, 'Fuera de la lista');
    assert.ok(effortSection.querySelectorAll('[role="radio"]').length > 0, 'Muestra botones de esfuerzo');
    const ultraSwitch = effortSection.querySelector<HTMLButtonElement>('[role="switch"]');
    assert.ok(ultraSwitch && ultraSwitch.getAttribute('aria-checked') === 'true', 'Muestra switch Ultracode activo');

    // Elegir Sonnet 4.7 (soporta xhigh/ultracode) no cierra el popover y actualiza el botón manteniendo medio + UC
    const sonnet47Item = [...dialog.querySelectorAll<HTMLButtonElement>('.model-item')].find((b) => text(b).includes('Sonnet 4.7'));
    assert.ok(sonnet47Item);
    await click(sonnet47Item);
    assert.ok(box.querySelector('[role="dialog"]'), 'Elegir modelo NO cierra el popover');
    assert.match(text(modelBtn), /Sonnet 4\.7\s*·\s*medio/i);
    assert.match(text(modelBtn), /UC/, 'Mantiene insignia UC al seguir en un modelo compatible');

    // Cambiar esfuerzo directamente debajo dentro del mismo popover lo mantiene abierto
    const highRadio = [...box.querySelectorAll<HTMLButtonElement>('.bt-effort-section [role="radio"]')].find((b) => text(b) === t.value('effortShort.high'));
    assert.ok(highRadio);
    await click(highRadio);
    assert.ok(box.querySelector('[role="dialog"]'), 'Cambiar esfuerzo tampoco cierra el popover');
    assert.match(text(modelBtn), /Sonnet 4\.7\s*·\s*alto/i);

    // Elegir Sonnet 4.6 (sin xhigh) conserva esfuerzo alto y apaga Ultracode
    const sonnet46Item = [...box.querySelectorAll<HTMLButtonElement>('.model-item')].find((b) => text(b).includes('Sonnet 4.6'));
    assert.ok(sonnet46Item);
    await click(sonnet46Item);
    assert.ok(box.querySelector('[role="dialog"]'));
    assert.match(text(modelBtn), /Sonnet 4\.6\s*·\s*alto/i);
    assert.equal(box.querySelector('.bt-effort-section [role="switch"]'), null, 'Sin switch UC si el modelo no soporta xhigh');

    // Activar UC en Opus 4.6 y luego cambiar a Haiku 4.5 (sin niveles de esfuerzo) oculta esfuerzo y apaga ultracode
    const opusItem = [...box.querySelectorAll<HTMLButtonElement>('.model-item')].find((b) => text(b).includes('Opus 4.6'));
    assert.ok(opusItem);
    await click(opusItem);
    const haikuItem = [...box.querySelectorAll<HTMLButtonElement>('.model-item')].find((b) => text(b).includes('Haiku 4.5'));
    assert.ok(haikuItem);
    await click(haikuItem);
    const dialogAfter = box.querySelector('[role="dialog"]');
    assert.ok(dialogAfter, 'Sigue abierto tras elegir modelo sin esfuerzo');
    assert.equal(dialogAfter.querySelectorAll('.bt-effort-section [role="radio"]').length, 0, 'Oculta botones de esfuerzo en modelo sin soporte');
    assert.equal(dialogAfter.querySelector('[role="switch"]'), null, 'Apaga y oculta ultracode en modelo sin soporte');
    assert.doesNotMatch(text(modelBtn), /UC/, 'Insignia UC apagada');
    assert.doesNotMatch(text(modelBtn), /alto|medio/i, 'Sin esfuerzo en etiqueta cuando el modelo no lo soporta');

    // Menú de permisos respeta allowBypass=false y allowBypass=true
    defaults.value = { ...defaults.value, allowBypass: false };
    await flush();
    const permBtn = box.querySelector<HTMLButtonElement>('.bt-perm-btn')!;
    await click(permBtn);
    assert.equal(box.querySelectorAll('.mode-menu-body [role="menuitemradio"]').length, 3, 'Sin allowBypass ni auto solo ofrece 3 modos');
    assert.ok(box.querySelector('.mode-menu-body .mode-item.off'), 'Bypass se enseña en gris, con cómo activarlo');
    await click(permBtn);
    defaults.value = { ...defaults.value, allowBypass: true };
    await flush();
    await click(permBtn);
    assert.ok(box.querySelector('.ds-popover.bt-popover.bt-mode-popover .mode-menu-body'), 'El selector CSS .bt-popover .mode-menu-body coincide con el DOM');
    assert.equal(box.querySelectorAll('.mode-menu-body [role="menuitemradio"]').length, 4, 'Con allowBypass añade bypassPermissions');

    // Con modelo sin soporte de esfuerzo, EngineSelectors ignora appliedEffort heredado
    await act(async () => {
      render(null, box);
      render(h(EngineSelectors, {
        assistant: 'claude-code',
        model: 'claude/haiku-4-5',
        effort: null,
        ultracode: false,
        permissionMode: 'default',
        appliedEffort: 'high',
        onModel: () => {},
        onEffort: () => {},
        onUltracode: () => {},
        onPermission: () => {},
      }), box);
    });
    await flush();
    assert.doesNotMatch(text(box.querySelector('.bt-model-btn')!), /alto|medio/i, 'EngineSelectors ignora appliedEffort en modelos sin soporte de esfuerzo');
  });

  it('ultracode aparece por la tabla de capacidades, no por el nombre del asistente', async () => {
    const third = 'third' as AssistantId;
    const caps = (ultracode: boolean) => ({
      ...pageCapabilities(),
      [third]: { ...pageCapabilities()['claude-code'], ultracode },
    });
    function Harness() {
      return h(EngineSelectors, {
        assistant: third,
        model: 'claude/opus-4-6',
        effort: 'high',
        ultracode: true,
        permissionMode: 'default',
        onModel: () => {},
        onEffort: () => {},
        onUltracode: () => {},
        onPermission: () => {},
      });
    }
    appState.value = stateOf({ lang: 'es', assistants: caps(true) });
    await act(async () => { render(h(Harness, {}), box); });
    await flush();
    await click(box.querySelector('.bt-model-btn')!);
    assert.ok(box.querySelector('.bt-effort-section [role="switch"]'), 'Con la capacidad, el switch de ultracode');
    assert.match(text(box.querySelector('.bt-model-btn')!), /UC/);
    appState.value = stateOf({ lang: 'es', assistants: caps(false) });
    await act(async () => { render(null, box); render(h(Harness, {}), box); });
    await flush();
    await click(box.querySelector('.bt-model-btn')!);
    assert.equal(box.querySelector('.bt-effort-section [role="switch"]'), null, 'Sin la capacidad, ni switch ni insignia');
    assert.doesNotMatch(text(box.querySelector('.bt-model-btn')!), /UC/);
  });

  it('la caja de la sesión omite Automatizar y Receta, usa iconos clip/@/slash/clock/stop, cicla Shift+Tab y colapsa permisos en splitNarrow', async () => {
    const tr = t.value;
    const baseSession: SessionSummary = summaryOf({
      id: 's1',
      name: 'Sesión activa',
      assistant: 'claude-code',
      modelRef: 'claude/sonnet-4-6',
      effort: 'medium',
      permissionMode: 'default',
      state: 'idle',
      status: 'open',
    });

    await act(async () => {
      render(h(Composer, { mode: 'session', session: baseSession, splitNarrow: false }), box);
    });
    await flush();

    const bodyText = text(box);
    assert.doesNotMatch(bodyText, /Automatizar/i, 'ChatComposer NO contiene Automatizar');
    assert.doesNotMatch(bodyText, /Receta/i, 'ChatComposer NO contiene Receta');
    assert.ok(box.querySelector(`button[aria-label="${tr('session.attach')}"]`), 'Botón icono clip');
    assert.ok(box.querySelector(`button[aria-label="${tr('session.mention')}"]`), 'Botón icono @');
    const slashBtn = box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('session.commands')}"]`);
    assert.ok(slashBtn, 'Botón icono /');
    assert.ok(box.querySelector(`button[aria-label="${tr('later.button')}"]`), 'Botón icono reloj Más tarde');
    assert.match(text(box), /28\s*%/, 'Medidor compacto de contexto %');
    assert.equal(box.querySelector('[role="menuitemradio"]'), null, 'Sin Ahora/Al acabar en reposo');
    assert.equal(box.querySelector('.bt-stop-btn'), null, 'Sin Detener cuando no está running');

    // Abrir / muestra skills y órdenes del asistente, SIN recetas
    await click(slashBtn);
    const cmdMenu = box.querySelector('.command-menu');
    assert.ok(cmdMenu, 'Abre menú /');
    assert.doesNotMatch(text(cmdMenu), /kit-quote|Recetas/, 'Sin recetas en el menú / del composer');
    assert.match(text(cmdMenu), /\/compact/);
    assert.match(text(cmdMenu), /\/battuta:resumen/);

    // Shift+Tab cicla permisos
    const ta = box.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => {
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
    });
    await flush();
    assert.deepEqual(server.to('POST /api/sessions/s1/mode').map((c) => c.body), [{ mode: 'acceptEdits' }]);
    const permAfterTab = box.querySelector<HTMLElement>('.bt-perm-btn')!;
    assert.equal(permAfterTab.querySelector('svg')?.getAttribute('data-icon'), 'code', 'Mayús+Tab cambia también el icono');
    assert.equal(permAfterTab.getAttribute('aria-label'), `${tr('session.mode')}: ${tr('modes.acceptEdits')}`, 'y su nombre');

    // Estado running: «Cuándo» (Ahora | Al acabar) dentro del reloj, + Detener + Encolar al elegir Al acabar
    await act(async () => {
      render(null, box);
      render(h(Composer, { mode: 'session', session: { ...baseSession, state: 'running' }, splitNarrow: true }), box);
    });
    await flush();

    const permBtn = box.querySelector<HTMLButtonElement>('.bt-perm-btn')!;
    assert.ok(permBtn, 'Botón de permisos siempre presente');
    assert.equal(text(permBtn), '', 'En una sesión los permisos van siempre a solo icono');
    assert.equal(permBtn.getAttribute('aria-label'), `${tr('session.mode')}: ${tr('modes.default')}`, 'su nombre dice el modo');
    assert.equal(permBtn.getAttribute('data-tip'), `${tr('session.mode')}: ${tr('modes.default')}`, 'y su tooltip también, sin Mayús+Tab en táctil');
    assert.equal(permBtn.querySelector('svg')?.getAttribute('data-icon'), 'hand', 'el icono es el de su modo');
    // Its name is its aria-label; the tooltip layer shows data-tip (no native title on top of it).
    assert.equal(permBtn.getAttribute('title'), null, 'sin un segundo tooltip nativo');

    const stopBtn = box.querySelector<HTMLButtonElement>('.bt-stop-btn');
    assert.ok(stopBtn, 'Botón Detener visible mientras running');
    await click(stopBtn);
    assert.equal(server.to('POST /api/sessions/s1/interrupt').length, 1);

    const whenBtn = box.querySelector<HTMLButtonElement>('.bt-when-btn')!;
    assert.equal(whenBtn.getAttribute('aria-label'), tr('later.when', { mode: tr('session.now') }), 'el control dice el modo mientras corre');
    await click(whenBtn);
    const whenMenu = box.querySelector('.bt-later-menu');
    assert.ok(whenMenu, 'El reloj abre el menú «Cuándo» con el turno corriendo');
    const afterRadio = [...whenMenu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((b) => text(b) === tr('session.after'))!;
    await click(afterRadio);

    const primaryBtn = box.querySelector<HTMLButtonElement>('.bt-send-btn')!;
    assert.equal(text(primaryBtn), tr('composer.enqueue'), 'En running + Al acabar el botón dice Encolar');

    const ta2 = box.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => {
      ta2.value = 'Encolar este mensaje';
      ta2.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
    await click(primaryBtn);
    assert.deepEqual(server.to('POST /api/sessions/s1/messages').at(-1)?.body, { text: 'Encolar este mensaje', mode: 'after' });

    // Programar envío desde el mismo control (con el turno corriendo y «Al acabar» elegido)
    await act(async () => {
      ta2.value = 'Recordatorio programado';
      ta2.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
    await click(whenBtn);
    assert.ok(box.querySelector('.bt-later-menu.ds-popover.bt-popover'), 'Popover «Cuándo» expone .ds-popover.bt-popover');
    const in15 = [...box.querySelectorAll<HTMLButtonElement>('.bt-later-menu [role="menuitem"]')].find((b) => text(b) === tr('later.in15'));
    assert.ok(in15, 'Abre el popover al pulsar el reloj');
    await click(in15);
    assert.equal(server.to('POST /api/scheduled').length, 1, 'Programa el mensaje en /api/scheduled');

    // Mención @ en la caja de la sesión: pide los ficheros cuando se deja de escribir, como al lanzar.
    await act(async () => {
      ta2.value = 'Mira @ind';
      ta2.setSelectionRange(9, 9);
      ta2.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await until(async () => { await flush(1); return box.querySelector('[role="listbox"]'); }, 'the mention list');
    assert.match(text(box.querySelector('[role="listbox"]')!), /src\/index\.ts/);

    // Sesión readOnly (orphan)
    await act(async () => {
      render(null, box);
      render(h(Composer, { mode: 'session', session: { ...baseSession, state: 'orphan' }, splitNarrow: false }), box);
    });
    await flush();
    assert.ok(box.querySelector('textarea')!.disabled, 'Textarea deshabilitado en orphan');
    assert.equal(box.querySelector('.bt-send-btn'), null, 'Sin barra de acciones en readOnly');
  });

  it('cada modo de permisos tiene su icono y su nombre; bypass se ve peligroso; el lanzador conserva su texto', async () => {
    const tr = t.value;
    defaults.value = { ...defaults.value, allowBypass: true };
    const modes = [
      ['default', 'hand'],
      ['acceptEdits', 'code'],
      ['plan', 'recipes'],
      ['auto', 'bolt'],
      ['bypassPermissions', 'bypass'],
    ] as const;
    const drawPerm = async (mode: string) => {
      await act(async () => {
        render(null, box);
        render(h(EngineSelectors, {
          assistant: 'claude-code', model: 'claude/opus-4-6', effort: 'high', ultracode: false,
          permissionMode: mode, iconOnlyPerm: true, inSession: true, sessionId: 's1',
          onModel() {}, onEffort() {}, onUltracode() {}, onPermission() {},
        }), box);
      });
      await flush();
    };
    for (const [mode, icon] of modes) {
      await drawPerm(mode);
      const btn = box.querySelector<HTMLButtonElement>('.bt-perm-btn')!;
      assert.equal(btn.querySelector('svg')?.getAttribute('data-icon'), icon, `${mode}: su icono, no solo su color`);
      assert.equal(btn.getAttribute('aria-label'), `${tr('session.mode')}: ${tr(`modes.${mode}` as never)}`, `${mode}: su nombre`);
      assert.equal(btn.classList.contains('is-danger'), mode === 'bypassPermissions', `${mode}: el color de peligro solo en bypass`);
    }

    // The open menu marks the mode in force, not only its colour.
    await drawPerm('plan');
    await click(box.querySelector<HTMLButtonElement>('.bt-perm-btn')!);
    const current = box.querySelector('.bt-mode-popover [role="menuitemradio"][aria-checked="true"]');
    assert.ok(current && text(current).includes(tr('modes.plan')), 'el modo vigente se marca en el menú');

    // The launch card keeps the mode's text next to its icon.
    await act(async () => { render(null, box); render(h(Composer, { mode: 'launch', project, fixedProject: true }), box); });
    await flush();
    const launchPerm = box.querySelector<HTMLButtonElement>('.bt-perm-btn')!;
    assert.equal(text(launchPerm), tr('modes.default'), 'el lanzador dice el modo');
    assert.equal(launchPerm.querySelector('svg')?.getAttribute('data-icon'), 'hand', 'y lleva el icono de su modo');
  });

  it('the box does not jump on sending: one line of keys under it, and what changes with the state in the placeholder', async () => {
    const tr = t.value;
    const baseSession: SessionSummary = summaryOf({
      id: 's1', name: 'Sesión activa', assistant: 'claude-code', modelRef: 'claude/sonnet-4-6', effort: 'medium',
      permissionMode: 'default', state: 'idle', status: 'open',
    });
    const draw = (state: 'idle' | 'running') => act(async () => {
      render(null, box);
      render(h(Composer, { mode: 'session', session: { ...baseSession, state }, splitNarrow: false }), box);
    });
    await draw('idle');
    await flush();
    const foot = () => box.querySelector<HTMLElement>('.bt-composer-foot')!;
    const idle = { foot: text(foot()), ph: box.querySelector('textarea')!.placeholder };
    assert.equal(foot().getAttribute('data-tip'), idle.foot, 'its whole text in the tooltip');
    await draw('running');
    await flush();
    const busy = { foot: text(foot()), ph: box.querySelector('textarea')!.placeholder };
    assert.notEqual(busy.ph, idle.ph, 'the state goes in the placeholder, which moves nothing');
    assert.match(busy.ph, new RegExp(tr('session.phBusy', { name: baseSession.name }).slice(-20)));
    // Only «· Esc para» is added while it works, and the line keeps its one height (below).
    assert.equal(busy.foot, `${idle.foot} · Esc para`, `the busy line adds only Esc: «${busy.foot}»`);
    // «Al acabar» chosen: the placeholder says when it goes in.
    await click(box.querySelector<HTMLButtonElement>('.bt-when-btn')!);
    const after = [...box.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((b) => b.getAttribute('aria-checked') === 'false');
    assert.ok(after, '«Al acabar» offered while it works');
    await click(after);
    assert.equal(box.querySelector('textarea')!.placeholder, tr('session.phBusyAfter', { name: baseSession.name }));
    // One line, always the same height: cut with «…» rather than wrapping.
    const css = readFileSync(new URL('../web/src/components/composers.css', import.meta.url), 'utf8');
    assert.ok(foot().classList.contains('bt-composer-keys'));
    const rule = /\.bt-composer-foot\.bt-composer-keys \{([^}]*)\}/.exec(css)?.[1] ?? '';
    assert.match(rule, /white-space: nowrap/);
    assert.match(rule, /text-overflow: ellipsis/);
    assert.match(rule, /height: /);
  });

  it('la caja de la sesión no queda bloqueada en session.appliedEffort al cambiar esfuerzo o modelo optimistamente', async () => {
    const liveSession: SessionSummary = summaryOf({
      id: 's1',
      name: 'Sesión con appliedEffort',
      assistant: 'claude-code',
      modelRef: 'claude/opus-4-6',
      effort: 'medium',
      appliedEffort: 'medium',
      ultracode: true,
      permissionMode: 'default',
      state: 'idle',
      status: 'open',
    });

    await act(async () => {
      render(h(Composer, { mode: 'session', session: liveSession, splitNarrow: false }), box);
    });
    await flush();

    const modelBtn = box.querySelector<HTMLButtonElement>('.bt-model-btn')!;
    assert.match(text(modelBtn), /Opus 4\.6\s*·\s*medio/i, 'Estado inicial muestra session.appliedEffort');

    await click(modelBtn);
    const highRadio = [...box.querySelectorAll<HTMLButtonElement>('.bt-effort-section [role="radio"]')].find((b) => text(b) === t.value('effortShort.high'))!;
    await click(highRadio);
    assert.match(text(modelBtn), /Opus 4\.6\s*·\s*alto/i, 'Cambio optimista de esfuerzo actualiza el botón sin esperar SSE');
    assert.equal(highRadio.getAttribute('aria-checked'), 'true', 'Radio optimista queda marcado aunque session.appliedEffort siga siendo medium');

    const haikuItem = [...box.querySelectorAll<HTMLButtonElement>('.model-item')].find((b) => text(b).includes('Haiku 4.5'))!;
    await click(haikuItem);
    assert.match(text(modelBtn), /Haiku 4\.5/i);
    assert.doesNotMatch(text(modelBtn), /medio|alto/i, 'Cambio optimista a modelo sin esfuerzo limpia la etiqueta aunque session.appliedEffort siga en medium');
  });

  it('la caja de lanzar usa Empezar → y oculta main/worktree sin Git o con worktrees off; con OpenCode, la misma pastilla', async () => {
    const tr = t.value;
    // 1. Con Git + worktrees on + claude-code -> muestra pastilla main/worktree, menú / sin recetas y botón Empezar
    placementReply = { busyBy: null, existing: [], git: true };
    const coordSession = summaryOf({ id: 'coord-1', name: 'Coordinador principal', projectPath: '/w/demo', cwd: '/w/demo', status: 'open', state: 'idle' });
    sessions.value = [coordSession];
    await act(async () => {
      render(h(Composer, { mode: 'launch', project, fixedProject: true }), box);
    });
    await flush();

    assert.doesNotMatch(text(box), /Receta/i, 'LaunchCard NO incluye Recetas');
    const createBtn = box.querySelector<HTMLButtonElement>('.bt-create-btn');
    assert.ok(createBtn, 'Botón Empezar presente');
    assert.match(text(createBtn), /^Empezar$/);
    assert.ok(createBtn.querySelector('svg'), 'Botón Empezar lleva icono de flecha');
    assert.ok(box.querySelector('.bt-worktree-btn'), 'Muestra pastilla main/worktree cuando hay Git y módulo worktrees activo');

    // Abrir / en LaunchCard tampoco incluye recetas
    const launchSlashBtn = box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('session.commands')}"]`)!;
    await click(launchSlashBtn);
    const launchCmdMenu = box.querySelector('.command-menu')!;
    assert.ok(launchCmdMenu);
    assert.doesNotMatch(text(launchCmdMenu), /kit-quote|Recetas/, 'LaunchCard excluye recetas de /');

    // Con 2 motores, cambiar a OpenCode deja la misma pastilla: Battuta crea el worktree para cualquier asistente
    appState.value = stateOf({
      lang: 'es',
      ready: ['claude-code', 'opencode'],
      modules: DEV_MODULES,
      opencode: { on: true, allowed: true, why: 'allowed', freeModels: true, ready: true },
    });
    await act(async () => {
      render(null, box);
      render(h(Composer, { mode: 'launch', project, fixedProject: true }), box);
    });
    await flush();
    const engineBtn = box.querySelector<HTMLButtonElement>('.bt-engine-btn')!;
    assert.ok(engineBtn, 'Muestra selector de motor con 2 motores');
    await click(engineBtn);
    const ocOpt = [...box.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((b) => text(b) === 'OpenCode')!;
    await click(ocOpt);
    assert.ok(box.querySelector('.bt-worktree-btn'), 'OpenCode también elige main/worktree');

    // 2. Sin Git -> NO muestra pastilla main/worktree
    appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: DEV_MODULES });
    placementReply = { busyBy: null, existing: [], git: false };
    await act(async () => {
      render(null, box);
      render(h(Composer, { mode: 'launch', project, fixedProject: true }), box);
    });
    await flush();
    assert.equal(box.querySelector('.bt-worktree-btn'), null, 'Sin Git NO muestra pastilla main/worktree');

    // 3. Con Git pero módulo worktrees apagado -> NO muestra pastilla main/worktree
    placementReply = { busyBy: null, existing: [], git: true };
    appState.value = stateOf({
      lang: 'es',
      ready: ['claude-code'],
      modules: { profile: 'office', start: 'office', on: ALL_MODULES.filter((m) => m !== 'worktrees'), ask: false },
    });
    await act(async () => {
      render(null, box);
      render(h(Composer, { mode: 'launch', project, fixedProject: true }), box);
    });
    await flush();
    assert.equal(box.querySelector('.bt-worktree-btn'), null, 'Con worktrees off NO muestra pastilla main/worktree');

    // Seleccionar coordinador en Responde a y crear sesión envía POST /api/sessions con parentId
    const replyBtn = [...box.querySelectorAll<HTMLButtonElement>('.bt-launch-context button')].find((b) => text(b).includes(tr('newSession.replyToNobody')))!;
    await click(replyBtn);
    assert.ok(box.querySelector('.ds-popover.bt-popover.bt-pick-popover .menu-item'), 'Popover de LaunchCard expone .ds-popover.bt-popover .menu-item');
    const coordOpt = [...box.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((b) => text(b).includes('Coordinador principal'))!;
    await click(coordOpt);

    const ta = box.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => {
      ta.value = 'Preparar informe';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
    await click(box.querySelector<HTMLButtonElement>('.bt-create-btn')!);
    const created = server.to('POST /api/sessions').at(-1)?.body as Record<string, unknown>;
    assert.equal(created.cwd, '/w/demo');
    assert.equal(created.text, 'Preparar informe');
    assert.equal(created.parentId, 'coord-1');
    assert.equal(created.worktree, undefined);

    // 4. Sin motores listos (ready = []) muestra fallback TryOpencode/setup
    appState.value = stateOf({ lang: 'es', ready: [], opencode: { on: false, allowed: true, why: 'allowed', freeModels: true, canTry: true, ready: false } });
    await act(async () => {
      render(null, box);
      render(h(Composer, { mode: 'launch', project, fixedProject: true }), box);
    });
    await flush();
    assert.ok(box.querySelector('.bt-launch-none'), 'Sin motores renderiza estado de preparación');
    assert.match(text(box), new RegExp(tr('tryOpencode.title')));
  });

  it('Nueva sesión lists up to six recent sessions of the chosen project', async () => {
    const { NewSessionScreen } = await import('../web/src/screens/NewSessionScreen.tsx');
    const { routeId, routeQuery } = await import('../web/src/store.ts');
    routeId.value = null;
    routeQuery.value = new URLSearchParams();
    const other: ProjectView = { ...project, id: 'p2', path: '/w/otro', name: 'Otro' };
    projects.value = [project, other];
    const now = Date.now();
    sessions.value = [
      ...Array.from({ length: 8 }, (_, i) => summaryOf({ id: `d${i}`, name: `Demo ${i}`, projectPath: '/w/demo', updatedAt: now - i * 1000 })),
      summaryOf({ id: 'd-old', name: 'Demo vieja', projectPath: '/w/demo', status: 'closed', closedAt: now - 30 * 864e5, updatedAt: now - 30 * 864e5 }),
      summaryOf({ id: 'd-run', name: 'Demo rutina', projectPath: '/w/demo', origin: 'routine' }),
      summaryOf({ id: 'o1', name: 'Otro uno', projectPath: '/w/otro', cwd: '/w/otro', updatedAt: now }),
    ];
    await act(async () => {
      render(h(NewSessionScreen, {}), box);
    });
    await flush();
    assert.equal(box.querySelector('.bt-new-recent'), null, 'no project chosen: no recent sessions');

    const pick = async (name: string) => {
      const link = [...box.querySelectorAll<HTMLButtonElement>('.bt-new-recents button')].find((b) => text(b) === name)!;
      assert.ok(link, `recent project link ${name}`);
      await click(link);
    };
    await pick('Demo');
    const recent = box.querySelector('.bt-new-recent');
    assert.ok(recent, 'the recent sessions of the chosen project');
    assert.match(text(recent), new RegExp(t.value('launch.recent', { project: 'Demo' })));
    const rows = () => [...box.querySelectorAll<HTMLButtonElement>('.bt-new-recent .ds-row')].map((b) => text(b.querySelector('.ds-row-title')));
    assert.deepEqual(rows(), ['Demo 0', 'Demo 1', 'Demo 2', 'Demo 3', 'Demo 4', 'Demo 5'], 'up to six, newest first; no routine runs, no sessions closed long ago');
    const recents = box.querySelector('.bt-new-recents')!;
    assert.ok(recents.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING, 'below the recent projects');

    await pick('Otro');
    assert.deepEqual(rows(), ['Otro uno'], 'another project: its own sessions');
    await click(box.querySelector<HTMLButtonElement>('.bt-new-recent .ds-row')!);
    assert.equal(location.hash, '#/session/o1', 'a row opens its session');
  });

  it('on a touch screen the line under the box is not drawn: a finger has no keys to read about', async () => {
    const tr = t.value;
    const baseSession: SessionSummary = summaryOf({ id: 's1', name: 'Sesión activa', assistant: 'claude-code', modelRef: 'claude/sonnet-4-6', state: 'idle', status: 'open' });
    const was = globalThis.matchMedia;
    globalThis.matchMedia = ((q: string) => ({ ...was(q), matches: q === '(pointer: coarse)' })) as typeof matchMedia;
    try {
      for (const props of [{ mode: 'session', session: baseSession, splitNarrow: false }, { mode: 'launch', project, fixedProject: true }] as const) {
        await act(async () => { render(null, box); render(h(Composer, props), box); });
        await flush();
        assert.equal(box.querySelector('.bt-composer-foot'), null, `${props.mode}: no line of keys`);
      }
    } finally {
      globalThis.matchMedia = was;
    }
    await act(async () => { render(null, box); render(h(Composer, { mode: 'session', session: baseSession, splitNarrow: false }), box); });
    await flush();
    assert.equal(text(box.querySelector('.bt-composer-foot')), tr('session.footIdle'), 'with a mouse, the keys stay');
  });

  it('the line under the box says only Enter and Mayús+Enter (and Esc while it works); the files\' cap shows when attaching', async () => {
    const tr = t.value;
    const idle: SessionSummary = summaryOf({ id: 's1', name: 'Sesión activa', assistant: 'claude-code', modelRef: 'claude/sonnet-4-6', state: 'idle', status: 'open' });
    await act(async () => { render(null, box); render(h(Composer, { mode: 'session', session: idle, splitNarrow: false }), box); });
    await flush();
    assert.equal(text(box.querySelector('.bt-composer-foot')), 'Enter envía · Mayús+Enter, línea nueva');
    assert.equal(box.querySelector('.attach-limit'), null, 'no files, no cap');
    const busy = { ...idle, state: 'running' as const, busySince: Date.now() };
    await act(async () => { render(null, box); render(h(Composer, { mode: 'session', session: busy, splitNarrow: false }), box); });
    await flush();
    assert.equal(text(box.querySelector('.bt-composer-foot')), 'Enter envía · Mayús+Enter, línea nueva · Esc para');
    await act(async () => { render(null, box); render(h(Composer, { mode: 'launch', project, fixedProject: true }), box); });
    await flush();
    assert.equal(text(box.querySelector('.bt-composer-foot')), 'Enter envía · Mayús+Enter, línea nueva', 'the same in Nueva sesión');
    const file = new File(['hola'], 'nota.txt', { type: 'text/plain' });
    const input = box.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();
    assert.equal(text(box.querySelector('.attach-limit')), tr('session.attachLimit'), 'attached: the cap is said beside the files');
  });

  it('a narrow touch screen keeps the text, «Enviar» and «+»: the sheet names every other action', async () => {
    const tr = t.value;
    const baseSession: SessionSummary = summaryOf({
      id: 's1', name: 'Sesión activa', assistant: 'claude-code', modelRef: 'claude/sonnet-4-6', effort: 'medium',
      permissionMode: 'default', state: 'idle', status: 'open',
    });
    const was = globalThis.matchMedia;
    globalThis.matchMedia = ((q: string) => ({ ...was(q), matches: q === '(pointer: coarse)' || q === '(max-width: 899.98px)' })) as typeof matchMedia;
    try {
      await act(async () => { render(h(Composer, { mode: 'session', session: baseSession, splitNarrow: false }), box); });
      await flush();
      assert.ok(box.querySelector('.bt-composer-textarea'), 'the text');
      assert.ok(box.querySelector('.bt-send-btn'), '«Enviar»');
      const plus = box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('session.moreActions')}"]`)!;
      assert.ok(plus, 'the «+»');
      assert.equal(box.querySelector('.bt-model-btn'), null, 'the model is not in the bar');
      assert.equal(box.querySelector(`button[aria-label="${tr('session.attach')}"]`), null, 'neither is attach');
      assert.equal(box.querySelector('.bt-composer-foot'), null, 'no line of keys under it');

      await act(async () => { plus.focus(); });
      await click(plus);
      const sheet = box.querySelector<HTMLElement>('.bt-more-menu')!;
      assert.ok(sheet, 'the sheet opens');
      for (const label of [
        tr('session.attach'), tr('session.mention'), tr('session.commands'),
        tr('session.model'), tr('session.mode'), tr('later.button'), tr('context.context'),
      ]) {
        assert.match(text(sheet), new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `«${label}» is named in it`);
      }
      assert.ok(sheet.querySelector('.bt-model-btn'), 'the model, with the rest');
      assert.ok(sheet.querySelector('.bt-perm-btn'), 'the permissions, with the rest');
      assert.match(text(sheet), /28\s*%/, 'the context');
      assert.ok(sheet.querySelector(`button[aria-label="${tr('common.close')}"]`), 'and how to close it');
      await until(async () => { await flush(1); return !!document.activeElement?.closest('.bt-more-menu'); }, 'the focus inside the sheet');
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      await flush();
      assert.equal(box.querySelector('.bt-more-menu'), null, 'Esc closes it');
      await until(async () => { await flush(1); return document.activeElement === plus; }, 'the focus back on the «+»');
    } finally {
      globalThis.matchMedia = was;
    }
  });

  it('narrow touch: a closed session keeps the same «+» sheet, with its selectors', async () => {
    const tr = t.value;
    const closed = summaryOf({
      id: 's1', name: 'Cerrada', assistant: 'claude-code', modelRef: 'claude/sonnet-4-6', effort: 'medium',
      permissionMode: 'default', state: 'closed', status: 'closed',
    });
    const was = globalThis.matchMedia;
    globalThis.matchMedia = ((q: string) => ({ ...was(q), matches: q === '(pointer: coarse)' || q === '(max-width: 899.98px)' })) as typeof matchMedia;
    try {
      await act(async () => { render(h(Composer, { mode: 'session', session: closed, splitNarrow: false }), box); });
      await flush();
      const plus = box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('session.moreActions')}"]`)!;
      assert.ok(plus, 'the «+» is there');
      await act(async () => { plus.focus(); });
      await click(plus);
      const sheet = box.querySelector<HTMLElement>('.bt-more-menu')!;
      assert.ok(sheet.querySelector('.bt-model-btn'), 'the model can still be changed');
      assert.ok(sheet.querySelector('.bt-perm-btn'), 'the permissions too');
      assert.ok(box.querySelector('.bt-send-btn'), 'and «Enviar» waits in the bar');
      assert.equal(box.querySelector('.bt-composer-foot'), null, 'no line of keys');
    } finally {
      globalThis.matchMedia = was;
    }
  });

  it('narrow touch: crossing the phone width keeps the hooks and the text written', async () => {
    const tr = t.value;
    const base = summaryOf({
      id: 's1', name: 'Sesión activa', assistant: 'claude-code', modelRef: 'claude/sonnet-4-6', effort: 'medium',
      permissionMode: 'default', state: 'idle', status: 'open',
    });
    const media = changeableMedia({ '(max-width: 899.98px)': true, '(pointer: coarse)': true });
    const plus = () => box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('session.moreActions')}"]`);
    try {
      await act(async () => { render(h(Composer, { mode: 'session', session: base, splitNarrow: false }), box); });
      await flush();
      await typeText('No lo pierdas');
      assert.ok(plus(), 'the phone bar');

      await act(async () => media.set('(max-width: 899.98px)', false));
      await flush();
      assert.equal(plus(), null, 'the wide bar');
      assert.ok(box.querySelector('.bt-composer-bar .bt-model-btn'), 'with the model back in the bar');
      assert.equal(box.querySelector<HTMLTextAreaElement>('textarea')!.value, 'No lo pierdas', 'the text stayed');

      await act(async () => media.set('(max-width: 899.98px)', true));
      await flush();
      assert.ok(plus(), 'the phone bar again');
      assert.equal(box.querySelector<HTMLTextAreaElement>('textarea')!.value, 'No lo pierdas', 'the text stayed');

      await act(async () => media.set('(pointer: coarse)', false));
      await flush();
      assert.equal(plus(), null, 'a fine pointer is not a phone bar');
      assert.equal(box.querySelector<HTMLTextAreaElement>('textarea')!.value, 'No lo pierdas', 'still there');

      await act(async () => media.set('(pointer: coarse)', true));
      await flush();
      assert.ok(plus(), 'and back with a finger');
      assert.equal(box.querySelector<HTMLTextAreaElement>('textarea')!.value, 'No lo pierdas', 'still there');
    } finally {
      media.restore();
    }
  });

  it('narrow touch: «Programar un mensaje» opens the «+» sheet with «Cuándo» already out', async () => {
    const base = summaryOf({
      id: 's1', name: 'Sesión activa', assistant: 'claude-code', modelRef: 'claude/sonnet-4-6', effort: 'medium',
      permissionMode: 'default', state: 'idle', status: 'open',
    });
    const media = changeableMedia({ '(max-width: 899.98px)': true, '(pointer: coarse)': true });
    try {
      await act(async () => { render(h(Composer, { mode: 'session', session: base, splitNarrow: false }), box); });
      await flush();
      await until(async () => { await flush(1); return typeof laterFor.open === 'function'; }, 'the «Programar» action');
      await act(async () => { laterFor.open?.(); });
      await until(async () => { await flush(1); return !!box.querySelector('.bt-more-menu'); }, 'the «+» sheet');
      await until(async () => { await flush(1); return !!box.querySelector('.bt-later-menu'); }, 'the clock already out');

      await click(box.querySelector('.bt-more-menu button[aria-label="Cerrar"]')!);
      assert.equal(box.querySelector('.bt-more-menu'), null, 'the sheet closed');
      await act(async () => { laterFor.open?.(); });
      await until(async () => { await flush(1); return !!box.querySelector('.bt-more-menu') && !!box.querySelector('.bt-later-menu'); }, 'the same action a second time');
    } finally {
      media.restore();
    }
  });

  it('narrow touch: «Al acabar» goes back to «Ahora» when the turn ends with the sheet closed', async () => {
    const tr = t.value;
    const base = summaryOf({
      id: 's1', name: 'Sesión activa', assistant: 'claude-code', modelRef: 'claude/sonnet-4-6', effort: 'medium',
      permissionMode: 'default', state: 'running', status: 'open',
    });
    const media = changeableMedia({ '(max-width: 899.98px)': true, '(pointer: coarse)': true });
    const show = async (state: 'idle' | 'running', lastTurnAt: number) => {
      await act(async () => {
        render(h(Composer, { mode: 'session', session: { ...base, state, lastTurnAt }, splitNarrow: false }), box);
      });
      await flush(6);
    };
    const openSheet = async () => {
      const plus = box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('session.moreActions')}"]`)!;
      await act(async () => { plus.focus(); });
      await click(plus);
    };
    try {
      await show('running', 1);
      await openSheet();
      await click(box.querySelector('.bt-more-menu .bt-when-btn')!);
      const after = [...box.querySelectorAll<HTMLButtonElement>('.bt-later-menu [role="menuitemradio"]')].find((b) => text(b) === tr('session.after'))!;
      await click(after);
      assert.equal(text(box.querySelector('.bt-send-btn')!), tr('composer.enqueue'), 'while the turn runs, the next one waits');

      await click(box.querySelector('.bt-more-menu button[aria-label="Cerrar"]')!);
      assert.equal(box.querySelector('.bt-more-menu'), null, 'the sheet is closed when the turn ends');
      await show('idle', 2);
      await show('running', 2);
      assert.equal(text(box.querySelector('.bt-send-btn')!), tr('session.send'), 'the next turn sends now, not at its end');
      await openSheet();
      assert.equal(
        box.querySelector('.bt-more-menu .bt-when-btn')!.getAttribute('aria-label'),
        tr('later.when', { mode: tr('session.now') }),
        'and «Cuándo» says now',
      );
    } finally {
      media.restore();
    }
  });

  it('narrow touch: the sheet mentions, writes a command, changes permissions, schedules and stops', async () => {
    const tr = t.value;
    const baseSession: SessionSummary = summaryOf({
      id: 's1', name: 'Sesión activa', assistant: 'claude-code', modelRef: 'claude/sonnet-4-6', effort: 'medium',
      permissionMode: 'default', state: 'idle', status: 'open',
    });
    const was = globalThis.matchMedia;
    globalThis.matchMedia = ((q: string) => ({ ...was(q), matches: q === '(pointer: coarse)' || q === '(max-width: 899.98px)' })) as typeof matchMedia;
    const openSheet = async () => {
      await act(async () => { render(null, box); render(h(Composer, { mode: 'session', session: baseSession, splitNarrow: false }), box); });
      await flush();
      await click(box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('session.moreActions')}"]`)!);
      return box.querySelector<HTMLElement>('.bt-more-menu')!;
    };
    try {
      // Mention: the sheet closes and the box takes «@».
      let sheet = await openSheet();
      const mention = [...sheet.querySelectorAll<HTMLButtonElement>('.bt-more-row')].find((b) => text(b) === tr('session.mention'))!;
      await click(mention);
      assert.equal(box.querySelector('.bt-more-menu'), null, 'the sheet closed');
      assert.equal(box.querySelector<HTMLTextAreaElement>('textarea')!.value, '@', 'the box has its «@»');

      // Commands: the same with «/».
      sheet = await openSheet();
      const commands = [...sheet.querySelectorAll<HTMLButtonElement>('.bt-more-row')].find((b) => text(b) === tr('session.commands'))!;
      await click(commands);
      assert.equal(box.querySelector<HTMLTextAreaElement>('textarea')!.value, '/', 'the box has its «/»');

      // The model: its own menu opens from the sheet, with the models.
      sheet = await openSheet();
      await click(sheet.querySelector<HTMLButtonElement>('.bt-model-btn')!);
      assert.ok(box.querySelector('.bt-model-popover .model-item'), 'the models are offered');

      // Permissions: its own menu opens from the sheet and the server takes the change.
      sheet = await openSheet();
      await click(sheet.querySelector<HTMLButtonElement>('.bt-perm-btn')!);
      const accept = [...box.querySelectorAll<HTMLButtonElement>('.bt-mode-popover .mode-item')].find((b) => text(b).includes(tr('modes.acceptEdits')))!;
      assert.ok(accept, 'the modes are offered');
      await click(accept);
      assert.deepEqual(server.to('POST /api/sessions/s1/mode').at(-1)?.body, { mode: 'acceptEdits' });

      // «Cuándo» opens from the sheet, with its schedule.
      sheet = await openSheet();
      await click(sheet.querySelector<HTMLButtonElement>('.bt-when-btn')!);
      assert.ok(box.querySelector('.bt-later-menu'), 'the «Cuándo» menu');
      const in15 = [...box.querySelectorAll<HTMLButtonElement>('.bt-later-menu [role="menuitem"]')].find((b) => text(b) === tr('later.in15'))!;
      await act(async () => {
        box.querySelector<HTMLTextAreaElement>('textarea')!.value = 'Más tarde';
        box.querySelector<HTMLTextAreaElement>('textarea')!.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await flush();
      await click(in15);
      assert.equal(server.to('POST /api/scheduled').length, 1, 'the message is scheduled');

      // Running: stop is in the sheet, with its name.
      await act(async () => {
        render(null, box);
        render(h(Composer, { mode: 'session', session: { ...baseSession, state: 'running' }, splitNarrow: false }), box);
      });
      await flush();
      await click(box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('session.moreActions')}"]`)!);
      const stop = [...box.querySelectorAll<HTMLButtonElement>('.bt-more-menu .bt-more-row')].find((b) => text(b) === tr('session.stop'))!;
      assert.ok(stop, 'stop, named');
      await click(stop);
      assert.equal(server.to('POST /api/sessions/s1/interrupt').length, 1, 'the turn is stopped');
      assert.equal(box.querySelector('.bt-more-menu'), null, 'the sheet closed');
    } finally {
      globalThis.matchMedia = was;
    }
  });

  it('desktop: the bar is the same as before, with no «+»', async () => {
    const tr = t.value;
    const baseSession: SessionSummary = summaryOf({
      id: 's1', name: 'Sesión activa', assistant: 'claude-code', modelRef: 'claude/sonnet-4-6', effort: 'medium',
      permissionMode: 'default', state: 'idle', status: 'open',
    });
    await act(async () => { render(h(Composer, { mode: 'session', session: baseSession, splitNarrow: false }), box); });
    await flush();
    assert.equal(box.querySelector(`button[aria-label="${tr('session.moreActions')}"]`), null, 'no «+»');
    for (const label of [tr('session.attach'), tr('session.mention'), tr('session.commands'), tr('later.button')]) {
      assert.ok(box.querySelector(`button[aria-label="${label}"]`), `«${label}» stays in the bar`);
    }
    assert.ok(box.querySelector('.bt-model-btn'), 'the model');
    assert.ok(box.querySelector('.bt-perm-btn'), 'the permissions');
    assert.match(text(box), /28\s*%/, 'the context');
    assert.equal(text(box.querySelector('.bt-composer-foot')), tr('session.footIdle'), 'the line of keys stays');
  });

  it('narrow touch: the shell shrinks to the visible room while the keyboard takes the rest', async () => {
    const baseSession: SessionSummary = summaryOf({
      id: 's1', name: 'Sesión activa', assistant: 'claude-code', modelRef: 'claude/sonnet-4-6', state: 'idle', status: 'open',
    });
    const shell = document.createElement('div');
    shell.className = 'bt-app-shell';
    document.body.append(shell);
    const vv = new window.EventTarget() as EventTarget & { height: number; scale: number };
    vv.height = 500;
    vv.scale = 1;
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
    const was = globalThis.matchMedia;
    globalThis.matchMedia = ((q: string) => ({ ...was(q), matches: q === '(pointer: coarse)' || q === '(max-width: 899.98px)' })) as typeof matchMedia;
    try {
      await act(async () => { render(h(Composer, { mode: 'session', session: baseSession, splitNarrow: false }), box); });
      await flush();
      assert.equal(shell.style.height, '500px', 'the keyboard is open: the box and the last message fit above it');
      vv.height = window.innerHeight;
      vv.dispatchEvent(new window.Event('resize'));
      await until(async () => { await flush(1); return shell.style.height === ''; }, 'the shell has its own height again');
      vv.height = 500;
      vv.scale = 2;
      vv.dispatchEvent(new window.Event('resize'));
      await flush(3);
      assert.equal(shell.style.height, '', 'a pinch zoom is not a keyboard');
    } finally {
      await act(async () => { render(null, box); });
      delete (window as unknown as Record<string, unknown>).visualViewport;
      globalThis.matchMedia = was;
      shell.remove();
    }
  });

  it('una sesión cerrada cambia modelo, esfuerzo y permisos; el asistente sigue fijo', async () => {
    const tr = t.value;
    const closed: SessionSummary = summaryOf({ id: 's1', name: 'Cerrada', assistant: 'claude-code', modelRef: 'claude/sonnet-4-6', effort: 'medium', permissionMode: 'default', state: 'closed', status: 'closed' });
    await act(async () => { render(h(Composer, { mode: 'session', session: closed, splitNarrow: false }), box); });
    await flush();
    const modelBtn = box.querySelector<HTMLButtonElement>('.bt-model-btn')!;
    assert.equal(modelBtn.disabled, false, 'the model can be changed before reopening');
    await click(modelBtn);
    const opus = [...box.querySelectorAll<HTMLButtonElement>('.model-item')].find((b) => text(b).includes('Opus 4.6'))!;
    assert.ok(opus, 'the models are offered');
    await click(opus);
    assert.deepEqual(server.to('POST /api/sessions/s1/model').at(-1)?.body, { model: 'claude/opus-4-6' });

    const xhigh = box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('effort.xhigh')}"]`)!;
    assert.ok(xhigh, 'the effort of the model is offered');
    await click(xhigh);
    assert.deepEqual(server.to('POST /api/sessions/s1/effort').at(-1)?.body, { effort: 'xhigh', ultracode: false });

    const permBtn = box.querySelector<HTMLButtonElement>('.bt-perm-btn')!;
    assert.equal(permBtn.disabled, false, 'the permissions can be changed before reopening');
    await click(permBtn);
    const accept = [...box.querySelectorAll<HTMLButtonElement>('.mode-item')].find((b) => text(b).includes(tr('modes.acceptEdits')))!;
    assert.ok(accept, 'the mode menu is open');
    await click(accept);
    assert.deepEqual(server.to('POST /api/sessions/s1/mode').at(-1)?.body, { mode: 'acceptEdits' });
  });
});
