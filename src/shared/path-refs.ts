/**
 * Paths named in an assistant's text: what the chat turns into buttons that open them,
 * and what Battuta reads in the answers at the end of a turn to keep a copy of the files they name.
 * Shared by the page and the server, so both read the same paths in the same text.
 */

/** A place in a file named in the chat: the path as written, and its line and column (from 1) if it says them. */
export interface PathRef { path: string; line?: number; col?: number }

/**
 * Extensions a file is taken for: code, text and data. A name alone (`notes.md:12`) and
 * any path in running text need one; a path with a folder in a code span or a link takes any.
 * Web domains are left out on purpose: `example.com:443` is not a file.
 */
const KNOWN_EXT = new Set(('ts tsx mts cts js jsx mjs cjs json jsonc json5 md markdown mdx txt text log rst adoc csv tsv yml yaml toml ini cfg conf env '
  + 'py pyi ipynb rb php go rs java kt kts scala swift m mm c h cc cpp cxx hpp hh cs fs vb lua pl pm r jl dart ex exs erl hrl clj cljs elm hs ml mli nim zig v sol '
  + 'sh bash zsh fish ps1 bat cmd html htm xhtml css scss sass less vue svelte astro xml svg sql graphql gql proto prisma tf tfvars hcl dockerfile gradle lock '
  + 'properties plist tex bib pdf png jpg jpeg gif webp avif docx xlsx pptx odt ods odp rtf epub eml ics vcf patch diff').split(' '));
/** Files without an extension that are files all the same. */
const KNOWN_NAMES = new Set(['Makefile', 'Dockerfile', 'Containerfile', 'Gemfile', 'Rakefile', 'Procfile', 'Brewfile', 'Justfile', 'Vagrantfile', 'Jenkinsfile', 'LICENSE', 'README', 'CHANGELOG', 'CODEOWNERS', 'NOTICE', 'AUTHORS']);
/**
 * A path's place: `:12`, `:12:5`, a range `:12-20` (its first line), or as a link to a code site
 * writes it, `#L12`, `#L12C5`, `#L12-L20`.
 */
const PLACE = /^(.+?)(?::(\d{1,7})(?:-\d{1,7})?(?::(\d{1,7}))?|#L(\d{1,7})(?:C(\d{1,7}))?(?:-L?\d{1,7}(?:C\d{1,7})?)?)?$/;
/** A first part that is a web address or a machine, not a folder: `www.…`, `docs.google.com`, `example.co.uk`, `192.168.1.1`. */
const HOST = /^(www\.|([\w-]+\.)+(com|org|net|io|dev|app|es|co|uk|de|fr|it|eu|us|me|ai|tv|xyz|edu|gov|info|cloud|site|online|tech|mx|ar|cl|pe|br)$|\d{1,3}(\.\d{1,3}){3}(:\d+)?$)/i;

/**
 * A path in the chat with its line: `src/app.ts`, `src/app.ts:42`, `src/app.ts:42:7`,
 * `/abs/path/app.ts:42`, `app.ts#L42`. `bare`: found in running text, where a name alone
 * (`package.json`) only counts with its line, so «Node.js» and «example.com» stay text; in a
 * code span or a link the name alone is enough. Never a time (`10:42`), a ratio (`3:2`), an address
 * (`https://…`, `localhost:3000`, `example.com:443`), an email or a folder: what is opened is a file.
 */
export function parsePathRef(raw: string, bare = false): PathRef | null {
  const s = raw.trim();
  // Spaces only inside a code span or a link (`docs/Informe mensual.pdf`), never in running text.
  if (!s || s.length > 400 || (bare ? /\s/ : /[\t\n\r]/).test(s) || s.includes('://') || s.startsWith('//') || s.startsWith('~') || s.includes('\\')) return null;
  // `mailto:`, `C:`, `data:`: a scheme or a drive is not a path of the folder.
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(s)) return null;
  const m = PLACE.exec(s);
  if (!m) return null;
  const path = m[1]!;
  const lineText = m[2] ?? m[4];
  const colText = m[3] ?? m[5];
  if (path.includes(':') || path.includes('#') || path.includes('@') && !path.includes('/')) return null;
  const parts = path.split('/');
  const abs = path.startsWith('/');
  // A web address without its scheme: `www.example.com/a.html`, `docs.google.com/x.pdf`, `192.168.1.1/admin.html`.
  if (!abs && parts.length > 1 && HOST.test(parts[0]!)) return null;
  // With spaces: not a name alone, nor in a relative path's first part (`git add a.ts`, `npm test src/a.ts`
  // are commands), and never at either end of a part or twice in a row.
  if (s.includes(' ') && ((!abs && (parts.length < 2 || parts[0]!.includes(' '))) || parts.some((p) => p !== p.trim() || p.includes('  ')))) return null;
  // `a//b`, a folder (`src/`), or a part ending in a dot (`e.g./i.e`).
  if (parts.slice(abs ? 1 : 0).some((p, i, all) => !p || (p !== '.' && p !== '..' && p.endsWith('.')) || ((p === '.' || p === '..') && i === all.length - 1))) return null;
  const name = parts.at(-1)!;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1) : '';
  const dotfile = dot === 0 && /^\.[A-Za-z][\w.-]*$/.test(name);
  const named = KNOWN_NAMES.has(name);
  const hasExt = /^[A-Za-z][A-Za-z0-9_+-]{0,15}$/.test(ext);
  const folder = parts.length > 1;
  if (!hasExt && !named && !(dotfile && folder)) return null;
  // A name alone, or anything in running text: a known extension or name (so «entrada/salida.Procesados»
  // and «A/B.testing» stay text); a name alone in running text, only with its line.
  if ((!folder || bare) && !named && !(dotfile && folder) && !KNOWN_EXT.has(ext.toLowerCase())) return null;
  if (bare && !folder && !lineText) return null;
  const line = lineText ? Number(lineText) : undefined;
  const col = colText ? Number(colText) : undefined;
  if (line === 0 || col === 0) return null;
  return { path, ...(line ? { line } : {}), ...(col ? { col } : {}) };
}

/** Marks around a path in running text that are not part of it: «(src/a.ts:3).» is `src/a.ts:3`. */
const LEAD = /^[(["'«“‘`<]+/;
const TRAIL = /[)\]"'»”’`>.,;:!?]+$/;

/** The paths in a run of text, with where each is in it (for the chat's answers). */
export function findPathRefs(text: string): (PathRef & { start: number; end: number })[] {
  const out: (PathRef & { start: number; end: number })[] = [];
  for (const m of text.matchAll(/\S+/g)) {
    let token = m[0];
    let start = m.index;
    const lead = LEAD.exec(token)?.[0].length ?? 0;
    token = token.slice(lead);
    start += lead;
    // A trailing «:» or «.» closes the sentence; a line number is kept (`a.ts:12.` is `a.ts:12`).
    token = token.replace(TRAIL, '');
    if (!token) continue;
    const ref = parsePathRef(token, true);
    if (ref) out.push({ ...ref, start, end: start + token.length });
  }
  return out;
}

/** A link's address as a file of the folder: no scheme, no `#` alone, no query, decoded. */
export function hrefRef(href: string): PathRef | null {
  const h = href.trim();
  if (!h || h.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith('//') || h.includes('?')) return null;
  let path: string;
  try { path = decodeURIComponent(h); } catch { return null; }
  return parsePathRef(path);
}

/**
 * What a copy is kept of when an answer names it (spec 6): documents and pictures, by their
 * extension, never code or data of a program. Whatever folder they are in.
 */
const LINKABLE = new Set(('md markdown pdf png jpg jpeg gif webp avif svg docx xlsx pptx odt ods odp rtf epub csv tsv html htm txt').split(' '));
export function linkable(path: string): boolean {
  const name = path.split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 && LINKABLE.has(name.slice(dot + 1).toLowerCase());
}

/** The most of one answer read for files, and the most paths taken from it: past them, nothing more. */
export const LINK_TEXT_MAX = 200_000;
export const LINK_REFS_MAX = 500;
/** How far a link's parts are looked for: its text back from `](`, its address and title after it. */
const LINK_TEXT_BACK = 1000;
const LINK_ADDRESS_MAX = 4096;

/** The text with its fenced blocks (``` or ~~~, to their closing fence or the end) blanked, line by line. */
export function withoutFences(text: string): string {
  const lines = text.split('\n');
  let open: { mark: string; size: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i]!);
    if (!open) {
      if (m) { open = { mark: m[1]![0]!, size: m[1]!.length }; lines[i] = ' '.repeat(lines[i]!.length); }
      continue;
    }
    const closes = !!m && m[1]![0] === open.mark && m[1]!.length >= open.size && /^ {0,3}[`~]+\s*$/.test(lines[i]!);
    lines[i] = ' '.repeat(lines[i]!.length);
    if (closes) open = null;
  }
  return lines.join('\n');
}

/**
 * The links and pictures of a text (`[text](address "title")`, `![alt](address)`), found from each
 * `](` within fixed distances: each `](` costs at most those, so a text full of brackets is read in
 * linear time. What it calls `found` with: where the link starts, and its address.
 */
export function linksOf(text: string, found: (at: number, end: number, href: string) => void): void {
  let from = 0;
  for (;;) {
    const close = text.indexOf('](', from);
    if (close < 0) return;
    from = close + 2;
    // Its text: back to the nearest `[` on that line, within reach.
    let open = -1;
    for (let i = close - 1; i >= 0 && i >= close - LINK_TEXT_BACK; i--) {
      const c = text[i];
      if (c === '\n') break;
      if (c === '[') { open = i; break; }
    }
    if (open < 0) continue;
    const start = open > 0 && text[open - 1] === '!' ? open - 1 : open;
    // Its address: up to a space, `>` or `)`, within reach; then an optional title, then `)`.
    let i = close + 2;
    while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
    if (text[i] === '<') i++;
    const begin = i;
    // A bracket or a parenthesis ends it too (one inside an address needs `<…>`): a run of `](` is never read twice.
    while (i < text.length && i - begin <= LINK_ADDRESS_MAX && !/[\s)>([\]]/.test(text[i]!)) i++;
    const href = text.slice(begin, i);
    if (!href || i - begin > LINK_ADDRESS_MAX) continue;
    if (text[i] === '>') i++;
    const end = text.slice(i, i + 301).indexOf(')') + i;
    if (end < i || text.slice(i, end).includes('\n')) continue;
    found(start, end + 1, href);
    from = end + 1;
  }
}

/**
 * The files an answer names, as the chat reads them (`linkPaths`): the address of a link or a
 * picture, a code span that is a path, and a path in running text. Each once, in the order they
 * come, as the path is written (`PathRef.path`, without its line). Code blocks are not mentions. In
 * linear time, within LINK_TEXT_MAX characters and LINK_REFS_MAX paths.
 */
export function linkRefsOf(text: string): string[] {
  const found: { at: number; ref: PathRef | null }[] = [];
  const chars = withoutFences(text.slice(0, LINK_TEXT_MAX)).split('');
  const blank = (from: number, to: number) => { for (let i = from; i < to; i++) if (chars[i] !== '\n') chars[i] = ' '; };
  linksOf(chars.join(''), (at, end, href) => { found.push({ at, ref: hrefRef(href) }); blank(at, end); });
  const prose = chars.join('').replace(/`([^`\n]+)`/g, (m, code: string, at: number) => { found.push({ at, ref: parsePathRef(code) }); return ' '.repeat(m.length); });
  for (const r of findPathRefs(prose)) found.push({ at: r.start, ref: r });
  const out = new Set<string>();
  for (const f of found.sort((a, b) => a.at - b.at)) {
    if (out.size >= LINK_REFS_MAX) break;
    if (f.ref) out.add(f.ref.path);
  }
  return [...out];
}
