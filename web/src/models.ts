import { signal, computed } from '@preact/signals';
import { api } from './api.ts';
import { catalog } from './catalog.ts';
import { CLAUDE, EFFORTS, canonicalClaudeModel, canonicalRef, modelLabel, onScale, parseRef, refOf, slugName, translateEffort } from '../../src/shared/models.ts';
import { ASSISTANT_MODEL_SOURCE, DEFAULT_ASSISTANT, LEGACY_ASSISTANT } from '../../src/shared/assistants.ts';
import { can } from './assistants.ts';
import type { Defaults, PresetView, ProviderModel, ProviderView } from '../../src/shared/api.ts';
import type { ChatItem } from '../../src/shared/chat.ts';
import type { IconName } from './design/Icon.tsx';

/** The assistant's own provider and where its models come from; null for an unknown assistant. */
const ownProviderOf = (assistant: string): { provider: string; source: 'catalog' | 'free' } | null =>
  (ASSISTANT_MODEL_SOURCE as Record<string, { provider: string; source: 'catalog' | 'free' } | null>)[assistant] ?? null;

/** The assistant whose own provider is `provider`, if the page knows it as its own. */
const ownerOfProvider = (provider: string): string | undefined =>
  Object.entries(ASSISTANT_MODEL_SOURCE).find(([, own]) => own?.provider === provider)?.[0];

/** Whether its own models are the page's single catalog (and its fixed default model). */
export const usesPageCatalog = (assistant: string): boolean => ownProviderOf(assistant)?.source === 'catalog';

/** Whether its own models are its free list (OpenCode's), not the catalog. */
export const usesFreeModels = (assistant: string): boolean => ownProviderOf(assistant)?.source === 'free';

/** Whether `provider` is an assistant's own free list, the one switched in Ajustes; not a paid provider. */
export const usesFreeProvider = (provider: string): boolean => {
  const owner = ownerOfProvider(provider);
  return !!owner && usesFreeModels(owner);
};

/** Whether it sends only a level the model lists, as it is: Claude Code's rule, not an engine's. */
const sendsExactEffort = (assistant: string): boolean => can({ assistant }, 'effortExact');

/** The assistant whose models Ajustes › Modelos and Correo show: one rule for both screens. */
export const readyAssistant = (ready: readonly string[]): string =>
  ready.includes('claude-code') || !ready.includes('opencode') ? 'claude-code' : 'opencode';


/** Modelos, proveedores y permisos in the page (spec 6). */
export const defaults = signal<Defaults>({ model: null, effort: null, ultracode: false, permissionMode: 'default', allowBypass: false, favorites: [] });
/** The providers Claude Code sessions can use (the menus, Estado, Prepara Battuta). */
export const providerList = signal<ProviderView[]>([]);
/** Every provider, also those only OpenCode uses: Ajustes › Asistentes y proveedores lists them all. */
export const allProviders = signal<ProviderView[]>([]);
/** The providers have been read at least once: a routine's model is not said «gone» before that. */
export const providersLoaded = signal(false);

/** Whom a provider serves; one from an older server, Claude Code. */
export const servesOf = (p: { assistants?: string[] | undefined }): string[] => p.assistants ?? [LEGACY_ASSISTANT];

/** The presets Claude Code can use: Prepara Battuta offers only these. */
export const claudePresets = computed(() => presetList.value.filter((p) => servesOf(p).includes('claude-code')));

/** The providers as the server sent them: all for Ajustes, Claude Code's for everything else. */
export function setProviders(list: ProviderView[]): void {
  allProviders.value = list;
  providersLoaded.value = true;
  providerList.value = list.filter((p) => servesOf(p).includes('claude-code'));
}
/**
 * Which assistants serve a model: Claude's own and a provider that serves Claude Code are
 * Claude Code's; OpenCode's free ones and a provider that serves OpenCode are OpenCode's. Both for a
 * provider that serves both; none for one that is gone.
 */
export function assistantsOfModel(ref: string): string[] {
  const { provider } = parseRef(ref);
  const owner = ownerOfProvider(provider);
  if (owner) return [owner];
  const p = allProviders.value.find((x) => x.id === provider);
  return p ? servesOf(p) : [];
}

/**
 * What a new session of `assistant` starts with: the saved default model when that assistant
 * serves it, with its effort (an engine that translates it uses the model's levels) and ultracode
 * (only while its capability says so); else none, so the assistant picks its own, and no effort meant for another
 * model. With none saved, Claude Code's default with its effort, as before.
 */
export function defaultFor(assistant: string): { model: string | null; effort: string | null; ultracode: boolean } {
  const d = defaults.value;
  const ownDefault = usesPageCatalog(assistant);
  const ultra = can({ assistant }, 'ultracode');
  const by = d.byAssistant?.[assistant];
  if (by) {
    if (!by.model) return ownDefault ? { model: null, effort: by.effort, ultracode: ultra ? by.ultracode : false } : { model: null, effort: null, ultracode: false };
    if (!assistantsOfModel(by.model).includes(assistant)) return { model: null, effort: null, ultracode: false };
    return { model: by.model, effort: by.effort, ultracode: ultra ? by.ultracode : false };
  }
  if (!d.model) return ownDefault ? { model: null, effort: d.effort, ultracode: ultra ? d.ultracode : false } : { model: null, effort: null, ultracode: false };
  if (!assistantsOfModel(d.model).includes(assistant)) return { model: null, effort: null, ultracode: false };
  return { model: d.model, effort: d.effort, ultracode: ultra ? d.ultracode : false };
}
export const presetList = signal<PresetView[]>([]);
/**
 * The «Otro» kinds the server says can be added now: `custom` always, and `custom-openai` only while
 * OpenCode is on. An older server sends no list: only the Claude one can be added.
 */
export const byHandPresets = signal<string[]>(['custom']);
/** Each provider's models, read when a menu needs them. */
export const providerModels = signal<Record<string, { state: 'loading' | 'ok' | 'error'; models: ProviderModel[] }>>({});

/** The names of OpenCode's free models as OpenCode gave them last, with their date; null: none known. */
export const opencodeFreeList = signal<{ at: number; models: { value: string; name: string }[] } | null>(null);
/**
 * The effort levels OpenCode gave for each model a session chose, by reference: on Battuta's
 * scale, or null when it offers no effort for that model; `seen`, once it gave levels for some model.
 */
export const opencodeLevels = signal<{ seen: boolean; models: Record<string, string[] | null> }>({ seen: false, models: {} });
/** Read when a menu offers them: the server keeps the list (a session or OpenCode itself refreshes it). */
export function loadOpencodeFree(): void {
  void api.opencodeModels().then((r) => { opencodeFreeList.value = r.list; if (r.levels) opencodeLevels.value = r.levels; }, () => {});
}

/**
 * OpenCode turned on or off: which providers serve it is the server's to say, so the list is
 * asked for again; the page never keeps the one from before (they would still look Claude Code's only).
 */
export function followOpencode(before: boolean | undefined, now: boolean | undefined): void {
  if (!!before === !!now) return;
  void loadModelSettings().catch(() => {});
}

export async function loadModelSettings(): Promise<void> {
  const [d, p] = await Promise.all([api.defaults(), api.providers()]);
  defaults.value = d;
  setProviders(p.providers);
  presetList.value = p.presets;
  byHandPresets.value = p.byHand ?? ['custom'];
}

export function loadProviderModels(id: string, fresh = false): void {
  const now = providerModels.value[id];
  if (now && !fresh && now.state !== 'error') return;
  providerModels.value = { ...providerModels.value, [id]: { state: 'loading', models: now?.models ?? [] } };
  void api.providerModels(id, fresh).then(
    (models) => { providerModels.value = { ...providerModels.value, [id]: { state: 'ok', models } }; },
    () => { providerModels.value = { ...providerModels.value, [id]: { state: 'error', models: [] } }; },
  );
}

export interface ModelChoice {
  ref: string;
  /** With the provider in front, always: «claude/opus-5.5», «ollama-cloud/glm-5.1». */
  label: string;
  provider: string;
  efforts: string[];
  /** The levels come from the provider itself (or OpenCode's engine); otherwise they may do nothing. */
  effortsKnown: boolean;
  /** Known to take no effort: OpenCode said so for that model, or only gave levels off Battuta's scale. */
  noEffort?: boolean;
  auto: boolean;
  ultracode: boolean;
  /** Claude Code's own default. */
  isDefault: boolean;
}

/** «Opus 5.5 · Best for…» → «opus-5.5»: the model behind Claude Code's «Default». */
const defaultName = (description: string): string => slugName(description.split('·')[0] ?? 'default');

export const claudeChoices = computed<ModelChoice[]>(() => {
  const models = catalog.value.models.length ? catalog.value.models : ['opus', 'sonnet', 'haiku'].map((m) => ({ value: m, displayName: m, description: '', efforts: [] as string[], auto: false }));
  // One reference, one entry: Claude Code may list a family alias («fable») and the
  // versioned ids of its variants («claude-fable-5-2», «claude-fable-5-1[1m]») under the same
  // display name. When the provider lists the alias, every variant of that family is offered as the
  // alias (the same reference the server stores), and the alias's own name, efforts and auto win.
  const byRef = new Map<string, { choice: ModelChoice; alias: boolean }>();
  for (const m of models) {
    const isDefault = m.value === 'default';
    const kept = isDefault ? m.value : canonicalClaudeModel(m.value, models);
    const choice: ModelChoice = {
      ref: refOf(CLAUDE, kept),
      label: `${CLAUDE}/${isDefault ? defaultName(m.description) : slugName(m.displayName)}`,
      provider: CLAUDE, efforts: m.efforts, effortsKnown: true, auto: !!m.auto,
      // Ultracode needs a Claude model that thinks to the top levels.
      ultracode: m.efforts.includes('xhigh'),
      isDefault,
    };
    const same = byRef.get(choice.ref);
    // The entry the provider lists by the alias names the model, wherever it comes in the list.
    if (same) { if (m.value === kept && !same.alias) byRef.set(choice.ref, { choice, alias: true }); continue; }
    byRef.set(choice.ref, { choice, alias: m.value === kept });
  }
  return [...byRef.values()].map((v) => v.choice);
});

/**
 * The levels OpenCode's engine gave for a model a session chose, which win over the provider's:
 * known levels; known none (`noEffort`), only once OpenCode gave levels for some model; null, not seen.
 */
function seenLevels(ref: string): { efforts: string[]; noEffort: boolean } | null {
  const v = opencodeLevels.value;
  if (!(ref in v.models)) return null;
  const levels = v.models[ref];
  if (levels) return { efforts: onScale(levels), noEffort: !onScale(levels).length };
  return v.seen ? { efforts: [], noEffort: true } : null;
}

/** A provider's models; for OpenCode, with the levels its engine gave for a model it has seen. */
export function providerChoices(id: string, assistant?: string): ModelChoice[] {
  return (providerModels.value[id]?.models ?? []).map((m) => {
    const ref = refOf(id, m.id);
    const seen = assistant && !sendsExactEffort(assistant) ? seenLevels(ref) : null;
    return {
      ref, label: ref, provider: id, auto: false, ultracode: false, isDefault: false,
      // A provider that does not say its levels: all of them, said not confirmed; a model known to
      // take none keeps none. The same rule as OpenCode's free models.
      ...(seen ? { efforts: seen.efforts, effortsKnown: true, ...(seen.noEffort ? { noEffort: true } : {}) } : { efforts: m.effortsKnown || m.efforts.length ? m.efforts : [...EFFORTS], effortsKnown: m.effortsKnown }),
    };
  });
}

/** One of OpenCode's own free models: its levels when its engine gave them, else every level, not known. */
function freeChoice(ref: string, provider: string): ModelChoice {
  const seen = seenLevels(ref);
  return {
    ref, label: ref, provider, auto: false, ultracode: false, isDefault: false,
    ...(seen ? { efforts: seen.efforts, effortsKnown: true, ...(seen.noEffort ? { noEffort: true } : {}) } : { efforts: [...EFFORTS], effortsKnown: false }),
  };
}

/**
 * The effort a session, routine or recipe is started with: with the model's levels not known (a
 * provider that does not say, a model not listed yet), as chosen; an assistant whose own model is
 * the catalog sends only a level the model offers; one whose engine translates it (OpenCode) sends
 * it whenever the model takes any; none for a model known to take none, or with no model of its own.
 */
export function effortToSend(choice: ModelChoice | null, effort: string | null | undefined, assistant: string = DEFAULT_ASSISTANT): string | null {
  if (!effort) return null;
  // No model of its own (it picks one): no effort, as nothing shows or clears it.
  if (!choice) return usesPageCatalog(assistant) ? effort : null;
  // Levels not known (a model not listed yet, a provider that does not say): as chosen.
  if (!choice.effortsKnown) return effort;
  // Claude Code sends only an exact one; another engine maps a level the model does not list.
  if (sendsExactEffort(assistant)) return choice.efforts.includes(effort) ? effort : null;
  return choice.noEffort || !choice.efforts.length ? null : effort;
}

/** The level that applies with that model: the chosen one, or the one an engine translates it to. */
export function effortShown(choice: ModelChoice | null, effort: string | null | undefined, assistant: string = DEFAULT_ASSISTANT): string | null {
  if (!effort || !choice) return effort ?? null;
  if (choice.efforts.includes(effort)) return effort;
  if (sendsExactEffort(assistant) || !choice.effortsKnown) return effort;
  return translateEffort(effort as never, choice.efforts);
}

/**
 * What is known of a reference (null: Claude Code's default). A Claude variant the provider no
 * longer serves falls to the alias of its family, so a session or a setting saved with one opens on
 * the model that answers.
 */
export function choiceOf(ref: string | null, assistant?: string): ModelChoice | null {
  // Without an assistant (an older page), the catalog's default; another one without a fixed
  // default of its own picks one: never the catalog's.
  if (!ref) return !assistant || usesPageCatalog(assistant) ? claudeChoices.value.find((c) => c.isDefault) ?? null : null;
  const { provider, model } = parseRef(ref);
  const owner = ownerOfProvider(provider);
  if (owner && usesPageCatalog(owner)) {
    const exact = claudeChoices.value.find((c) => parseRef(c.ref).model === model);
    if (exact) return exact;
    const canonical = canonicalClaudeModel(model, catalog.value.models);
    return claudeChoices.value.find((c) => parseRef(c.ref).model === canonical) ?? null;
  }
  if (owner && usesFreeModels(owner)) return freeChoice(ref, provider);
  // A provider that serves both: an engine that translates efforts applies its levels only to its assistant.
  return providerChoices(provider, assistant).find((c) => c.ref === ref) ?? null;
}

/**
 * The name to show: the known label, else the reference as it is. Without a choice of Battuta's
 * (Claude Code's default), what the process says it runs with: a project may choose its own model in
 * its settings, and the user's default would be wrong there.
 */
export function labelOf(ref: string | null, live?: string | null): string {
  if (!ref && live) {
    const canonical = canonicalClaudeModel(live, catalog.value.models);
    const c = claudeChoices.value.find((c) => parseRef(c.ref).model === live)
      ?? claudeChoices.value.find((c) => parseRef(c.ref).model === canonical);
    return c?.label ?? modelLabel(live);
  }
  const c = choiceOf(ref);
  if (c) return c.label;
  if (ref) { const { provider, model } = parseRef(ref); return refOf(provider, model); }
  return `${CLAUDE}/default`;
}

/** The model the session's last answer says it was written with: for one without a process yet. */
export const lastModel = (items: readonly ChatItem[] | undefined): string | null => {
  for (let i = (items?.length ?? 0) - 1; i >= 0; i--) { const it = items![i]!; if (it.kind === 'assistant' && it.model) return it.model; }
  return null;
};

/**
 * The reference a session's model is shown as: the one chosen in Battuta, else what its process (or
 * its last answer, for a session without one) reports. A session with neither runs the default.
 */
export function sessionModelRef(s: { model: string | null; modelRef: string | null; provider: string }): string | null {
  if (s.modelRef) return s.modelRef;
  const raw = s.model;
  if (!raw) return null;
  const { provider, model } = raw.includes('/') ? parseRef(raw) : { provider: s.provider || CLAUDE, model: raw };
  return provider === CLAUDE ? modelLabel(model) : refOf(provider, model);
}

/**
 * Whether two model references are the same model: Claude's dots and dashes are one id («opus-5.5»
 * and «opus-5-5»), and a variant the catalog answers with an alias is that alias, the same rule the
 * settings store by. `null` is not a model, so it only matches another `null`.
 */
export function sameModel(a: string | null, b: string | null): boolean {
  if (!a || !b) return a === b;
  const key = (ref: string): string => {
    const { provider, model } = parseRef(ref);
    if (provider !== CLAUDE) return refOf(provider, model).toLowerCase();
    return refOf(CLAUDE, canonicalClaudeModel(model, catalog.value.models).toLowerCase().replace(/\./g, '-'));
  };
  return key(a) === key(b);
}

export const MODES = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'] as const;
export const MODE_ICON: Record<string, IconName> = { default: 'hand', acceptEdits: 'code', plan: 'recipes', auto: 'bolt', bypassPermissions: 'bypass' };

/** The modes on offer, in the order Mayús+Tab goes (spec 6, as the Claude Code extension). */
export function modesFor(auto: boolean, allowBypass: boolean, current?: string): string[] {
  return MODES.filter((m) => (m !== 'auto' || auto || current === m) && (m !== 'bypassPermissions' || allowBypass || current === m));
}

/** The next mode for Mayús+Tab: only through the ones on offer, never into one that is not. */
export function nextMode(current: string, auto: boolean, allowBypass: boolean): string {
  const list = modesFor(auto, allowBypass);
  const i = list.indexOf(current);
  return list[(i + 1) % list.length] ?? 'default';
}

/**
 * The starred models, as references that exist: one saved with a dead Claude variant
 * is read as its alias, and the duplicates that leaves are one.
 */
export function favoriteRefs(favorites: readonly string[]): string[] {
  return [...new Set(favorites.map((ref) => canonicalRef(ref, catalog.value.models)))];
}

export async function toggleFavorite(ref: string): Promise<void> {
  const kept = canonicalRef(ref, catalog.value.models);
  const favs = favoriteRefs(defaults.value.favorites);
  const next = favs.includes(kept) ? favs.filter((f) => f !== kept) : [...favs, kept];
  defaults.value = { ...defaults.value, favorites: next };
  defaults.value = await api.setDefaults({ favorites: next });
}

