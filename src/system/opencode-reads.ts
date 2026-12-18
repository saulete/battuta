import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { foldCase, forbiddenRoots, underForbidden } from './changed-files.ts';
import { secretName } from './history.ts';

/**
 * OpenCode asks Battuta before every read and search (its configuration puts `read`, `grep` and
 * `glob` in `ask`), because by itself it takes the whole git repository around the session's folder for
 * its project, follows links out of it, and asks about a search by what is searched for, never where.
 * Battuta answers «once» by itself, with no card, only when what is read or searched really is inside
 * the session's folder, or (reads only) inside that session's own copy of the Library's skills or a
 * file Battuta attached to it (`attached`, read_document's same checks):
 *
 * - the real path (`realpath`, so a link out counts as out), compared part by part with the real
 *   path of the folder (a folder whose name only starts the same is not inside);
 * - a path that does not exist, a wildcard in a path, `~`, a glob pattern that is absolute or climbs
 *   with `..`, or any filter of a search (`include`, `glob`; it also reaches what git ignores): a card;
 * - never a secret-looking file (`.env`, `.npmrc`, keys… as Ficheros and Historial tell them), git's
 *   folder, or a forbidden place, even inside;
 * - a skill by OpenCode's own name (`skill://…`): OpenCode only has the skills Battuta gave it.
 *
 * Anything else, or anything that cannot be checked, is a card. There is a gap between this check and
 * OpenCode's read: a link swapped in between. The agent cannot act between its own request and its
 * read, and another process of its own needs the terminal, which asks (spec, «Motor ACP»).
 */
export interface ReadPlace {
  /** The session's folder. */
  cwd: string;
  /** That session's copy of the Library's skills (reads only), or null. */
  skills: string | null;
  /** That session's folder of the other files of its recipes (reads only), or null. */
  recipeFiles?: string | null;
  /** Battuta's forbidden places. */
  forbidden: readonly string[];
  /**
   * Whether an absolute path is a file Battuta attached to the session (its attachments folder, its
   * list), checked as read_document checks it: reads only.
   */
  attached?: (path: string) => Promise<boolean>;
}

/** Secret-looking names beyond what Historial already tells (`secretName`). */
const MORE = new Set(['.npmrc', '.netrc', '.git-credentials', '.pypirc', '.pgpass', '.vault-token', '.dockercfg', '.htpasswd']);
const sensitivePart = (part: string): boolean => {
  const p = foldCase(part);
  return p === '.git' || p === '.env' || p.startsWith('.env.') || MORE.has(p);
};
const WILD = /[*?[\]{}]/;

/**
 * A secret-looking file, or one in git's folder, by the parts of its path below a root (`rel`, with
 * `/` or the system's separator) and its whole real path: never read without a card, even where
 * reads go free.
 */
export function secretLooking(rel: string, real: string): boolean {
  return rel.split(/[\\/]/).some(sensitivePart) || secretName(real.split(sep).join('/')) === 'secret';
}

/** A glob (names only) that stays below its folder: relative, no `..`, no `~`, no escape, no secret by name. */
function plainPattern(p: unknown): boolean {
  if (typeof p !== 'string' || !p || p.includes('\0') || p.includes('\\')) return false;
  if (isAbsolute(p) || /^[A-Za-z]:/.test(p) || p.startsWith('~')) return false;
  return !p.split('/').some((x) => x === '..' || sensitivePart(x.replace(/[*?]+$/, '')) || /^\.e/i.test(x) || /^\.(npmrc|netrc|git)/i.test(x));
}

/** `child` is `parent` or below it, part by part, whatever the case of its letters. */
const within = (child: string, parent: string) => {
  const r = relative(foldCase(parent), foldCase(child));
  return r === '' || (r !== '..' && !r.startsWith('..' + sep) && !isAbsolute(r));
};

export function opencodeReadsInside(place: ReadPlace): (toolName: string, input: unknown) => Promise<boolean> {
  let roots: ReturnType<typeof forbiddenRoots> | null = null;
  /** The real path of `path` (relative to the folder), when it exists and lies in one of `under`, clean. */
  const realIn = async (path: unknown, under: (string | null)[], search = false): Promise<boolean> => {
    if (typeof path !== 'string' || !path || path.includes('\0') || path.startsWith('~') || WILD.test(path)) return false;
    const real = await realpath(resolve(place.cwd, path)).catch(() => null);
    if (!real) return false;
    for (const base of under) {
      if (!base) continue;
      const root = await realpath(base).catch(() => null);
      if (!root || !within(real, root)) continue;
      if (secretLooking(relative(root, real), real)) return false;
      const f = await (roots ??= forbiddenRoots([...place.forbidden]));
      if (underForbidden(real, f)) return false;
      // A search goes through everything below: a forbidden place there is a card.
      if (search && f.roots.some((r) => within(r, real))) return false;
      return true;
    }
    return false;
  };
  return async (toolName, input) => {
    try {
      const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
      if (toolName === 'read') {
        if (typeof i.path === 'string' && i.path.startsWith('skill://')) return !!place.skills && !i.path.includes('..');
        if (await realIn(i.path, [place.cwd, place.skills, place.recipeFiles ?? null])) return true;
        // What Battuta attached to it, by its absolute path only: no wildcard, no `~`.
        return !!place.attached && typeof i.path === 'string' && isAbsolute(i.path) && !WILD.test(i.path) && await place.attached(i.path);
      }
      if (toolName === 'grep') {
        // A search's include (OpenCode) or glob (Claude Code) reaches what git ignores too
        // (ripgrep lets a `--glob` override it, and `*.sh` matches a hidden `.env.sh`): a filter
        // always asks, with the reads switch on or off. An empty one is no filter.
        if (i.hidden === true) return false;
        for (const key of ['include', 'glob'] as const) {
          const pattern = i[key];
          if (pattern !== undefined && pattern !== null && pattern !== '') return false;
        }
        return await realIn(i.path ?? '.', [place.cwd], true);
      }
      if (toolName === 'glob') {
        if (!plainPattern(i.pattern)) return false;
        const path = i.path === undefined || i.path === null || i.path === 'undefined' || i.path === 'null' ? '.' : i.path;
        return await realIn(path, [place.cwd], true);
      }
      return false;
    } catch {
      return false;
    }
  };
}
