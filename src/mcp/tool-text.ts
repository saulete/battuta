/**
 * The texts a third party's MCP server writes about its tools (description, schema titles) reach
 * the assistant as they are, and the person sees them on the permission card. Characters that do
 * not show (zero width, direction overrides, Unicode tags) make what the assistant reads differ
 * from what the card shows, and can carry instructions: they go.
 *
 * Spaces and newlines are never joined: a clean text must stay byte for byte the same, because a
 * tool's contract (and so every approval bound to it) is a hash of it.
 */

/**
 * Removed without a trace: soft hyphen, combining grapheme joiner, Arabic letter mark, the Hangul
 * fillers, Mongolian vowel separator, zero width and direction marks, embeddings and overrides,
 * invisible operators and isolates, the byte order mark, interlinear annotation marks, shorthand
 * format controls, musical formatting marks, tags and the variation selectors supplement (which
 * can hide bytes behind an emoji). U+FE00–FE0F stay: emoji use them to choose how they look.
 */
const INVISIBLE = /[\u00AD\u034F\u061C\u115F\u1160\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF9-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;
/** C0 and C1 controls, except the newline, the tab and the carriage return a description lays itself out with. */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
const SEPARATOR = /[\u2028\u2029]/g;

export function cleanToolText(text: string): string {
  // First: a lone surrogate (JSON allows `\uDB40`) would join its other half, and make a tag, once
  // what stood between them is removed.
  return text.toWellFormed().replace(INVISIBLE, '').replace(CONTROL, ' ').replace(SEPARATOR, '\n');
}

/** Whether cleaning would change it. */
export const hasHiddenText = (text: string): boolean => cleanToolText(text) !== text;

/**
 * Whether a tool's name hides something: it is what the assistant calls, and a cleaned one would be
 * another tool, so the tool is left out instead. A line break or a tab counts too.
 */
export const hasHiddenName = (text: string): boolean => hasHiddenText(text) || /[\n\r\t]/.test(text);

/** The schema keys whose text is about the tool; the assistant reads them. */
const TEXT_KEYS = new Set(['description', 'title']);
/** Values the tool takes, not text about it: never rewritten. */
const DATA_KEYS = new Set(['default', 'const', 'enum', 'examples', 'example']);
/** Maps of a name to a schema: their keys are names (a property may be called `enum`), not keywords. */
const NAMED_KEYS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas']);

/**
 * An input schema with its `description` and `title` texts cleaned. Keys and values (names, `enum`,
 * defaults, patterns, `x-` extensions) are what the tool takes: they are never touched. A schema
 * with nothing to clean comes back as the same object, so its contract cannot change.
 */
export function cleanSchemaText<T>(schema: T, named = false): T {
  if (Array.isArray(schema)) {
    const out = schema.map((x) => cleanSchemaText(x));
    return (out.some((x, i) => x !== schema[i]) ? out : schema) as T;
  }
  if (!schema || typeof schema !== 'object') return schema;
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    const next = named ? cleanSchemaText(value)
      : DATA_KEYS.has(key) || key.startsWith('x-') ? value
        : TEXT_KEYS.has(key) && typeof value === 'string' ? cleanToolText(value)
          : cleanSchemaText(value, NAMED_KEYS.has(key));
    if (next !== value) changed = true;
    // Defined, not assigned: a property called `__proto__` (valid JSON) stays a property.
    Object.defineProperty(out, key, { value: next, enumerable: true, writable: true, configurable: true });
  }
  return (changed ? out : schema) as T;
}

/**
 * A schema as the store kept it (a JSON string, cut at 4,000 characters), cleaned the same way. One
 * cut short cannot be read, and is shown as it is.
 */
function cleanSchemaJson(json: string): string {
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { return json; }
  const out = cleanSchemaText(parsed);
  return out === parsed ? json : JSON.stringify(out);
}

/**
 * The tools a connector's file kept, as they are shown: what was kept before cleaning existed is
 * cleaned on its way out. A kept tool is always shown, and its kept contract stays: what was
 * approved is what the file says, until the next list.
 */
export function storedToolsShown<T extends { description: string; schema: string }>(tools: readonly T[]): T[] {
  return tools.map((t) => {
    const description = cleanToolText(t.description);
    const schema = cleanSchemaJson(t.schema);
    return description === t.description && schema === t.schema ? t : { ...t, description, schema };
  });
}
