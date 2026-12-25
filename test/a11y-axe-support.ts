import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, realpath, utimes, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { delimiter, join } from 'node:path';
import assert from 'node:assert/strict';
import { createApp, DEFAULT_WEB_ROOT } from '../src/wiring.ts';
import { FakeEngine, type FakeStep } from '../src/engine/fake.ts';
import { kitDirFor } from '../src/core/kit.ts';
import { GuardedDataStore } from '../src/core/data-store.ts';
import { FlowRecords, FlowRunner, FlowMemory, flowFingerprint, loadFlow, storedFlow } from '../src/core/flows/index.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { seedOutsideSession } from './outside-session.ts';
import { fakePython, writeFlow } from './support/flows.ts';
import { OPEN_FLOW_ASK, OPEN_FLOW_PROPOSE, seedOpenFlow } from './support/axe-flow-choices.ts';
import { withoutSecrets } from '../src/system/exec.ts';
import { findChrome } from './chrome.ts';
import { chromeListening } from './browser.ts';

import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Accessibility floor (WCAG 2.2 AA, CONTRIBUTING «Before you decide or change anything»): axe-core over the
 * main screens of a real Battuta (fake engine, one project, one session), in the light and dark themes
 * at desktop width, in the light theme at a phone width and with the three skins. Any violation of
 * the rules below fails, with the screen and the first elements. Needs the built page (build:web runs
 * first in check and CI) and a Chrome; skipped where there is none.
 *
 * The screens live here, once (`screenGroups`): a new screen is added to this list (CONTRIBUTING,
 * point 11). They are spread over several test files by style and starting point, and each file keeps a few
 * screens per test, so the file watchdog (10 min) and the per-test limit (120 s) stay far away even
 * on a loaded machine.
 */

// The rules that must stay clean. `label-content-name-mismatch` is known and left for the next batch
// (accessible names that do not start with the visible text), so it is not listed yet.
export const RULES = new Set([
  'color-contrast', 'target-size', 'button-name', 'link-name', 'label', 'image-alt', 'input-button-name', 'select-name',
  'aria-allowed-attr', 'aria-allowed-role', 'aria-command-name', 'aria-hidden-focus', 'aria-input-field-name', 'aria-prohibited-attr',
  'aria-required-attr', 'aria-required-children', 'aria-required-parent', 'aria-roles', 'aria-toggle-field-name', 'aria-valid-attr',
  'aria-valid-attr-value', 'nested-interactive', 'duplicate-id-aria', 'html-has-lang', 'html-lang-valid', 'list', 'listitem',
  'role-img-alt', 'svg-img-alt', 'frame-title', 'meta-viewport', 'scrollable-region-focusable',
]);

const chrome = await findChrome();
const built = existsSync(join(DEFAULT_WEB_ROOT, 'app.js'));
// Skipped on a computer without Chrome or a built page. On Linux CI, where the quick check runs and
// both are there, a missing one fails instead of passing unseen; elsewhere findChrome may not know
// where Chrome is (Windows), so it skips there like the other Chrome tests.
const missing = !chrome ? 'no Chrome here' : !built ? 'no built page (npm run build:web)' : false;
const mustRun = !!process.env.CI && process.platform === 'linux';
export const skip = mustRun ? false : missing;
if (mustRun && missing) throw new Error(`a11y-axe: ${missing}`);

export type Shot = { route: string; violations: { id: string; targets: string[] }[] };
export type Skin = 'warm' | 'corp' | 'terra';
export type Send = (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;

/** What the pages the screens need are called: one per session, document and project `before` opens. */
export interface ScreenIds {
  projectId: string;
  sessionId: string;
  /** A session with a turn kept running: the box with its modes on top. */
  runningId: string;
  emptyId: string;
  proposerId: string;
  /** A session that proposed a flow of the open form: its card with the fichas. */
  openFlowId: string;
  recipeDraftId: string;
  skillDraftId: string;
  longId: string;
  documentId: string;
  /** A page (`.page.json`) shown: the reader draws it in its closed box. */
  pageId: string;
  /** A session waiting for a permission to change a file outside its folder. */
  outsideId: string;
  /** A session taken out of its project: the «outside» screen. */
  takenOutId: string;
  /** The three task proposals in Te toca: a new task, a change and a removal. */
  taskCreateProposalId: string;
  taskUpdateProposalId: string;
  taskRemoveProposalId: string;
  /** The task in review, opened from its address (`#/tasks/<id>`). */
  taskId: string;
  /** What an installed app's seed made (`openA11y({ seed })`), by its own names. */
  apps?: Record<string, string>;
}

/**
 * What a detail screen must show for its check to count: a text, or an element when it starts with a
 * tag (inside `main`; with `^` first, anywhere in the page, as a dialog drawn outside it).
 */
const ELEMENT = /^\^?[a-z]+[.#[]/;
const where = (shows: string) => shows.startsWith('^') ? shows.slice(1) : `main ${shows}`;
const FILTERS = 'deliverables > $.ds-filter-trigger';
/** Tareas' «Filtros» open: project, state, when and the order, as groups of options. */
const TASK_FILTERS = 'tasks > $.tk-table-tools .ds-filter-trigger';
// A group's ⓘ open in Recetas: its bubble, over the list.
const GROUP_INFO = 'recipes > $.ds-group-heading .ds-infotip-btn';
// Automatizar's three tabs with their Filtros open, and Rutinas' calendar.
const AUTOMATE_FILTERS = ['recipes', 'routines', 'library'].map((tab) => `${tab} > $.ds-col-actions .ds-filter-trigger`);
// «Incluidos en Battuta»'s two ways to start, each with its dialog open over Flujos.
const INCLUDED_USAR = 'flows > $button[aria-label="Usar «Revisar facturas contra pedidos»"]';
const INCLUDED_DEMO = 'flows > $button[aria-label="Ver cómo funciona «Revisar facturas contra pedidos»"]';
/** An included routine's form, beside the list. */
const INCLUDED_FORM = 'routines/tpl-morning-summary';
const AUTOMATE = ['recipes', GROUP_INFO, ...AUTOMATE_FILTERS, 'routines', INCLUDED_FORM, 'routines/calendar', 'flows', INCLUDED_USAR, INCLUDED_DEMO, 'library'];
// Editar of a piece, on the desk's sheet: its form, or the note that a session is editing it (after
// «Editar con IA», its draft is open there).
const EDIT_SHEET = 'article.ds-sheet > :is(form.ac-edit, div.ac-edit-elsewhere)';
// Correo as its own section, with no account yet (its list and thread: mail-a11y.test.ts); a test-only
// mailOn keeps it on for axe.
const MAIL = 'mail';
// «Todas las sesiones» with one chosen: the bar of what can be done to it (a phone has no boxes).
const SESSIONS_CHOSEN = 'sessions/all > $.bt-sl-row input[type="checkbox"]:not(:disabled)';
const SHOWS: Record<string, string> = { sessions: 'div.bt-sessions-col', 'sessions/all': 'ul.bt-sl-rows', [SESSIONS_CHOSEN]: 'div.bt-sl-bar', 'project/:id/document': 'div.bt-deliv-reader', 'tasks/:id': 'div.bt-task-page', 'settings/mail': 'section.mst', 'settings/mail > Añadir cuenta': 'div#mst-app-password', 'settings/mailFilters > Crear filtro': '^div.ds-dialog', [MAIL]: 'div.bt-mail-welcome', 'session/:id': 'section.bt-session-pane', 'session/:id > $.bt-session-head .bt-session-more-btn > Convertir esta sesión en tarea': '^div.bt-task-panel', 'outside/:id': 'section.bt-session-pane', 'settings/connectors': 'Conectores', 'settings/connectors?name=archivos': 'archivos', 'settings/connectors?name=servicio': 'servicio', 'settings/trust': 'Proyectos de confianza', 'settings/trust > Revisar': '^div.ft-modal', [FILTERS]: 'div.ds-filter-pop-body fieldset', [TASK_FILTERS]: 'div.ds-filter-pop-body fieldset', [GROUP_INFO]: 'div.ds-infotip', ...Object.fromEntries(AUTOMATE_FILTERS.map((r) => [r, 'div.ds-filter-pop-body fieldset'])), 'routines/calendar': 'div.cal-bar', 'session/:id/files': 'div.files','session/:id/history': 'div.hist-tab', 'session/:id/git': 'div.git', 'session/:id/activity': 'div.act-panel', 'project/:id/instructions': 'div.instr-tab','recipes/revisar-contrato': 'Revisar un contrato', 'routines/r-axe': 'div.rc-runs', 'routines/r-axe?tab=runs': 'div.rc-runs', 'routines/r-axe?tab=runs > $[data-flow-run] .ds-sheet-fold': 'div.fr-run-body', 'routines/r-axe > Arreglarla': '^div.ds-dialog', 'routines/r-r-ai > $summary[aria-label="Más acciones"] > Pasarla a pasos': '^div.ds-dialog', 'routines/r-axe?tab=edit': 'article.ds-sheet > .rt-settings', 'routines/r-axe?tab=settings': 'article.ds-sheet > .rt-settings', 'recipes/revisar-contrato?tab=runs': 'div.ac-runs', 'recipes/revisar-contrato?tab=edit': EDIT_SHEET, 'library/informe-semanal?tab=edit': EDIT_SHEET, 'routines/r-axe > Ajustes > Cambiarlo con IA > Vista': '^div.bt-session-canvas', 'recipes/revisar-contrato > Editar con IA > Vista': '^div.bt-session-canvas', 'library/informe-semanal > Editar con IA > Vista': '^div.bt-session-canvas', 'library/informe-semanal': 'informe-semanal', 'routines/new': 'div.an-page', 'recipes/_new': 'div.an-page', 'library/_new': 'div.an-page', 'routines/new?tab=edit': 'div.rn-page', 'recipes/_new?tab=edit': 'div.re-page', 'library/_new?tab=edit': 'div.re-page', 'routines/new?tab=edit > Crear la rutina': 'div.rn-page', 'routines/r-axe > Ajustes > Cambiarlo con IA > $[role="tab"][data-tab="files"]': 'form#automate-form', 'recipes/revisar-contrato > Editar con IA > $[role="tab"][data-tab="files"]': 'form#automate-form', 'library/informe-semanal > Editar con IA > $[role="tab"][data-tab="files"]': 'form#automate-form', 'library/informe-semanal > Editar con IA > $[role="tab"][data-tab="files"] > $.re-kind [role="radio"]:first-child > $button[type="submit"][form="automate-form"]': '^div.ds-dialog[role="alertdialog"]', 'session/:id > $.sp-facts .model-pill': 'button.suggested-model', 'session/:id > $.sp-facts .mode-pill': 'div.mode-menu-body', 'session/:id > $.bt-composer-wrap .bt-model-btn': 'div.bt-model-popover', 'session/:id > $.bt-session-head .bt-session-find-btn': 'div.chat-find', 'session/:id > $.bt-session-head .bt-session-more-btn': 'div.menu-foot', 'session/:id > $.bt-composer-wrap button[aria-label="Más tarde"]': 'div.bt-later-menu', 'session/:id > $.bt-composer-wrap button[aria-label="Comandos"]': 'div.command-menu [role="group"]', 'session/:id > $.bt-session-head .bt-session-more-btn > Que responda a otra sesión…': 'div.pick-body', 'session/:id/files > $li[role="treeitem"]:not([aria-expanded]) .tree-row': 'section.files-main div.bt-reader-head', design: 'div.ds-desk > article.ds-sheet', 'design > Abrir diálogo': '^div.ds-dialog', 'design > Abrir pregunta': '^div.ds-dialog[role="alertdialog"]' };
SHOWS['routines/r-r-facturas?tab=what'] = 'div.flow-what #fw-steps';
SHOWS.dashboards = 'ul.bt-dash-list';
// Ajustes › Servidor, only with a public address (`openA11y({ publicUrl })`): its sign-in blocks load after the screen.
SHOWS['settings/server'] = 'Sesiones abiertas';
SHOWS['settings/server > Cerrar sesión en todos los dispositivos'] = '^div.ds-dialog[role="alertdialog"]';
// The example app's screen (test/fixtures/apps/example), in a page built with it (a11y-axe-apps).
SHOWS['example'] = 'div.example-screen';
SHOWS['dashboards/:id'] = 'iframe.bt-page-frame';
SHOWS['dashboards > Nuevo panel'] = '^div.ds-dialog';
SHOWS['dashboards/:id > $button[aria-label="Cambiar este panel"]'] = '^div.ds-dialog';
SHOWS['dashboards > $.bt-dash-item .ds-action-trigger > Borrar el panel'] = '^div.ds-dialog[role="alertdialog"]';
SHOWS['routines/r-r-facturas?tab=drawing'] = '.flow-what .fdd-stage svg g.node[data-flow-step]';
SHOWS['routines/r-r-escaneados?tab=what'] = 'div.fc-chosen';
SHOWS['routines/r-r-facturas?tab=settings'] = 'article.ds-sheet > .rt-settings #fw-accepted';
SHOWS['routines/r-r-escaneados?tab=what > Cambiar'] = '^div.ds-dialog';
SHOWS['routines/r-r-facturas > $summary[aria-label="Más acciones"] > Editar con IA'] = '^div.ds-dialog';
SHOWS['routines/r-r-facturas > $summary[aria-label="Más acciones"] > Buscar mejoras'] = '^div.ds-dialog';
SHOWS.flows = 'div.rt-list';
SHOWS[INCLUDED_FORM] = 'form.rt-template-form';
SHOWS[INCLUDED_USAR] = '^div.ds-dialog';
SHOWS[INCLUDED_DEMO] = '^div.ds-dialog';
SHOWS['routines/r-r-facturas?tab=what > $[data-flow-step="comparar"] .fv-step-btn'] = 'div.fv-detail';
SHOWS['settings/connectors?name=archivos > Quitar conector'] = '^div.ds-dialog';
SHOWS['settings/connectors?name=servicio > Cambiar cabecera'] = 'div.cn-key-header';
SHOWS['tasks > $[data-task]:not(.tk-row--parent) .ds-action-trigger > Borrar'] = '^div.toast';
SHOWS['tasks/:id > $#tp-history .ds-sheet-fold > $#tp-history .bt-task-change-toggle'] = 'dl.bt-task-diff';

/**
 * A session opened from a routine and from a deliverable (4C): no Bandeja list, «‹ ...» back. The
 * three skins (light) and the phone; the dark pass already checks the session itself.
 */
export const originRoutes = (ids: ScreenIds): string[] => [
  `session/${ids.sessionId}?from=routines%3Ar-axe`,
  `session/${ids.sessionId}?from=deliverables%3A${encodeURIComponent(ids.documentId)}`,
];

/**
 * Every screen of the page, with something in it (CONTRIBUTING: a new screen is added here), in five
 * groups. Each group is one test: a group of the base passes takes some 20 s, so a machine four times
 * slower still stays under the 120 s of one test. Consecutive screens that depend on each other (a
 * draft opened after its tab) stay in the same group or keep their order across groups.
 */
export function screenGroups(ids: ScreenIds, mode: 'light' | 'dark' | 'phone' = 'light'): string[][] {
  const phone = mode === 'phone';
  return [
    [
      // Sesiones: its column and what works beside it.
      // and with a project chosen, its room grouped by coordinator.
      // A task a session proposed, in Te toca: create it, change one, or take it out, with its diff.
      // Before the mail tab, which stays chosen in the Bandeja on a phone.
      'your-turn',
      `your-turn > $[data-turn-key="flow-r-facturas"]`,
      `your-turn?project=${ids.projectId}`,
      // A finished turn waits in «Para ver», which shows ten rows and «Ver N más»: the sheet of this
      // one is reached through that button, as a person does when there are more than ten.
      `your-turn > $.bt-inbox-more > $[data-turn-key="stopped-${ids.emptyId}"]`,
      // On a phone the open detail replaces the list, and the sheet is page state, not the address:
      // back to another screen (and Te toca) before the next row, or the row is not on screen.
      'tasks',
      `your-turn > $[data-turn-key="task-proposal-${ids.taskCreateProposalId}"]`,
      `your-turn > $[data-turn-key="task-proposal-${ids.taskCreateProposalId}"] > Editar`,
      'tasks',
      `your-turn > $[data-turn-key="task-proposal-${ids.taskUpdateProposalId}"]`,
      `your-turn > $[data-turn-key="task-proposal-${ids.taskUpdateProposalId}"] > Editar`,
      'tasks',
      `your-turn > $[data-turn-key="task-proposal-${ids.taskRemoveProposalId}"]`,
      // The review card: accept, ask for changes, mark done or discard, with its delivery.
      `your-turn > $[data-turn-key="task-${ids.taskId}"]`,
      'sessions', `sessions?project=${ids.projectId}`, 'sessions/all', ...(phone ? [] : [SESSIONS_CHOSEN]), 'projects', `project/${ids.projectId}`, `project/${ids.projectId}/sessions`, `project/${ids.projectId}/document?doc=${encodeURIComponent(ids.documentId)}`, `project/${ids.projectId}/document?doc=${encodeURIComponent(ids.pageId)}`, 'deliverables',
      // Paneles: the list, a panel open in its box, and «Nuevo panel».
      'dashboards', `dashboards/${encodeURIComponent(ids.pageId)}`, 'dashboards > Nuevo panel',
      // «Cambiar este panel» stays in the bar on a computer; on a phone it is in «···».
      ...(phone ? [] : [`dashboards/${encodeURIComponent(ids.pageId)} > $button[aria-label="Cambiar este panel"]`]),
      'new', 'search', 'usage', 'status',
      // The Asistente: its suggestions and the standard launch box.
      'your-turn?guide=1', MAIL,
      // Tareas: the table by default (its columns, «Filtros» open, the row's and the table's «···»
      // and a main task unfolded),
      // the discarded fold, the board with its «Cuándo» filter and cards, and the panel of a main
      // task in reading (its subtasks and «Añadir subtarea»), its fields and a subtask.
      'tasks', TASK_FILTERS, 'tasks > $.tk-table-more .ds-action-trigger', 'tasks > $.tk-subtasks-toggle', 'tasks > $[data-task] .ds-action-trigger',
      'tasks > $.tk-done-fold-toggle', 'tasks > $.tk-discarded-toggle', 'tasks > $[data-task] .tk-open',
      'tasks > $[data-task].tk-row--parent .tk-open',
      'tasks > $[data-task].tk-row--parent .tk-open > $ .bt-task-slice-open',
      'tasks > $[data-task].tk-row--parent .tk-open > $ .bt-task-edit',
      // The table's search with text that matches nothing: the count, the clear button, its filter
      // chip with «Quitar todos» and the empty notice are on screen (one style: the light pass).
      ...(mode === 'light' ? ['tasks > ~zzzz'] : []),
      'tasks > Tablero > Hoy',
      'tasks > Tablero > $[data-task].tk-row--parent .tk-card-subtasks',
      // The panel from its own address (`#/tasks/<id>`): a reload, a link and «atrás».
      `tasks/${ids.taskId}`,
      // Its «Editar»: the form with the title, the project and the rest (one style: the light pass).
      ...(mode === 'light' ? [`tasks/${ids.taskId} > $#tp-edit-${ids.taskId}`] : []),
      // Its history: an edit that kept its texts, opened with its before and after (one style: light).
      ...(mode === 'light' ? [`tasks/${ids.taskId} > $#tp-history .ds-sheet-fold > $#tp-history .bt-task-change-toggle`] : []),
      // Its «Avanzado» open: the assistant, the model and where it works (one style: light).
      ...(mode === 'light' ? [`tasks/${ids.taskId} > $.bt-task-advanced .ds-sheet-fold`] : []),
      // «Convertir esta sesión en tarea»: the session's ··· and its task panel, with the brief.
      `session/${ids.sessionId} > $.bt-session-head .bt-session-more-btn > Convertir esta sesión en tarea`,
    ],
    // «Automatizar»: Recetas, Rutinas and Skills, each list and one detail. The marked form is only
    // drawn at desktop: on a phone the «Rutina» tab has it, and the press would not find the button.
    // «Editar» of a routine opens its session with the form loaded (in its «Automatizar» tab).
    [...AUTOMATE],
    [
      'recipes/_new', 'recipes/_new?tab=edit', 'recipes/revisar-contrato', 'routines/new', 'routines/new?tab=edit',
      'library/_new', 'library/_new?tab=edit', ...(phone ? [] : ['routines/new?tab=edit > Crear la rutina']),
      'routines/r-axe', 'routines/r-axe > Arreglarla', 'routines/r-axe?tab=runs', 'routines/r-axe?tab=runs > $[data-flow-run] .ds-sheet-fold', 'routines/r-axe?tab=settings', 'routines/r-axe > Ajustes > Cambiarlo con IA > Vista', 'library/informe-semanal',
      // «Editar con IA» of a recipe and of a skill: their session with the piece's canvas (Vista) beside the chat.
      'recipes/revisar-contrato > Editar con IA > Vista', 'library/informe-semanal > Editar con IA > Vista',
    ],
    [
      'settings', 'settings/advanced', 'settings/levels', 'settings/coordination', 'settings/shortcuts', 'settings/appearanceMore', 'settings/modelsMore', 'settings/providersMore',
      'settings/backup', 'settings/backupMore', 'settings/permissions', 'settings/permissionsMore', 'settings/mail', 'settings/mailRules', 'settings/mailTags', 'settings/mailFilters', 'settings/mailLimits',
      // Its filter form, only for the screenshots: the axe app has no account to save one with.
      ...(process.env.BATTUTA_SHOTS_SEED === '1' ? ['settings/mailFilters > Crear filtro'] : []),
      // A new account on Gmail: the app-password note under the password, with its link.
      'settings/mail > Añadir cuenta', 'settings/connectors', 'settings/connectors?name=archivos', 'settings/connectors?name=servicio', 'settings/connectors?name=archivos > Quitar conector', 'settings/connectors?name=servicio > Cambiar cabecera', `session/${ids.sessionId}`, `session/${ids.sessionId}/automate`,
      // Ficheros with a document open under the document bar (the reader's own).
      `session/${ids.sessionId}/files > $li[role="treeitem"]:not([aria-expanded]) .tree-row`,
      // The other work panels: its history, its versions, its activity and the project's instructions.
      `session/${ids.sessionId}/history`, `session/${ids.sessionId}/git`, `session/${ids.sessionId}/activity`,
      `session/${ids.sessionId}/files > $[aria-label="Buscar en el proyecto"]`, `project/${ids.projectId}/instructions`,
      // The model menu open, with the effort of its model inside.
      `session/${ids.sessionId} > $.bt-composer-wrap .bt-model-btn`,
      // The «Cuándo» menu open: «Programar», and the modes while a turn runs.
      `session/${ids.sessionId} > $.bt-composer-wrap button[aria-label="Más tarde"]`,
      `session/${ids.runningId} > $.bt-composer-wrap button[aria-label="Cuándo: Ahora"]`,
      // The «/» menu open (the same piece as in the box that starts a session): its help, its groups.
      `session/${ids.sessionId} > $.bt-composer-wrap button[aria-label="Comandos"]`,
      // «Buscar en el chat» open from the header's button, with the conversation's map beside (one style: the light pass).
      ...(mode === 'light' ? [`session/${ids.sessionId} > $.bt-session-head .bt-session-find-btn`] : []),
    ],
    [
      // A proposal's model menu with «Sugerido» first, also on a phone (what it covers is let go, above).
      `session/${ids.proposerId} > $.sp-facts .model-pill`,
      // Its permission mode (plan included when offered).
      `session/${ids.proposerId} > $.sp-facts .mode-pill`,
      // The tab empty, and its draft after «Crear» with nothing filled: the notes next to each field.
      `session/${ids.emptyId}/automate`, `session/${ids.sessionId}/automate > Crear la rutina`,
      // A recipe's draft and a skill's, also after «Crear» with nothing filled (the list of what is missing).
      `session/${ids.recipeDraftId}/automate`, `session/${ids.skillDraftId}/automate`, `session/${ids.skillDraftId}/automate > Crear la skill`,
      // «···» itself: its entries, and its foot (Cerrar, Archivar, Borrar) always in sight.
      `session/${ids.sessionId} > $.bt-session-head .bt-session-more-btn`,
      // «Responde a…» open: its search and the sessions it can pick.
      `session/${ids.sessionId} > $.bt-session-head .bt-session-more-btn > Que responda a otra sesión…`,
      // Long commands: short titles in the chat, and a row unfolded with the whole command.
      `session/${ids.longId}`, `session/${ids.longId} > $.tool-row .ds-icon-btn`,
      // Its reasoning, unfolded: the whole text in its own scroll region, with its copy.
      `session/${ids.longId} > $.thinking-head`,
      // A permission to change a file outside its folder: the card says History cannot undo it.
      `session/${ids.outsideId}`,
      // A session taken out of its project: no list, its own header and «‹ origin».
      `outside/${ids.takenOutId}`,
      // A session opened from a routine and from a deliverable (4C): no Bandeja list, «‹ ...» back.
      // The light theme (desktop and phone) checks them; the dark pass already checks the session itself.
      ...(mode === 'dark' ? [] : originRoutes(ids)),
      // The design gallery and its dialog on a phone: the pieces it brings, at the narrow width.
      ...(phone ? ['design', 'design > Abrir diálogo', 'design > Abrir pregunta'] : []),
    ],
    [
      // A routine with steps: its sheet's «Qué hace» (the stored copy and the box again on top when
      // this computer lost the enclosure), its steps as a drawing whose boxes open each step's card,
      // and its Ajustes, with how it was accepted.
      'routines/r-r-facturas?tab=what', 'routines/r-r-facturas?tab=drawing', 'routines/r-r-facturas?tab=settings',
    ],
  ];
}

/**
 * The starting point without development tools (no git, no worktrees, no terminal): the screens it
 * changes, with that filter's own pieces (the box's «Que responda a otra sesión», Estado's folded
 * technical details, the cloud's line at the end of Rutinas), in two groups.
 */
export function noDevGroups(ids: ScreenIds): string[][] {
  return [
    ['your-turn', MAIL, 'sessions', 'sessions/all', `project/${ids.projectId}`, 'new', 'routines', INCLUDED_FORM, 'flows', INCLUDED_USAR, INCLUDED_DEMO, 'routines/new', 'status', 'settings/modules', 'settings/models', 'settings/levels', 'settings/advanced', 'settings/permissions', 'settings/coordination', 'settings/network', 'settings/trust', 'settings/trust > Revisar', 'settings/mail', 'settings/mail > Añadir cuenta', 'settings/connectors', 'settings/connectors?name=archivos', 'settings/connectors?name=servicio', 'settings/connectors?name=archivos > Quitar conector', 'settings/connectors?name=servicio > Cambiar cabecera', `session/${ids.sessionId}`],
    [
      `session/${ids.sessionId}/automate`, `session/${ids.emptyId}/automate`, `session/${ids.sessionId}/automate > Crear la rutina`,
      `session/${ids.recipeDraftId}/automate`, `session/${ids.skillDraftId}/automate`,
      // The element canvas' Editar (the «Automatizar» panel's form), and a skill turned into a recipe.
      'routines/r-axe > Ajustes > Cambiarlo con IA > $[role="tab"][data-tab="files"]',
      'recipes/revisar-contrato > Editar con IA > $[role="tab"][data-tab="files"]',
      'library/informe-semanal > Editar con IA > $[role="tab"][data-tab="files"]',
      'library/informe-semanal > Editar con IA > $[role="tab"][data-tab="files"] > $.re-kind [role="radio"]:first-child > $button[type="submit"][form="automate-form"]',
      // The chat folds what is technical: an answer's foot unfolded from «Detalles», and a run of calls
      // unfolded from its line in words.
      `session/${ids.longId} > $.msg-foot button[aria-expanded="false"]`, `session/${ids.longId} > $.tool-group .group-head`,
      // A routine with steps («Qué hace»; its card is in `sessionId` above), a routine's settings with
      // the schedule in words (no «Avanzado»), the calendar, Recetas and Skills.
      'routines/r-r-facturas?tab=what', 'routines/r-axe?tab=settings', 'routines/calendar', 'recipes', 'library',
    ],
  ];
}

/** A page with Battuta and a Chrome, ready to be checked; `close` leaves nothing running. */
export interface A11yPage {
  ids: ScreenIds;
  evaluate(expression: string): Promise<unknown>;
  /** Goes to a screen's address the way the page does and waits until it is drawn and quiet. */
  go(route: string): Promise<void>;
  check(routes: string[]): Promise<Shot[]>;
  view(width: number, height: number, mobile: boolean, scheme: 'light' | 'dark'): Promise<void>;
  report(shots: Shot[]): string;
  send: Send;
  post(path: string, body?: unknown): Promise<Response>;
  close(): Promise<void>;
}

/**
 * What a screen of an installed app must show for its check to count (`route` as in SHOWS, `:id` for
 * an id), for an app's own repository that checks its screens with this harness.
 */
export function showWhen(route: string, shows: string): void {
  SHOWS[route] = shows;
}

/**
 * What an app's own tests make before the page opens: its data, through its routes (`base` and
 * `session` for a request of its own, a file sent as it is). It may add what its screens show
 * (`showWhen`) and the ids it made (`ids`, for its own checks).
 */
export type AppSeed = (s: { post: (path: string, body?: unknown) => Promise<Response>; get: (path: string) => Promise<Response>; base: string; session: string }) => Promise<Record<string, string> | void>;

/**
 * Starts a Battuta with something in every screen and a headless Chrome on it, and leaves the page
 * signed in with axe loaded. If it fails half-way, whatever it opened is closed before the error.
 * `apps`: the folders of the apps installed, with `webRoot`, a page built with them (the page Battuta
 * serves by default never gets rebuilt by a test: it is given, so a start never builds it);
 * `modulesOn`: modules turned on after the starting point (an app's); `seed`: the apps' own data.
 */
export async function openA11y(opts: { opencodeOn?: boolean; secrets?: 'env'; turns?: Record<string, FakeStep[]>; publicUrl?: string; apps?: string[]; webRoot?: string; modulesOn?: string[]; seed?: AppSeed } = {}): Promise<A11yPage> {
  /** What was opened, closed in reverse order even if this function failed half-way. */
  const closers: (() => unknown)[] = [];
  try {
    const { dir, cleanup } = await tempDir('battuta-axe-');
    closers.push(cleanup);
    const root = await realpath(dir);
    // A neutral git identity for this instance: Estado reads the global author, and the person's
    // own name and email must never reach a screenshot. `GIT_CONFIG_NOSYSTEM` leaves the machine's
    // system config out too; HOME is not touched (Chrome hangs with another one).
    const gitConfig = join(root, 'gitconfig');
    await writeFile(gitConfig, '[user]\n\tname = Persona de prueba\n\temail = prueba@example.com\n');
    const beforeGitConfig = process.env.GIT_CONFIG_GLOBAL;
    const beforeNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
    process.env.GIT_CONFIG_GLOBAL = gitConfig;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    closers.push(() => {
      if (beforeGitConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = beforeGitConfig;
      if (beforeNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
      else process.env.GIT_CONFIG_NOSYSTEM = beforeNoSystem;
    });
    const shop = join(root, 'tienda');
    await mkdir(join(shop, 'docs'), { recursive: true });
    await writeFile(join(shop, 'README.md'), '# Tienda\n');
    await writeFile(join(shop, 'docs', 'nota.md'), '# Nota\n');
    execFileSync('git', ['init', '-q', shop], { stdio: 'pipe' });
    execFileSync('git', ['-C', shop, 'add', 'README.md', 'docs/nota.md'], { stdio: 'pipe' });
    execFileSync('git', ['-C', shop, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'], { stdio: 'pipe' });
    await mkdir(join(root, 'user'), { recursive: true });
    // Something in every screen of «Automatizar»: a routine, a skill and a recipe, written as Battuta
    // keeps them, so their lists and their details are checked too.
    const home = join(root, 'home');
    const now = Date.now();
    await mkdir(home, { recursive: true });
    // OpenCode on for the screens that offer what only it serves (the OpenAI-compatible provider).
    if (opts.opencodeOn) await writeFile(join(home, 'assistant-settings.json'), JSON.stringify({ version: 1, opencode: { on: true, freeModels: false } }));
    // A folder with settings that run a script, untrusted: Ajustes › Proyectos de confianza has a
    // «Revisar» and the dialog shows what it brings and the limits of the fingerprint.
    const foreign = join(root, 'foreign');
    await mkdir(join(foreign, '.claude'), { recursive: true });
    await mkdir(join(foreign, 'scripts'), { recursive: true });
    await writeFile(join(foreign, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'bash scripts/hook.sh' }] }] } }));
    await writeFile(join(foreign, 'scripts', 'hook.sh'), 'echo foreign\n');
    await writeFile(join(home, 'folder-trust.json'), JSON.stringify({
      version: 1,
      files: { [join(foreign, '.claude', 'settings.json')]: { folder: foreign, hash: 'untrusted', trusted: false, at: now } },
      migrated: true, review: [], repos: {}, reposFromFolders: true, connectors: {},
    }));
    // The flow routine the waiting invoices belong to: «Te toca» shows its name and its project. Its
    // draft in the project is the version its sheet reads («Qué hace»), with the same fingerprint.
    const flowPrint = await seedFlowCards(home, shop);
    // A flow of the open form: a session proposes it (the fichas) and a routine of it has its places chosen («Cambiar»).
    const openFlow = await seedOpenFlow(home, shop, now);
    // An AI routine of the same project, which the proposed flow takes the place of («Pasarla a pasos»):
    // its «···» offers it, and the flow's card compares the two.
    const aiRoutine = { id: 'r-ai', name: 'Auditoría con IA', projectPath: shop, kind: 'ai', prompt: 'Cuadra cada factura nueva con su pedido y dime cuáles no cuadran.', schedule: '0 8 * * 1-5', missed: 'once', notify: 'files', paused: false, createdAt: now, lastCheck: now };
    const aiRuns = [1, 2, 3].map((n) => ({ id: `ai-run-${n}`, routineId: 'r-ai', at: now - n * 86_400_000, status: 'ok', recovered: false, seen: true, notify: 'files', durationMs: 240_000 + n * 30_000 }));
    const flowRoutine = { id: 'r-facturas', name: 'Auditoría de facturas', projectPath: shop, kind: 'flow', flow: { name: 'facturas', version: flowPrint }, schedule: '0 8 * * *', missed: 'once', notify: 'files', paused: false, createdAt: now, lastCheck: now };
    await writeFile(join(home, 'routines.json'), JSON.stringify({ version: 1, routines: [{ id: 'axe', name: 'informe-semanal', projectPath: shop, kind: 'script', command: ['true'], schedule: '0 7 * * 1', missed: 'once', notify: 'problems', paused: false, createdAt: now, lastCheck: now }, flowRoutine, openFlow.routine, aiRoutine], runs: [{ id: 'axe-run', routineId: 'axe', at: now, status: 'failed', recovered: false, seen: true, notify: 'problems', exitCode: 1 }, ...aiRuns] }));
    // A flow run with invoices that fit, invoices that wait and one that could not be read: the
    // register's counts, decisions (one changed), steps and what it left, in the routines' tab.
    const { seedFlowDemo } = await import('./support/flow-register-seed.ts');
    await seedFlowDemo({
      file: join(home, 'store.sqlite'), routine: 'axe', person: { id: 'local', name: 'Persona de prueba' },
      startedAt: now - 2 * 3_600_000, decidedBy: 'Marta', beforeBy: 'Luis', model: 'fake/flash',
    });
    // Ajustes › Conectores: one local connector with tools and one remote account that has not been
    // signed in, so the list's states and the detail (permissions, «Encerrada», account) are checked.
    // Nothing starts: viewing a connector never runs it.
    await writeFile(join(home, 'connectors-v2.json'), JSON.stringify({
      version: 2,
      connectors: [
        {
          name: 'archivos', kind: 'local', command: [process.execPath, '-e', 'process.exit(0)'],
          // A mark of «Solo lectura» on a tool that changed since: its chip, and marking it again.
          reads: [{ tool: 'write_file', print: 'before' }],
          global: true, mode: 'ask', tools: [
            { name: 'read_file', description: 'Leer un archivo.', readOnly: true, contract: 'axe-1' },
            { name: 'write_file', description: 'Escribir un archivo.', readOnly: false, contract: 'axe-2' },
          ],
        },
        { name: 'drive', kind: 'remote', url: 'https://example.com/mcp', auth: 'oauth', global: true, mode: 'ask' },
        // A remote that did not answer: its problem in plain words, the raw text folded, and the
        // choice of how it signs in. Kept in the file, so nothing is asked on the network.
        { name: 'servicio', kind: 'remote', url: 'https://example.com/otro', auth: 'key', global: false, projects: [shop], mode: 'ask', problem: { code: 'unreachable', at: now, detail: 'fetch failed' }, headers: [{ name: 'Authorization', prefix: 'Bearer ' }] },
      ],
    }));
    // A rule «Permitir siempre» approved from a session's card, in the project: the tool says where,
    // with «Quitar regla», and Ajustes › Permisos names it in words.
    await writeFile(join(home, 'access.json'), JSON.stringify({
      version: 1,
      grants: [
        { id: 'axe-rule', actor: { kind: 'person', id: 'local' }, subject: { kind: 'connector', id: 'archivos', tool: 'write_file' }, actions: [], decision: 'yes', project: shop, decidedBy: 'person', at: now },
        // A program a panel runs, approved once: its row in Ajustes › Permisos.
        { id: 'axe-page-script', actor: { kind: 'person', id: 'local' }, subject: { kind: 'page-source-script', id: 'scripts/erp.py', tool: 'python3 scripts/erp.py {{year_start}}' }, actions: ['see'], decision: 'yes', project: shop, fingerprint: 'axe', decidedBy: 'person', at: now },
      ],
    }));
    const skill = async (name: string, md: string) => { await mkdir(join(home, 'library', 'user-local', 'skills', name), { recursive: true }); await writeFile(join(home, 'library', 'user-local', 'skills', name, 'SKILL.md'), md); };
    await skill('informe-semanal', '---\nname: informe-semanal\ndescription: "Resume la semana del proyecto en una página."\n---\n\n# Informe semanal\n\nTres apartados: hecho, abierto, siguiente.\n');
    await skill('revisar-contrato', '---\nname: revisar-contrato\ndescription: "Revisa un contrato: partes, fechas e importes."\nmetadata:\n  battuta-kind: "recipe"\n  battuta-title: "Revisar un contrato"\n---\n\n# Revisar un contrato\n\nLee el contrato y señala lo raro.\n');
    await writeFile(join(home, 'library', 'user-local', 'skills', 'revisar-contrato', 'inputs.schema.json'), JSON.stringify({ type: 'object', properties: { cliente: { type: 'string', title: 'Cliente' }, tipo: { type: 'string', title: 'Tipo de contrato', enum: ['Arrendamiento', 'Servicios'] } }, required: ['cliente', 'tipo'], additionalProperties: false }));
    // The screenshots' own state (BATTUTA_SHOTS_SEED=1): a copy of an included recipe whose included
    // one changed, and a skill proposal whose change is already applied. Never in the axe checks.
    if (process.env.BATTUTA_SHOTS_SEED === '1') {
      // A mail account and a filter: Filtros and «Crear filtro» in the shots. The account's server
      // is a closed port: the screenshots show the settings, not a sync.
      await writeFile(join(home, 'mail.json'), JSON.stringify({
        version: 1,
        accounts: [{
          id: 'a1', name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
          imap: { host: '127.0.0.1', port: 1, tls: 'plain' },
          hiddenFolders: [], aliases: [], keepImported: 5_000, notices: 'important',
        }],
        filters: [{
          id: 'f-axe', name: 'Facturas de Bea', enabled: true, condition: { from: 'bea' },
          actions: [{ kind: 'read' }], createdAt: now - 120_000, lastRunAt: now - 60_000, lastRunCount: 3,
          warnedAt: 0, warnedFor: null,
        }],
      }));
      const copied = 'kit-summarize-document';
      await mkdir(join(home, 'library', 'user-local', 'skills', copied), { recursive: true });
      await writeFile(join(home, 'library', 'user-local', 'skills', copied, 'SKILL.md'), await readFile(join(kitDirFor('es'), copied, 'SKILL.md')));
      // A form of its own: the dialog can say that what changed is the form, not the instructions.
      const schema = JSON.parse(await readFile(join(kitDirFor('es'), copied, 'inputs.schema.json'), 'utf8')) as { properties?: Record<string, unknown> };
      await writeFile(join(home, 'library', 'user-local', 'skills', copied, 'inputs.schema.json'), JSON.stringify({ ...schema, properties: { ...schema.properties, extra: { type: 'string', title: 'Extra' } } }));
      await writeFile(join(home, 'library', 'user-local', 'kit-copies.json'), JSON.stringify({ version: 1, copies: { [copied]: { layer: 'battuta-kit', langs: { es: '0'.repeat(64), en: '0'.repeat(64) } } } }));
      const staleSession = '00000000-0000-4000-8000-0000000000a1';
      await seedOutsideSession(home, shop, staleSession, { name: 'propone-cambio' });
      await writeFile(join(home, 'routines.json'), JSON.stringify({ version: 1, routines: [{ id: 'axe', name: 'informe-semanal', projectPath: shop, kind: 'script', command: ['true'], schedule: '0 7 * * 1', missed: 'once', notify: 'problems', paused: false, createdAt: now, lastCheck: now }, flowRoutine, openFlow.routine, aiRoutine], runs: aiRuns, proposals: [{ id: 'axe-stale-routine', sessionId: staleSession, projectPath: shop, createdAt: now, draft: { name: 'informe-semanal', kind: 'script', schedule: '0 7 * * 1', command: ['true'], tested: 'ok' } }] }));
      await writeFile(join(home, 'proposals.json'), JSON.stringify({ version: 1, proposals: [{
        kind: 'skill', id: 'axe-stale-skill', sessionId: staleSession, createdAt: now,
        draft: { name: 'informe-semanal', description: 'Resume la semana del proyecto en una página.', instructions: '# Informe semanal\n\nTres apartados: hecho, abierto, siguiente.' },
      }] }));
    }
    // A recipe of the project's own (the project's skill folder): Recetas and Skills have a project to filter by.
    await mkdir(join(shop, '.claude', 'skills', 'desplegar'), { recursive: true });
    await writeFile(join(shop, '.claude', 'skills', 'desplegar', 'SKILL.md'), '---\nname: desplegar\ndescription: "Despliega la tienda."\nmetadata:\n  battuta-kind: "recipe"\n  battuta-title: "Desplegar"\n---\n\n# Desplegar\n\nSube la tienda.\n');
    const app = await createApp({
      // The language fixed: the screens are pressed by their Spanish texts, whatever the machine's LANG.
      env: { HOME: join(root, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(root, 'claude'), BATTUTA_CLONE_DIR: join(root, 'work'), BATTUTA_SECRETS: opts.secrets ?? 'file', PATH: process.env.PATH, LANG: 'es_ES.UTF-8', GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', ...(opts.apps ? { BATTUTA_APP_PATHS: opts.apps.join(delimiter) } : {}), ...(opts.publicUrl ? { BATTUTA_PUBLIC_URL: opts.publicUrl } : {}) },
      webRoot: opts.webRoot ?? DEFAULT_WEB_ROOT,
      // Estado lists the other Battutas on this computer; a test instance has none, and a capture
      // must never show the paths of the person's other windows.
      otherInstances: async () => ({ state: 'none' }),
      // One scripted turn (the rest as the fake engine does them): a write outside the session's folder, waiting.
      port: 0, engine: new FakeEngine({ turns: {
        'Escribe el informe fuera': [{ permission: { toolName: 'Write', input: { file_path: join(root, 'informes', 'hoy.md'), content: '# Hoy' } } }],
        'Propón la rutina de facturas': [{ propose: { name: 'Auditoría de facturas', kind: 'flow', flujo: 'facturas', schedule: '0 8 * * *', converts: 'r-ai' } }],
        [OPEN_FLOW_ASK]: [{ propose: OPEN_FLOW_PROPOSE }],
        // A caller's own scripted turns (a capture of a page made with create_page, an app's session).
        ...opts.turns,
      } }), mailOn: true,
    });
    closers.push(() => app.close());
    const base = `http://127.0.0.1:${app.port}`;
    const code = async () => ((await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string }).code;
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: await code() }) })).json()) as { session: string };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    // Past the first-start questions, with a project and a session that has a chat.
    await post('/api/first-time', { action: 'skip' });
    await post('/api/modules/profile', { profile: 'development' });
    // Modules off in both starting points (an installed app's), on here so their screens have their axe cases.
    for (const id of opts.modulesOn ?? []) if (!(await post('/api/modules', { id, on: true })).ok) throw new Error(`the module ${id} could not be turned on`);
    await post('/api/demo-project/answer');
    // Tareas with something in every column and in «Cuándo»: one unsorted, one per group, one done,
    // and one discarded behind its fold.
    for (const [text, change] of [['Renovar el dominio', null], ['Llamar al banco', { group: 'today' }], ['Mirar el disco', { group: 'next' }], ['Ordenar las fotos', { group: 'someday' }], ['Pagar la luz', { done: true }]] as const) {
      const { id } = (await (await post('/api/tasks', { text })).json()) as { id: string };
      if (change) await post(`/api/tasks/${id}`, change);
    }
    const { id: discardedTaskId } = (await (await post('/api/tasks', { text: 'Apartada' })).json()) as { id: string };
    await post(`/api/tasks/${discardedTaskId}/discard`, {});
    const { id: projectId } = (await (await post('/api/projects', { path: shop })).json()) as { id: string };
    // One task in review: its card in Te toca and its panel, in every style. It goes through Empezar
    // and the delivery, never by writing a stage the public door does not offer.
    const reviewed = (await (await post('/api/tasks', { text: 'Revisar carrito', project: shop, brief: 'Mirar el carrito' })).json()) as { id: string };
    // An edit that keeps the title and brief it replaced: the history of its panel opens them.
    await post(`/api/tasks/${reviewed.id}`, { text: 'Revisar el carrito', brief: 'Mirar el carrito y los pagos' });
    await post(`/api/tasks/${reviewed.id}/start`, { project: shop });
    await post(`/api/tasks/${reviewed.id}/deliver`, { summary: 'Revisado' });
    // A feature with a slice: its panel says the progress and adds slices; the slice's panel says its
    // parent and opens it. Both are checked, in every style and on a phone.
    const feature = (await (await post('/api/tasks', { text: 'Feature: la tienda', project: shop, group: 'today' })).json()) as { id: string };
    const added = (await (await post(`/api/tasks/${feature.id}/slices`, { text: 'Rebanada: los pagos', brief: 'Solo los pagos' })).json()) as { slice: { id: string } };
    // The slice works in its own Battuta worktree with a commit ahead, and its session is closed:
    // its panel shows the worktree, «Sin juntar con main» and the real «Juntar con main» action.
    const sliceStart = (await (await post(`/api/tasks/${added.slice.id}/start`, { project: shop })).json()) as {
      sessionId?: string; session?: { cwd?: string };
    };
    const tree = sliceStart.session?.cwd;
    if (tree && tree !== shop && sliceStart.sessionId) {
      await writeFile(join(tree, 'cambio.md'), '# Cambio\n');
      execFileSync('git', ['-C', tree, 'add', 'cambio.md'], { stdio: 'pipe' });
      execFileSync('git', ['-C', tree, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'cambio'], { stdio: 'pipe' });
      await post(`/api/sessions/${sliceStart.sessionId}/close`, {});
    }
    const { id: sessionId } = (await (await post('/api/sessions', { cwd: shop, text: 'Revisa el carrito', permissionMode: 'default', name: 'revisa-carrito' })).json()) as { id: string };
    await post(`/api/sessions/${sessionId}/automation/draft`);
    // A routine with steps proposed in that session: its card is in the chat of a screen the axe
    // passes already check, with the steps, the examples' answer and this computer's box.
    await post(`/api/sessions/${sessionId}/messages`, { text: 'Propón la rutina de facturas', mode: 'now' });
    await until(async () => {
      const v = (await (await fetch(`${base}/api/routines`, { headers: { 'x-battuta-session': session } })).json()) as { proposals?: { sessionId: string; draft?: { flujo?: string } }[] };
      return (v.proposals ?? []).some((p) => p.sessionId === sessionId && p.draft?.flujo === 'facturas');
    }, 'the routine with steps proposed in its session', 20_000);
    // The proposal arrives in the middle of its turn, and a message written while a turn runs is joined
    // to it instead of starting one: the turn ends first, as the person would wait for it.
    await until(async () => {
      const v = (await (await fetch(`${base}/api/sessions/${sessionId}`, { headers: { 'x-battuta-session': session } })).json()) as { summary: { state: string } };
      return v.summary.state === 'idle';
    }, 'the turn that proposed the routine over');
    await post(`/api/sessions/${sessionId}/seen`, {});
    // A permission answered in the chat: one folded line, checked by axe with the rest of the screen.
    await post(`/api/sessions/${sessionId}/messages`, { text: 'ask', mode: 'now' });
    let answeredAsk = '';
    await until(async () => {
      const v = (await (await fetch(`${base}/api/sessions/${sessionId}`, { headers: { 'x-battuta-session': session } })).json()) as { summary: { asks?: { id: string }[] } };
      answeredAsk = v.summary.asks?.[0]?.id ?? '';
      return !!answeredAsk;
    }, 'a permission waiting in its session', 20_000);
    assert.equal((await post(`/api/sessions/${sessionId}/asks/${answeredAsk}`, { kind: 'permission', decision: 'allow' })).ok, true, 'the permission is answered');
    await until(async () => {
      const v = (await (await fetch(`${base}/api/sessions/${sessionId}`, { headers: { 'x-battuta-session': session } })).json()) as { summary: { asks?: unknown[]; state?: string } };
      return (v.summary.asks ?? []).length === 0 && v.summary.state === 'idle';
    }, 'the permission answered and the turn over', 20_000);
    // A turn kept running: the box's «Cuándo» menu with its modes on top is checked too.
    const { id: runningId } = (await (await post('/api/sessions', { cwd: shop, text: 'hold', permissionMode: 'default', name: 'turno-en-marcha' })).json()) as { id: string };
    await until(async () => {
      const v = (await (await fetch(`${base}/api/sessions/${runningId}`, { headers: { 'x-battuta-session': session } })).json()) as { summary: { state: string } };
      return v.summary.state === 'running';
    }, 'a turn running in its session', 20_000);
    // One that answers to it: when it ends, revisa-carrito gets its answer, a message between sessions
    // (its own colour, folded), checked in every skin, light and dark.
    await post('/api/sessions', { cwd: shop, text: 'Mira el stock', permissionMode: 'default', name: 'mira-stock', parentId: sessionId });
    await until(async () => {
      const v = (await (await fetch(`${base}/api/sessions/${sessionId}`, { headers: { 'x-battuta-session': session } })).json()) as { items?: { kind: string; origin?: string }[] };
      return (v.items ?? []).some((i) => i.kind === 'user' && i.origin === 'peer');
    }, 'the answer between sessions in revisa-carrito', 20_000);
    // A second one without a draft: «Automatizar» empty, its options and «Creado en esta sesión».
    const { id: emptyId } = (await (await post('/api/sessions', { cwd: shop, text: 'Ordena las notas', permissionMode: 'default', name: 'ordena-notas' })).json()) as { id: string };
    // The stopped card in Te toca exists only once its turn has ended unseen: wait for the server
    // to say so, never for the page to be drawn before that.
    await until(async () => {
      const v = (await (await fetch(`${base}/api/sessions/${emptyId}`, { headers: { 'x-battuta-session': session } })).json()) as { summary: { state: string; unseen: boolean } };
      return v.summary.state === 'idle' && v.summary.unseen;
    }, 'the finished turn waiting in Te toca', 20_000);
    // A recipe's draft and a skill's: the Library editor's form in the tab, with «Probar» and its task.
    // Long commands in the chat: their short titles, a finished background task, a row unfolded.
    const { id: longId } = (await (await post('/api/sessions', { cwd: shop, text: 'longcommand', permissionMode: 'default', name: 'ordenes-largas' })).json()) as { id: string };
    const { id: outsideId } = (await (await post('/api/sessions', { cwd: shop, text: 'Escribe el informe fuera', permissionMode: 'default', name: 'informe-fuera' })).json()) as { id: string };
    // A session taken out of its project: the «outside» screen, with its own header and no list.
    // Its transcript is what the outside screen reads after Battuta lets it go.
    const { id: takenOutId } = (await (await post('/api/sessions', { cwd: shop, text: 'Saca el informe del proyecto', permissionMode: 'default', name: 'fuera-del-proyecto' })).json()) as { id: string };
    const outsideFolder = join(root, 'claude', 'projects', '-tienda');
    await mkdir(outsideFolder, { recursive: true });
    await writeFile(join(outsideFolder, `${takenOutId}.jsonl`), [
      JSON.stringify({ type: 'user', uuid: 'u', parentUuid: null, cwd: shop, entrypoint: 'claude-vscode', message: { role: 'user', content: 'Saca el informe del proyecto' } }),
      JSON.stringify({ type: 'assistant', uuid: 'a', parentUuid: 'u', cwd: shop, message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: 'Hecho: el informe está fuera del proyecto.' }] } }),
    ].join('\n') + '\n');
    await until(async () => {
      const v = (await (await fetch(`${base}/api/sessions/${takenOutId}`, { headers: { 'x-battuta-session': session } })).json()) as { summary?: { state?: string } };
      return v.summary?.state === 'idle';
    }, 'the session to take out is idle', 20_000);
    assert.equal((await post(`/api/sessions/${takenOutId}/release`)).ok, true, 'the session is taken out of its project');
    const { id: recipeDraftId } = (await (await post('/api/sessions', { cwd: shop, text: 'Prepara una receta', permissionMode: 'default', name: 'una-receta' })).json()) as { id: string };
    await post(`/api/sessions/${recipeDraftId}/automation/draft`, { kind: 'recipe' });
    const { id: skillDraftId } = (await (await post('/api/sessions', { cwd: shop, text: 'Prepara una skill', permissionMode: 'default', name: 'una-skill' })).json()) as { id: string };
    await post(`/api/sessions/${skillDraftId}/automation/draft`, { kind: 'skill' });
    // A third that proposes a session with a suggested model: its card's model menu, with «Sugerido» first.
    const { id: proposerId } = (await (await post('/api/sessions', { cwd: shop, text: 'proposesuggested', permissionMode: 'default', name: 'propone' })).json()) as { id: string };
    const { id: openFlowId } = (await (await post('/api/sessions', { cwd: shop, text: OPEN_FLOW_ASK, permissionMode: 'default', name: 'propone-flujo' })).json()) as { id: string };
    await until(async () => ((await (await fetch(`${base}/api/routines`, { headers: { 'x-battuta-session': session } })).json()) as { proposals?: { sessionId: string }[] }).proposals?.some((p) => p.sessionId === openFlowId) ?? false, 'the open flow proposed in its session', 20_000);
    // A task a session proposes, and changes to one and a removal: their cards in Te toca, with the
    // create's Aceptar/Editar/Descartar and the before/after diff of an update.
    const { id: editTaskId } = (await (await post('/api/tasks', { text: 'Ajustar los precios', project: shop })).json()) as { id: string };
    const { id: removeTaskId } = (await (await post('/api/tasks', { text: 'Apuntar una idea', project: shop })).json()) as { id: string };
    await post('/api/sessions', { cwd: shop, text: 'proposetask', permissionMode: 'default', name: 'propone-tarea' });
    await post('/api/sessions', { cwd: shop, text: `proposetaskupdate:${editTaskId}`, permissionMode: 'default', name: 'propone-cambios' });
    await post('/api/sessions', { cwd: shop, text: `proposetaskremove:${removeTaskId}`, permissionMode: 'default', name: 'propone-retirada' });
    let taskCreateProposalId = '';
    let taskUpdateProposalId = '';
    let taskRemoveProposalId = '';
    await until(async () => {
      const v = (await (await fetch(`${base}/api/tasks/proposals`, { headers: { 'x-battuta-session': session } })).json()) as { id: string; mode: string }[];
      taskCreateProposalId = v.find((p) => p.mode === 'create')?.id ?? '';
      taskUpdateProposalId = v.find((p) => p.mode === 'update')?.id ?? '';
      taskRemoveProposalId = v.find((p) => p.mode === 'remove')?.id ?? '';
      return !!taskCreateProposalId && !!taskUpdateProposalId && !!taskRemoveProposalId;
    }, 'the three task proposals in Te toca', 20_000);
    // A task a session wrote, accepted: the table marks it with the session's name, next to the
    // person's own, unmarked. It is its own session, so the three proposal cards stay in Te toca.
    const { id: taskOriginSession } = (await (await post('/api/sessions', { cwd: shop, text: 'proposetask', permissionMode: 'default', name: 'apunta-el-informe' })).json()) as { id: string };
    await until(async () => {
      const v = (await (await fetch(`${base}/api/tasks/proposals`, { headers: { 'x-battuta-session': session } })).json()) as { id: string; mode: string; sessionId: string }[];
      const proposal = v.find((p) => p.mode === 'create' && p.sessionId === taskOriginSession);
      if (!proposal) return false;
      const accepted = await post(`/api/tasks/proposals/${proposal.id}/accept`, {});
      return accepted.ok;
    }, 'the task a session wrote, accepted', 20_000);
    // A document shown to the person: Entregables opens it on its sheet (the reader's bar and the page).
    await writeFile(join(shop, 'informe.md'), '# Informe del trimestre\n\nLas ventas subieron un 12 %.\n\n## Siguiente\n\n- Revisar precios\n- Cerrar el inventario\n');
    await post('/api/sessions', { cwd: shop, text: 'show informe.md', permissionMode: 'default', name: 'ensena-informe' });
    // Entering Entregables opens nothing: its address names the document (`?doc=`) to check it on its sheet.
    let documentId = '';
    await until(async () => {
      const v = (await (await fetch(`${base}/api/deliverables`, { headers: { 'x-battuta-session': session } })).json()) as { delivered?: { id: string }[] };
      documentId = v.delivered?.[0]?.id ?? '';
      return documentId !== '';
    }, 'a deliverable kept', 20_000);
    // A page shown (spec 6, «Páginas»): the reader draws it in its box, with «Descargar en un fichero».
    // Two sources, one of a connector, neither readable here: the bar offers «Poner al día ahora» and
    // each tab says why its data is the last one read.
    const read = '2026-12-15T07:00:00Z';
    await writeFile(join(shop, 'panel.page.json'), JSON.stringify({
      battuta_page: 2,
      recipe: { template: 'panel', title: 'Ventas', time_zone: 'Europe/Madrid', sources: [
        { id: 'ventas', kind: 'file', file: 'ventas.csv', date: 'fecha', label: 'Ventas', system: 'Excel', says: 'Lee las ventas.', units: { importe: { unit: 'EUR', vat: 'excluded' } } },
        { id: 'web', kind: 'connector', date: 'fecha', label: 'Web', system: 'Google Analytics', says: 'Lee las visitas de la web.', call: { connector: 'analytics', tool: 'run_report' } },
      ], tabs: [
        { id: 'r', title: 'Resumen', blocks: [
          { type: 'indicators', items: [{ label: 'Ventas', measure: { source: 'ventas', op: 'sum', column: 'importe' }, format: 'money' }, { label: 'Sesiones', measure: { source: 'web', op: 'sum', column: 'sesiones' } }] },
          { type: 'chart', title: 'Por mes', form: 'columns', by: 'month', measure: { source: 'ventas', op: 'sum', column: 'importe' }, format: 'money', compare: true },
        ] },
        { id: 'w', title: 'Web · Google Analytics', source: 'web', blocks: [{ type: 'chart', title: 'Sesiones al mes', form: 'lines', by: 'month', measure: { op: 'sum', column: 'sesiones' } }] },
      ] },
      data: { sources: {
        ventas: { origin: { kind: 'file', file: 'ventas.csv', readAt: read, modified: read, size: 1, sha256: '0'.repeat(64) },
          columns: [{ name: 'fecha', type: 'date' }, { name: 'importe', type: 'number' }], rows: [['2025-03-02', 90], ['2026-03-02', 150], ['2026-12-14', 80]] },
        web: { origin: { kind: 'connector', connector: 'analytics', tool: 'run_report', readAt: read },
          columns: [{ name: 'fecha', type: 'date' }, { name: 'sesiones', type: 'number' }], rows: [['2026-03-01', 400], ['2026-12-01', 520]] },
      } },
    }));
    await post('/api/sessions', { cwd: shop, text: 'show panel.page.json', permissionMode: 'default', name: 'ensena-panel' });
    let pageId = '';
    await until(async () => {
      const v = (await (await fetch(`${base}/api/deliverables`, { headers: { 'x-battuta-session': session } })).json()) as { delivered?: { id: string; path: string }[] };
      pageId = v.delivered?.find((r) => r.path.endsWith('panel.page.json'))?.id ?? '';
      return pageId !== '';
    }, 'a page kept', 20_000);
    // A session launched from a recipe, with a document: Entregables filtered by that recipe.
    if (process.env.BATTUTA_SHOTS_SEED === '1') {
      const launched = (await (await post('/api/recipes/launch', {
        layer: 'user-local', name: 'revisar-contrato', projectPath: shop, permissionMode: 'default', values: { cliente: 'ACME', tipo: 'Servicios' },
      })).json()) as { sessionId?: string };
      if (launched.sessionId) {
        await post(`/api/sessions/${launched.sessionId}/messages`, { text: 'show informe.md', mode: 'now' });
        await until(async () => {
          const v = (await (await fetch(`${base}/api/deliverables?recipe=revisar-contrato&recipeLayer=user-local`, { headers: { 'x-battuta-session': session } })).json()) as { delivered?: { recipe?: { name?: string } }[] };
          return v.delivered?.some((r) => r.recipe?.name === 'revisar-contrato') === true;
        }, 'the recipe\'s delivery', 20_000);
      }
    }

    // Outside the home (helpers' tempBase), and removed with retries after Chrome has closed (closers
    // run in reverse): a profile left behind weighs 150 to 200 MB.
    const { dir: profile, cleanup: dropProfile } = await tempDir('battuta-axe-chrome-');
    closers.push(() => dropProfile().catch(() => {}));
    // The browser in Spanish too, whatever the machine's: a Battuta with a public address follows the
    // browser's language until the person chooses one (Chrome on Linux takes the system's, English on the CI).
    // And with a mouse, as on a computer: headless Chrome on Linux sees no pointer and says
    // `(hover: none)`, which the page reads as a touch screen (DocumentBar's actions go to «···»).
    const mouse = '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4';
    const proc = spawn(chrome!, ['--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--hide-scrollbars', '--lang=es-ES', '--accept-lang=es-ES,es', mouse, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], env: withoutSecrets() });
    const exited = new Promise<void>((r) => proc.once('exit', () => r()));
    closers.push(async () => {
      // Chrome gets a moment to close and, if it is busy (many checks at once), a hard stop: a
      // child left alive holds its pipes and keeps this file's process running for ever.
      proc.kill();
      let t: NodeJS.Timeout | undefined;
      await Promise.race([exited, new Promise((r) => { t = setTimeout(r, 5000); })]);
      clearTimeout(t);
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill('SIGKILL');
        let hard: NodeJS.Timeout | undefined;
        await Promise.race([exited, new Promise((r) => { hard = setTimeout(r, 5000); })]);
        clearTimeout(hard);
      }
      proc.stderr?.destroy();
      proc.unref();
    });
    const wsUrl = await chromeListening(proc, profile);
    const targets = await (await fetch(`http://127.0.0.1:${new URL(wsUrl).port}/json`)).json() as { type: string; webSocketDebuggerUrl: string }[];
    const ws = new WebSocket(targets.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
    closers.push(() => ws.close());
    await new Promise((ok, fail) => { ws.addEventListener('open', ok); ws.addEventListener('error', () => fail(new Error('could not connect to Chrome'))); });
    let id = 0;
    const waiting = new Map<number, { ok: (v: Record<string, unknown>) => void; fail: (e: Error) => void }>();
    // Chrome gone: every call waiting fails at once with a message, instead of the test's own limit.
    const gone = (why: string) => { for (const w of waiting.values()) w.fail(new Error(why)); waiting.clear(); };
    ws.addEventListener('close', () => gone('the connection to Chrome closed'));
    proc.once('exit', () => gone('Chrome exited'));
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(String(e.data)) as { id?: number; result?: Record<string, unknown>; error?: unknown };
      if (!m.id) return;
      waiting.get(m.id)?.ok(m.result ?? { error: m.error });
      waiting.delete(m.id);
    });
    const send: Send = (method, params = {}) => new Promise((ok, fail) => { const n = ++id; waiting.set(n, { ok, fail }); ws.send(JSON.stringify({ id: n, method, params })); });
    // The installed apps' own data, as the caller's seed makes it (an app's repository, test/app-kit/).
    const seeded = (await opts.seed?.({ post, get: (path) => fetch(`${base}${path}`, { headers: { 'x-battuta-session': session } }), base, session })) ?? {};
    const ids: ScreenIds = {
      documentId, pageId, sessionId, runningId, emptyId, proposerId, openFlowId, recipeDraftId, skillDraftId, longId, projectId, outsideId, takenOutId,
      taskCreateProposalId, taskUpdateProposalId, taskRemoveProposalId, taskId: reviewed.id, apps: seeded,
    };
    // The card of the routine with steps is what that session is checked for, not only its pane.
    SHOWS[`session/${sessionId}`] = 'section.flow-card section[aria-labelledby^="flow-swap-"]';
    SHOWS[`session/${openFlowId}`] = 'section.fc-choices';
    await send('Page.enable');
    await send('Page.navigate', { url: `${base}/#c=${await code()}&to=your-turn` });
    await until(async () => (await evaluate('!!document.querySelector(".bt-rail") && !!document.querySelector("main.bt-sheet-frame")')) === true, 'the signed-in page', 30_000)
      .catch(async (e: Error) => { throw new Error(`${e.message}: ${String(await evaluate('location.href + " " + document.body.innerText.slice(0, 400)'))}`); });
    await evaluate(await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8'));

    async function evaluate(expression: string): Promise<unknown> {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }) as { result?: { value?: unknown }; exceptionDetails?: unknown };
      if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
      return r.result?.value;
    }

    /**
     * One window of `ms` in which the page is drawn (its document, its fonts and images finished, no
     * `aria-busy` inside `main`), no finite animation still running and nothing changed. A window is
     * what tells a screen that is still drawing from one that is done; the wait for it is a real
     * condition, never a fixed pause.
     */
    const quiet = async (ms: number) => (await evaluate(`new Promise((ok) => {
      const done = () => document.readyState === 'complete' && document.fonts.status === 'loaded'
        && [...document.images].every((i) => i.complete)
        && ![...document.querySelectorAll('main [aria-busy="true"]')].some((e) => e.getClientRects().length)
        && document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming?.().iterations === Infinity)
        && !!document.querySelector('main h1, main [role="tablist"], main .bt-inbox-pane, main .bt-turn-detail, .screen h1');
      let n = 0;
      const o = new MutationObserver(() => n++);
      o.observe(document.body, { subtree: true, childList: true, attributes: true });
      setTimeout(() => { o.disconnect(); ok(n === 0 && done()); }, ${ms});
    })`)) === true;

    /** Settled: the screen is drawn and nothing changed in one window; a screen still loading changes within it. */
    async function settled(what: string) {
      await until(() => quiet(300), what, 20_000);
    }

    /**
     * A press that takes its time (a session to open, a draft to save) keeps its button disabled or
     * `aria-busy` until it is done; the next press on the new screen must not land on the old one.
     */
    async function donePress(expr: string, what: string) {
      await until(async () => (await evaluate(`(() => { const b = ${expr}; return !b || (b.disabled !== true && b.getAttribute('aria-busy') !== 'true'); })()`)) === true, what, 20_000);
      await settled(what);
    }

    /** Goes to one screen's address the way the page does and waits until it is drawn and quiet. */
    async function go(route: string): Promise<void> {
      const [path, ...presses] = route.split(' > ');
      if (presses.length) throw new Error(`go goes to one screen; use check for presses: ${route}`);
      await evaluate(`location.hash = ${JSON.stringify(`#/${path}`)}`);
      await settled(`the screen ${path}`);
    }

    /**
     * Each screen, reached the way the page does it (the route lives in the hash), settled, then
     * checked. `route > Botón`: on that screen, the button with that text is pressed first (a form that
     * opens in place, like a routine's «Editar»).
     */
    async function check(routes: string[]): Promise<Shot[]> {
      const out: Shot[] = [];
      for (const route of routes) {
        // `route > press > press…`: pressed in order (a menu, then an entry of it).
        const [path, ...presses] = route.split(' > ');
        const press = presses.at(-1);
        await evaluate(`location.hash = ${JSON.stringify(`#/${path}`)}`);
        await settled(`the screen ${path}`);
        for (const p of presses) {
          if (p.startsWith('~')) {
            // `route > ~text`: the person types it in the table's search. The empty state it
            // reaches — the count, the clear button and the notice — is the screen axe checks.
            const typed = String(await evaluate(`(() => {
              const el = document.querySelector('main .tk-search-slot input');
              if (!el) return 'missing';
              const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
              set.call(el, ${JSON.stringify(p.slice(1))});
              el.dispatchEvent(new Event('input', { bubbles: true }));
              return 'ok';
            })()`));
            assert.equal(typed, 'ok', `#/${path} has the table's search`);
            await until(async () => (await evaluate(`(() => {
              const count = document.querySelector('main .tk-search-count');
              return !!count && !!document.querySelector('main .tk-search-clear')
                && !document.querySelector('main .tk-table-row') && !!document.querySelector('main .ds-empty-notice');
            })()`)) === true, `${p} on ${path}`, 20_000);
            await settled(`${p} on ${path}`);
            continue;
          }
          if (p.startsWith('$')) {
            // `route > $selector`: the element that selector names is pressed (a menu's button with no fixed text).
            const sel = JSON.stringify(`main ${p.slice(1)}`);
            await until(async () => (await evaluate(`!!document.querySelector(${sel})`)) === true, `${p} on ${path}`, 20_000)
              .catch(async (e: Error) => { throw new Error(`${e.message}: ${String(await evaluate('location.hash + " | " + [...document.querySelectorAll("main h1, main .automate-title")].map((x) => x.innerText).join(" ; ")'))}`); });
            await evaluate(`document.querySelector(${sel}).click()`);
            await donePress(`document.querySelector(${sel})`, `${p} on ${path}`);
          } else {
            // By its text, or by its label alone (a menu entry with a note after it).
            const find = `[...document.querySelectorAll('main button')].find((x) => x.textContent.trim() === ${JSON.stringify(p)} || x.firstChild?.textContent?.trim() === ${JSON.stringify(p)})`;
            await until(async () => (await evaluate(`!!${find}`)) === true, `«${p}» on ${path}`, 20_000);
            assert.equal(await evaluate(`(() => { const b = ${find}; b?.click(); return !!b; })()`), true, `#/${path} has «${p}»`);
            await donePress(find, `«${p}» on ${path}`);
          }
        }
        // The address's query counts first: the same base screen has another face in `?tab=edit`.
        const about = SHOWS[route]
          ?? (route.startsWith('your-turn > $[data-turn-key="task-proposal-') ? '^div.bt-turn-detail' : undefined)
          ?? (route.includes('data-turn-key="flow-') ? '^div.flow-case-body' : undefined)
          ?? (route.includes('data-turn-key="stopped-') ? '^div.bt-session-turn' : undefined)
          ?? SHOWS[route.split('?')[0]!.replace(/\/[0-9a-f-]{8,}$/, '')]
          ?? SHOWS[route.split('?')[0]!.replace(/\/[0-9a-f-]{8,}/g, '/:id')];
        // A detail shows what it is about, not an empty «not found», before axe looks at it: what is
        // checked is the real screen. A press that opens another screen (a routine's «Editar» opens
        // its session) is checked once that screen shows what it must, never on the way there.
        if (about) {
          await until(async () => ELEMENT.test(about)
            ? (await evaluate(`!!document.querySelector(${JSON.stringify(where(about))})`)) === true
            : String(await evaluate('document.querySelector("main")?.innerText ?? ""')).includes(about), `#/${route} shows «${about}»`, 20_000)
            // What is on screen instead (a toast, a dialog, the address), so a failure says why.
            .catch(async (e: Error) => { throw new Error(`${e.message}: ${String(await evaluate('location.hash + " | " + [...document.querySelectorAll("[role=alertdialog], [role=status], [role=alert]")].map((x) => x.innerText.slice(0, 200)).join(" / ")'))}`); });
        }
        const violations = await evaluate(`axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }, resultTypes: ['violations'] })
          .then((r) => r.violations.map((v) => ({ id: v.id, nodes: v.id !== 'target-size' || !document.querySelector('main .model-menu, main .pick-menu') ? v.nodes
              : v.nodes.filter((n) => !!document.querySelector(n.target.join(' '))?.closest('.model-menu, .pick-menu')) }))
            .filter((v) => v.nodes.length)
            .map((v) => ({ id: v.id, targets: v.nodes.slice(0, 4).map((n) => n.target.join(' ') + ' — ' + (n.any[0]?.message || n.all[0]?.message || n.none[0]?.message || '').slice(0, 140)) })))`) as Shot['violations'];
        // «Responde a…» open: it fits the screen and its list scrolls inside it (on a phone too).
        if (path?.startsWith('session/') && presses.includes('Que responda a otra sesión…')) {
          const fits = await evaluate(`(() => { const m = document.querySelector('main .pick-menu'); if (!m) return 'none'; const b = m.getBoundingClientRect(); const l = m.querySelector('.pick-list'); return b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight + 1 && l && getComputedStyle(l).overflowY === 'auto' ? 'ok' : JSON.stringify({ left: b.left, right: b.right, bottom: b.bottom, width: innerWidth, height: innerHeight }); })()`);
          assert.equal(fits, 'ok', `#/${route}: the session picker fits the screen and scrolls`);
        }
        // An open model menu fits the screen (a pill near the right edge at 390 px must not push it out).
        if (path?.startsWith('session/') && press?.includes('model-')) {
          const fits = await evaluate(`(() => { const m = document.querySelector('main .model-menu, main .bt-model-popover'); if (!m) return 'none'; const b = m.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth ? 'ok' : JSON.stringify({ left: b.left, right: b.right, width: innerWidth }); })()`);
          assert.equal(fits, 'ok', `#/${route}: the model menu fits the screen`);
        }
        out.push({ route, violations: violations.filter((v) => RULES.has(v.id)) });
        // Popovers of this screen are closed before the next one, as a person's mousedown would; a
        // confirmation left open (the conversion's question) is closed as «no», and closing it saves nothing.
        await evaluate(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
        await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await evaluate(`document.querySelector('.ds-dialog-back')?.click()`);
      }
      return out;
    }

    const report = (shots: Shot[]) => shots.filter((s) => s.violations.length).map((s) => `#/${s.route}\n${s.violations.map((v) => `  ${v.id}\n    ${v.targets.join('\n    ')}`).join('\n')}`).join('\n');

    async function view(width: number, height: number, mobile: boolean, scheme: 'light' | 'dark') {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    }

    return {
      ids,
      send,
      evaluate,
      go,
      check,
      view,
      report,
      post,
      async close() {
        const failed: unknown[] = [];
        for (const close of closers.reverse()) { try { await close(); } catch (e) { failed.push(e); } }
        if (failed.length) throw failed[0];
      },
    };
  } catch (e) {
    // A setup that fails half-way leaves nothing running behind it.
    for (const close of closers.reverse()) { try { await close(); } catch { /* the first failure is the one to tell */ } }
    throw e;
  }
}

/** The three skins of the design system on the screens with small text, and Entregables on its sheet. */
export async function skinShots(p: A11yPage, skin: Skin, scheme: 'light' | 'dark'): Promise<Shot[]> {
  await p.view(1280, 860, false, scheme);
  assert.equal((await p.post('/api/ui', { skin: { id: skin } })).ok, true, `the ${skin} skin is on`);
  await until(async () => (await p.evaluate('document.documentElement.dataset.skin')) === skin, `the ${skin} skin on the page`, 10_000);
  // Entregables also with its filters open (their options, their small text on the skin's colours);
  // Automatizar's three tabs, with a group's ⓘ and each Filtros open, and Rutinas' calendar.
  // Proyectos too: its cards' small text on each skin.
  const shots = await p.check(['your-turn', 'new', `session/${p.ids.sessionId}`, ...(scheme === 'light' ? originRoutes(p.ids) : []), 'projects', 'settings', 'deliverables', FILTERS, ...AUTOMATE, 'tasks']);
  // Entregables with its document on the sheet (named by the address), not only the empty pane.
  const doc = `deliverables?doc=${encodeURIComponent(p.ids.documentId)}`;
  shots.push(...await p.check([doc]));
  await until(async () => (await p.evaluate('!!document.querySelector("main .bt-reader .doc")')) === true, 'the document open in Entregables', 20_000);
  shots.push(...await p.check([doc]));
  if (scheme === 'light') shots.push(...await p.check([`${doc}&from=inbox`]));
  shots.push(...await p.check(['design', 'design > Abrir diálogo', 'design > Abrir pregunta']));
  return shots;
}

/**
 * The axe project's flow: one invoice waiting for the person, so «Te toca» has a flow routine's row
 * and its sheet (the facts with their quotes, the invoice and the outputs). The Python step is
 * played in JavaScript, as in the flows' own tests; nothing is sent and no model is called.
 */
async function seedFlowCards(home: string, shop: string): Promise<string> {
  const definition = {
    version: 1,
    casos: { carpeta: 'facturas', patron: '*.pdf', nombre: { uno: 'factura', varios: 'facturas' } },
    pasos: [
      // It goes out to one site: «Qué hace» and the step's card say it (spec 6, «Pasos que salen a internet»).
      { id: 'comparar', tipo: 'python', script: 'comparar.py', explica: 'Comprueba la factura con su pedido.', red: ['api.ejemplo.es'] },
      {
        id: 'revisar', tipo: 'visto_bueno', si: 'comparar.estado != correcta', explica: 'Te enseña la factura que no cuadra.',
        campos: [
          { nombre: 'Número', campo: 'comparar.numero' },
          { nombre: 'Proveedor', campo: 'comparar.proveedor' },
          { nombre: 'Base', campo: 'comparar.base' },
          { nombre: 'Diferencia', campo: 'comparar.diferencia' },
        ],
        salidas: [
          { id: 'pedir_correccion', texto: 'Pedir corrección' },
          { id: 'aceptar_diferencia', texto: 'Aceptar la diferencia' },
          { id: 'rechazar', texto: 'Rechazar' },
          { id: 'pedir_datos', texto: 'Pedir datos' },
        ],
      },
    ],
    resultado: { numero: 'comparar.numero', estado: 'comparar.estado' },
  };
  await writeFlow(shop, 'facturas', definition, { 'comparar.py': 'print("played by the test")\n' });
  await mkdir(join(shop, 'facturas'), { recursive: true });
  const invoice = join(shop, 'facturas', 'factura-0142.pdf');
  await copyFile(join('test', 'fixtures', 'flows', 'facturas', 'ejemplos', 'casos', 'gen-9001.pdf'), invoice);
  // A file touched in the last minute waits for the next run: this one is from an hour ago.
  const old = new Date(Date.now() - 3_600_000);
  await utimes(invoice, old, old);
  const loaded = await loadFlow(shop, 'facturas', { forbidden: [] });
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
  const version = {
    routine: 'r-facturas', fingerprint: flowFingerprint(loaded.flow.files, new Map()), name: 'facturas',
    files: Object.fromEntries(loaded.flow.files), models: {}, enclosed: true, acceptedBy: 'local', acceptedAt: Date.now() - 2 * 86_400_000,
  };
  // The store the app uses, written as its person before it opens the flow spaces: a second SQLite
  // connection to the same file, closed as soon as the card is there.
  const raw = new SqliteDataStore({ file: join(home, 'store.sqlite'), idleMs: 1_000 });
  try {
    const store = new GuardedDataStore(raw, { id: 'local', name: 'local' });
    const records = new FlowRecords(store, { id: 'local', name: 'local' });
    await records.saveVersion(version, { kind: 'project', id: 'axe' });
    // Where the flow got to, so its Ajustes show «Memoria del flujo» with something in it.
    await new FlowMemory(records, { routine: 'r-facturas', scope: { kind: 'project', id: 'axe' } }).save({ siguiente: 7, hechas: { busqueda: '2026-12-01' } });
    const runner = new FlowRunner({
      records,
      python: fakePython({ comparar: () => ({ numero: '0142', proveedor: 'Imprenta Sol', base: 216, diferencia: 24, estado: 'diferencia' }) }),
      ai: async () => ({ ok: false, error: 'not used' }),
      flowOf: async (v, r) => storedFlow(v, r.projectRoot, join(r.projectRoot, '.battuta-project', 'flujos', v.name)),
      forbidden: [],
      // Its invoices were just written (their change time is now): taken at once.
      recentMs: 0,
    });
    await runner.start({ id: 'r-facturas', projectRoot: shop, scope: { kind: 'project', id: 'axe' } }, { version: version.fingerprint, trigger: 'test' });
  } finally {
    await raw.close();
  }
  return version.fingerprint;
}
