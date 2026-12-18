/** What Claude Code offers (spec 6): its models, the session's slash commands, the sign-in. */
/** A Claude model as Claude Code lists it; `auto`: it supports the Auto permission mode. */
export interface ModelOption { value: string; displayName: string; description: string; efforts: string[]; auto?: boolean }

/** Ajustes › Asistentes y proveedores (spec 6). The key itself never reaches the page: only its last characters. */
export interface ProviderView {
  id: string;
  preset: string;
  name: string;
  baseUrl: string;
  fastModel: string | null;
  /** Models typed by hand (for providers whose list Battuta cannot read). */
  models: string[];
  needsKey: boolean;
  /** Its key may be left empty (a service on this machine): the card shows the field, never as required. */
  keyOptional?: boolean;
  keyHint: string | null;
  /**
   * Where its key comes from: `variable` (a `BATTUTA_SECRET_PROVIDER_<ID>` set by whoever runs the
   * machine; it wins, so the page offers no other), `saved` (typed in the page), or none. Absent: an
   * older server.
   */
  keySource?: 'variable' | 'saved' | null;
  /** Flat rate: its sessions show tokens and «cuota fija, sin cargo por turno». */
  flatRate: boolean;
  keyUrl: string | null;
  /** Whom it serves: Claude Code, OpenCode or both; absent (an older server): Claude Code. */
  assistants?: import('../assistants.ts').AssistantId[];
  /** The last add or edit had no path and `/v1` was added: the page says so. */
  addedV1?: boolean;
  /** Estado's last check; null until one ran (it is not kept across restarts). */
  health?: ProviderHealth | null;
}
/**
 * A provider's check (Estado): `ok` answers and its key is good; `reachable` answers, its key is
 * tried when a session uses it (no free call says more); `bad-key` 401; `rejected` 403;
 * `unreachable` no answer, a 5xx or a redirect; `no-key` it needs one and has none.
 */
export interface ProviderHealth {
  state: 'ok' | 'reachable' | 'bad-key' | 'rejected' | 'unreachable' | 'no-key';
  reason: 'key' | 'listed' | 'no-key' | 'http' | 'timeout' | 'refused' | 'network' | 'offline' | 'redirect';
  status?: number;
  at: number;
  /** No answer so many checks in a row. */
  fails: number;
  /** A warning on the rail (when the provider is in use). */
  counts: boolean;
}
/** One model of a provider, with the effort levels it accepts (`effortsKnown`: from the provider itself). */
export interface ProviderModel { id: string; name: string; efforts: string[]; effortsKnown: boolean }
/** `assistants`: whom it serves. */
/** OpenCode's free models for this person: `why` says who keeps them off when not `allowed`. */
/** An assistant's program for Estado: downloaded the first time it is used. */
export interface AssistantProgramView {
  /** `received` and `total`: while it downloads, the bytes received of the archive's total. */
  state: 'absent' | 'downloading' | 'ready' | 'failed' | 'unsupported'; version: string; reason?: 'network' | 'damaged' | 'disk' | 'folder' | 'other'; at?: number; received?: number; total?: number;
  /** The caps this process applies, and how many run on the server and of this person's. */
  caps?: { perPerson: number; total: number }; running?: number; mine?: number;
  /** Its temporary folder does not let programs run (a volume mounted «noexec»). */
  noexec?: boolean;
  /** With an extension's launcher: something beside its ways in Battuta's folders others can read. */
  openToOthers?: string;
}
export interface FreeModelsView { on: boolean; allowed: boolean; why: 'allowed' | 'server' | 'machine' }
/** «Probar sin cuenta ni clave»: whether OpenCode and its free models may both be turned on, and why not. */
export interface TryOpencodeView { allowed: boolean; why: 'allowed' | 'server' | 'unsupported' | 'machine' }
/** Claude Code for this person: on, as chosen, and whether it is on only because no other one is. */
export interface ClaudeCodeView { on: boolean; chosen: boolean; forced: boolean }
/** What turning an assistant off cuts, counted for its confirmation. */
export interface TurnOffImpact { working: number; waiting: number; tasks: number; crons: number; routines: number; /** Its scheduled routines that will not start while it is off. */ scheduled?: number }
/** Ajustes › Claude Code: on, what turning it off would cut, and why it cannot be turned off now. */
export interface ClaudeCodeSettingsView { claudeCode: ClaudeCodeView; impact: TurnOffImpact; problem: 'last-assistant' | 'other-not-ready' | null }
/** OpenCode for this person: on, whether they may turn it on, and why not. */
export interface OpencodeView { on: boolean; allowed: boolean; why: 'allowed' | 'server' | 'unsupported' }
/**
 * Ajustes › OpenCode: on or not, its program's state (null where it cannot be on), how many
 * of its sessions have a process, the download and disk sizes for this system, and its free models.
 */
export interface OpencodeSettingsView {
  opencode: OpencodeView;
  program: { state: string; version: string; reason?: string; at?: number; received?: number; total?: number } | null;
  running: number;
  sizes: { download: number; disk: number } | null;
  freeModels: FreeModelsView;
}
export interface PresetView { id: string; name: string; baseUrl: string; needsKey: boolean; flatRate: boolean; keyUrl: string | null; assistants?: import('../assistants.ts').AssistantId[] }
/**
 * Ajustes › Asistentes y proveedores: the configured providers, the presets ready to add, and the
 * «Otro» kinds that can be added now (`custom`, and `custom-openai` only while OpenCode is on).
 */
export interface ProvidersView { providers: ProviderView[]; presets: PresetView[]; byHand?: string[] }
/** Ajustes › Modelos and Permisos (spec 6): what new sessions start with. */
export interface DefaultsByAssistant { model: string | null; effort: string | null; ultracode: boolean }
export interface Defaults {
  model: string | null;
  effort: string | null;
  ultracode: boolean;
  permissionMode: string;
  allowBypass: boolean;
  favorites: string[];
  /** Each assistant's own default; absent on an older server, where `model` is the one for all. */
  byAssistant?: Record<string, DefaultsByAssistant>;
  /** Ajustes › Niveles (spec 6, phase 2): the four presets and the type table; absent on an older server. */
  levels?: import('../levels.ts').LevelsView;
}
/**
 * One line of the «/» menu (spec 6): a recipe or a skill the person has (`recipe`, `skill`) or one of the
 * assistant's own commands (`assistant`). A built-in command's phrase is a text of the page
 * (`descriptionKey`), so it reads in the person's language; the others carry their own.
 */
export type CommandGroup = 'recipe' | 'skill' | 'assistant';
export interface CommandOption {
  /** What is written on choosing it, after «/» (`battuta:kit-meeting-minutes`, `compact`). */
  name: string;
  description: string;
  argumentHint: string;
  group?: CommandGroup;
  descriptionKey?: import('../i18n/t.ts').Key;
  /** A recipe's readable title, as on Recetas' buttons («Acta de una reunión»): what the menu shows. */
  title?: string;
}
export interface AccountView { apiKeySource: string | null; apiProvider: string | null }
export interface Catalog { models: ModelOption[]; commands: CommandOption[]; account: AccountView | null }
