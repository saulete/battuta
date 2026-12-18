import { isAbsolute, relative, resolve, sep } from 'node:path';
import { assistantOwn } from '../accept-edits.ts';
import { foldCase, realSpelling } from '../../system/fsinfo.ts';

/**
 * Where a command of «Confiar en lo que hago en mi ordenador» may never reach (command.ts): the places
 * no panel or tool opens (`forbidden`, the list of system/files.ts: Battuta's data, the credential
 * stores, the assistants' own folders in the home), by their real paths and by the ways a line can
 * write them (`~/.ssh`, `$HOME/.ssh`, `%USERPROFILE%\.ssh`, the whole path); and, inside the places it
 * works in, what the file rule never changes without asking (an assistant's configuration, git's
 * folder, an environment file: accept-edits.ts).
 */
export interface Forbidden { reals: string[]; forms: string[] }

const slashes = (p: string) => p.replace(/\\/g, '/').toLowerCase();

/** Worked out once a minute for the same lists: a permission's check makes no call to the disk for each place. */
const made = new WeakMap<readonly string[], { homes: string; at: number; f: Forbidden }>();

export function forbiddenOf(forbidden: readonly string[], homes: readonly string[]): Forbidden {
  const key = homes.join('\0');
  const kept = made.get(forbidden);
  if (kept && kept.homes === key && Date.now() - kept.at < 60_000) return kept.f;
  const f = work(forbidden, homes);
  made.set(forbidden, { homes: key, at: Date.now(), f });
  return f;
}

function work(forbidden: readonly string[], homes: readonly string[]): Forbidden {
  const reals = [...new Set(forbidden.flatMap((f) => [foldCase(resolve(f)), foldCase(realSpelling(f))]))];
  const forms = new Set<string>();
  for (const f of reals) {
    forms.add(slashes(f));
    for (const h of homes.flatMap((x) => [x, realSpelling(x)])) {
      const rel = slashes(relative(foldCase(h), foldCase(f)));
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
      for (const at of ['~', '$home', '${home}', '%userprofile%', '$env:userprofile']) forms.add(`${at}/${rel}`);
    }
  }
  return { reals, forms: [...forms] };
}

/** A real path (as realSpelling gives it) inside a forbidden place, without case. */
export function underForbidden(real: string, f: Forbidden): boolean {
  const c = foldCase(real);
  return f.reals.some((r) => c === r || c.startsWith(r.endsWith(sep) ? r : r + sep));
}

/**
 * Whether the line names a forbidden place in any of its forms, quotes left aside, whatever program
 * reads it (`base64 ~/.ssh/id_rsa`, code given inline). A name that only begins like one
 * (`~/.battuta-worktrees`) is not it.
 */
export function namesForbidden(line: string, f: Forbidden): boolean {
  const text = slashes(line).replace(/["']/g, '');
  return f.forms.some((form) => {
    for (let at = text.indexOf(form); at >= 0; at = text.indexOf(form, at + 1)) {
      if (!/[a-z0-9_.-]/.test(text[at + form.length] ?? '')) return true;
    }
    return false;
  });
}

/** A real path strictly below `root` that the file rule never changes without asking. */
export const ownedBelow = (real: string, root: string) =>
  assistantOwn(relative(foldCase(root), foldCase(real)).split(sep).join('/'));
