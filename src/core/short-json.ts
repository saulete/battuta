import { isDeepStrictEqual } from 'node:util';

/**
 * The JSON answer of a short question (spec 6, «Pregunta corta a un modelo»): the part of JSON
 * Schema Battuta checks itself, and how an answer is read. The model is never trusted to follow the
 * schema, nor an assistant's own output format: Battuta reads the object and checks every field.
 *
 * The part is small on purpose, so a schema says exactly what is checked: `type`, `properties`,
 * `required`, `additionalProperties: false`, `items`, `enum`, `minLength`/`maxLength`,
 * `minItems`/`maxItems`, `minimum`/`maximum`, and `description`/`title` for the model. Any other
 * keyword is refused when the schema is given, never ignored in silence. A field the schema does
 * not list is always refused, with or without `additionalProperties`.
 */

export type JsonSchema = Record<string, unknown>;

/** Spec 6: the schema goes with the instructions, so it has its own cap. */
export const JSON_SCHEMA_MAX_CHARS = 8_000;
const MAX_DEPTH = 8;
const MAX_ENUM = 50;
const KEYWORDS = new Set([
  'type', 'properties', 'required', 'additionalProperties', 'items', 'enum',
  'minLength', 'maxLength', 'minItems', 'maxItems', 'minimum', 'maximum', 'description', 'title',
]);
const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (s: string): number => [...s].length;
/** A name of the schema, quoted. Never a name the answer chose: a problem goes back to the model as Battuta's words. */
const said = (k: string): string => JSON.stringify(k);
const where = (path: string): string => path || 'the answer';

function typesOf(schema: JsonSchema): string[] {
  const t = schema.type;
  return Array.isArray(t) ? t as string[] : typeof t === 'string' ? [t] : [];
}

/**
 * Why a schema is not one Battuta checks, or null. `object` asks that its top is an object (the
 * answer of a short question always is). Checked before anything is sent.
 */
export function jsonSchemaProblem(schema: unknown, o: { object?: boolean } = {}): string | null {
  if (!isObject(schema)) return 'the schema is not a JSON object';
  if (JSON.stringify(schema).length > JSON_SCHEMA_MAX_CHARS) return `the schema is longer than ${JSON_SCHEMA_MAX_CHARS} characters`;
  if (o.object && !(schema.type === 'object')) return 'the schema\'s top is "type": "object"';
  return problemAt(schema, '', 0);
}

function problemAt(schema: unknown, path: string, depth: number): string | null {
  const at = path || 'the schema';
  if (!isObject(schema)) return `${at}: not a schema object`;
  if (depth > MAX_DEPTH) return `${at}: more than ${MAX_DEPTH} levels`;
  for (const k of Object.keys(schema)) if (!KEYWORDS.has(k)) return `${at}: "${k}" is not a keyword Battuta checks`;
  const t = schema.type;
  const list = Array.isArray(t) ? t : [t];
  if (t === undefined && schema.enum === undefined) return `${at}: every schema says its "type" or its "enum"`;
  if (t !== undefined && (!list.length || list.some((x) => typeof x !== 'string' || !TYPES.has(x)) || new Set(list).size !== list.length)) return `${at}: "type" is one of ${[...TYPES].join(', ')}, or a list of them`;
  const types = typesOf(schema);
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || !schema.enum.length || schema.enum.length > MAX_ENUM) return `${at}: "enum" is a list of 1 to ${MAX_ENUM} values`;
    if (schema.enum.some((v) => v !== null && !['string', 'number', 'boolean'].includes(typeof v))) return `${at}: "enum" values are strings, numbers, true, false or null`;
  }
  for (const k of ['minLength', 'maxLength', 'minItems', 'maxItems']) {
    const v = schema[k];
    if (v !== undefined && (!Number.isInteger(v) || (v as number) < 0)) return `${at}: "${k}" is a whole number, 0 or more`;
  }
  for (const k of ['minimum', 'maximum']) {
    if (schema[k] !== undefined && (typeof schema[k] !== 'number' || !Number.isFinite(schema[k]))) return `${at}: "${k}" is a number`;
  }
  for (const k of ['description', 'title']) if (schema[k] !== undefined && typeof schema[k] !== 'string') return `${at}: "${k}" is text`;
  if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) return `${at}: "additionalProperties" can only be false (a field the schema does not list is always refused)`;
  if (schema.properties !== undefined) {
    if (!types.includes('object')) return `${at}: "properties" only goes with "type": "object"`;
    if (!isObject(schema.properties)) return `${at}: "properties" is an object`;
    for (const [k, v] of Object.entries(schema.properties)) {
      const bad = problemAt(v, `${path}.${k}`.replace(/^\./, ''), depth + 1);
      if (bad) return bad;
    }
  }
  if (schema.required !== undefined) {
    const props = isObject(schema.properties) ? schema.properties : {};
    if (!Array.isArray(schema.required) || schema.required.some((r) => typeof r !== 'string' || !Object.hasOwn(props, r))) return `${at}: "required" lists names of its "properties"`;
  }
  if (types.includes('array')) {
    if (schema.items === undefined) return `${at}: an array says the schema of its "items"`;
    const bad = problemAt(schema.items, `${path}[]`, depth + 1);
    if (bad) return bad;
  } else if (schema.items !== undefined) return `${at}: "items" only goes with "type": "array"`;
  return null;
}

function typeMatches(t: string, v: unknown): boolean {
  switch (t) {
    case 'object': return isObject(v);
    case 'array': return Array.isArray(v);
    case 'string': return typeof v === 'string';
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'integer': return typeof v === 'number' && Number.isInteger(v);
    case 'boolean': return typeof v === 'boolean';
    case 'null': return v === null;
    default: return false;
  }
}

/** Why a value does not follow a schema already checked, or null: the first problem, with its path. */
export function jsonValueProblem(value: unknown, schema: JsonSchema, path = ''): string | null {
  const types = typesOf(schema);
  if (types.length && !types.some((t) => typeMatches(t, value))) return `${where(path)} must be ${types.join(' or ')}`;
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => isDeepStrictEqual(e, value))) return `${where(path)} must be one of ${JSON.stringify(schema.enum)}`;
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && count(value) < schema.minLength) return `${where(path)} is shorter than ${schema.minLength} characters`;
    if (typeof schema.maxLength === 'number' && count(value) > schema.maxLength) return `${where(path)} is longer than ${schema.maxLength} characters`;
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) return `${where(path)} is below ${schema.minimum}`;
    if (typeof schema.maximum === 'number' && value > schema.maximum) return `${where(path)} is above ${schema.maximum}`;
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) return `${where(path)} has fewer than ${schema.minItems} items`;
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) return `${where(path)} has more than ${schema.maxItems} items`;
    if (isObject(schema.items)) {
      for (let i = 0; i < value.length; i++) {
        const bad = jsonValueProblem(value[i], schema.items, `${path}[${i}]`);
        if (bad) return bad;
      }
    }
  }
  if (isObject(value)) {
    const props = isObject(schema.properties) ? schema.properties : {};
    // The field is not named: its name is the model's, maybe copied from the document, and would reach the retry.
    for (const k of Object.keys(value)) if (!Object.hasOwn(props, k)) return `${where(path)} has a field the schema does not list`;
    for (const r of Array.isArray(schema.required) ? schema.required as string[] : []) {
      if (!Object.hasOwn(value, r)) return `${where(path)} lacks the field ${said(r)}`;
    }
    for (const [k, v] of Object.entries(value)) {
      const bad = jsonValueProblem(v, props[k] as JsonSchema, path ? `${path}.${k}` : k);
      if (bad) return bad;
    }
  }
  return null;
}

/**
 * The object an answer carries: inside a code block if it has one (```json … ```), or from its
 * first `{` to its last `}`. Text around it is dropped; anything that is not one JSON object fails.
 */
export function parseJsonAnswer(text: string): { ok: true; value: Record<string, unknown> } | { ok: false; problem: string } {
  const fenced = /```[a-zA-Z]*[ \t]*\r?\n([\s\S]*?)\r?\n?```/.exec(text);
  const body = fenced ? fenced[1]! : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return { ok: false, problem: 'the answer has no JSON object' };
  // An object inside a list is not the object asked for.
  if (body.slice(0, start).trimEnd().endsWith('[')) return { ok: false, problem: 'the answer is not a JSON object' };
  let value: unknown;
  try { value = JSON.parse(body.slice(start, end + 1)); } catch { return { ok: false, problem: 'the answer is not valid JSON' }; }
  if (!isObject(value)) return { ok: false, problem: 'the answer is not a JSON object' };
  return { ok: true, value };
}
