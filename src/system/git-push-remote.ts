import { readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * The one push «Confiar en lo que hago en mi ordenador» may make without asking
 * (core/trust/git.ts): the current branch (`branch`), to its own remote (its `pushRemote`, the
 * repository's `remote.pushDefault`, or the remote it follows), or `origin` for a branch that follows
 * none yet; always one of the remotes the repository has. `top`: the folder that holds the `.git`.
 * Read from git's files as they are (a worktree's `.git` file, its `commondir`, `config.worktree`),
 * with no program run. null when it cannot be told (no repository, no branch, a config that includes
 * another file or that it cannot read): then the push asks.
 */
export function pushTarget(cwd: string): { remote: string; branch: string; top: string } | null {
  try {
    const found = gitDir(cwd);
    if (!found) return null;
    const { dir, top } = found;
    const common = readOr(join(dir, 'commondir'));
    const config = parse([readOr(join(common ? resolve(dir, common.trim()) : dir, 'config')) ?? '', readOr(join(dir, 'config.worktree')) ?? ''].join('\n'));
    if (!config) return null;
    const branch = /^ref:\s*refs\/heads\/(.+)$/m.exec(readOr(join(dir, 'HEAD')) ?? '')?.[1]?.trim();
    if (!branch) return null;
    const remote = config.values.get(`branch.${branch}.pushremote`) ?? config.values.get('remote.pushdefault') ?? config.values.get(`branch.${branch}.remote`) ?? 'origin';
    return config.remotes.has(remote) ? { remote, branch, top } : null;
  } catch {
    return null;
  }
}

const readOr = (file: string): string | null => {
  try { return readFileSync(file, 'utf8'); } catch { return null; }
};

/** The repository's folder for `cwd` (the nearest `.git`, a folder or a worktree's file that names it) and the folder that holds it. */
function gitDir(cwd: string): { dir: string; top: string } | null {
  for (let d = resolve(cwd); ; d = dirname(d)) {
    const g = join(d, '.git');
    const st = statSync(g, { throwIfNoEntry: false });
    if (st?.isDirectory()) return { dir: g, top: d };
    if (st?.isFile()) {
      const to = /^gitdir:\s*(.+)$/m.exec(readOr(g) ?? '')?.[1]?.trim();
      return to ? { dir: resolve(d, to), top: d } : null;
    }
    if (dirname(d) === d) return null;
  }
}

/**
 * The values of a git config (`section.sub.key`, the key in lower case, the last one wins) and its
 * remotes; null when it includes another file or has a section the reader does not know how to read.
 */
function parse(text: string): { values: Map<string, string>; remotes: Set<string> } | null {
  const values = new Map<string, string>();
  const remotes = new Set<string>();
  let section = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[')) {
      const s = /^\[\s*([A-Za-z0-9-]+)(?:\s+"((?:\\.|[^"\\])*)")?\s*\]$/.exec(line.replace(/\s+[#;].*$/, ''));
      if (!s) return null;
      const name = s[1]!.toLowerCase();
      if (name === 'include' || name === 'includeif') return null;
      const sub = s[2]?.replace(/\\(.)/g, '$1');
      section = sub === undefined ? name : `${name}.${sub}`;
      if (name === 'remote' && sub !== undefined) remotes.add(sub);
      continue;
    }
    const kv = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/.exec(line);
    if (!kv) return null;
    const value = (kv[2] ?? 'true').replace(/\s+[#;].*$/, '').replace(/^"(.*)"$/, '$1');
    values.set(`${section}.${kv[1]!.toLowerCase()}`, value);
  }
  return { values, remotes };
}
