import type { CommandGroup, CommandOption } from '../../src/shared/api.ts';

/**
 * «/» at the start of the line, up to the caret: what is typed so far, or null. Letters of any language
 * («/reunión»), digits, «_», «:» and «-»; a space ends it.
 */
export const commandTyped = (beforeCaret: string): string | null => /^\/([\p{L}\p{N}_:-]*)$/u.exec(beforeCaret)?.[1] ?? null;

const ORDER: Record<CommandGroup, number> = { recipe: 0, skill: 1, assistant: 2 };
const groupOf = (c: CommandOption): CommandGroup => c.group ?? 'assistant';
/** Lower case and without accents, so «Reunión», «reunion» and «REUNION» are the same. */
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** What the menu shows for a line: the command as it is written (`/battuta:kit-meeting-minutes`, `/compact`). */
export const commandLabel = (c: CommandOption): string => `/${c.name}`;

/**
 * The commands that match what is typed after «/»: in their title, their name without `battuta:` and
 * their phrase, with no regard to case or accents, so the person never types «battuta:». In the menu's
 * order (Recetas, Skills, Órdenes del asistente); within each group, those whose title or name starts
 * with it first, then the rest, each in the list's order. A line's place in the result is its place on
 * screen. Both boxes use it; `phrase` is the line's phrase as shown (a built-in command's, in the
 * person's language).
 */
export function filterCommands(list: readonly CommandOption[], typed: string, phrase: (c: CommandOption) => string = (c) => c.description): CommandOption[] {
  const q = plain(typed.replace(/^battuta:/i, ''));
  const scored = list.flatMap((c, i) => {
    const names = [c.title ?? '', c.name.replace(/^battuta:/, '')].map(plain);
    const about = plain(phrase(c));
    const start = names.some((n) => n.startsWith(q) || n.split(/[\s-]+/).some((w) => w.startsWith(q)));
    const inside = start || names.some((n) => n.includes(q)) || about.includes(q);
    return inside ? [{ c, i, rank: start ? 0 : 1 }] : [];
  });
  return scored.sort((a, b) => ORDER[groupOf(a.c)] - ORDER[groupOf(b.c)] || a.rank - b.rank || a.i - b.i).map((x) => x.c);
}

/** A line's phrase as the menu shows it: a built-in command's from the page's texts. */
export const commandPhrase = (c: CommandOption, tr: (k: NonNullable<CommandOption['descriptionKey']>) => string): string =>
  c.descriptionKey ? tr(c.descriptionKey) : c.description;

/** How many lines each group shows before «N más», with nothing typed. */
export const GROUP_CAP = 5;

/** A line of the menu: a command, or a group's «N más · escribe para filtrar», which opens the group. */
export type MenuLine = { kind: 'command'; c: CommandOption } | { kind: 'more'; group: CommandGroup; n: number };

/**
 * The menu's lines from the matching commands (filterCommands): with nothing typed, five per group and
 * a «N más» line for the rest of a group not opened; with something typed, every match.
 */
export function menuLines(items: readonly CommandOption[], typed: string, open: readonly CommandGroup[] = []): MenuLine[] {
  const out: MenuLine[] = [];
  const seen = new Map<CommandGroup, number>();
  for (const c of items) {
    const g = groupOf(c);
    const n = (seen.get(g) ?? 0) + 1;
    seen.set(g, n);
    if (typed === '' && !open.includes(g) && n > GROUP_CAP) continue;
    out.push({ kind: 'command', c });
  }
  if (typed !== '') return out;
  // Each cut group's «N más», right after its last line shown.
  for (const [g, n] of seen) {
    if (n <= GROUP_CAP || open.includes(g)) continue;
    const last = out.map((l) => (l.kind === 'command' ? groupOf(l.c) : l.group)).lastIndexOf(g);
    out.splice(last + 1, 0, { kind: 'more', group: g, n: n - GROUP_CAP });
  }
  return out;
}

/** The menu's groups that have lines, in order, each line with its place in the whole list. */
export function groupedLines(lines: readonly MenuLine[]): { group: CommandGroup; lines: { line: MenuLine; i: number }[] }[] {
  const out: { group: CommandGroup; lines: { line: MenuLine; i: number }[] }[] = [];
  lines.forEach((line, i) => {
    const g = line.kind === 'command' ? groupOf(line.c) : line.group;
    const last = out.at(-1);
    if (last?.group === g) last.lines.push({ line, i });
    else out.push({ group: g, lines: [{ line, i }] });
  });
  return out;
}

/** The «/…» before the caret replaced by the chosen command and a space; what follows stays. The caret after it. */
export function withCommand(text: string, caret: number, name: string): { text: string; caret: number } {
  const head = `/${name} `;
  return { text: head + text.slice(caret).replace(/^ /, ''), caret: head.length };
}
