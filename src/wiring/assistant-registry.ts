import type { SessionManagerDeps } from '../core/sessions.ts';
import type { opencodeView } from '../core/assistant-settings.ts';
import type { Engine } from '../engine/engine.ts';
import type { Catalog } from '../shared/api.ts';
import type { AssistantId } from '../shared/assistants.ts';
import type { Effort } from '../shared/events.ts';
import { freeModelsOf, type OpencodeLevels, type OpencodeModels } from '../system/opencode-models.ts';

/**
 * The register of the assistants (spec 5): the table of each one in the wiring, as src/shared/assistants.ts is of their capabilities.
 * Each one's switch, engine and launch live in its own entry, and nowhere else.
 * The doors read the entry of the id they are asked about and nothing else, so a third assistant
 * never falls into another's branch: without an entry it is off, and without a launch it says so.
 */

type Launch = NonNullable<SessionManagerDeps['assistantLaunch']>;
export type LaunchSession = Parameters<Launch>[1];
export type LaunchResult = Awaited<ReturnType<Launch>>;

export interface AssistantEntry {
  /** Its switch for this person: read each time it is asked. */
  on: () => boolean;
  /** Where it is turned on while off: Ajustes, or whoever runs the server. */
  offWhere: () => 'settings' | 'server';
  /** Its engine, where it may run here; null: not here. */
  engine: Engine | null;
  /** The environment of a session's process; null when its engine starts it on its own (Claude Code). */
  launch: ((session: LaunchSession) => Promise<LaunchResult>) | null;
  /** Whether it serves the models of that provider. */
  serves: (provider: string) => boolean;
  /** Idle time before an idle process of it lets go of its place; absent: the common one. */
  idleMs?: number;
  /** The models it offers, when one of its sessions opens. */
  onCatalog?: (c: Catalog) => void;
  /** The effort levels of the model one of its sessions chose. */
  onLevels?: (ref: string, levels: Effort[] | null) => void;
  /**
   * What it keeps of a session and of a folder, erased for good where it keeps it (a project
   * erased for good by its app): each answers what it could not erase, as `<assistant>:<place>`. `keepsApart`:
   * what it keeps that Battuta cannot erase one by one (the screen says it). Absent: it keeps
   * nothing of its own (Battuta's record is all there is).
   */
  erase?: ConversationEraser;
}

export interface ConversationEraser {
  session: (s: { id: string; assistantSessionId: string | null; cwd: string }) => Promise<string[]>;
  folder: (path: string) => Promise<string[]>;
  keepsApart?: readonly string[];
}

export type AssistantRegister = Record<AssistantId, AssistantEntry>;

/** What the app's assistants are made of: each one's switch, engine and launch as the wiring made them. */
export interface AppAssistantsDeps {
  claudeOn: () => boolean;
  claudeEngine: Engine;
  opencodeOn: () => boolean;
  opencodeNow: () => ReturnType<typeof opencodeView>;
  opencodeEngine: Engine | null;
  opencodeStart: (session: LaunchSession) => Promise<LaunchResult>;
  /** The providers' cards: whether one serves that assistant. */
  serves: (provider: string, assistant: AssistantId) => boolean;
  opencodeModels: Pick<OpencodeModels, 'save'>;
  opencodeLevels: Pick<OpencodeLevels, 'note' | 'view'>;
  publish: (type: string, data: unknown) => void;
  /** How each one's conversations are erased (assistant-erasers.ts); absent: not wired (tests of other things). */
  erasers?: { claude: ConversationEraser; opencode: ConversationEraser | null };
}

/** Claude Code and OpenCode, each in its entry. */
export function appAssistants(d: AppAssistantsDeps): AssistantRegister {
  return {
    // Claude Code unless turned off; its engine starts its sessions.
    'claude-code': {
      on: () => d.claudeOn(),
      offWhere: () => 'settings',
      engine: d.claudeEngine,
      launch: null,
      serves: (provider) => d.serves(provider, 'claude-code'),
      ...(d.erasers ? { erase: d.erasers.claude } : {}),
    },
    // OpenCode where it may be and is on.
    opencode: {
      on: () => d.opencodeOn(),
      offWhere: () => (!d.opencodeNow().allowed && d.opencodeNow().why === 'server' ? 'server' : 'settings'),
      engine: d.opencodeEngine,
      launch: (session) => d.opencodeStart(session),
      serves: (provider) => d.serves(provider, 'opencode'),
      ...(d.erasers?.opencode ? { erase: d.erasers.opencode } : {}),
      // Its processes are capped and heavy: an idle one lets go of its place after 5 minutes.
      idleMs: 5 * 60_000,
      // Its free models' names kept for the menu.
      onCatalog: (c) => {
        void d.opencodeModels.save(freeModelsOf(c.models.map((m) => ({ value: m.value, name: m.displayName }))), Date.now()).catch((e: unknown) => console.error('opencode models:', e));
      },
      // Kept, and the page told when they change.
      onLevels: (ref, levels) => {
        void d.opencodeLevels.note(ref, levels).then(async (changed) => { if (changed) d.publish('opencode-levels', await d.opencodeLevels.view()); }, (e: unknown) => console.error('opencode levels:', e));
      },
    },
  };
}

/** What the sessions and the routes ask of the register, by an assistant's id. */
export interface AssistantDoors {
  on: (assistant: string) => boolean;
  offWhere: (assistant: string) => 'settings' | 'server';
  serves: (assistant: string, provider: string) => boolean;
  launch: (assistant: string, session: LaunchSession) => Promise<LaunchResult>;
  engines: Partial<Record<AssistantId, Engine>>;
  idleMsFor: Partial<Record<AssistantId, number>>;
  catalog: (assistant: string, c: Catalog) => void;
  levels: (assistant: string, ref: string, levels: Effort[] | null) => void;
  /** A session's conversation erased by its own assistant; one with no entry here cannot be, and says so. */
  eraseSession: (assistant: string, s: { id: string; assistantSessionId: string | null; cwd: string }) => Promise<string[]>;
  /** What every assistant keeps of a folder, erased. */
  eraseFolder: (path: string) => Promise<string[]>;
  /** What the assistants keep apart that Battuta cannot erase one by one. */
  keepsApart: () => string[];
}

/** The doors of a register: an id with no entry is off, served by nobody, and has no launch. */
export function assistantDoors(register: Readonly<Record<string, AssistantEntry>>): AssistantDoors {
  const of = (id: string): AssistantEntry | undefined => (Object.hasOwn(register, id) ? register[id] : undefined);
  const entries = Object.entries(register);
  return {
    on: (id) => of(id)?.on() ?? false,
    offWhere: (id) => of(id)?.offWhere() ?? 'settings',
    serves: (id, provider) => of(id)?.serves(provider) ?? false,
    launch: async (id, session) => {
      const launch = of(id)?.launch;
      if (!launch) throw new Error(`no launch for ${id}`);
      return launch(session);
    },
    engines: Object.fromEntries(entries.flatMap(([id, e]) => (e.engine ? [[id, e.engine]] : []))),
    idleMsFor: Object.fromEntries(entries.flatMap(([id, e]) => (e.idleMs !== undefined ? [[id, e.idleMs]] : []))),
    catalog: (id, c) => of(id)?.onCatalog?.(c),
    levels: (id, ref, levels) => of(id)?.onLevels?.(ref, levels),
    eraseSession: async (id, session) => {
      const e = of(id);
      if (!e) return [`${id}:unknown`];
      return e.erase ? e.erase.session(session) : [];
    },
    eraseFolder: async (path) => {
      const left: string[] = [];
      for (const [, e] of entries) if (e.erase) left.push(...await e.erase.folder(path));
      return left;
    },
    keepsApart: () => entries.flatMap(([, e]) => [...(e.erase?.keepsApart ?? [])]),
  };
}
