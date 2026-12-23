import { z } from 'zod';
import { PERMISSION_MODES } from './sessions-file.ts';
import { LevelsSchema } from './levels/schema.ts';
import { ASSISTANTS } from '../shared/assistants.ts';
import { CONTEXT_LIMITS, isContextLimit } from '../shared/context-limit.ts';
import { PACKAGE_NAME } from '../system/system-packages.ts';
import { readChoice } from '../shared/modules.ts';
import { TRACING_HEADER_NAME, TRACING_HEADER_VALUE, TRACING_HEADERS_MAX } from '../shared/tracing.ts';
import { MAX_GIT_OFFERS, MAX_PROJECT_FOLDS, PANEL_FOLDS, isProjectFoldId, PROJECT_PANELS, type BrandConfig, type PanelFold, type PanelFolds, type ProjectFolds, type ProjectPanel, type SessionFolds, type SkinId } from '../shared/api.ts';
import { TASK_GROUPS, TASKS_TABLE_ORDERS, TASKS_TABLE_STAGES, defaultTasksPrefs, defaultTasksTableFilters, type TasksPrefs, type TasksTableFilters, type TasksTableOrder, type TasksTableStage, type TasksTableWhen, type TasksViewMode } from '../shared/tasks.ts';

/** One assistant's default inside the per-assistant map (spec 6, phase 1). */
const AssistantDefault = z.object({
  model: z.string().min(1).max(300).nullable().optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable().optional(),
  ultracode: z.boolean().default(false),
});

/** Ajustes › Sesiones coordinadoras (spec 6, phase 3): the team of a session and its brakes. */
export const TeamSettingsSchema = z.object({
  /** Off by default: a session creates daughters only when its switch is turned on. */
  defaultOn: z.boolean().default(false),
  /** When it was turned on: only sessions of the person created after it inherit it. */
  defaultSince: z.number().optional(),
  childrenPerSession: z.number().int().min(1).max(20).default(5),
  openChildren: z.number().int().min(1).max(20).default(10),
  /** The coordinator is level 1; 2 means a daughter cannot create another session. */
  depth: z.number().int().min(2).max(3).default(2),
}).default({ defaultOn: false, childrenPerSession: 5, openChildren: 10, depth: 2 });

/** Ajustes › Datos › Trazas: send traces, where to, and whether the messages' text goes with them. */
export const TracingSettingsSchema = z.object({
  on: z.boolean().default(false),
  url: z.string().max(2000).optional(),
  text: z.boolean().default(false),
});
export type TracingSettings = z.infer<typeof TracingSettingsSchema>;
/**
 * A change of Trazas. `url` empty clears it. `headers` is the whole list: a header without `value`
 * keeps the one saved under its name.
 */
export const TracingChangeSchema = z.object({
  on: z.boolean().optional(),
  url: z.string().max(2000).optional(),
  text: z.boolean().optional(),
  headers: z.array(z.object({ name: z.string().regex(TRACING_HEADER_NAME), value: z.string().regex(TRACING_HEADER_VALUE).optional() }).strict()).max(TRACING_HEADERS_MAX).optional(),
}).strict();
export type TracingChange = z.infer<typeof TracingChangeSchema>;

/** Schemas of Battuta's own preference files in BATTUTA_HOME (spec 4). */
export const SettingsSchema = z.object({
  version: z.literal(1),
  language: z.enum(['es', 'en']).optional(),
  theme: z.enum(['system', 'light', 'dark']).default('system'),
  port: z.number().int().min(1).max(65535).default(8790),
  allowedOrigins: z.array(z.string()).default([]),
  /** Ajustes › Conectores: the person allows a server on their own network (https, private range). */
  allowPrivateNetworks: z.boolean().default(false),
  /** «Los flujos pueden llegar a la red privada»: another index, and a code step with internet, may reach a private network; never this computer nor a cloud's metadata. Off by default; with several people, whoever administers. */
  flowsPrivateNetworks: z.boolean().default(false),
  /** ask: offered once in Te toca (spec 6). */
  notifications: z.enum(['ask', 'on', 'off']).default('ask'),
  /** Default destination of «Clonar» (spec 6). */
  cloneDir: z.string().optional(),
  /**
   * The last name and email typed in «Iniciar git», to fill the dialog next time. They
   * go into each new repository's own config, never into the user's global git config.
   */
  gitInitAuthor: z.object({ name: z.string().max(200), email: z.string().max(300) }).optional(),
  /**
   * The cleanup: test mode only writes what it would do; real removes Battuta's own worktrees (spec 6).
   * A new installation starts real; an existing one keeps what its file says.
   */
  cleanupMode: z.enum(['test', 'real']).default('test'),
  /**
   * The person chose the mode (Ajustes › Limpieza), or the installation started with real: the file
   * kept `test` also when nobody chose it, so an existing one in test is offered the change once in Estado.
   */
  cleanupChosen: z.boolean().optional(),
  /** What new sessions start with, and the starred models (spec 6). */
  defaults: z.object({
    model: z.string().max(300).optional(),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
    ultracode: z.boolean().default(false),
    permissionMode: z.enum(PERMISSION_MODES).default('default'),
    /** «Permitir saltarse los permisos»: only then is the mode in the menu and in Mayús+Tab. */
    allowBypass: z.boolean().default(false),
    /** Each assistant's own default; absent on an older file, where `model` is the one for all. */
    byAssistant: z.partialRecord(z.enum(ASSISTANTS), AssistantDefault).optional(),
    /**
     * «Tamaño máximo de conversación» (spec 6): null or absent, no limit. A size this version does not
     * know (a later one's) reads as no limit, never as a broken file.
     */
    contextLimit: z.unknown().transform((v) => (v === undefined ? undefined : isContextLimit(v) ? v : null)).optional(),
  }).default({ ultracode: false, permissionMode: 'default', allowBypass: false }),
  favorites: z.array(z.string().max(300)).max(200).default([]),
  /** Ajustes › Niveles (spec 6, phase 2): the four presets, their reserves and the type table. */
  levels: LevelsSchema.optional(),
  /** Ajustes › Servidor: system programs installed when the container starts (server phase). */
  systemPackages: z.array(z.string().regex(PACKAGE_NAME)).max(50).default(['jq']),
  /**
   * Ajustes › Módulos: the start profile and the changes on it. Additive: absent is an
   * install from before (Desarrollo, everything on), and a broken value never fails the file.
   */
  modules: z.unknown().transform((v) => (v === undefined ? undefined : readChoice(v))).optional(),
  /** Historial: how many days versions are kept (90 unless changed). */
  historyDays: z.number().int().min(1).max(3650).optional(),
  /**
   * The cap on a coordinator session (spec 6): messages with those that answer to it without the user.
   * Optional on purpose: a file that saved 10 keeps 10; one without it reads as the team's 30
   * (limits.ts, DEFAULT_MESSAGES), never as a silent change of what was saved.
   */
  coordinatorCap: z.number().int().min(1).max(100).optional(),
  /** Ajustes › Sesiones coordinadoras (spec 6, phase 3): the team's switch by default and its brakes. */
  team: TeamSettingsSchema,
  /**
   * The guided first time: `pending` while a new install has not created
   * Mi Espacio or skipped it. Absent is an install from before, which never sees it. A value this
   * version does not know never fails the file: it reads as not asked.
   */
  firstTime: z.unknown().transform((v) => (v === 'pending' || v === 'done' ? v : undefined)).optional(),
  /**
   * The adaptive step after Mi Espacio: `pending` until it is done or
   * skipped. Absent is an install from before, which never sees it.
   */
  prepare: z.unknown().transform((v) => (v === 'pending' || v === 'done' || v === 'skipped' ? v : undefined)).optional(),
  /**
   * «Descargar y empezar» on the first time's screen while OpenCode downloads: «Empezar» runs by
   * itself once it is ready, after a reload or a restart too. `demo`: its box was left checked.
   */
  firstRunOrder: z.object({ demo: z.boolean() }).optional().catch(undefined),
  /** How Claude's sessions enter: the CLI's account, or the Anthropic key in the secret store. */
  claudeAuth: z.enum(['account', 'key']).default('account'),
  /** Ajustes › Acerca de, in the app: look for published versions. Absent is on. */
  updateCheck: z.boolean().optional(),
  /** Ajustes › Datos › Trazas (spec 6): off by default; the headers' values live in the secret store. */
  tracing: TracingSettingsSchema.optional().catch(undefined),
});
export const SystemPackagesSchema = z.object({ packages: z.array(z.string().regex(PACKAGE_NAME)).max(50) });
/** Ajustes › Modelos and Permisos (spec 6). null clears model or effort. */
export const DefaultsSchema = z.object({
  model: z.string().min(1).max(300).nullable().optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable().optional(),
  ultracode: z.boolean().optional(),
  permissionMode: z.enum(PERMISSION_MODES).optional(),
  allowBypass: z.boolean().optional(),
  byAssistant: z.partialRecord(z.enum(ASSISTANTS), AssistantDefault).optional(),
  favorites: z.array(z.string().min(1).max(300)).max(200).optional(),
  /** «Tamaño máximo de conversación»: one of the sizes, or null for no limit. */
  contextLimit: z.union(CONTEXT_LIMITS.map((n) => z.literal(n)) as [z.ZodLiteral<128_000>, z.ZodLiteral<256_000>, z.ZodLiteral<500_000>]).nullable().optional(),
});
export const NotificationsSchema = z.object({ value: z.enum(['on', 'off']) });
/** Ajustes › General (spec 6). */
export const GeneralSchema = z.object({ language: z.enum(['es', 'en']).optional(), theme: z.enum(['system', 'light', 'dark']).optional(), cloneDir: z.string().min(1).max(4096).optional(), coordinatorCap: z.number().int().min(1).max(100).optional(), allowPrivateNetworks: z.boolean().optional(), flowsPrivateNetworks: z.boolean().optional() });
export type Settings = z.infer<typeof SettingsSchema>;
export const defaultSettings = (): Settings => ({ version: 1, theme: 'system', port: 8790, allowedOrigins: [], allowPrivateNetworks: false, flowsPrivateNetworks: false, notifications: 'ask', cleanupMode: 'test', defaults: { ultracode: false, permissionMode: 'default', allowBypass: false }, favorites: [], systemPackages: ['jq'], coordinatorCap: 30, team: { defaultOn: false, childrenPerSession: 5, openChildren: 10, depth: 2 }, claudeAuth: 'account' });

export const SidebarSchema = z.object({ collapsed: z.boolean(), width: z.number().int().min(180).max(640) });
/** The context panel's width (spec 6): dragged by its left edge, 240 to 480. */
export const ContextSchema = z.object({ width: z.number().int().min(240).max(480) });
/** The context panel's folds: a yes or no per known block; anything else is dropped. */
export const PanelFoldsSchema = z.object(Object.fromEntries(PANEL_FOLDS.map((k) => [k, z.boolean().optional()])) as Record<PanelFold, z.ZodOptional<z.ZodBoolean>>);
/** One-letter shortcuts (J, K, A, D, 1–9) on or off for this person (WCAG 2.1.4); on by default. */
export const KeysSchema = z.object({ letters: z.boolean() });
/** «Recientes» in the rail: the sessions that did something in the last N hours, 1 to 168. */
export const RecentsSchema = z.object({ hours: z.number().int().min(1).max(168) });
/** At most 50 pinned sessions, in the order they were pinned. */
export const MAX_PINS = 50;
/** Ficheros' «Ver ocultos e ignorados» (spec 6): off until the person turns it on, then remembered. */
export const FilesPrefsSchema = z.object({ showHidden: z.boolean() });
export const SKIN_IDS = ['warm', 'corp', 'terra'] as const;
export const SkinSchema = z.object({ id: z.enum(SKIN_IDS) });
/** The projects whose offer of developer tools was answered: ids, at most MAX_GIT_OFFERS. */
export const GitOfferDismissedSchema = z.array(z.string().min(1).max(200)).max(MAX_GIT_OFFERS);
const okProjectId = isProjectFoldId;
/** The folded panels of each project's page: known panels under well-formed ids, at most MAX_PROJECT_FOLDS projects. */
export const ProjectFoldsSchema = z
  .record(z.string().refine(okProjectId, 'not a project id'), z.array(z.enum(PROJECT_PANELS)).max(PROJECT_PANELS.length))
  .refine((v) => Object.keys(v).length <= MAX_PROJECT_FOLDS, { message: 'too many projects' });
/** The projects folded or unfolded by hand in Sesiones' column: booleans under well-formed ids, at most MAX_PROJECT_FOLDS. */
export const SessionFoldsSchema = z
  .record(z.string().refine(okProjectId, 'not a project id'), z.boolean())
  .refine((v) => Object.keys(v).length <= MAX_PROJECT_FOLDS, { message: 'too many projects' });
/** The table's filters this person left, without the search (which belongs to the visit). */
export const TasksTableFiltersSchema = z.object({
  stage: z.enum(TASKS_TABLE_STAGES),
  project: z.string().min(1).max(4096),
  when: z.enum(['all', ...TASK_GROUPS]),
}).strict();
/** Tareas as this person left it, remembered in ui.json: the view, the table's filters and its order. */
export const TasksPrefsSchema = z.object({ view: z.enum(['table', 'board']), filters: TasksTableFiltersSchema, order: z.enum(TASKS_TABLE_ORDERS) }).strict();
/** A save of the Tareas block: each field may come alone, and the server keeps the ones it does not name. */
export const TasksPrefsPatchSchema = z.object({ view: z.enum(['table', 'board']).optional(), filters: TasksTableFiltersSchema.optional(), order: z.enum(TASKS_TABLE_ORDERS).optional() }).strict()
  .refine((v) => v.view !== undefined || v.filters !== undefined || v.order !== undefined, { message: 'nothing to save' });
/**
 * «Primeros pasos» for this person: open since their Mi Espacio was made on a new install, closed once
 * done or taken away, and open again from Ajustes. Absent is an install from before.
 */
export const FirstStepsSchema = z.enum(['open', 'closed']);
export const UiPrefsSchema = z.object({ sidebar: SidebarSchema, context: ContextSchema, folds: PanelFoldsSchema, keys: KeysSchema, pins: z.array(z.string()).max(MAX_PINS), recents: RecentsSchema, files: FilesPrefsSchema, skin: SkinSchema, gitOfferDismissed: GitOfferDismissedSchema, projectFolds: ProjectFoldsSchema, sessionFolds: SessionFoldsSchema, tasks: TasksPrefsSchema, firstSteps: FirstStepsSchema.optional() });
/** A save of one block: the server keeps the others (the rail, the panel's width and its folds
 * save apart). An empty patch has nothing to change and is refused instead of rewriting the file. */
// The pins are never in it: they change one at a time (POST /api/ui/pins), so a stale page cannot write an old list.
export const UiPrefsPatchSchema = z.object({ sidebar: SidebarSchema.optional(), context: ContextSchema.optional(), folds: PanelFoldsSchema.optional(), keys: KeysSchema.optional(), recents: RecentsSchema.optional(), files: FilesPrefsSchema.optional(), skin: SkinSchema.optional(), gitOfferDismissed: GitOfferDismissedSchema.optional(), projectFolds: ProjectFoldsSchema.optional(), sessionFolds: SessionFoldsSchema.optional(), tasks: TasksPrefsPatchSchema.optional(), firstSteps: FirstStepsSchema.optional() }).strict()
  .refine((v) => v.sidebar !== undefined || v.context !== undefined || v.folds !== undefined || v.keys !== undefined || v.recents !== undefined || v.files !== undefined || v.skin !== undefined || v.gitOfferDismissed !== undefined || v.projectFolds !== undefined || v.sessionFolds !== undefined || v.tasks !== undefined || v.firstSteps !== undefined, { message: 'nothing to save' });
/** One pin changed: the server checks the session and applies it to what is saved. */
export const PinOpSchema = z.object({ op: z.enum(['pin', 'unpin']), id: z.string().min(1).max(200) });
// An older ui.json has no `context`: it comes with the default and its sidebar is kept. A panel
// block out of range comes back at 280 too, instead of taking the whole file (and the rail) down.
// The default is a fresh object on every parse: a shared one could be changed by whoever reads it.
const contextOrDefault = (v: unknown): { width: number } => {
  const parsed = ContextSchema.safeParse(v);
  return parsed.success ? parsed.data : { width: 280 };
};
// The same for the folds: a file older than them, or a broken block, opens with every default.
const foldsOrNone = (v: unknown): PanelFolds => {
  const parsed = PanelFoldsSchema.safeParse(v);
  return parsed.success ? Object.fromEntries(Object.entries(parsed.data).filter(([, x]) => x !== undefined)) : {};
};
// And the shortcuts: a file older than the setting, or a broken block, opens with them on.
const keysOrDefault = (v: unknown): { letters: boolean } => {
  const parsed = KeysSchema.safeParse(v);
  return parsed.success ? parsed.data : { letters: true };
};
// The pins: texts, no repeats, at most 50, whatever the file held; the hours, 20 when missing or out of range.
const pinsOrNone = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 200))].slice(0, MAX_PINS) : []);
const recentsOrDefault = (v: unknown): { hours: number } => {
  const parsed = RecentsSchema.safeParse(v);
  return parsed.success ? parsed.data : { hours: 20 };
};
// Ficheros' toggle: off when missing or unreadable (an older ui.json has none).
const filesOrDefault = (v: unknown): { showHidden: boolean } => {
  const parsed = FilesPrefsSchema.safeParse(v);
  return parsed.success ? parsed.data : { showHidden: false };
};
// Skin: warm when missing or unreadable (an older ui.json has none).
const skinOrDefault = (v: unknown): { id: SkinId } => {
  const parsed = SkinSchema.safeParse(v);
  return parsed.success ? parsed.data : { id: 'warm' };
};
// The answered git offers: texts, no repeats, at most MAX_GIT_OFFERS; none when missing or broken.
const gitOffersOrNone = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 200))].slice(-MAX_GIT_OFFERS) : []);
// The folded panels: what is readable of it is kept (known panels, well-formed ids, no repeats, the
// newest MAX_PROJECT_FOLDS); a broken block reads as none folded and never takes the file with it.
const KNOWN_PANELS = new Set<string>(PROJECT_PANELS);
const projectFoldsOrNone = (v: unknown): ProjectFolds => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const kept = Object.entries(v).flatMap(([id, list]): [string, ProjectPanel[]][] => {
    if (!okProjectId(id) || !Array.isArray(list)) return [];
    const panels = [...new Set(list.filter((x): x is ProjectPanel => typeof x === 'string' && KNOWN_PANELS.has(x)))];
    return panels.length ? [[id, panels]] : [];
  });
  return Object.fromEntries(kept.slice(-MAX_PROJECT_FOLDS));
};
// The column's folds: booleans under well-formed ids, the newest MAX_PROJECT_FOLDS; a broken block
// reads as none (every project follows the column's rule) and never takes the file with it.
const sessionFoldsOrNone = (v: unknown): SessionFolds => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const kept = Object.entries(v).filter((e): e is [string, boolean] => okProjectId(e[0]) && typeof e[1] === 'boolean');
  return Object.fromEntries(kept.slice(-MAX_PROJECT_FOLDS));
};
// Tareas, field by field: a file older than the filters keeps its view, and a broken filter or order
// resets only itself. A block the page does not know never changes the rest of the file.
const tasksViewOrDefault = (v: unknown): TasksViewMode => {
  const parsed = z.enum(['table', 'board']).safeParse(v);
  return parsed.success ? parsed.data : 'table';
};
const tasksStageOrDefault = (v: unknown): TasksTableStage => {
  const parsed = z.enum(TASKS_TABLE_STAGES).safeParse(v);
  return parsed.success ? parsed.data : 'all';
};
const tasksProjectOrAll = (v: unknown): string => (typeof v === 'string' && v.length > 0 && v.length <= 4096 ? v : 'all');
const tasksWhenOrDefault = (v: unknown): TasksTableWhen => {
  const parsed = z.enum(['all', ...TASK_GROUPS]).safeParse(v);
  return parsed.success ? parsed.data : 'all';
};
const tasksOrderOrDefault = (v: unknown): TasksTableOrder => {
  const parsed = z.enum(TASKS_TABLE_ORDERS).safeParse(v);
  return parsed.success ? parsed.data : 'stage';
};
const tasksFiltersOrDefault = (v: unknown): TasksTableFilters => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return defaultTasksTableFilters();
  const filters = v as Record<string, unknown>;
  return { stage: tasksStageOrDefault(filters.stage), project: tasksProjectOrAll(filters.project), when: tasksWhenOrDefault(filters.when) };
};
const tasksOrTable = (v: unknown): TasksPrefs => {
  const block = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
  return { view: tasksViewOrDefault(block.view), filters: tasksFiltersOrDefault(block.filters), order: tasksOrderOrDefault(block.order) };
};
/**
 * The person's ui.json. `detectedLanguage`: on a server, the browser's language of the person's
 * first signed-in request while no language is chosen; kept for restarts and other
 * browsers, never a choice. `language`: the language the person chose, in Ajustes or at the first
 * start; it rules over the server's `settings.language`, which a version before wrote.
 */
export const UiFileSchema = z.object({ version: z.literal(1), sidebar: SidebarSchema, context: z.any().optional().transform(contextOrDefault), folds: z.any().optional().transform(foldsOrNone), keys: z.any().optional().transform(keysOrDefault), pins: z.any().optional().transform(pinsOrNone), recents: z.any().optional().transform(recentsOrDefault), files: z.any().optional().transform(filesOrDefault), skin: z.any().optional().transform(skinOrDefault), gitOfferDismissed: z.any().optional().transform(gitOffersOrNone), projectFolds: z.any().optional().transform(projectFoldsOrNone), sessionFolds: z.any().optional().transform(sessionFoldsOrNone), tasks: z.any().optional().transform(tasksOrTable), firstSteps: FirstStepsSchema.optional().catch(undefined), detectedLanguage: z.enum(['es', 'en']).optional().catch(undefined), language: z.enum(['es', 'en']).optional().catch(undefined) });
export type UiFile = z.infer<typeof UiFileSchema>;
export const defaultUi = (): UiFile => ({ version: 1, sidebar: { collapsed: false, width: 250 }, context: { width: 280 }, folds: {}, keys: { letters: true }, pins: [], recents: { hours: 20 }, files: { showHidden: false }, skin: { id: 'warm' }, gitOfferDismissed: [], projectFolds: {}, sessionFolds: {}, tasks: defaultTasksPrefs() });

const CSS_COLOR = /^(?:#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|rgba?\(\s*\d{1,3}(?:\.\d+)?%?(?:\s*,\s*|\s+)\d{1,3}(?:\.\d+)?%?(?:\s*,\s*|\s+)\d{1,3}(?:\.\d+)?%?(?:\s*(?:,|\/)\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\)|hsla?\(\s*\d{1,3}(?:\.\d+)?(?:deg|rad|grad|turn)?(?:\s*,\s*|\s+)\d{1,3}(?:\.\d+)?%(?:\s*,\s*|\s+)\d{1,3}(?:\.\d+)?%(?:\s*(?:,|\/)\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\))$/;
const CSS_RADIUS = /^(?:0|\d{1,4}(?:\.\d{1,4})?(?:px|rem|em|%))(?:\s+(?:0|\d{1,4}(?:\.\d{1,4})?(?:px|rem|em|%))){0,3}$/;
const SAFE_SVG_TAGS = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'defs', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask', 'title', 'desc']);
const LOCAL_URL_REF = /^url\(\s*#[A-Za-z0-9_-]+\s*\)$/i;

/** Strict allowlist validation for inline brand SVGs: geometry/gradient tags only, no scripts, handlers, styles, or external URLs. */
function isSafeSvg(raw: string): boolean {
  const svg = raw.trim();
  if (!/^<svg(?=[\s>])[\s\S]*<\/svg>$/i.test(svg)) return false;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(svg)) return false;
  if ((svg.match(/<svg(?=[\s>])/gi)?.length ?? 0) !== 1) return false;
  if ((svg.match(/<\/svg\s*>/gi)?.length ?? 0) !== 1) return false;
  if (/<!|<\?|\bon[a-z]+\s*=|\bstyle\s*=|(?:javascript|vbscript|data)\s*:|\bexpression\s*\(|@import|(?:xlink:)?href\s*=/i.test(svg)) return false;
  if (/(?:&#|&(?!amp;|lt;|gt;|quot;|apos;)[a-zA-Z0-9]+;?)/.test(svg)) return false;
  for (const m of svg.matchAll(/\burl\s*\(([^)]*)\)?/gi)) {
    if (!LOCAL_URL_REF.test(m[0])) return false;
  }
  const tags = [...svg.matchAll(/<\/?\s*([a-zA-Z][a-zA-Z0-9:-]*)/g)];
  if (!tags.length) return false;
  return tags.every((m) => SAFE_SVG_TAGS.has(m[1]!.toLowerCase()));
}

const CssColorSchema = z.string().trim().max(64).regex(CSS_COLOR);
const CssRadiusSchema = z.string().trim().max(40).regex(CSS_RADIUS);

/** Validates optional white-label branding from BATTUTA_BRAND_JSON. */
export const BrandConfigSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  logoSvg: z.string().trim().min(1).max(16384).refine(isSafeSvg, { message: 'unsafe svg' }).optional(),
  lockedSkin: z.enum(SKIN_IDS).optional(),
  accent: CssColorSchema.optional(),
  canvas: CssColorSchema.optional(),
  chrome: CssColorSchema.optional(),
  surface: CssColorSchema.optional(),
  ink: CssColorSchema.optional(),
  radius: CssRadiusSchema.optional(),
}).strict();

/** Parses BATTUTA_BRAND_JSON safely, returning undefined when absent or invalid. */
export function parseBrandConfig(raw: string | undefined): BrandConfig | undefined {
  if (!raw || !raw.trim()) return undefined;
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (e) {
    console.error('brand: invalid BATTUTA_BRAND_JSON:', e instanceof Error ? e.message : e);
    return undefined;
  }
  const res = BrandConfigSchema.safeParse(parsedJson);
  if (!res.success) {
    console.error('brand: invalid BATTUTA_BRAND_JSON fields:', res.error.issues.map((i) => i.path.join('.') || i.message).join(', '));
    return undefined;
  }
  return Object.keys(res.data).length ? res.data : undefined;
}

/** What the container setup left in system-packages.json (server phase). */
export const SystemPackagesStatusSchema = z.object({
  at: z.number(),
  requested: z.array(z.string()),
  installed: z.array(z.string()),
  failed: z.array(z.string()),
  invalid: z.array(z.string()),
});
