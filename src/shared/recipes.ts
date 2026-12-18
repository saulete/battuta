/**
 * Recipes: a standard skill marked in `metadata`, with
 * a short form. This file is the form: its fields as JSON Schema (the standard of the «lista única»)
 * in `inputs.schema.json` next to SKILL.md, only when there are fields; the values a launch carries;
 * and the first message that hands them to the session. Pure: no disk, used by the server and the page.
 *
 * The JSON Schema read and written is a minimal subset: an object whose properties are all
 * `type: "string"`, with `title`, `description` and, for «elegir de una lista», either `enum` (the
 * value is what shows) or `oneOf: [{ const, title }]` (a stable value and the label that shows: a
 * routine keeps the value, so it holds when the language changes); `required` lists them (a recipe's
 * fields are there because it always needs them). Anything else in a property is not guessed: the
 * form is reported unusable, and the recipe cannot be launched until it is fixed.
 */

/** An option as a session proposes it: a text (value and label at once), or a stable value and its label. */
export type RecipeOption = string | { value: string; label: string };
/** A field as a session proposes it (propose_recipe) and gets it back (read_skill). */
export interface FieldDraft { id: string; title: string; description?: string; options?: RecipeOption[]; /** False: optional (a kit recipe's, kept through a change). */ required?: boolean }

const optionValue = (o: RecipeOption) => (typeof o === 'string' ? o : o.value).trim();
const optionText = (o: RecipeOption) => (typeof o === 'string' ? o : o.label).trim();

export interface RecipeField {
  /** The property's name: what the values are keyed by. */
  id: string;
  /** What the form shows; the id when the schema has no title. */
  title: string;
  description?: string;
  /** «Elegir de una lista»: only these values. */
  options?: string[];
  /** What each option shows, in the same order (`oneOf`); absent when the values show as they are (`enum`). */
  optionLabels?: string[];
  /** Always true for what Battuta writes; a hand-written schema may leave one out of `required`. */
  required: boolean;
}

export interface RecipeForm {
  fields: RecipeField[];
  /** «Necesita al menos un fichero» (metadata `battuta-attachments: "required"`). */
  needsFiles: boolean;
  /** What does not follow the subset, as codes; `schema-*` ones keep the recipe from launching. */
  problems: string[];
}

/** The layer of the recipes that come with Battuta (the Office kit). */
export const KIT_LAYER = 'battuta-kit';

export const MAX_FIELDS = 20;
export const MAX_TITLE = 120;
export const MAX_FIELD_DESCRIPTION = 500;
export const MAX_OPTIONS = 50;
export const MAX_OPTION = 200;
/** A text value; the free «Indicaciones para esta vez» get more. */
export const MAX_VALUE = 5000;
export const MAX_INDICATIONS = 20_000;
/** Files picked from the project; the uploaded ones keep the chat's limits (10 of 10 MB). */
export const MAX_PROJECT_ATTACHMENTS = 20;
export const MAX_UPLOADED_ATTACHMENTS = 10;
export const SCHEMA_FILE = 'inputs.schema.json';
export const SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema';

const FIELD_ID = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const PROPERTY_KEYS = new Set(['type', 'title', 'description', 'enum', 'oneOf']);
const OPTION_KEYS = new Set(['const', 'title']);
const TOP_KEYS = new Set(['$schema', '$id', 'type', 'title', 'description', 'properties', 'required', 'additionalProperties']);

/** Problems that keep a recipe from launching: its form cannot be asked for as it is. */
export const BLOCKING_FORM = new Set(['schema-unreadable', 'schema-unsupported']);

/** The fields a session proposes (propose_recipe): checked here; the error code, or null. */
export function checkFields(fields: FieldDraft[]): string | null {
  if (fields.length > MAX_FIELDS) return 'too-many-fields';
  const seen = new Set<string>();
  for (const f of fields) {
    if (!FIELD_ID.test(f.id)) return 'bad-field-id';
    if (seen.has(f.id)) return 'duplicate-field';
    seen.add(f.id);
    if (!f.title.trim() || f.title.length > MAX_TITLE) return 'bad-field-title';
    if ((f.description?.length ?? 0) > MAX_FIELD_DESCRIPTION) return 'bad-field-description';
    if (f.options) {
      const values = f.options.map(optionValue);
      const shown = f.options.map(optionText);
      if (!values.length || values.length > MAX_OPTIONS || [...values, ...shown].some((o) => !o || o.length > MAX_OPTION) || new Set(values).size !== values.length) return 'bad-options';
    }
  }
  return null;
}

/** The form's JSON Schema, as written to `inputs.schema.json`; null when there are no fields (no file). */
export function schemaOf(fields: FieldDraft[]): Record<string, unknown> | null {
  if (!fields.length) return null;
  const properties: Record<string, unknown> = {};
  for (const f of fields) {
    // A label that differs from its value: `oneOf`, so the value stays when the label is translated.
    const labelled = f.options?.some((o) => optionText(o) !== optionValue(o));
    properties[f.id] = {
      type: 'string', title: f.title.trim(),
      ...(f.description?.trim() ? { description: f.description.trim() } : {}),
      ...(f.options ? (labelled ? { oneOf: f.options.map((o) => ({ const: optionValue(o), title: optionText(o) })) } : { enum: f.options.map(optionValue) }) : {}),
    };
  }
  return { $schema: SCHEMA_DIALECT, type: 'object', properties, required: fields.filter((f) => f.required !== false).map((f) => f.id), additionalProperties: false };
}

/**
 * Reads `inputs.schema.json` (null: there is none, so no fields). Never throws: what it does not
 * understand comes back in `problems`, and a field it cannot draw makes the form unusable.
 */
export function parseFormSchema(text: string | null): { fields: RecipeField[]; problems: string[] } {
  if (text === null) return { fields: [], problems: [] };
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { fields: [], problems: ['schema-unreadable'] }; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { fields: [], problems: ['schema-unreadable'] };
  const s = raw as Record<string, unknown>;
  const problems = new Set<string>();
  if (s.type !== undefined && s.type !== 'object') return { fields: [], problems: ['schema-unreadable'] };
  // Keys around the properties that the subset does not use are left alone (a newer writer's).
  if (Object.keys(s).some((k) => !TOP_KEYS.has(k))) problems.add('schema-extra');
  const props = s.properties;
  if (props === undefined) return { fields: [], problems: [...problems] };
  if (!props || typeof props !== 'object' || Array.isArray(props)) return { fields: [], problems: ['schema-unreadable'] };
  const required = Array.isArray(s.required) ? new Set(s.required.filter((x): x is string => typeof x === 'string')) : new Set<string>();
  const fields: RecipeField[] = [];
  const entries = Object.entries(props as Record<string, unknown>);
  if (entries.length > MAX_FIELDS) problems.add('schema-unsupported');
  for (const [id, v] of entries.slice(0, MAX_FIELDS)) {
    if (!FIELD_ID.test(id) || !v || typeof v !== 'object' || Array.isArray(v)) { problems.add('schema-unsupported'); continue; }
    const p = v as Record<string, unknown>;
    const list = listOf(p);
    const options = list?.values;
    const okOptions = list !== null;
    if (p.type !== 'string' || Object.keys(p).some((k) => !PROPERTY_KEYS.has(k)) || !okOptions
      || (p.title !== undefined && (typeof p.title !== 'string' || p.title.length > MAX_TITLE))
      || (p.description !== undefined && (typeof p.description !== 'string' || p.description.length > MAX_FIELD_DESCRIPTION))) {
      problems.add('schema-unsupported');
      continue;
    }
    const title = typeof p.title === 'string' && p.title.trim() ? p.title.trim() : id;
    fields.push({
      id, title, required: required.has(id),
      ...(typeof p.description === 'string' && p.description.trim() ? { description: p.description.trim() } : {}),
      ...(options ? { options } : {}),
      ...(list?.labels ? { optionLabels: list.labels } : {}),
    });
  }
  return { fields, problems: [...problems] };
}

/**
 * A property's list: its values and, from `oneOf`, their labels (a missing or empty `title` shows
 * the value). Undefined values: no list. Null: a list the subset does not take (`enum` and `oneOf`
 * together, a value that is not a text, repeated, too many or too long, other keys in an option).
 */
function listOf(p: Record<string, unknown>): { values?: string[]; labels?: string[] } | null {
  const okText = (o: unknown): o is string => typeof o === 'string' && !!o.trim() && o.length <= MAX_OPTION;
  if (p.enum !== undefined && p.oneOf !== undefined) return null;
  if (p.enum !== undefined) {
    const e = p.enum;
    if (!Array.isArray(e) || !e.length || e.length > MAX_OPTIONS || !e.every(okText) || new Set(e).size !== e.length) return null;
    return { values: e };
  }
  if (p.oneOf !== undefined) {
    const o = p.oneOf;
    if (!Array.isArray(o) || !o.length || o.length > MAX_OPTIONS) return null;
    const values: string[] = [];
    const labels: string[] = [];
    for (const x of o) {
      if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
      const opt = x as Record<string, unknown>;
      if (Object.keys(opt).some((k) => !OPTION_KEYS.has(k)) || !okText(opt.const)) return null;
      if (opt.title !== undefined && (typeof opt.title !== 'string' || opt.title.length > MAX_OPTION)) return null;
      values.push(opt.const);
      labels.push(typeof opt.title === 'string' && opt.title.trim() ? opt.title.trim() : opt.const);
    }
    if (new Set(values).size !== values.length) return null;
    return { values, labels };
  }
  return {};
}

/** What a value of a field shows: its label from the form, or the value itself (a free text, or one the list no longer has). */
export function optionLabel(f: Pick<RecipeField, 'options' | 'optionLabels'>, value: string): string {
  const i = f.options?.indexOf(value) ?? -1;
  return i >= 0 && f.optionLabels ? f.optionLabels[i] ?? value : value;
}

/** A field as a session gets it back (read_skill) and proposes it again: options with their labels, when they have them. */
export function fieldDraft(f: RecipeField): FieldDraft {
  return {
    id: f.id, title: f.title, ...(f.description ? { description: f.description } : {}),
    ...(f.options ? { options: f.optionLabels ? f.options.map((value, i) => ({ value, label: f.optionLabels![i] ?? value })) : f.options } : {}),
    ...(f.required ? {} : { required: false }),
  };
}

export const formUsable = (f: Pick<RecipeForm, 'problems'>): boolean => !f.problems.some((p) => BLOCKING_FORM.has(p));

/** Whether a launch has to go through the form: a required field, or required files. */
export const needsForm = (f: Pick<RecipeForm, 'fields' | 'needsFiles'>): boolean => f.needsFiles || f.fields.some((x) => x.required);

export type ValuesCheck =
  | { ok: true; values: Record<string, string> }
  | { ok: false; missing: string[]; bad: string[] };

/**
 * The values of one launch against the form as it is now: every required field filled, a list's
 * value one of its options, nothing too long. Unknown keys are dropped (an older form's), never sent.
 */
export function checkValues(fields: RecipeField[], values: Record<string, unknown> = {}): ValuesCheck {
  const out: Record<string, string> = {};
  const missing: string[] = [];
  const bad: string[] = [];
  for (const f of fields) {
    const raw = values[f.id];
    const v = typeof raw === 'string' ? raw.trim() : '';
    if (!v) { if (f.required) missing.push(f.id); continue; }
    if (v.length > MAX_VALUE || (f.options && !f.options.includes(v))) { bad.push(f.id); continue; }
    out[f.id] = v;
  }
  return missing.length || bad.length ? { ok: false, missing, bad } : { ok: true, values: out };
}

/** One attachment as the first message names it: a path, and whether it is a folder of the project. */
export interface LaunchAttachment { path: string; folder: boolean }

/**
 * The words of a recipe's first message, in the language Battuta speaks: `where` follows the
 * attachments; `language` asks for every message in that language, last.
 */
export interface LaunchLabels { attachments: string; indications: string; folder: string; where: string; language: string }

/** The labels of a recipe's first message, from a translator: one place for the server and the page. */
export const launchLabels = (tr: (key: 'recipes.text.attachments' | 'recipes.text.indications' | 'recipes.text.folder' | 'recipes.text.where' | 'recipes.text.language') => string): LaunchLabels => ({
  attachments: tr('recipes.text.attachments'), indications: tr('recipes.text.indications'), folder: tr('recipes.text.folder'), where: tr('recipes.text.where'),
  language: tr('recipes.text.language'),
});

/**
 * The first message of a recipe's session: `/battuta:<name>` and, on the same line and
 * the ones after, the values in text. Claude Code expands the skill and passes what follows the name
 * as its arguments (`$ARGUMENTS`, or appended when the skill does not use it); another engine's bridge
 * will paste the skill's body instead. The values are the user's own words: they go as written.
 * After the attachments, one line says where they are (inside the session's folder, or a full path)
 * and that they open there without searching: an assistant that looks for them first runs commands
 * the session's permissions do not cover. Last, one short line asks for every message in Battuta's
 * language from the first one: the start text says it too, and a model still opened in English now
 * and then. Empty `where` or `language`: no such line (a message from before it).
 */
export function launchText(o: {
  invocation: string;
  fields: RecipeField[];
  values: Record<string, string>;
  attachments: LaunchAttachment[];
  indications?: string;
  labels: LaunchLabels;
}): string {
  const blocks: string[] = [];
  // A list's value goes as its label, in the language of the recipe that runs.
  const lines = o.fields.filter((f) => o.values[f.id]).map((f) => `${f.title}: ${oneBlock(optionLabel(f, o.values[f.id]!))}`);
  if (lines.length) blocks.push(lines.join('\n'));
  if (o.attachments.length) blocks.push([`${o.labels.attachments}:`, ...o.attachments.map((a) => `- ${a.path}${a.folder ? ` ${o.labels.folder}` : ''}`), ...(o.labels.where ? [o.labels.where] : [])].join('\n'));
  const ind = o.indications?.trim();
  if (ind) blocks.push(`${o.labels.indications}:\n${ind}`);
  if (o.labels.language) blocks.push(o.labels.language);
  // The name ends at the first space: the values follow it on the same line, never after a line break.
  return blocks.length ? `${o.invocation} ${blocks.join('\n\n')}` : o.invocation;
}

/**
 * A message that launches a recipe of Battuta's: `/battuta:<name>` at its very start. Queued
 * messages that go joined are each looked at alone; a line further down (a quote, a code block) is not
 * a launch.
 */
export const RECIPE_CALL = /^\/battuta:([a-z0-9][a-z0-9-]{0,63})(?=\s|$)/;
const RECIPE_TAG = 'battuta-recipe';
const blockAttr = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * A recipe's body for an assistant with no `/battuta:` of its own, pasted after the person's
 * line in a block marked as a recipe, as other data handed to an agent is: what the person launched,
 * its instructions to follow with the values in that line. Its own end tag inside the body is
 * defused, so the body cannot close the block early.
 */
export function recipeBlock(r: { name: string; title: string; body: string; files?: { name: string; path: string }[] }): string {
  const body = r.body.replace(new RegExp(`<(/?)(${RECIPE_TAG})`, 'gi'), (_m, slash: string, word: string) => `<${slash ? '\\/' : '\\'}${word}`);
  // Its other files, where this session reads them: the recipe may name them as it likes.
  const files = r.files?.length
    ? ['', 'The recipe\'s other files are in the session\'s folder, at these paths (read them when the recipe names them):', ...r.files.map((f) => `- ${f.path}`)].join('\n')
    : '';
  return [
    `The person launched Battuta's recipe «${r.title.replace(/\s+/g, ' ')}» with the line above that starts with /battuta:${r.name} (its values, attachments and indications). Follow the recipe's instructions below for them.`,
    `<${RECIPE_TAG} name="${blockAttr(r.name)}" title="${blockAttr(r.title)}">`,
    body,
    `</${RECIPE_TAG}>${files}`,
  ].join('\n');
}

/** A message as the person wrote it: without the recipe's block Battuta pasted (an agent's replay shows it). */
export function withoutRecipeBlock(text: string): string {
  const i = text.search(/\n*The person launched Battuta's recipe «[^\n]*\n<battuta-recipe /);
  return i < 0 ? text : text.slice(0, i);
}

/** A value of several lines keeps them, indented under its title so the next field still reads as one. */
const oneBlock = (v: string) => v.replace(/\r\n?/g, '\n').split('\n').join('\n  ');

/** A recipe's name on screen: its own title (metadata `battuta-title`), or its name with spaces. */
export function recipeTitle(name: string, title?: string): string {
  if (title?.trim()) return title.trim();
  const s = name.replace(/-+/g, ' ').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : name;
}
