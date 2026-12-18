import type { Effort } from './events.ts';

/**
 * Model references (spec 6): `<provider>/<model>`. `claude` is the user's Claude account through
 * Claude Code; anything else is a provider from Ajustes › Asistentes y proveedores. A reference without a slash
 * (older sessions) is a Claude model.
 */
export const CLAUDE = 'claude';
export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export interface ModelRef { provider: string; model: string }

export function parseRef(ref: string): ModelRef {
  const i = ref.indexOf('/');
  if (i <= 0) return { provider: CLAUDE, model: ref };
  return { provider: ref.slice(0, i), model: ref.slice(i + 1) };
}

export const refOf = (provider: string, model: string): string => `${provider}/${model}`;

/** The providers in use (spec 6): the default model's and those of open sessions. Claude is not one. */
export function providersInUse(defaultModel: string | null | undefined, sessionRefs: (string | null | undefined)[]): Set<string> {
  const out = new Set<string>();
  for (const ref of [defaultModel, ...sessionRefs]) {
    const p = parseRef(ref ?? '').provider;
    if (p !== CLAUDE) out.add(p);
  }
  return out;
}

/**
 * Whether a model reference spends the user's Claude plan (spec 6): only `claude/…` does.
 * A session without a model is Claude's default, so it counts too.
 */
export const isClaudeRef = (ref: string | null | undefined): boolean => parseRef(ref ?? '').provider === CLAUDE;

/** «Opus 5.5» → «opus-5.5»: Claude's display names written like the other providers' ids. */
export const slugName = (name: string): string => name.trim().toLowerCase().replace(/\s+/g, '-');

/**
 * The family a Claude model id belongs to: «claude-fable-5-2» and «claude-fable-5-1[1m]» → «fable»;
 * an alias («fable», «opus», «default») is its own family. `null` for ids that follow another shape
 * («claude-3-5-sonnet-20241022»), which have no alias to fall back to.
 */
export function modelAlias(model: string): string | null {
  const m = /^claude-([a-z][a-z0-9]*)(?:-|@|\[|$)/.exec(model);
  if (m) return m[1]!;
  return /^[a-z][a-z0-9]*$/.test(model) ? model : null;
}

/**
 * The families whose alias Claude serves even when its catalog never lists the alias itself:
 * Claude Code offers `claude-fable-5-1[1m]`, which answers 404, and `fable`, which works.
 * Only the families written down here are swapped; the rest stay as the catalog lists them.
 */
const ALIAS_SERVED = new Set(['fable']);

/** A dated id (`claude-opus-4-1-20250805`) is a pinned model: its family's alias means another one. */
const PINNED = /\d{8}/;

/**
 * The reference to keep for a Claude model: a variant the catalog listed goes to
 * the alias of its family — the one the provider answers to — when the catalog lists the alias too,
 * or when it is a family known to serve the alias alone («claude-fable-5-1[1m]» → «fable»).
 * Anything else is left as it is: an alias is never invented for a family the catalog knows only by
 * a pinned variant, a dated id is never swapped (the alias would mean another model), and a pinned
 * id the catalog never offered is never swapped behind the user's back.
 */
export function canonicalClaudeModel(model: string, catalog: readonly { value: string }[]): string {
  const alias = modelAlias(model);
  if (!alias || model === alias) return model;
  const listed = (value: string) => catalog.some((m) => m.value === value);
  if (!listed(model)) return model;
  if (listed(alias)) return alias;
  return ALIAS_SERVED.has(alias) && !PINNED.test(model) ? alias : model;
}

/** The same for a whole reference: `<provider>/<model>`, only Claude's model part rewritten. */
export function canonicalRef(ref: string, catalog: readonly { value: string }[]): string {
  const { provider, model } = parseRef(ref);
  if (provider !== CLAUDE) return ref;
  const kept = canonicalClaudeModel(model, catalog);
  return kept === model ? ref : refOf(provider, kept);
}

/**
 * The model a process or a message reports, written like the menus: «claude-haiku-5-5»
 * → «claude/haiku-5.5» (the date, also Vertex's «@20251001», and a cloud's prefix and suffix go). Another provider's id goes
 * behind that provider; an id that is not Claude's, from outside Battuta, stays as it is.
 */
export function modelLabel(model: string, provider: string = CLAUDE): string {
  if (provider !== CLAUDE) return refOf(provider, model);
  const m = /claude-([a-z0-9.-]+?)(?:[-@]\d{8})?(?:-v\d+(?::\d+)?)?(\[[^\]]+\])?$/.exec(model);
  if (!m) return model.includes('/') || !/^(opus|sonnet|haiku|default)\b/.test(model) ? model : refOf(CLAUDE, model);
  return refOf(CLAUDE, m[1]!.replace(/(\d+)-(\d+)$/, '$1.$2') + (m[2] ?? ''));
}

/** Only the levels of Battuta's scale, in its order (providers add others: minimal, none…). */
export const onScale = (levels: readonly string[]): Effort[] => EFFORTS.filter((e) => levels.includes(e));

/**
 * Battuta's level as one of a model's own: the same if it has it, else the nearest above on
 * Battuta's scale, else the nearest below; none when nothing of the model's is on the scale (only
 * `none`, `minimal`…: the model takes no effort Battuta can give).
 */
export function translateEffort(effort: Effort, levels: readonly string[]): Effort | null {
  const own = onScale(levels);
  if (!own.length) return null;
  if (own.includes(effort)) return effort;
  const at = EFFORTS.indexOf(effort);
  return own.find((e) => EFFORTS.indexOf(e) > at) ?? [...own].reverse().find((e) => EFFORTS.indexOf(e) < at) ?? null;
}

/** The ids a provider id may take: lowercase, digits and dashes, never `claude`. */
export const PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * A model reference a session may suggest: `<provider>/<model>`, short and plain (letters,
 * digits and `. _ : @ [ ] / -`), so that nothing else can be shown as a model name.
 */
const MODEL_REF = /^[a-z0-9][a-z0-9-]{0,39}\/[A-Za-z0-9][A-Za-z0-9._:@[\]/-]{0,118}$/;
export const validModelRef = (ref: string): boolean => MODEL_REF.test(ref);
