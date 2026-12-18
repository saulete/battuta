/**
 * Módulos: Battuta's catalogue, one list for the
 * server (which routes, tools and package each module gates), the page (Ajustes › Módulos is drawn
 * from it) and the specification's «Módulos» (docs/spec.md, section 7). Pure data and pure functions: no disk.
 */

export const CATEGORIES = ['core', 'office', 'technical', 'connect'] as const;
export type ModuleCategory = (typeof CATEGORIES)[number];

/** Starting points only: after any change the profile reads «Personalizado». */
export const PROFILES = ['development', 'office'] as const;
export type ProfileId = (typeof PROFILES)[number];

export interface ModuleDef {
  /** Stable, in English: it is what settings.json keeps. Name and description come from i18n (`modules.<id>`). */
  id: string;
  category: ModuleCategory;
  /**
   * Kept in the code but offered to no one until it is decided: off in every profile, no switch, not
   * in Ajustes › Módulos, and a change saved before does not turn it on. Its routes answer as a
   * module that is off, and what it saved stays as it is.
   */
  hidden?: true;
  /**
   * The base of other modules (Páginas, under Paneles): no switch and nothing saved of its own; on
   * whenever a module that is on needs it, and what it needs is on. Its profiles are not read.
   */
  base?: true;
  /** Modules it needs on (Worktrees without Control de versiones makes no sense). */
  requires?: string[];
  /** On when starting from each profile. Núcleo is always on, whatever this says. */
  profiles: Record<ProfileId, boolean>;
  /** Server routes it owns, matched against the route's path as registered (`/api/projects/:pid/worktrees`). */
  routes?: RegExp[];
  /** Battuta tools it gives the sessions. */
  tools?: string[];
  /** The page's screens (routes of the address), tabs of a session or project, and Estado's checks it owns. */
  screens?: string[];
  tabs?: string[];
  checks?: string[];
  /** An installed app's module (core/apps): its name and description come from its manifest. */
  app?: true;
}

const both = { development: true, office: true };
const devOnly = { development: true, office: false };

export const MODULES: readonly ModuleDef[] = [
  // — Núcleo: always on —
  { id: 'sessions', category: 'core', profiles: both },
  { id: 'yourTurn', category: 'core', profiles: both },
  { id: 'projects', category: 'core', profiles: both },
  // «Instrucciones» goes with Ficheros: the project's AGENTS.md and CLAUDE.md.
  { id: 'files', category: 'core', profiles: both, routes: [/^\/api\/panel\/:kind\/:sid\/instructions(?:\/|$)/], tabs: ['instructions'] },
  { id: 'search', category: 'core', profiles: both },
  { id: 'outside', category: 'core', profiles: both },
  { id: 'remoteControl', category: 'core', profiles: both },
  { id: 'models', category: 'core', profiles: both },
  { id: 'usage', category: 'core', profiles: both },
  { id: 'notifications', category: 'core', profiles: both },
  { id: 'trash', category: 'core', profiles: both },
  { id: 'settings', category: 'core', profiles: both },
  // — Oficina —
  {
    id: 'routines', category: 'office', profiles: both,
    // GET /api/routines is not here: it also carries the scheduled messages, which are the chat's (Núcleo).
    // The session's «Automatizar» routes are not here: they serve recipes and skills too, and check
    // each kind's module themselves (src/server/routes/automations.ts).
    routes: [/^\/api\/routines\//, /^\/api\/runs\//, /^\/api\/cloud-routines/, /^\/api\/flows\//],
    tools: ['propose_routine', 'try_flow', 'flow_guide'], screens: ['routines', 'flows'],
  },
  { id: 'deliverables', category: 'office', profiles: both, routes: [/^\/api\/deliverables/], screens: ['deliverables'] },
  // Páginas are deliverables: `create_page` hands a page over as show_file does, and the reader draws
  // it in its closed box. The base of Paneles (and of the applications to come on pages): no switch
  // of its own. Off with them, no page is made or brought up to date, a page opens as its file, and
  // the pages made stay where they are.
  { id: 'pages', category: 'office', base: true, requires: ['deliverables'], profiles: both, routes: [/^\/page-frame$/, /^\/api\/deliverables\/page-refresh$/], tools: ['create_page'] },
  // Paneles: the pages that follow a business (the `panel` template), of every project, and «Nuevo
  // panel». Off, its screen and routes go; the panels stay in Entregables as files.
  { id: 'dashboards', category: 'office', requires: ['pages'], profiles: both, routes: [/^\/api\/dashboards(?:\/|$)/], screens: ['dashboards'] },
  // Mail: accounts, reading and rules by Battuta's own connector. On by default for everyone;
  // without accounts it opens nothing. Off, no account is opened and what it saved stays.
  // `mail_draft` leaves a draft in one of the person's accounts, never sends: off with the module.
  { id: 'mail', category: 'office', profiles: both, routes: [/^\/api\/mail/], tools: ['mail_draft'], screens: ['mail'] },
  // Tareas: what the person writes down so as not to forget it, in the data store. On for everyone;
  // nothing is opened until its screen asks. Off, its screen and routes go and the tasks stay.
  { id: 'tasks', category: 'office', profiles: both, routes: [/^\/api\/tasks(?:\/|$)/], tools: ['deliver_task', 'create_task', 'list_tasks', 'get_task', 'take_task', 'update_task', 'start_task', 'complete_task', 'reopen_task', 'discard_task', 'propose_task', 'propose_task_update', 'propose_task_removal'], screens: ['tasks'] },
  { id: 'library', category: 'office', profiles: both, routes: [/^\/api\/library/], tools: ['propose_skill', 'read_skill'], screens: ['library'] },
  // Recipes are skills of the Library (E2): off with it. Its part of the routines' runs fails and says so.
  { id: 'recipes', category: 'office', requires: ['library'], profiles: both, routes: [/^\/api\/recipes/], tools: ['propose_recipe'], screens: ['recipes'] },
  // Historial: versions of each file without git, kept in Battuta's area. Off, nothing new is kept
  // and its tab and menu go; what was kept stays (and still expires: the sweep is about disk and privacy).
  { id: 'history', category: 'office', profiles: both, routes: [/^\/api\/panel\/:kind\/:sid\/history/, /^\/api\/history/], tabs: ['history'] },
  // Documental: search inside the projects' documents, in an index of its own. Off, no
  // pass runs and Buscar has no «Documentos»; the index stays (it is a copy, built again if deleted).
  { id: 'documents', category: 'office', profiles: both, routes: [/^\/api\/search\/documents/] },
  // Calendario: the routines' runs and what is to come, by day, week and month, and its
  // read-only feed. Read only; its routes sit under Rutinas' and need it, so they answer
  // by this module (moduleOfRoute).
  { id: 'calendar', category: 'office', requires: ['routines'], profiles: both, routes: [/^\/api\/routines\/calendar(?:\/|$)/] },
  // — Técnico —
  { id: 'terminal', category: 'technical', profiles: devOnly, routes: [/^\/api\/terminal\//], tabs: ['terminal'], checks: ['terminal'] },
  // Estado keeps the git check itself: Núcleo uses git too (@ files, «Dónde», Actualizar Battuta).
  { id: 'vcs', category: 'technical', profiles: devOnly, routes: [/^\/api\/panel\/:kind\/:sid\/git\//, /^\/api\/clone/], tabs: ['git'], checks: ['gitAuthor', 'gh'] },
  {
    id: 'worktrees', category: 'technical', requires: ['vcs'], profiles: devOnly,
    // Off, nothing new is made (the creating fields are refused in wiring); what exists is still
    // cared for, so the list, «Juntar con main», push, trash and ask stay. Only Limpieza's settings go.
    routes: [/^\/api\/cleanup/],
  },
  // — Conectar —
  // Connectors: one MCP server (`battuta`) behind two tools, find and run; off, a session sees only
  // Battuta's own tools, and Ajustes › Conectores and the project's switch go with it.
  // The account callback is Battuta's, not this module's: mail's sign-ins come back through it too.
  { id: 'connectors', category: 'connect', profiles: both, routes: [/^\/api\/connectors(?!\/callback(?:$|[/?]))/], tools: ['find_tools', 'run_tool'] },
  // Hidden until it is decided how: it needs a remote made with rclone in a terminal, and
  // misses subfolders, errors with their reason and rclone in the container.
  { id: 'connectedFolders', category: 'connect', hidden: true, profiles: { development: false, office: false }, routes: [/^\/api\/folders/], checks: ['rclone'] },
];

const byId = new Map(MODULES.map((m) => [m.id, m]));
export const moduleDef = (id: string): ModuleDef | undefined => byId.get(id);

/**
 * An installed app's module, added to the catalogue at start, before anything reads it; the apps are
 * the installation's, the same for everyone it serves. The same id again replaces it (another
 * Battuta started in the same process, as tests do); a core module's id is never taken.
 */
export function addAppModule(def: ModuleDef & { app: true }): void {
  const list = MODULES as ModuleDef[];
  const at = list.findIndex((m) => m.id === def.id);
  if (at >= 0 && !list[at]!.app) throw new Error(`module ${def.id} is one of the core's`);
  if (at >= 0) list[at] = def; else list.push(def);
  byId.set(def.id, def);
}
/**
 * Whether a development module is on (Terminal, Control de versiones, Worktrees), by the modules
 * that are on: the technical words depend on this, never on the starting point's name.
 */
export const technicalIn = (on: (id: string) => boolean): boolean => MODULES.some((m) => m.category === 'technical' && !m.hidden && on(m.id));
/** A module with a switch: outside Núcleo, not hidden and not a base. */
export const switchable = (m: ModuleDef | undefined): m is ModuleDef => !!m && m.category !== 'core' && !m.hidden && !m.base;
/** Listed in Ajustes › Módulos: every module but a hidden one or a base. */
export const listed = (m: ModuleDef): boolean => !m.hidden && !m.base;
/** What Ajustes says a module needs: the modules with a switch, a base read through to what it needs. */
export const shownNeeds = (m: ModuleDef): string[] => {
  const out: string[] = [];
  for (const r of m.requires ?? []) {
    const d = moduleDef(r);
    if (!d) continue;
    for (const x of d.base ? shownNeeds(d) : [r]) if (!out.includes(x)) out.push(x);
  }
  return out;
};

/**
 * What settings.json keeps (additive field `modules`): the starting profile and only the changes
 * made on top of it. Ids this version does not know are kept as they are (a newer Battuta wrote them).
 * `pending`: a new install that has not answered the first-start question yet.
 */
export interface ModulesChoice {
  profile: ProfileId;
  overrides: Record<string, boolean>;
  pending?: boolean;
}

export interface ModulesView {
  /** «Personalizado» is `custom`: the start profile with changes on top. */
  profile: ProfileId | 'custom';
  start: ProfileId;
  /** The modules on, Núcleo included. */
  on: string[];
  /** The first-start question is still to be answered. */
  ask: boolean;
}

export const defaultChoice = (): ModulesChoice => ({ profile: 'development', overrides: {} });

/** The modules on: Núcleo, then the profile and its changes, and what each one needs. */
export function resolveModules(choice: ModulesChoice): Set<string> {
  const on = new Set<string>();
  for (const m of MODULES) {
    if (m.hidden) continue;
    if (m.category === 'core') { on.add(m.id); continue; }
    // A base is on for now: it stays only if a module still on needs it (below).
    if (m.base || (choice.overrides[m.id] ?? m.profiles[choice.profile])) on.add(m.id);
  }
  // A module whose need is off is off too, also when the file was written by hand (until nothing changes).
  for (let changed = true; changed;) {
    changed = false;
    for (const id of [...on]) if (moduleDef(id)?.requires?.some((r) => !on.has(r))) { on.delete(id); changed = true; }
  }
  // A base nothing on needs is off (a base under a base is left for when there is one).
  for (const id of [...on]) if (moduleDef(id)?.base && ![...on].some((o) => moduleDef(o)?.requires?.includes(id))) on.delete(id);
  return on;
}

export function modulesView(choice: ModulesChoice): ModulesView {
  // By effect: changes that leave the same modules on as the profile do not make it «Personalizado».
  const on = resolveModules(choice);
  const base = resolveModules({ profile: choice.profile, overrides: {} });
  const own = on.size !== base.size || [...on].some((id) => !base.has(id));
  return {
    profile: own ? 'custom' : choice.profile,
    start: choice.profile,
    on: [...on],
    ask: !!choice.pending,
  };
}

/** The modules that need `id`, directly or through another one. */
function dependents(id: string): string[] {
  const out = new Set<string>();
  const walk = (x: string) => { for (const m of MODULES) if (m.requires?.includes(x) && !out.has(m.id)) { out.add(m.id); walk(m.id); } };
  walk(id);
  return [...out];
}

/** What `id` needs, directly or through another one. */
function needs(id: string): string[] {
  const out = new Set<string>();
  const walk = (x: string) => { for (const r of moduleDef(x)?.requires ?? []) if (!out.has(r)) { out.add(r); walk(r); } };
  walk(id);
  return [...out];
}

export type ToggleError = 'unknown' | 'core';

/**
 * Turns one module on or off, carrying its dependencies: on also turns on what it
 * needs; off also turns off what needs it. `carried` names the others that changed, for the warning
 * the page shows before. Changes equal to the profile are dropped, so going back reads the profile again.
 */
export function toggleModule(choice: ModulesChoice, id: string, wanted: boolean): { choice: ModulesChoice; carried: string[] } | ToggleError {
  const m = moduleDef(id);
  // A hidden module or a base is not offered: as if it were not there.
  if (!m || m.hidden || m.base) return 'unknown';
  if (m.category === 'core') return 'core';
  const before = resolveModules(choice);
  const others = (wanted ? needs(id) : dependents(id)).filter((x) => switchable(moduleDef(x)));
  const overrides = { ...choice.overrides };
  for (const x of [id, ...others]) {
    if (moduleDef(x)!.profiles[choice.profile] === wanted) delete overrides[x];
    else overrides[x] = wanted;
  }
  const next: ModulesChoice = { profile: choice.profile, overrides, ...(choice.pending ? { pending: true } : {}) };
  const after = resolveModules(next);
  return { choice: next, carried: others.filter((x) => before.has(x) !== after.has(x)) };
}

/** «Empezar desde el perfil»: that profile as it comes, the changes gone; answers the first-start question. */
export function chooseProfile(choice: ModulesChoice, profile: ProfileId): ModulesChoice {
  // Ids this version does not know stay: they belong to a newer Battuta.
  const unknown = Object.fromEntries(Object.entries(choice.overrides).filter(([id]) => !moduleDef(id)));
  return { profile, overrides: unknown };
}

/**
 * Settings as read from disk: whatever is there, never a failure (an unknown or broken value
 * falls back to its default, field by field). Absent: an install from before Módulos, Desarrollo.
 */
export function readChoice(raw: unknown): ModulesChoice {
  if (!raw || typeof raw !== 'object') return defaultChoice();
  const r = raw as Record<string, unknown>;
  const profile = (PROFILES as readonly string[]).includes(r.profile as string) ? r.profile as ProfileId : 'development';
  const overrides: Record<string, boolean> = {};
  if (r.overrides && typeof r.overrides === 'object' && !Array.isArray(r.overrides)) {
    for (const [k, v] of Object.entries(r.overrides as Record<string, unknown>)) if (typeof v === 'boolean' && /^[A-Za-z][A-Za-z0-9-]{0,40}$/.test(k)) overrides[k] = v;
  }
  return { profile, overrides, ...(r.pending === true ? { pending: true } : {}) };
}

/**
 * The module a server route belongs to, by its registered path; null for Núcleo. When the routes of
 * two modules match, the one that needs the other wins (Calendario's route under Rutinas'): it is
 * off whenever the other is, and also on its own.
 */
export function moduleOfRoute(path: string): string | null {
  const hits = MODULES.filter((m) => m.routes?.some((re) => re.test(path)));
  return (hits.find((m) => hits.some((o) => o !== m && needs(m.id).includes(o.id))) ?? hits[0])?.id ?? null;
}

/** The module a Battuta tool, a screen, a tab or a check of Estado belongs to; null for Núcleo (and anything not listed). */
export function moduleOf(kind: 'tools' | 'screens' | 'tabs' | 'checks', name: string): string | null {
  for (const m of MODULES) if (m[kind]?.includes(name)) return m.id;
  return null;
}
export const moduleOfTool = (name: string): string | null => moduleOf('tools', name);
