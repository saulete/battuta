import type { Lang } from '../../src/shared/i18n/t.ts';
import { fileOf, isSubagent, isWebSearch, shortTitle, viewOf, type ToolLike } from '../../src/shared/tool-view.ts';
import { worktreeBranchOf, worktreeDirOf } from '../../src/shared/worktree-dirs.ts';

/** A token count, compact: «1,1 M» / «18 mil». */
export const compactTokens = (lang: Lang, n: number) => new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
/** The whole count, for a title: «1.077.310». */
export const exactTokens = (lang: Lang, n: number) => n.toLocaleString(lang);

/** Money and numbers in the page's language (spec 6). Costs are list-price estimates. */
export const money = (lang: Lang, usd: number | null) => {
  if (usd === null) return '—';
  // Cents, except for small amounts that would show as 0,00 (a cheap turn): then three decimals.
  const d = usd > 0 && usd < 0.1 ? 3 : 2;
  return new Intl.NumberFormat(lang, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: d, maximumFractionDigits: d }).format(usd);
};
/**
 * An answer's own figures: all its tokens and, only when the provider priced it, the
 * money. A price below a tenth of a cent says «< 0,001 $» rather than a misleading zero.
 */
export function answerFigures(lang: Lang, usage: { tokens: number; costUsd?: number } | undefined, tr: (k: 'cost.tokens', v: { n: string }) => string): string | null {
  if (!usage) return null;
  const tokens = tr('cost.tokens', { n: usage.tokens.toLocaleString(lang) });
  if (usage.costUsd === undefined) return tokens;
  const price = usage.costUsd > 0 && usage.costUsd < 0.001 ? `< ${money(lang, 0.001)}` : money(lang, usage.costUsd);
  return `${tokens} · ${price}`;
}
export const seconds = (lang: Lang, ms: number) => new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(ms / 1000);

/** A path inside the session folder is shown relative to it. */
export function relativeTo(cwd: string, p: string): string {
  if (!cwd || !p) return p;
  const base = cwd.replace(/[\\/]+$/, '');
  for (const sep of ['/', '\\']) if (p.startsWith(base + sep)) return p.slice(base.length + 1);
  return p;
}

/** One line that says what a tool call does, for its card. */
export function toolLine(item: ToolLike & { input: unknown }, cwd = ''): string {
  const v = viewOf(item);
  const d = v.detail ?? {};
  const s = (x: string | undefined | null) => relativeTo(cwd, x ?? '');
  switch (v.kind) {
    // A short title, never a whole script: the description, else the first line with «…».
    case 'execute': return shortTitle(s(d.command), d.description);
    case 'read': case 'edit': return s(fileOf(v));
    case 'search': return [s(d.pattern), s(d.searchPath)].filter(Boolean).join(' · ');
    case 'fetch': return isWebSearch(v) ? s(d.query) : s(d.url);
    case 'think': if (isSubagent(v)) return s(d.description); break;
  }
  // Another tool: the first text of its own input, shown as it is (opaque).
  const first = Object.values((item.input ?? {}) as Record<string, unknown>).find((x) => typeof x === 'string') as string | undefined;
  return first ?? '';
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** How long something has lasted, short: «40 s», «3 min», «2 h», «3 d». */
export function elapsed(lang: Lang, ms: number): string {
  const n = (v: number, unit: 'second' | 'minute' | 'hour' | 'day') => new Intl.NumberFormat(lang, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 0 }).format(v);
  if (ms < MIN) return n(Math.max(1, Math.round(ms / 1000)), 'second');
  if (ms < HOUR) return n(Math.floor(ms / MIN), 'minute');
  if (ms < DAY) return n(Math.floor(ms / HOUR), 'hour');
  return n(Math.floor(ms / DAY), 'day');
}

/** «hace 2 min», «hace 3 h», «ayer», «hace 4 días»: when something happened, in words. */
export function ago(lang: Lang, at: number, now = Date.now()): string {
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto', style: 'long' });
  const d = now - at;
  if (d < MIN) return rtf.format(0, 'second');
  if (d < HOUR) return rtf.format(-Math.floor(d / MIN), 'minute');
  if (d < DAY) return rtf.format(-Math.floor(d / HOUR), 'hour');
  return rtf.format(-Math.round(d / DAY), 'day');
}

/** A day in short: «jue», or the date when it is more than a week ago (closed sessions in the rail). */
export function shortDay(lang: Lang, at: number, now = Date.now()): string {
  const fmt = now - at < 6 * DAY ? { weekday: 'short' } as const : { day: 'numeric', month: 'short' } as const;
  return new Intl.DateTimeFormat(lang, fmt).format(new Date(at)).replace(/\.$/, '');
}

/** «Domingo 1 de noviembre»: today's date at the top of Te toca. */
export function longDate(lang: Lang, at: number): string {
  const s = new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(at)).replace(',', '');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A path with `/`, without a trailing one; Windows' without case. */
const normPath = (p: string) => { const x = p.replace(/\\/g, '/').replace(/\/+$/, ''); return /^[a-z]:\//i.test(x) ? x.toLowerCase() : x; };

/**
 * Whether a session works in a worktree of its own, by where it works, not by the name asked when it
 * was launched: one not started yet still works in the main copy. A worktree is a folder
 * outside the project's that was joined to it (git's), or one under its folder of worktrees
 * (`.battuta-worktrees/`, or Claude Code's `.claude/worktrees/`); a subfolder of the project is the
 * main copy's, not a worktree. Paths compared with `/` and without a trailing separator; Windows'
 * without case.
 */
export function inWorktree(s: { cwd: string; projectPath: string }): boolean {
  if (!s.cwd || !s.projectPath) return false;
  const cwd = normPath(s.cwd);
  const root = normPath(s.projectPath);
  if (cwd === root) return false;
  if (!cwd.startsWith(`${root}/`)) return true;
  return worktreeDirOf(cwd.slice(root.length + 1)) !== null;
}

/**
 * A worktree's name on screen, by its folder: the branch it was made on (`battuta/<name>` in
 * Battuta's folder, `worktree-<name>` in Claude Code's); another one, `worktree-` and its folder's name.
 */
export function worktreeLabel(path: string): string {
  const parts = normPath(path).split('/');
  for (let i = 0; i < parts.length; i++) {
    const hit = worktreeDirOf(parts.slice(i).join('/'));
    if (hit) return worktreeBranchOf(hit.dir, hit.name);
  }
  const name = parts.filter(Boolean).pop() ?? '';
  return name.startsWith('worktree-') ? name : `worktree-${name}`;
}

/** The folder a session works in: «main» or its worktree's branch (spec 6). */
export function placeOf(s: { cwd: string; projectPath: string }): string {
  if (!s.cwd || s.cwd === s.projectPath) return 'main';
  return worktreeLabel(s.cwd);
}

/**
 * A message's text as one plain line, for a note in a list (a run's last message): its lines joined
 * with « · », without the Markdown marks (headings, emphasis, code, quotes, list bullets) and with a
 * link's or an image's words in place of the link.
 */
export function plainLine(md: string): string {
  return md.split('\n')
    .map((line) => line
      .replace(/^\s*(```+|~~~+).*$/, '')
      .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/`+([^`]*)`+/g, '$1')
      .replace(/(\*\*|__)(?=\S)([^]*?\S)\1/g, '$2')
      .replace(/(^|[^\w*])[*_](?=\S)([^*_]*?\S)[*_](?![\w*])/g, '$1$2')
      .replace(/~~(?=\S)([^]*?\S)~~/g, '$1')
      .trim())
    .filter(Boolean)
    .join(' · ');
}
