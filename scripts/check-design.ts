import { readFileSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, posix, sep } from 'node:path';
import { isMain } from './test.ts';

/**
 * The design brake (CONTRIBUTING, «Design scheme»): the page's CSS and TSX take their sizes, colours,
 * radii and page widths from the design tokens and their buttons, tabs and badges from the pieces of
 * `#/design`, never written by hand. It is a ratchet, like the 600-line rule: the baseline
 * (`scripts/check-design-baseline.json`) keeps how many loose values each file has today, and that
 * number only goes down. A file that goes up fails; a new file with loose values fails; a file that
 * goes down has its number lowered in the same change (`npm run check:design -- --lower`), so what
 * was cleaned cannot come back. Also kept: the tokens and pieces not shown in `#/design` yet, a list
 * that only shrinks; a new token or piece is shown there in the change that brings it. And the door:
 * outside `web/src/design/`, the page imports the design system only through its doors (DOORS),
 * never one of the files behind them, counted with the same ratchet.
 *
 * What it counts is a heuristic on the text, not a parser: a value it misreads is said with its
 * file and line, and the count is the same for whoever runs it. `test/check-design.test.ts` runs it
 * (the quick check before a push always does) and `npm run check:design` prints it.
 */

/** Where the scale lives: the only files where a value may be written by hand. */
export const TOKEN_FILES = ['web/src/design/tokens.css'];
/**
 * Files with a paper part. `print.css` is loaded on screen too (`main.tsx`): its screen rules are
 * read like any other sheet, and only the paper part is left out: the `@media print` block and its
 * `--print-*` tokens. The paper sets its sizes in points, white paper and black ink whatever the
 * theme or skin, so the screen's scale does not apply to it; it has a scale of its own.
 */
export const NOT_SCREEN = ['web/styles/print.css'];
/** The design system's own folder: its pieces may build tabs by hand, everyone else uses them. */
export const DESIGN_DIR = 'web/src/design/';
/** The gallery, `#/design`: a token or piece is shown there when its name appears in one of these. */
export const isGallery = (path: string) => path.startsWith(DESIGN_DIR) && /\/Design[A-Za-z]*\.tsx$/.test(path);
export const BASELINE = 'scripts/check-design-baseline.json';
/**
 * The design system's doors: what the rest of the page may import from `web/src/design/`. Each has
 * one job: the pieces (the facade, `primitives.tsx`), the icon set and its `IconName` (`Icon.tsx`,
 * the only door for icons), the shell's measures (`layout.ts`, numbers and a pure function the
 * shell sizes its columns with) and the gallery screen the router opens (`DesignScreen.tsx`).
 * Everything else there (`buttons.tsx`,
 * `floating.ts`, `tone.ts`…) is behind the doors and may change shape without touching a screen.
 */
export const DOORS = ['web/src/design/primitives.tsx', 'web/src/design/Icon.tsx', 'web/src/design/layout.ts', 'web/src/design/DesignScreen.tsx'];
/** The doors whose capitalised exports are the pieces `#/design` shows. */
const PIECE_DOORS = ['web/src/design/primitives.tsx', 'web/src/design/Icon.tsx'];

/** A page or reading-column width: from here up, a width is the page's, not a control's. */
export const PAGE_WIDTH_PX = 600;

export type Kind = 'font-size' | 'color' | 'radius' | 'width' | 'button' | 'tabs' | 'badge' | 'import' | 'page' | 'empty' | 'field' | 'retired' | 'control';
export const KINDS: readonly Kind[] = ['font-size', 'color', 'radius', 'width', 'button', 'tabs', 'badge', 'import', 'page', 'empty', 'field', 'retired', 'control'];

/** What to use instead, said with each finding. */
export const HINTS: Record<Kind, string> = {
  'font-size': 'a size of the scale: var(--s-text-label), -meta, -ui, -heading, -col-title or -page-title (docs/design/pieces.md)',
  color: 'a colour token, var(--s-…) or var(--brand-…)',
  radius: 'a radius of the scale: var(--s-radius-sm), -md, -lg or -round (docs/design/pieces.md)',
  width: 'a width of the scale: var(--s-page-wide), var(--s-page-narrow), var(--s-page-aside), var(--s-measure-doc), var(--s-measure), var(--s-chat-measure), var(--s-dialog-w) or var(--s-dialog-wide)',
  button: 'Button or IconButton from web/src/design/',
  tabs: 'PageTabs, WorkTabs, SegmentedControl or ClosableTabs from web/src/design/',
  badge: 'StatusBadge from web/src/design/',
  import: 'the design system\'s door: web/src/design/primitives.tsx for the pieces (or Icon.tsx, layout.ts); what is not exported there is not for screens',
  page: 'Page from web/src/design/',
  empty: 'EmptyNotice from web/src/design/',
  field: 'Field, Input, Select, TextArea, Checkbox or Switch from web/src/design/',
  retired: 'a token that left the scale: use the scale token for it (docs/design/pieces.md)',
  control: 'Input, Select, TextArea, Checkbox or Switch from web/src/design/, inside a Field',
};

/**
 * A form control written by hand, whatever its class: every `<input>`, `<select>` and `<textarea>`
 * of a TSX file outside the design folder, whose pieces are the only ones that draw them. Left out:
 * `type="hidden"` (nothing on screen), `type="file"` (no piece picks files; today they are hidden
 * inputs a button opens), `type="radio"` (no radio piece yet; a group keeps its radios,
 * docs/design/pieces.md 3.2) and `type="range"` (no slider piece: the image comparison's; one
 * would be a proposal). A `type` given by an expression cannot be read, so it counts. Out of its
 * sight, as a reading of the text: a control whose tag is chosen at run time (`<Tag>` with a
 * variable), or made with `h('input')` or `createElement`.
 */
const CONTROL_TAG = /<(input|select|textarea)\b/g;
const CONTROL_LEFT_OUT = new Set(['hidden', 'file', 'radio', 'range']);

/** The text of a JSX tag from its `<` to its own `>`, past the `>` inside braces or quotes. */
function tagAt(text: string, from: number): string {
  let depth = 0;
  let quote = '';
  for (let i = from + 1; i < text.length; i++) {
    const c = text[i]!;
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return text.slice(from, i + 1);
  }
  return text.slice(from);
}

/**
 * A tag's `type`, only as a whole attribute: after a space and outside quotes and braces, so
 * `data-type="radio"`, `aria-type="hidden"` or a `type=` written inside another attribute's value
 * are not it. Empty when there is none or it is an expression.
 */
function typeOf(tag: string): string {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < tag.length; i++) {
    const c = tag[i]!;
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '{') { depth++; continue; }
    if (c === '}') { depth--; continue; }
    if (depth !== 0 || !/\s/.test(c)) continue;
    const m = /^\s+type\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*['"]([^'"]*)['"]\s*\})/.exec(tag.slice(i));
    if (m) return (m[1] ?? m[2] ?? m[3] ?? '').toLowerCase();
  }
  return '';
}

function controlsIn(text: string): Finding[] {
  const out: Finding[] = [];
  for (const m of text.matchAll(CONTROL_TAG)) {
    const type = typeOf(tagAt(text, m.index!));
    if (m[1] === 'input' && CONTROL_LEFT_OUT.has(type)) continue;
    out.push({ kind: 'control', line: lineAt(text, m.index!), text: `<${m[1]}${type ? ` type="${type}"` : ''}>` });
  }
  return out;
}

/** Tokens that left the scale (CONTRIBUTING, «Design scheme»): a new read is a finding. */
export const RETIRED_TOKENS = ['--s-text-group', '--s-text-title', '--s-text-title-lg', '--s-text-bar-title', '--s-sheet-radius', '--s-indicator-radius'];
const RETIRED = new RegExp(`var\\(\\s*(${RETIRED_TOKENS.join('|')})\\s*[,)]`, 'g');

/** Each read of a token leaving the scale, in a text without its comments. */
function retiredIn(text: string): Finding[] {
  return [...text.matchAll(RETIRED)].map((m) => ({ kind: 'retired' as const, line: lineAt(text, m.index!), text: `var(${m[1]})` }));
}

/**
 * The old classes the scheme replaces, each with the piece that replaces it. Only those whose piece
 * exists today; any `*-field` is the field family.
 */
export const OLD_CLASSES: Record<string, Kind> = {
  btn: 'button', 'btn-primary': 'button', 'btn-ghost': 'button', 'btn-danger': 'button', 'btn-sm': 'button',
  'btn-icon': 'button', 'btn-named': 'button', btnlink: 'button', xbtn: 'button',
  segbtn: 'tabs',
  chip: 'badge',
  page: 'page', 'screen-head': 'page', 'screen-title': 'page',
  empty: 'empty',
  input: 'field', field: 'field', switch: 'field',
};
/**
 * Old classes whose piece the scheme has not brought yet. It is empty since step 2; the next family
 * that arrives without a piece is listed here and `--report` counts it until its piece exists.
 */
export const PENDING: Record<string, string> = {};

/** The old `*-field` family; a `ds-*` or gallery `design-*` class is the new design system. */
const FIELD_CLASS = /^[a-z][\w-]*-field$/;

/** The kind of an old class: an exact one from OLD_CLASSES, or any `*-field` of the field family. */
export function oldClassKind(name: string): Kind | undefined {
  if (name.startsWith('ds-') || name.startsWith('design-')) return undefined;
  return OLD_CLASSES[name] ?? (FIELD_CLASS.test(name) ? 'field' : undefined);
}

export interface Finding { kind: Kind; line: number; text: string }
export type Counts = Partial<Record<Kind, number>>;

/** Blanks comments out, keeping every line break so a finding's line stays right. */
const blank = (s: string) => s.replace(/[^\n]/g, ' ');
const stripBlockComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, blank);
const lineAt = (text: string, offset: number) => text.slice(0, offset).split('\n').length;

const KEYWORDS = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer']);
/**
 * The custom properties a `var(…)` may take as a token: those the token files define. `'any'` takes
 * every name, for reading a snippet with no repository behind it.
 */
export type Known = ReadonlySet<string> | 'any';
/** The custom properties the token files define. */
export function tokenNames(root: string): Set<string> {
  const names = new Set<string>();
  for (const f of TOKEN_FILES) {
    let text = '';
    try { text = readFileSync(join(root, f), 'utf8'); } catch { continue; }
    for (const m of text.matchAll(/(?:^|[\s;{])(--[\w-]+)\s*:/g)) names.add(m[1]!);
  }
  return names;
}
/** Marks a `var(…)` of a name the token files do not define, with its fallback kept to be counted. */
const UNKNOWN = 'unknown-var(';
/**
 * A value with every token's `var(…)` taken out, its fallback too: `var(--s-measure-doc, 740px)`
 * takes the token, and the fallback only matters where the token is missing (the old screens'
 * bridge). A `var(--made-up, 12.5px)`, or a local `--x: 12.5px` read as `var(--x)`, is no token:
 * it stays marked, its fallback with it, so the value still counts as written by hand.
 */
function withoutVars(value: string, known: Known): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    if (!value.startsWith('var(', i)) { out += value[i]; continue; }
    const from = i;
    let depth = 0;
    for (; i < value.length; i++) {
      if (value[i] === '(') depth++;
      else if (value[i] === ')' && --depth === 0) break;
    }
    const inner = value.slice(from + 4, i);
    const name = /^\s*(--[\w-]+)/.exec(inner)?.[1] ?? '';
    const comma = inner.indexOf(',');
    out += known === 'any' || known.has(name) ? 'var()' : `${UNKNOWN}${comma >= 0 ? inner.slice(comma + 1) : ''})`;
  }
  return out;
}
const isVarOnly = (v: string, known: Known) => withoutVars(v, known).trim() === 'var()';
/** A length's pixels (rem and em at 16 px), or null for anything else. */
function px(n: string, unit: string): number { return unit === 'rem' || unit === 'em' ? Number(n) * 16 : Number(n); }
const HEX = /(^|[\s"'`(,:])#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![\w-])/g;
const FUNC_COLOR = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/g;
const NAMED_COLOR = /(^|[\s,(])(white|black)(?![\w-])/g;
const COLOR_PROPS = /^(color|background(-color)?|border(-[a-z]+)*(-color)?|outline(-color)?|fill|stroke|box-shadow|text-shadow|caret-color|accent-color|text-decoration(-color)?|column-rule(-color)?|--[\w-]+)$/;

/** How many hand-written colours a CSS value holds (one per colour: a shadow with two counts two). */
function colorsIn(prop: string, value: string, known: Known): number {
  const v = withoutVars(value.replace(/url\([^)]*\)/g, ''), known);
  let n = (v.match(HEX) ?? []).length + (v.match(FUNC_COLOR) ?? []).length;
  if (COLOR_PROPS.test(prop)) n += (v.match(NAMED_COLOR) ?? []).length;
  return n;
}

/** Whether a font-size value is written by hand: anything but a token, a keyword or the parent's own size. */
function looseFontSize(value: string, known: Known): boolean {
  return !(isVarOnly(value, known) || KEYWORDS.has(value) || value === '1em' || value === '100%');
}
/** Whether a radius is written by hand: every part a token, 0, a circle's 50% or a scale radius less the 1 px border. */
function looseRadius(value: string, known: Known): boolean {
  if (KEYWORDS.has(value)) return false;
  const derived = (part: string) => /^calc\(\s*var\(--s-radius-(?:sm|md|lg|round)\)\s*-\s*1px\s*\)$/.test(part);
  return !value.split(/\s+(?![^(]*\))|\s*\/\s*/).every((part) => isVarOnly(part, known) || /^0(px)?$/.test(part) || part === '50%' || derived(part));
}
/**
 * Whether a width is a page's written by hand: a length of PAGE_WIDTH_PX or more not taken from a
 * token, or a variable the token files do not define (its size cannot be told, so it counts).
 */
function looseWidth(value: string, known: Known): boolean {
  const v = withoutVars(value, known);
  if (v.includes(UNKNOWN)) return true;
  for (const m of v.matchAll(/(-?[\d.]+)(px|rem|em)\b/g)) if (px(m[1]!, m[2]!) >= PAGE_WIDTH_PX) return true;
  return false;
}

/** The loose values of one CSS declaration. */
function declaration(prop: string, value: string, line: number, out: Finding[], known: Known): void {
  const v = value.replace(/!important/i, '').trim();
  const text = `${prop}: ${v}`;
  if (prop === 'font-size' && looseFontSize(v, known)) out.push({ kind: 'font-size', line, text });
  if (prop === 'font' && /\d(px|rem|em|pt|%)/.test(v)) out.push({ kind: 'font-size', line, text });
  if (/^border(-[a-z]+)*-radius$/.test(prop) && looseRadius(v, known)) out.push({ kind: 'radius', line, text });
  if (/^(max-|min-)?(width|inline-size)$/.test(prop) && looseWidth(v, known)) out.push({ kind: 'width', line, text });
  for (let i = colorsIn(prop, v, known); i > 0; i--) out.push({ kind: 'color', line, text });
}

/** Blanks a slice, keeping every line break. */
const blankSlice = (s: string) => s.replace(/[^\n]/g, ' ');

/** The `}` that closes the `{` at `open`, ignoring strings and comments. */
function closingBrace(text: string, open: number): number {
  let depth = 0;
  let quote = '';
  let comment = false;
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (comment) {
      if (c === '*' && text[i + 1] === '/') { comment = false; i++; }
      continue;
    }
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = '';
      continue;
    }
    if (c === '/' && text[i + 1] === '*') { comment = true; i++; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return text.length - 1;
}

/**
 * The screen part of a paper sheet: `print.css` is loaded on screen too, so its `@media print`
 * blocks and its `--print-*` tokens are blanked (keeping line breaks) and the rest is read. A screen
 * rule with a colour in `print.css` therefore counts; the paper ones do not.
 */
export function screenPart(source: string): string {
  const text = source.replace(/--print-[\w-]+\s*:[^;]*;/g, blankSlice);
  let out = '';
  let from = 0;
  const atRule = /@media\s+print\b/gi;
  let m: RegExpExecArray | null;
  while ((m = atRule.exec(text))) {
    const open = text.indexOf('{', m.index + m[0].length);
    if (open < 0) break;
    const end = closingBrace(text, open);
    out += text.slice(from, m.index) + blankSlice(text.slice(m.index, end + 1));
    from = end + 1;
    atRule.lastIndex = end + 1;
  }
  return out + text.slice(from);
}

/** The loose values of a CSS file: its declarations, never its selectors or its media queries. */
export function scanCss(source: string, known: Known = 'any'): Finding[] {
  const text = stripBlockComments(source);
  const out: Finding[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c !== '{' && c !== '}' && c !== ';') continue;
    // A segment that opens a block is a selector or an at-rule; one that ends at ; or } is a declaration.
    if (c !== '{' && depth > 0) {
      const seg = text.slice(start, i);
      const m = /^(\s*)([a-zA-Z0-9_-]+)\s*:([\s\S]*)$/.exec(seg);
      if (m) declaration(m[2]!.toLowerCase(), m[3]!.replace(/\s+/g, ' ').trim(), lineAt(text, start + m[1]!.length), out, known);
    }
    if (c === '{') depth++;
    if (c === '}') depth = Math.max(0, depth - 1);
    start = i + 1;
  }
  out.push(...retiredIn(text));
  return out;
}

/** Comments out of a TSX file: blocks, and lines that are only a comment (a URL's // stays). */
function stripTsxComments(source: string): string {
  return stripBlockComments(source).replace(/^\s*\/\/.*$/gm, blank).replace(/\s\/\/\s.*$/gm, blank);
}

/** The string literals inside a class attribute's value (`"a b"`, `{'a'}`, `{[x ? 'a' : 'b'].join(' ')}`, `{`a ${b}`}`). */
function classStrings(text: string): { value: string; offset: number }[] {
  const out: { value: string; offset: number }[] = [];
  const attr = /\b(?:class|className|[a-z]\w*Class)\s*=\s*/g;
  for (const m of text.matchAll(attr)) {
    let i = m.index! + m[0].length;
    const open = text[i];
    if (open === '"' || open === "'") {
      const end = text.indexOf(open, i + 1);
      if (end > 0) out.push({ value: text.slice(i + 1, end), offset: i + 1 });
      continue;
    }
    if (open !== '{') continue;
    let depth = 0;
    const from = i;
    for (; i < text.length; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}' && --depth === 0) break;
    }
    const expr = text.slice(from, i);
    for (const s of expr.matchAll(/(['"`])((?:\\.|(?!\1)[^\\])*)\1/g)) out.push({ value: s[2]!.replace(/\$\{[^}]*\}/g, ' '), offset: from + s.index! + 1 });
  }
  // A class handed over as an object's field (`class: 'btn'`, `pillClass: 'x'`).
  for (const m of text.matchAll(/\b(?:class|className|[a-z]\w*Class)\s*:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g)) out.push({ value: m[2]!.replace(/\$\{[^}]*\}/g, ' '), offset: m.index! });
  return out;
}

/** The loose values and old classes of a TSX file. */
export function scanTsx(source: string, path: string, known: Known = 'any'): Finding[] {
  const text = stripTsxComments(source);
  const out: Finding[] = [];
  const push = (kind: Kind, offset: number, what: string) => out.push({ kind, line: lineAt(text, offset), text: what.trim().slice(0, 80) });
  // A style object's fields (React's names) and a style string's declarations.
  for (const m of text.matchAll(/\b(fontSize|borderRadius|border(?:Top|Bottom)(?:Left|Right)Radius|maxWidth|minWidth|width)\s*:\s*([^,}\n]+)/g)) {
    const [, prop, raw] = m as unknown as [string, string, string];
    const lit = /^\s*(['"`])(.*)\1\s*$/.exec(raw);
    const num = /^\s*(-?[\d.]+)\s*$/.exec(raw);
    const value = lit ? lit[2]! : num ? `${num[1]}px` : null;
    if (value === null || value.includes('${')) continue;
    if (prop === 'fontSize' && looseFontSize(value, known)) push('font-size', m.index!, m[0]);
    if (/Radius$/.test(prop) && looseRadius(value, known)) push('radius', m.index!, m[0]);
    if (/[wW]idth$/.test(prop) && looseWidth(value, known)) push('width', m.index!, m[0]);
  }
  for (const m of text.matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) {
    const s = m[2]!;
    if (!/[:#(]/.test(s)) continue;
    // A style string's declarations (`style="font-size: 12px"`).
    for (const d of s.matchAll(/(?:^|;)\s*(font-size|font|border(?:-[a-z]+)*-radius|max-width|min-width|width)\s*:\s*([^;]+)/g)) {
      const found: Finding[] = [];
      declaration(d[1]!, d[2]!, 0, found, known);
      for (const f of found) if (f.kind !== 'color') push(f.kind, m.index!, f.text);
    }
    const colors = (s.match(HEX) ?? []).length + (s.match(FUNC_COLOR) ?? []).length;
    for (let i = 0; i < colors; i++) push('color', m.index!, s);
  }
  for (const { value, offset } of classStrings(text)) {
    for (const name of value.split(/\s+/)) {
      const kind = oldClassKind(name);
      if (kind) push(kind, offset, `class ${name}`);
    }
  }
  if (!path.startsWith(DESIGN_DIR)) {
    for (const m of text.matchAll(/\brole\s*[=:]\s*\{?\s*(['"])tab\1/g)) push('tabs', m.index!, 'role="tab"');
    out.push(...controlsIn(text));
  }
  out.push(...retiredIn(text));
  out.push(...scanImports(source, path));
  return out;
}

/**
 * A file outside the design folder that imports one behind its doors: every `import … from`,
 * `export … from`, `import type` and `import()` of a `.ts`/`.tsx` file there. The stylesheets
 * (`tokens.css`) are not code and are left alone.
 */
export function scanImports(source: string, path: string): Finding[] {
  if (path.startsWith(DESIGN_DIR) || !/\.tsx?$/.test(path)) return [];
  const text = stripTsxComments(source);
  const out: Finding[] = [];
  const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)(['"])([^'"]+)\1/gm;
  for (const m of text.matchAll(IMPORT)) {
    const spec = m[2]!;
    if (!spec.startsWith('.') || !/\.tsx?$/.test(spec)) continue;
    const target = posix.normalize(posix.join(posix.dirname(path), spec));
    if (target.startsWith(DESIGN_DIR) && !DOORS.includes(target)) {
      out.push({ kind: 'import', line: lineAt(text, m.index!), text: `import of ${target}` });
    }
  }
  return out;
}

/** The pending families' uses in a TSX file, for the inventory: never a failure. Empty since step 2;
 * the next family without a piece is listed in PENDING and counted here until its piece arrives. */
export function pendingIn(source: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const { value } of classStrings(stripTsxComments(source))) {
    for (const name of value.split(/\s+/)) {
      const key = PENDING[name] ? name : PENDING['*-field'] && /^[a-z][\w-]*-field$/.test(name) ? '*-field' : null;
      if (key) out[PENDING[key]!] = (out[PENDING[key]!] ?? 0) + 1;
    }
  }
  return out;
}

export const countOf = (findings: Finding[]): Counts => {
  const c: Counts = {};
  for (const f of findings) c[f.kind] = (c[f.kind] ?? 0) + 1;
  return c;
};

/** Every file under a folder, as repository paths with forward slashes. */
async function listFiles(root: string, dir: string): Promise<string[]> {
  let entries;
  try { entries = await readdir(join(root, dir), { withFileTypes: true }); } catch { return []; }
  const out: string[] = [];
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) out.push(...await listFiles(root, p));
    else out.push(p.split(sep).join('/'));
  }
  return out;
}

/**
 * The files the brake watches: the page's CSS and TSX, the token files and the print view left
 * out, and its `.ts` modules for the door alone (a type or a hook imported from behind the door
 * counts as much as a piece). Styles written in a `.ts` file are not read: a known gap
 * (CONTRIBUTING, «Design scheme»).
 */
export async function watchedFiles(root: string): Promise<string[]> {
  return (await listFiles(root, 'web')).filter((p) => /\.(css|tsx?)$/.test(p) && !p.endsWith('.d.ts') && !TOKEN_FILES.includes(p)).sort();
}

export function scanFile(path: string, source: string, known: Known = 'any'): Finding[] {
  if (path.endsWith('.css')) return scanCss(NOT_SCREEN.includes(path) ? screenPart(source) : source, known);
  return path.endsWith('.tsx') ? scanTsx(source, path, known) : scanImports(source, path);
}

/**
 * The pieces a door offers: the components it declares or re-exports (`export function X`,
 * `export { X, type XProps } from …`). A component is a capitalised name that is not a type or a
 * constant in capitals (`TIP_DELAY_MS`); what a door does not export is no piece for screens.
 */
export function piecesOf(door: string): string[] {
  const text = stripTsxComments(door);
  const names = [...text.matchAll(/^export (?:function|const) (\w+)/gm)].map((m) => m[1]!);
  for (const block of text.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const part of block[1]!.split(',')) {
      const name = part.trim();
      if (name && !name.startsWith('type ')) names.push(name.split(/\s+as\s+/).pop()!.trim());
    }
  }
  return [...new Set(names.filter((n) => /^[A-Z][a-z]/.test(n)))];
}

/** The tokens and pieces of the design system that the gallery does not show. */
export async function notInGallery(root: string): Promise<{ tokens: string[]; pieces: string[] }> {
  const files = (await listFiles(root, DESIGN_DIR.replace(/\/$/, ''))).sort();
  const gallery = files.filter(isGallery).map((f) => readFileSync(join(root, f), 'utf8')).join('\n');
  const tokens = new Set<string>();
  for (const m of readFileSync(join(root, TOKEN_FILES[0]!), 'utf8').matchAll(/^\s*(--(?:s|brand|chart)-[\w-]+)\s*:/gm)) tokens.add(m[1]!);
  const pieces = new Set<string>();
  for (const door of PIECE_DOORS.filter((d) => files.includes(d))) for (const name of piecesOf(readFileSync(join(root, door), 'utf8'))) pieces.add(name);
  const shown = (name: string) => new RegExp(`(^|[^\\w-])${name.replace(/[-]/g, '\\-')}(?![\\w-])`).test(gallery);
  return { tokens: [...tokens].filter((t) => !shown(t)).sort(), pieces: [...pieces].filter((p) => !shown(p)).sort() };
}

/**
 * `kinds` is what the brake watches, kept even when a kind counts zero in every file (the end of its
 * sweep): a kind once watched can never be adopted again, so its numbers cannot come back.
 */
export interface Baseline { kinds: string[]; loose: Record<string, Counts>; notInDesign: { tokens: string[]; pieces: string[] } }
export interface Today { loose: Record<string, Counts>; findings: Record<string, Finding[]>; notInDesign: { tokens: string[]; pieces: string[] } }

export async function measure(root: string): Promise<Today> {
  const loose: Record<string, Counts> = {};
  const findings: Record<string, Finding[]> = {};
  const known = tokenNames(root);
  for (const path of await watchedFiles(root)) {
    const found = scanFile(path, readFileSync(join(root, path), 'utf8'), known);
    if (found.length) { loose[path] = countOf(found); findings[path] = found; }
  }
  return { loose, findings, notInDesign: await notInGallery(root) };
}

const RULE = '(CONTRIBUTING, «Design scheme»)';
const LOWER = 'npm run check:design -- --lower';

/** What is wrong today against the baseline: each line says the file, the number and what to do. */
export function problems(today: Today, base: Baseline): string[] {
  const out: string[] = [];
  for (const kind of KINDS) {
    if (!base.kinds.includes(kind)) out.push(`${kind} is a kind the brake enforces that the baseline does not watch: adopt it in the same change (npm run check:design -- --adopt ${kind}) ${RULE}`);
  }
  for (const kind of base.kinds) {
    if (!(KINDS as readonly string[]).includes(kind)) out.push(`${kind} is watched by the baseline but is no kind of the brake: take it off "kinds" in ${BASELINE} ${RULE}`);
  }
  const files = new Set([...Object.keys(today.loose), ...Object.keys(base.loose)]);
  for (const file of [...files].sort()) {
    const now = today.loose[file] ?? {};
    const was = base.loose[file] ?? {};
    for (const kind of KINDS) {
      const n = now[kind] ?? 0;
      const ceiling = was[kind] ?? 0;
      const what = kind === 'import' ? `${n} imports from behind the design system's doors` : `${n} ${kind} written by hand`;
      if (n > ceiling) {
        const where = (today.findings[file] ?? []).filter((f) => f.kind === kind).map((f) => `line ${f.line}: ${f.text}`).slice(0, 6).join('; ');
        out.push(`${file}: ${what}, its ceiling is ${ceiling}. Use ${HINTS[kind]} (${where}) ${RULE}`);
      } else if (n < ceiling) {
        out.push(`${file}: ${what}, its ceiling is ${ceiling}: lower it in the same change (${LOWER}) so what was cleaned cannot come back ${RULE}`);
      }
    }
  }
  for (const what of ['tokens', 'pieces'] as const) {
    const allowed = new Set(base.notInDesign[what]);
    const missing = new Set(today.notInDesign[what]);
    for (const name of missing) if (!allowed.has(name)) out.push(`${name} is not shown in #/design: show it in ${DESIGN_DIR}DesignScreen.tsx, in the three skins, in the change that brings it ${RULE}`);
    for (const name of allowed) if (!missing.has(name)) out.push(`${name} is shown in #/design now: take it off notInDesign.${what} (${LOWER}) ${RULE}`);
  }
  return out;
}

/** The baseline lowered to today: a number that went down follows it, one that went up keeps its ceiling. */
export function lowered(today: Today, base: Baseline): Baseline {
  const loose: Record<string, Counts> = {};
  for (const file of Object.keys(base.loose).sort()) {
    const c: Counts = {};
    for (const kind of KINDS) {
      const n = Math.min(today.loose[file]?.[kind] ?? 0, base.loose[file]![kind] ?? 0);
      if (n > 0) c[kind] = n;
    }
    if (Object.keys(c).length) loose[file] = c;
  }
  const keep = (what: 'tokens' | 'pieces') => base.notInDesign[what].filter((n) => today.notInDesign[what].includes(n));
  // A kind down to zero everywhere stays watched: it leaves the counts, never the list.
  return { kinds: base.kinds, loose, notInDesign: { tokens: keep('tokens'), pieces: keep('pieces') } };
}

/** Why `--adopt` refused: a kind the brake does not know, or one the baseline watches already. */
export class AdoptError extends Error {}

/**
 * The baseline with new kinds adopted: when a piece arrives, its old classes move from PENDING to
 * OLD_CLASSES under a kind of their own, and that kind's counts of today enter the baseline in the
 * same change. Only a kind the baseline has never watched can be adopted (its list of kinds keeps
 * one that went down to zero), so no number can go up this way; every other count is left exactly
 * as it was. Every kind is checked before anything is built: one refused, none adopted.
 */
export function adopted(today: Today, base: Baseline, kinds: readonly string[]): Baseline {
  for (const kind of kinds) {
    if (!(KINDS as readonly string[]).includes(kind)) throw new AdoptError(`${kind} is not a kind of the brake (${KINDS.join(', ')}): add it to KINDS and OLD_CLASSES first`);
    if (base.kinds.includes(kind)) throw new AdoptError(`${kind} is already watched by the baseline: it can only go down (--lower), even from zero`);
  }
  const loose: Record<string, Counts> = {};
  for (const file of [...new Set([...Object.keys(base.loose), ...Object.keys(today.loose)])].sort()) {
    const c: Counts = {};
    for (const kind of KINDS) {
      const n = kinds.includes(kind) ? today.loose[file]?.[kind] : base.loose[file]?.[kind];
      if (n) c[kind] = n;
    }
    if (Object.keys(c).length) loose[file] = c;
  }
  const watched = KINDS.filter((k) => base.kinds.includes(k) || kinds.includes(k));
  return { kinds: watched, loose, notInDesign: base.notInDesign };
}

/** What `--adopt` took in, per kind, to be compared with `--report` on main. */
export function adoptedTotals(today: Today, kinds: readonly string[]): string {
  return kinds.map((kind) => `${kind} ${Object.values(today.loose).reduce((n, c) => n + (c[kind as Kind] ?? 0), 0)}`).join(', ');
}

/**
 * The baseline as text: one line per file, so the diff of a change says which file went down. Two
 * changes that lower the same file may meet as a git conflict or merge cleanly into a ceiling above
 * the count; either way each one is brought up to date with main before merging (CONTRIBUTING).
 */
export function baselineText(b: Baseline): string {
  const files = Object.keys(b.loose).sort().map((f) => `    ${JSON.stringify(f)}: ${JSON.stringify(b.loose[f])}`);
  const list = (xs: string[]) => (xs.length ? `[\n${xs.map((x) => `      ${JSON.stringify(x)}`).join(',\n')}\n    ]` : '[]');
  const kinds = `[${b.kinds.map((k) => JSON.stringify(k)).join(', ')}]`;
  return `{\n  "kinds": ${kinds},\n  "loose": {\n${files.join(',\n')}\n  },\n  "notInDesign": {\n    "tokens": ${list(b.notInDesign.tokens)},\n    "pieces": ${list(b.notInDesign.pieces)}\n  }\n}\n`;
}

export const readBaseline = (root: string): Baseline => JSON.parse(readFileSync(join(root, BASELINE), 'utf8')) as Baseline;

/** `--report`: today's numbers by kind and by file, the pending families too (the inventory's count). */
async function report(root: string, today: Today): Promise<string> {
  const totals: Record<string, number> = {};
  for (const c of Object.values(today.loose)) for (const [k, n] of Object.entries(c)) totals[k] = (totals[k] ?? 0) + n;
  const pending: Record<string, number> = {};
  for (const path of (await watchedFiles(root)).filter((p) => p.endsWith('.tsx'))) {
    for (const [k, n] of Object.entries(pendingIn(readFileSync(join(root, path), 'utf8')))) pending[k] = (pending[k] ?? 0) + n;
  }
  const rows = Object.entries(today.loose).sort().map(([f, c]) => `  ${f}: ${KINDS.filter((k) => c[k]).map((k) => `${k} ${c[k]}`).join(', ')}`);
  return [
    `design brake: ${Object.keys(today.loose).length} files with loose values`,
    `  total: ${KINDS.map((k) => `${k} ${totals[k] ?? 0}`).join(', ')}`,
    `  not enforced yet (no piece in #/design): ${Object.keys(pending).length ? Object.entries(pending).map(([k, n]) => `${k} ${n}`).join(', ') : 'none'}`,
    `  not shown in #/design: ${today.notInDesign.tokens.length} tokens, ${today.notInDesign.pieces.length} pieces`,
    ...rows,
  ].join('\n');
}

if (isMain(process.argv[1], import.meta.url)) {
  const root = process.cwd();
  const args = process.argv.slice(2);
  const today = await measure(root);
  const adopt = args.indexOf('--adopt');
  if (adopt >= 0) {
    const kinds = (args[adopt + 1] ?? '').split(',').map((k) => k.trim()).filter(Boolean);
    try {
      if (!kinds.length) throw new AdoptError('--adopt needs the kinds to adopt: npm run check:design -- --adopt page,empty');
      writeFileSync(join(root, BASELINE), baselineText(adopted(today, readBaseline(root), kinds)));
      const left = problems(today, readBaseline(root));
      console.log(`check-design: adopted into ${BASELINE}: ${adoptedTotals(today, kinds)}. Compare with --report on main: more than there means this change adds old classes${left.length ? `; still wrong:\n${left.join('\n')}` : ''}`);
      if (left.length) process.exitCode = 1;
    } catch (e) {
      if (!(e instanceof AdoptError)) throw e;
      console.error(`check-design: ${e.message}`);
      process.exitCode = 1;
    }
  } else if (args.includes('--lower')) {
    writeFileSync(join(root, BASELINE), baselineText(lowered(today, readBaseline(root))));
    const left = problems(today, readBaseline(root));
    console.log(`check-design: ${BASELINE} lowered to today's numbers${left.length ? `; still wrong:\n${left.join('\n')}` : ''}`);
    if (left.length) process.exitCode = 1;
  } else if (args.includes('--report')) {
    console.log(await report(root, today));
  } else {
    const found = problems(today, readBaseline(root));
    if (found.length) { console.error(found.join('\n')); process.exitCode = 1; } else console.log('check-design: no loose value added');
  }
}
