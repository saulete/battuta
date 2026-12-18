/**
 * The Agent Skills format (agentskills.io, `SKILL.md`): YAML front matter with `name` and
 * `description`, then the instructions in Markdown. The Library keeps every skill in this standard
 * form; what one engine needs on top (Claude Code's
 * `disable-model-invocation`) is added by that engine's bridge when it launches, never stored.
 *
 * Only the small part of YAML that skills use is read: `key: value` (plain, single or double quoted),
 * block scalars (`|` and `>`), one level of nested map (`metadata:`) and lists (`- item`). What is
 * not understood is kept as written and reported in `problems`, never guessed.
 */

export type FrontValue = string | string[] | Record<string, string>;

export interface ParsedSkill {
  /** Top-level keys of the front matter, in order. */
  front: Record<string, FrontValue>;
  /** The Markdown after the front matter. */
  body: string;
  /** What does not follow the standard, in English codes (shown in words by the page). */
  problems: string[];
}

const KEY = /^([A-Za-z0-9_-]+):(?:\s+(.*))?$/;

function unquote(v: string): string {
  const s = v.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try { return JSON.parse(s) as string; } catch { return s.slice(1, -1); }
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  // A plain scalar ends at a comment.
  return s.replace(/\s+#.*$/, '');
}

/** Splits `---` front matter from the body; null when the text has none. */
function split(text: string): { head: string[]; body: string } | null {
  const t = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  if (!t.startsWith('---\n')) return null;
  for (let end = t.indexOf('\n---', 3); end >= 0; end = t.indexOf('\n---', end + 1)) {
    const after = t.indexOf('\n', end + 1);
    if (t.slice(end + 1, after < 0 ? undefined : after).trim() !== '---') continue;
    return { head: end > 4 ? t.slice(4, end).split('\n') : [], body: after < 0 ? '' : t.slice(after + 1) };
  }
  return null;
}

/** Reads a `SKILL.md`. Never throws: a broken file comes back with its problems. */
export function parseSkill(text: string): ParsedSkill {
  const parts = split(text);
  if (!parts) return { front: {}, body: text, problems: ['no-front-matter'] };
  const front: Record<string, FrontValue> = {};
  const problems: string[] = [];
  const lines = parts.head;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const m = KEY.exec(line);
    if (!m) { problems.push('yaml-unread'); continue; }
    const key = m[1]!;
    const raw = (m[2] ?? '').trim();
    // The lines that belong to this key: more indented, or blank, until the next top-level key.
    const nested: string[] = [];
    while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]!) || !lines[i + 1]!.trim())) nested.push(lines[++i]!);
    while (nested.length && !nested[nested.length - 1]!.trim()) nested.pop();
    if (/^[|>][+-]?$/.test(raw)) {
      const indent = Math.min(...nested.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length));
      const rows = nested.map((l) => l.slice(Number.isFinite(indent) ? indent : 0));
      front[key] = raw.startsWith('|') ? rows.join('\n') : rows.join('\n').replace(/([^\n])\n(?!\n)/g, '$1 ').trim();
      continue;
    }
    if (raw === '' && nested.length) {
      const items = nested.filter((l) => l.trim());
      if (items.every((l) => /^\s+-\s/.test(l) || /^\s+-$/.test(l))) {
        front[key] = items.map((l) => unquote(l.replace(/^\s+-\s?/, '')));
        continue;
      }
      const map: Record<string, string> = {};
      for (const l of items) {
        const mm = KEY.exec(l.trim());
        if (mm) map[mm[1]!] = unquote(mm[2] ?? '');
        else problems.push('yaml-unread');
      }
      front[key] = map;
      continue;
    }
    if (nested.length) problems.push('yaml-unread');
    front[key] = unquote(raw);
  }
  return { front, body: parts.body, problems: [...new Set(problems)] };
}

export const text = (v: FrontValue | undefined): string => (typeof v === 'string' ? v : '');
export const metadataOf = (p: ParsedSkill): Record<string, string> => {
  const m = p.front.metadata;
  return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
};

/** The standard's rule for `name`: 1–64 lower-case letters, digits and single hyphens, not at the ends. */
export function validSkillName(name: string): boolean {
  return name.length >= 1 && name.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
}
export const MAX_DESCRIPTION = 1024;

/** What the standard asks of a skill in folder `dir`: problems in English codes, none when it is fine. */
export function checkSkill(p: ParsedSkill, dir: string): string[] {
  const out = [...p.problems];
  const name = text(p.front.name);
  const description = text(p.front.description);
  if (!name) out.push('no-name');
  else if (!validSkillName(name)) out.push('bad-name');
  else if (name !== dir) out.push('name-not-folder');
  if (!description.trim()) out.push('no-description');
  else if (description.length > MAX_DESCRIPTION) out.push('long-description');
  return [...new Set(out)];
}

/**
 * Recipes: a standard skill marked in `metadata`. The marks are
 * always strings, so any YAML reader gets the same thing.
 */
export const RECIPE_KIND = 'battuta-kind';
export const RECIPE_MODEL_INVOCATION = 'battuta-model-invocation';
export function recipeMarks(p: ParsedSkill): { recipe: boolean; modelMayUse: boolean } {
  const m = metadataOf(p);
  const recipe = m[RECIPE_KIND] === 'recipe';
  // A recipe is launched by the user; «Claude también puede usarla por su cuenta» is off by default.
  return { recipe, modelMayUse: !recipe || m[RECIPE_MODEL_INVOCATION] === 'allowed' };
}

/**
 * A recipe's other marks, strings in `metadata` too: its title on screen and «necesita al
 * menos un fichero». `manualOnly`: a skill from elsewhere that already says `disable-model-invocation:
 * true` (only the user launches it): Recetas shows it too, as a hint.
 */
export const RECIPE_TITLE = 'battuta-title';
export const RECIPE_ATTACHMENTS = 'battuta-attachments';
export function recipeDetails(p: ParsedSkill): { title?: string; needsFiles: boolean; manualOnly: boolean } {
  const m = metadataOf(p);
  const title = m[RECIPE_TITLE]?.trim();
  return { ...(title ? { title } : {}), needsFiles: m[RECIPE_ATTACHMENTS] === 'required', manualOnly: text(p.front['disable-model-invocation']).trim() === 'true' };
}

/**
 * Sets (a string) or clears (null) keys of `metadata`, keeping the rest of it and every other line of
 * the front matter; the block goes when its last key does. The same text when nothing changes.
 */
export function withMetadata(textIn: string, changes: Record<string, string | null>): string {
  const parts = split(textIn);
  if (!parts) return textIn;
  const now = metadataOf(parseSkill(textIn));
  const next: Record<string, string> = { ...now };
  for (const [k, v] of Object.entries(changes)) { if (v === null) delete next[k]; else next[k] = v; }
  const same = Object.keys(next).length === Object.keys(now).length && Object.entries(next).every(([k, v]) => now[k] === v);
  if (same) return textIn;
  const spans = keySpans(parts.head);
  let head: string[];
  if (!Object.keys(next).length) {
    const at = spans.get('metadata');
    head = at ? [...parts.head.slice(0, at[0]), ...parts.head.slice(at[1])] : parts.head;
  } else {
    const block = ['metadata:', ...Object.entries(next).map(([k, v]) => `  ${k}: ${quoted(v)}`)].join('\n');
    head = setKey(parts.head, 'metadata', block, 'description');
  }
  return `---\n${head.join('\n')}\n---\n${parts.body}`;
}

/** The text without one top-level key of its front matter (every other line kept); the same text when it is not there. */
export function withoutKey(textIn: string, key: string): string {
  const parts = split(textIn);
  if (!parts) return textIn;
  const at = keySpans(parts.head).get(key);
  if (!at) return textIn;
  return `---\n${[...parts.head.slice(0, at[0]), ...parts.head.slice(at[1])].join('\n')}\n---\n${parts.body}`;
}

/** A YAML double-quoted scalar: JSON's escapes are valid YAML. */
const quoted = (s: string) => JSON.stringify(s);

/** A new skill, in the standard form. */
export function newSkillText(d: { name: string; description: string; instructions: string }): string {
  return `---\nname: ${d.name}\ndescription: ${quoted(d.description)}\n---\n\n${d.instructions.trim()}\n`;
}

/** Index of each top-level key's first line and the line after its last one, in the front matter. */
function keySpans(head: string[]): Map<string, [number, number]> {
  const spans = new Map<string, [number, number]>();
  let cur: string | null = null;
  head.forEach((line, i) => {
    const m = /^([A-Za-z0-9_-]+):/.exec(line);
    if (m) { cur = m[1]!; spans.set(cur, [i, i + 1]); }
    else if (cur && (/^\s/.test(line) || !line.trim())) spans.get(cur)![1] = i + 1;
    else cur = null;
  });
  return spans;
}

/** Sets one top-level key to a written value, keeping every other line as it was. */
function setKey(head: string[], key: string, line: string, after?: string): string[] {
  const spans = keySpans(head);
  const at = spans.get(key);
  if (at) return [...head.slice(0, at[0]), line, ...head.slice(at[1])];
  const prev = after ? spans.get(after) : undefined;
  const pos = prev ? prev[1] : head.length;
  return [...head.slice(0, pos), line, ...head.slice(pos)];
}

/**
 * A changed skill: new description and instructions, and everything else of its front matter (its
 * `metadata` with a recipe's marks, `license`, `allowed-tools`…) kept line by line.
 */
export function changeSkillText(old: string, d: { description: string; instructions: string }): string {
  const parts = split(old);
  if (!parts) return newSkillText({ name: '', ...d });
  const head = setKey(parts.head, 'description', `description: ${quoted(d.description)}`, 'name');
  return `---\n${head.join('\n')}\n---\n\n${d.instructions.trim()}\n`;
}

/**
 * Claude Code's form of a skill (its bridge, at launch): a recipe the model may not use on its own
 * gets `disable-model-invocation: true`. Anything else is left exactly as stored.
 */
export function forClaudeCode(textIn: string): string {
  const p = parseSkill(textIn);
  const marks = recipeMarks(p);
  if (!marks.recipe || marks.modelMayUse) return textIn;
  const parts = split(textIn);
  if (!parts) return textIn;
  const head = setKey(parts.head, 'disable-model-invocation', 'disable-model-invocation: true');
  return `---\n${head.join('\n')}\n---\n${parts.body}`;
}

/** A recipe's marks in `metadata` (E2): always strings; what is off is left out, not written as false. */
export const recipeMetadata = (r: { title?: string | undefined; needsFiles?: boolean; modelMayUse?: boolean }): Record<string, string | null> => ({
  [RECIPE_KIND]: 'recipe',
  [RECIPE_MODEL_INVOCATION]: r.modelMayUse ? 'allowed' : null,
  [RECIPE_ATTACHMENTS]: r.needsFiles ? 'required' : null,
  [RECIPE_TITLE]: r.title ?? null,
});

/** The marks of a recipe, all of them: what turning a recipe into a skill takes away. */
export const NO_RECIPE_MARKS: Record<string, null> = { [RECIPE_KIND]: null, [RECIPE_MODEL_INVOCATION]: null, [RECIPE_ATTACHMENTS]: null, [RECIPE_TITLE]: null };
