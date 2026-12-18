import type { SessionLimits } from '../engine/engine.ts';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { parseRef } from '../shared/models.ts';
import type { FreeModelsView } from '../shared/api.ts';
import { freeModelsEnv } from './assistant-settings.ts';
import { emptyFolder, ownFolder, plainFile, plainJsonOfShape, verifyAgentHome } from '../system/agent-folders.ts';
import { OPENCODE_SERVICE_FILE } from '../shared/backup-rules.ts';
import type { T } from '../shared/i18n/t.ts';
import type { AgentHome } from './tenancy.ts';
import { opencodeReadsInside } from '../system/opencode-reads.ts';
import { OPENCODE_DESCRIPTOR } from '../engine/acp/opencode.ts';
import { keysOnlyInEnv } from '../shared/agent-secrets.ts';

/**
 * What an OpenCode session starts with, checked against OpenCode 2.3.0 itself:
 *
 * - Its own folders, per person, in their data folder: `assistants/opencode/{config,data,state,cache,
 *   tmp,system,home}`, Battuta's user's alone (0700, not links), checked before every start. In its
 *   configuration folder OpenCode writes only its background service's file (`service.json`, a
 *   password), let stay in that exact shape; anything else there (a configuration, an AGENTS.md,
 *   a plugin) was left by someone else, and the session does not start, naming it. Its plugin folders
 *   must be empty too. `system` stands for the machine's configuration folders (XDG_CONFIG_DIRS);
 *   `home` is where OpenCode puts its plans (`OPENCODE_TEST_HOME`), while the agent's commands keep the
 *   person's real HOME (git, ssh).
 * - The project's own OpenCode configuration and Claude Code's files are not read; no update checks.
 * - Its whole configuration given by Battuta: every tool asks unless it is one of a short list,
 *   so one a later version adds asks too; Battuta answers (and keeps Historial's version before an
 *   edit, and answers by itself a read or a search inside the session's folder, system/opencode-reads.ts);
 *   plugins and web search off; sharing off; only the session's provider, with only its key; the
 *   Library's skills; the project's AGENTS.md, which OpenCode does not read with the project's
 *   configuration off.
 * - The free models off unless the person turned them on.
 */
export interface OpencodeLaunchDeps {
  /** The person's data folder. */
  personHome: string;
  /** That provider's key in OpenCode's configuration shape, with the model the session chose. */
  providerConfig: (providerId: string, model?: string) => Promise<{ provider: string; config: { provider: Record<string, unknown>; enabled_providers: string[] } }>;
  freeModels: () => FreeModelsView;
  /** This session's Library skills folder (written for it), when the Library is on. */
  librarySkills: (sessionId: string) => Promise<string | null>;
  /** This session's folder for the other files of its recipes (read only for it), when there are any. */
  recipeFiles?: (sessionId: string) => string;
  /**
   * What every Battuta session is told at start (routines, recipes, proposals, show_file…), written for
   * this session as a file OpenCode reads as instructions, as Claude Code gets it in its system prompt.
   */
  battutaContext?: (sessionId: string) => Promise<string | null>;
  /** Who OpenCode runs as when an extension's launcher prepared the person's folders. */
  agentHome?: AgentHome | null;
  /** With that launcher: the parents of the person's folders may be passed through (0711). */
  passableParents?: boolean;
  /** Battuta's forbidden places: never read without a card, even inside the folder. */
  forbidden?: readonly string[];
  /** A short question: a temporary data folder, deleted with the session; never the person's own. */
  serviceRoot?: string;
  /**
   * OpenCode sees another tree of files than Battuta (a launcher that does not say it shares it, as a
   * container would): Battuta cannot check a path, so every read and search is a card.
   */
  pathsUnchecked?: boolean;
  /** Whether an absolute path is a file Battuta attached to that session: its read needs no card. */
  attachedFile?: (sessionId: string, cwd: string, path: string) => Promise<boolean>;
}

/**
 * What OpenCode may do without asking: everything else asks (the first rule; OpenCode takes the
 * last one that matches, after its agents' own). Checked against OpenCode 2.3.0, tool by tool:
 *
 * - `question` asks the person; `todo` keeps its list; `skill` loads one of the skills Battuta gave it
 *   (its files are read through `read`, which Battuta answers); `subagent` starts one of its agents,
 *   whose every call asks on its own (one level only: OpenCode refuses a subagent's subagent);
 *   `execute` runs a script whose every tool call and `fetch` asks on its own (`fetch` refuses files).
 * - `battuta_*`: Battuta's own tools, reached through `execute` and the one connector Battuta gives it
 *   (the project's configuration is off, so no other can take the name).
 *
 * OpenCode's own tools inside `execute` (`opencode_*`: moving the session to another folder, making
 * worktrees, renaming, listing models, MCP resources) are taken away: moving the session would make
 * OpenCode read relative paths from another folder than the one Battuta checks. Removing a worktree
 * stays, and asks as an edit.
 *
 * `read`, `grep`, `glob`, `edit`, `write`, `shell`, `webfetch`, `external_directory` and whatever a
 * later version adds: asked. A new version of OpenCode is checked against this list before it is
 * pinned (assistant-binary.ts; test/opencode-real-outside.test.ts fails when the tools it offers change).
 */
export const OPENCODE_ALLOWED = ['question', 'todo', 'skill', 'subagent', 'execute', 'battuta_*'] as const;
/** What a project held without the web takes away from OpenCode: its fetch, its browser and its shell (a command could download). */
export const OPENCODE_NO_WEB = ['webfetch', 'browser', 'shell'] as const;
/** What OpenCode never has (see above), after the allowed ones: the last rule that matches wins. */
export const OPENCODE_DENIED = ['opencode_*'] as const;

/**
 * Ten OpenCode sessions at once per person, twelve on the server, by default: each one takes
 * about 0.6–0.7 GB (its two processes, plus a service all share), so ten fit a 16 GB laptop and leave
 * room for another person on a small server.
 */
export const OPENCODE_CAPS = { perPerson: 10, total: 12 } as const;

/**
 * The caps whoever runs the server chose (BATTUTA_OPENCODE_MAX_PER_PERSON, _MAX_TOTAL): whole numbers
 * from 1 to 50. A value that is not one stops the start with this message, never a silent default.
 * The total is never under a person's cap: one of them given alone takes the other's default
 * with it (a person's cap above the default total raises it; a total under the default person's cap
 * lowers it); both given, a lower total stops the start.
 */
export function opencodeCaps(env: Record<string, string | undefined>): { perPerson: number; total: number } {
  const one = (name: string, fallback: number): number => {
    const v = env[name];
    if (v === undefined || v === '') return fallback;
    const n = Number(v);
    if (!/^\d+$/.test(v) || n < 1 || n > 50) throw new Error(`${name} is not a whole number from 1 to 50: ${v}`);
    return n;
  };
  const given = (name: string) => env[name] !== undefined && env[name] !== '';
  const perPerson = one('BATTUTA_OPENCODE_MAX_PER_PERSON', OPENCODE_CAPS.perPerson);
  const total = one('BATTUTA_OPENCODE_MAX_TOTAL', OPENCODE_CAPS.total);
  if (total >= perPerson) return { perPerson, total };
  if (given('BATTUTA_OPENCODE_MAX_PER_PERSON') && given('BATTUTA_OPENCODE_MAX_TOTAL')) {
    throw new Error(`BATTUTA_OPENCODE_MAX_TOTAL (${total}) is lower than BATTUTA_OPENCODE_MAX_PER_PERSON (${perPerson}): the total counts every person's sessions`);
  }
  return given('BATTUTA_OPENCODE_MAX_TOTAL') ? { perPerson: total, total } : { perPerson, total: perPerson };
}

/** A person in the shared register: a hash of their data folder, never its path. */
export function ownerKey(personHome: string): string {
  return createHash('sha256').update(personHome).digest('hex').slice(0, 24);
}

/** OpenCode's own provider: where its free models come from. */
const FREE_PROVIDER = 'opencode';

const SUBDIRS = ['config', 'data', 'state', 'cache', 'tmp', 'system', 'home'] as const;

/** OpenCode's folders of this person, in their data folder. */
const opencodeBase = (personHome: string): string => join(personHome, 'assistants', 'opencode');

/** OpenCode's temporary folder of this person (TMPDIR, TEMP, TMP): emptied of what is days old (wiring/passes.ts). */
export function opencodeTmpDir(personHome: string): string {
  return join(opencodeBase(personHome), 'tmp');
}

/** The most OpenCode's service file may weigh: a password in JSON is a few dozen bytes. */
const SERVICE_FILE_MAX = 4096;

/**
 * OpenCode 2.3's background service file in its configuration folder: `service.json` (or
 * `service-<version>.json`), a plain file of Battuta's user, a JSON object with only a `password` text.
 * Its content is read only to check that shape.
 */
function opencodeServiceFile(path: string, name: string): Promise<boolean> {
  if (!OPENCODE_SERVICE_FILE.test(name)) return Promise.resolve(false);
  return plainJsonOfShape(path, SERVICE_FILE_MAX, (v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const keys = Object.keys(v);
    return keys.length === 1 && keys[0] === 'password' && typeof (v as { password: unknown }).password === 'string';
  });
}

const FOLDER_WHY = { 'not-own': 'engine.opencodeFolderNotOwn', 'not-alone': 'engine.opencodeFolderNotAlone', 'not-empty': 'engine.opencodeFolderNotEmpty', 'open-to-others': 'engine.opencodeFolderOpen', 'shared-group': 'engine.opencodeFolderSharedGroup', root: 'engine.opencodeFolderRoot' } as const;

/**
 * An `agent-folder:` failure said in the person's language, naming the folder and, when something is
 * there that should not be, the first such entry; null for any other failure.
 */
export function opencodeFolderText(message: string, tr: T): string | null {
  const m = /^agent-folder: (\S+) (not-own|not-alone|not-empty|open-to-others|shared-group|root)(?: \((.*)\))?$/.exec(message);
  if (!m) return null;
  return tr('engine.opencodeFolder', { detail: tr(FOLDER_WHY[m[2] as keyof typeof FOLDER_WHY], { folder: m[1]!, file: m[3] ?? '' }) });
}

/**
 * OpenCode's folders of this person, Battuta's user's alone, made if missing; nothing in its
 * configuration and plugin folders. Run when the start is prepared and again right before its process
 * starts (a wait for a place or the download can be long, and the folders are the person's, not the
 * session's).
 */
export async function checkOpencodeFolders(personHome: string, agentHome?: AgentHome | null, passableParents = false): Promise<Record<(typeof SUBDIRS)[number], string>> {
  const base = opencodeBase(personHome);
  if (agentHome) {
    // OpenCode runs as the person's own user (stage 4): the folders the launcher prepared, checked
    // against that user and group; the core's own `config` and `system` read to be empty. The ones the
    // person owns are theirs (0700): there, plugins are kept out by OpenCode's policy.
    const dirs = Object.fromEntries(SUBDIRS.map((s) => [s, join(base, s)])) as Record<(typeof SUBDIRS)[number], string>;
    await verifyAgentHome(base, agentHome, { uid: typeof process.getuid === 'function' ? process.getuid() : 0 });
    await emptyFolder(join(dirs.config, 'opencode'), 'config/opencode', opencodeServiceFile);
    await emptyFolder(join(dirs.system, 'opencode'), 'system/opencode');
    return dirs;
  }
  // With an extension's launcher, the way to the program may pass through these (0711).
  await ownFolder(join(personHome, 'assistants'), 'assistants', passableParents);
  await ownFolder(base, 'assistants/opencode', passableParents);
  const dirs = Object.fromEntries(SUBDIRS.map((s) => [s, join(base, s)])) as Record<(typeof SUBDIRS)[number], string>;
  for (const s of SUBDIRS) await ownFolder(dirs[s], s);
  // Configuration folders: Battuta writes nothing there, and OpenCode only its service's file.
  await emptyFolder(join(dirs.config, 'opencode'), 'config/opencode', opencodeServiceFile);
  await emptyFolder(join(dirs.system, 'opencode'), 'system/opencode');
  for (const p of ['data/opencode/plugin', 'data/opencode/plugins', 'state/opencode/plugin', 'state/opencode/plugins']) await emptyFolder(join(base, ...p.split('/')), p);
  return dirs;
}

/**
 * What `opencode models --standalone` runs with: the person's own OpenCode folders and Battuta's
 * configuration, only OpenCode's own provider on, nothing of a project. Its free models must be on.
 */
export async function opencodeListEnv(personHome: string, free: FreeModelsView): Promise<Record<string, string>> {
  const dirs = await checkOpencodeFolders(personHome);
  const config = { share: 'disabled', autoupdate: false, policies: [{ action: 'plugin.use', resource: '*', effect: 'deny' }], enabled_providers: [FREE_PROVIDER] };
  return {
    XDG_CONFIG_HOME: dirs.config, XDG_DATA_HOME: dirs.data, XDG_STATE_HOME: dirs.state, XDG_CACHE_HOME: dirs.cache,
    XDG_CONFIG_DIRS: dirs.system, XDG_DATA_DIRS: dirs.system, TMPDIR: dirs.tmp, TEMP: dirs.tmp, TMP: dirs.tmp,
    OPENCODE_TEST_HOME: dirs.home, HOME: dirs.home,
    OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1', OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: '1', OPENCODE_DISABLE_AUTOUPDATE: '1',
    ...freeModelsEnv(free),
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
  };
}

/**
 * Battuta's start context as OpenCode reads it: the same rules, without Claude Code's way of
 * loading a tool (ToolSearch, `mcp__battuta__…`), which OpenCode does not have; its tools come through
 * Battuta's MCP server, named after it.
 */
export function contextForOpencode(text: string): string {
  const plain = text.replace(/\s*\(load (?:it|them) with ToolSearch "[^"]*" if (?:it is|they are) not loaded\)/g, '');
  return `${plain} In this assistant, Battuta's tools come from its MCP server «battuta» and are named after it (for example battuta_propose_routine, battuta_show_file); they are always loaded.`;
}

/**
 * What OpenCode's process starts with, with an extension's launcher or without: its program, `acp`,
 * the session's folder and id, and the environment opencodeLaunch made. Its keys (the provider's in
 * OPENCODE_CONFIG_CONTENT) go only there; anywhere else is refused (`agent-key-outside-env`). The
 * gateway's credential is not here at all: it goes in session/new, over the protocol.
 */
export function opencodeProcess(program: string, session: { id: string; cwd: string }, env: Record<string, string>) {
  return keysOnlyInEnv({ program, args: [...OPENCODE_DESCRIPTOR.args], cwd: session.cwd, env, label: session.id });
}

export async function opencodeLaunch(d: OpencodeLaunchDeps, session: { id: string; cwd: string; model?: string | undefined; service?: boolean; limits?: SessionLimits | undefined }): Promise<{ env: Record<string, string>; model?: string; args?: string[]; readsInside?: (toolName: string, input: unknown) => Promise<boolean> }> {
  const service = session.service === true;
  if (service && !d.serviceRoot) throw new Error('opencode-service-root: a short question needs a folder of its own');
  // A short question never reads or creates the person's OpenCode folders: only its own, temporary.
  const shared = service ? null : await checkOpencodeFolders(d.personHome, d.agentHome, d.passableParents);
  const own = service ? {
    config: join(d.serviceRoot!, 'config'), data: join(d.serviceRoot!, 'data'), state: join(d.serviceRoot!, 'state'),
    cache: join(d.serviceRoot!, 'cache'), tmp: join(d.serviceRoot!, 'tmp'), home: join(d.serviceRoot!, 'home'),
  } : shared!;

  const free = d.freeModels();
  const ref = session.model ? parseRef(session.model) : null;
  // One of OpenCode's own free models, by name: no provider of the person's, only while they are on.
  const freeModel = ref?.provider === FREE_PROVIDER ? ref.model : null;
  if (freeModel && !free.on) throw new Error('opencode-no-model: a free model chosen and the free models are off');
  const chosen = ref?.provider && !freeModel ? await d.providerConfig(ref.provider, ref.model) : null;
  if (!chosen && !free.on) throw new Error('opencode-no-model: no provider chosen and the free models are off');
  const enabled = [...(chosen ? chosen.config.enabled_providers : []), ...(free.on ? [FREE_PROVIDER] : [])];
  // The model in OpenCode's own names.
  const launched = chosen && ref ? `${chosen.provider}/${ref.model}` : freeModel ? `${FREE_PROVIDER}/${freeModel}` : null;
  // The project's AGENTS.md, only when it is a plain file right there (a link could lead anywhere).
  const agents = service ? null : await plainFile(join(session.cwd, 'AGENTS.md'));
  const skills = service ? null : await d.librarySkills(session.id);
  const recipeFiles = service ? null : (d.recipeFiles?.(session.id) ?? null);
  // Battuta's own context first: without it OpenCode never hears of propose_routine and the rest.
  const context = service ? null : (await d.battutaContext?.(session.id)) ?? null;
  const instructions = [...(context ? [context] : []), ...(agents ? [agents] : [])];
  const config = {
    permissions: service
      ? [{ action: '*', resource: '*', effect: 'deny' }]
      : [
        { action: '*', resource: '*', effect: 'ask' },
        ...OPENCODE_ALLOWED.map((action) => ({ action, resource: '*', effect: 'allow' })),
        ...OPENCODE_DENIED.map((action) => ({ action, resource: '*', effect: 'deny' })),
        // A case without the web (SessionLimits): its fetch, browser and shell refused by OpenCode itself,
        // last so they win; its web search is off for every session (policies). The ACP translator
        // refuses them too, before any mode.
        ...(session.limits && !session.limits.web ? OPENCODE_NO_WEB.map((action) => ({ action, resource: '*', effect: 'deny' })) : []),
      ],
    share: 'disabled',
    autoupdate: false,
    policies: [{ action: 'plugin.use', resource: '*', effect: 'deny' }, { action: 'websearch.use', resource: '*', effect: 'deny' }],
    ...(skills ? { skills: [skills] } : {}),
    ...(instructions.length ? { instructions } : {}),
    ...(chosen ? { provider: chosen.config.provider } : {}),
    enabled_providers: enabled,
    // A case that allows one model: OpenCode's own short calls (titles, summaries) on it too.
    ...(session.limits?.model && launched ? { small_model: launched } : {}),
  };
  const env: Record<string, string> = {
    XDG_CONFIG_HOME: own.config, XDG_DATA_HOME: own.data, XDG_STATE_HOME: own.state, XDG_CACHE_HOME: own.cache,
    // TEMP and TMP too: Windows's.
    XDG_CONFIG_DIRS: service ? own.config : shared!.system, XDG_DATA_DIRS: service ? own.data : shared!.system, TMPDIR: own.tmp, TEMP: own.tmp, TMP: own.tmp,
    // Its plans, in its own folder: the agent's commands keep the person's HOME.
    OPENCODE_TEST_HOME: own.home,
    OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1', OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: '1', OPENCODE_DISABLE_AUTOUPDATE: '1',
    ...freeModelsEnv(free),
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
  };
  return {
    env, ...(launched ? { model: launched } : {}),
    // Its reads and searches inside the folder (or of its skills), and its reads of what Battuta
    // attached to it, answered by Battuta with no card.
    ...(!service && !d.pathsUnchecked ? { readsInside: opencodeReadsInside({ cwd: session.cwd, skills, recipeFiles, forbidden: d.forbidden ?? [], ...(d.attachedFile ? { attached: (path: string) => d.attachedFile!(session.id, session.cwd, path) } : {}) }) } : {}),
  };
}
