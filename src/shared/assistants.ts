/**
 * The assistants Battuta can run and what each one can do (spec 5). The page asks this table,
 * never the assistant's name, before it offers something only some assistants have.
 */
/**
 * The assistants a session can be of (stored in sessions.json). OpenCode is chosen only where it is on
 * (turned on by the person in Ajustes, where it may be).
 */
export const ASSISTANTS = ['claude-code', 'opencode'] as const;
/**
 * The assistants this Battuta knows, chosen or not yet: their rules and capabilities are read, their
 * names shown. OpenCode is known before it can be chosen (it is turned on by hand).
 */
export const KNOWN_ASSISTANTS = ['claude-code', 'opencode'] as const;
export type AssistantId = (typeof KNOWN_ASSISTANTS)[number];
/**
 * What a record saved without an assistant means: Claude Code's, because before the field only Claude
 * Code existed. It is history, so it never changes; a session, routine, proposal or provider written
 * before the field is read with it, and Claude Code is saved as no field (the same rule backwards).
 * Not `DEFAULT_ASSISTANT`: changing what is created by default must not move old data to another.
 */
export const LEGACY_ASSISTANT: AssistantId = 'claude-code';
/**
 * The assistant something new is made with when none is chosen and none is ready. Today the same as
 * `LEGACY_ASSISTANT`, but a different fact: this one may change, that one may not.
 */
export const DEFAULT_ASSISTANT: AssistantId = 'claude-code';

/** The assistant of a saved record: its own, or `LEGACY_ASSISTANT` when it has none (an empty one stays so). */
export function savedAssistant<T extends string>(assistant: T | null | undefined): T | AssistantId {
  return assistant ?? LEGACY_ASSISTANT;
}

/** The assistant to make something new with: the first ready, or `DEFAULT_ASSISTANT` when none is. */
export function firstReadyAssistant(ready: readonly AssistantId[] | undefined): AssistantId {
  return ready?.[0] ?? DEFAULT_ASSISTANT;
}
/** Each assistant's name as the page shows it (a product name: the same in every language). */
export const ASSISTANT_NAMES: Record<AssistantId, string> = { 'claude-code': 'Claude Code', opencode: 'OpenCode' };

/**
 * The provider whose models an assistant brings itself, and where they come from: Claude Code's
 * account (the page's single catalog) and OpenCode's free provider (its own list). A provider card
 * says whom it serves; this covers the ones that are not cards, so no code decides by a name. An
 * assistant that only uses provider cards has `null` here.
 *
 * `ASSISTANT_PRICING.ownProvider` is a different fact: only the provider whose free models cost 0
 * (OpenCode's), so Claude Code has none there. This table also says where the assistant's own
 * models come from, and Claude Code has the catalog provider even though its cost is not a free one.
 */
export const ASSISTANT_MODEL_SOURCE: Record<AssistantId, { provider: string; source: 'catalog' | 'free' } | null> = {
  'claude-code': { provider: 'claude', source: 'catalog' },
  opencode: { provider: 'opencode', source: 'free' },
};

/**
 * How each assistant's own interface calls each permission mode, said under Battuta's name for
 * whoever knows it from there; `null`: no names of its own to show.
 */
export const ASSISTANT_MODE_NAMES: Record<AssistantId, Record<string, string> | null> = {
  'claude-code': { default: 'default', acceptEdits: 'accept edits', plan: 'plan mode', auto: 'auto mode', bypassPermissions: 'bypass permissions' },
  opencode: null,
};

/**
 * What the page may offer: each one has a place in the page that asks for it (Remote Control's
 * chip, the context meter, «Cancelar» on a message on its way, «Convertir en rutina» or «en receta»,
 * «Seguir en el terminal»). `contextLimit`: the «Tamaño máximo de conversación» applies to its sessions,
 * on only for an assistant that measures its context and has a command to summarise (its `summarise`).
 * `ultracode`: the switch in the model's effort menu; `effortExact`: it sends only an exact level
 * of the model (Claude Code), never one its engine maps onto the model's levels (OpenCode).
 */
export const PAGE_CAPABILITIES = ['remoteControl', 'contextUsage', 'cancelQueued', 'routines', 'handOff', 'plan', 'contextLimit', 'ultracode', 'effortExact'] as const;
/**
 * What only the server needs to know: the plan's limits, renaming in the assistant's own files,
 * its scheduled tasks and subagents, and the callbacks that cannot cross a process boundary (ACP).
 */
export const SERVER_CAPABILITIES = ['rateLimits', 'rename', 'scheduledTasks', 'subagents', 'pluginHotReload', 'beforeChangeHook', 'guardEveryToolCall'] as const;
export type PageCapability = (typeof PAGE_CAPABILITIES)[number];
export type Capability = PageCapability | (typeof SERVER_CAPABILITIES)[number];
export type CapabilityTable = Record<AssistantId, Record<Capability, boolean>>;

export const CAPABILITIES: CapabilityTable = {
  'claude-code': {
    remoteControl: true, contextUsage: true, cancelQueued: true, routines: true, handOff: true, plan: true, contextLimit: true, ultracode: true, effortExact: true, rateLimits: true, rename: true, scheduledTasks: true, subagents: true,
    pluginHotReload: true, beforeChangeHook: true, guardEveryToolCall: true,
  },
  // Over ACP: its context and Battuta's queue, yes; Remote Control, the plan's limits, ultracode,
  // renaming in its files, its scheduled tasks and Claude Code's plugins, no. Its configuration asks
  // before every change, so Historial keeps the version there was; a callback on every call cannot
  // cross ACP.
  opencode: {
    // A session of it becomes a routine or a recipe as Claude Code's does: it is asked to
    // propose one with Battuta's tools, which it is told about; «Seguir en el terminal» opens Claude Code.
    // Its engine maps an effort onto the model's own levels (`effortExact` is false); Claude Code
    // sends only the exact level.
    remoteControl: false, contextUsage: true, cancelQueued: true, routines: true, handOff: false, plan: false, contextLimit: true, ultracode: false, effortExact: false, rateLimits: false, rename: false, scheduledTasks: false, subagents: false,
    pluginHotReload: false, beforeChangeHook: true, guardEveryToolCall: false,
  },
};

/**
 * Where each assistant's cost comes from, for Uso. `zeroMayBeUnknown`: its cost is its own
 * estimate from a price list, where a model without a price costs 0 (OpenCode's), so a 0 is «no price
 * known» unless it is on `ownProvider`, the assistant's own provider, whose free models do cost 0.
 * Claude Code's 0 is a price (the SDK says when it does not know one).
 */
export const ASSISTANT_PRICING: Record<AssistantId, { ownProvider: string | null; zeroMayBeUnknown: boolean; tokensAlways: boolean }> = {
  'claude-code': { ownProvider: null, zeroMayBeUnknown: false, tokensAlways: true },
  opencode: { ownProvider: 'opencode', zeroMayBeUnknown: true, tokensAlways: false },
};

/**
 * Whether a turn's assistant reported no tokens, told from a zero: only for an assistant that
 * may not report them (`tokensAlways`: Claude Code's SDK always does, so its turn without counts used
 * nothing), and only for a turn that did not fail (one that failed may well have used nothing).
 */
export function tokensUnreported(t: { assistant: string; usage?: unknown; tokens: number; ok?: boolean }): boolean {
  const p = (ASSISTANT_PRICING as Record<string, { tokensAlways: boolean } | undefined>)[t.assistant];
  return !!p && !p.tokensAlways && !t.usage && t.tokens === 0 && t.ok !== false;
}

/**
 * Whether a turn's 0 means «no price known»: an assistant whose 0 may be so, tokens used or not
 * reported, and a provider that is neither the assistant's own nor a local one.
 */
export function zeroIsUnknown(t: { assistant: string; provider: string; tokens: number | null; local: boolean }): boolean {
  const p = (ASSISTANT_PRICING as Record<string, { ownProvider: string | null; zeroMayBeUnknown: boolean } | undefined>)[t.assistant];
  if (!p?.zeroMayBeUnknown || t.tokens === 0 || t.local) return false;
  return t.provider !== p.ownProvider;
}

/** Whether `assistant` can do `capability`; an assistant this Battuta does not know can do nothing. */
export function can(assistant: string, capability: Capability, table: CapabilityTable = CAPABILITIES): boolean {
  return (table as Record<string, Record<Capability, boolean> | undefined>)[assistant]?.[capability] === true;
}

/** The page's part of the table: sent once with the state, never per session. */
export function pageCapabilities(table: CapabilityTable = CAPABILITIES): Record<AssistantId, Record<PageCapability, boolean>> {
  return Object.fromEntries(Object.entries(table).map(([id, caps]) => [id, Object.fromEntries(PAGE_CAPABILITIES.map((c) => [c, caps[c]]))])) as Record<AssistantId, Record<PageCapability, boolean>>;
}
