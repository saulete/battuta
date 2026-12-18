import { homedir, tmpdir } from 'node:os';
import path, { dirname, join, resolve } from 'node:path';
import { foldCase, folderIdentity, holdsGit, realSpelling, realSpellingNative, sameFolderIdentity } from './fsinfo.ts';

export interface Paths {
  /** Battuta's own data folder (BATTUTA_HOME, default ~/.battuta). */
  battutaHome: string;
  /** Claude Code's folder (CLAUDE_CONFIG_DIR, default ~/.claude). Read-only for Battuta. */
  claudeHome: string;
  /** The system temporary folder. */
  temp: string;
  /** Where «Clonar» proposes to put a repo by default (configurable in Ajustes). */
  cloneDir: string;
  /** The user's own folder: where Estado's terminal opens. */
  userHome: string;
}

export function resolvePaths(env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform): Paths {
  // The defaults hang from the home folder of the environment given (HOME). On macOS and Linux that
  // is what the system's says for the same environment (it reads HOME), so a normal start, launchd
  // and the container find the same folders as before; only an environment handed in with another
  // HOME (a test) differs. On Windows the system's ignores HOME (a shell like Git's sets one), so it
  // stays the system's there: the data folder never moves.
  const home = env.HOME && platform !== 'win32' ? resolve(env.HOME) : homedir();
  return {
    battutaHome: env.BATTUTA_HOME ? resolve(env.BATTUTA_HOME) : join(home, '.battuta'),
    claudeHome: env.CLAUDE_CONFIG_DIR ? resolve(env.CLAUDE_CONFIG_DIR) : join(home, '.claude'),
    temp: tmpdir(),
    cloneDir: env.BATTUTA_CLONE_DIR ? resolve(env.BATTUTA_CLONE_DIR) : join(home, 'Projects'),
    // As always: HOME when given, on every system.
    userHome: env.HOME ? resolve(env.HOME) : homedir(),
  };
}

/**
 * Where what Battuta makes by default goes (Mi Espacio and the demo in `<it>/Battuta`, or next to it
 * as firstTimeParentOf says, «Clonar» in
 * `<it>/Projects`): the home folder, except for a Battuta with a data folder of its own (a
 * BATTUTA_HOME that is not `<home>/.battuta`, a test instance), whose things go next to that
 * folder, never in the person's home. Not inside it: the data folder is a forbidden place. Only for
 * the single user: with a multi-user extension BATTUTA_HOME is the server's, and each person keeps
 * their own home folder.
 */
export function defaultsHome(env: Record<string, string | undefined>, paths: Paths, singleUser: boolean): string {
  if (!singleUser || !env.BATTUTA_HOME) return paths.userHome;
  const own = realSpelling(paths.battutaHome) !== realSpelling(join(paths.userHome, '.battuta'));
  return own ? dirname(paths.battutaHome) : paths.userHome;
}

/** What choosing Mi Espacio's folder needs to know of the disk (tests hand their own, for another system's paths). */
export interface PlaceFacts {
  /** `a` and `b` are the same folder, both there: links, case and firmlinks seen through. */
  sameFolder: (a: string, b: string) => boolean;
  /** The top of the repository `p` is in (its own `.git` or a parent's), as the disk spells it; null outside one. */
  repoTop: (p: string) => string | null;
  /** `p` as the disk spells it, also when it is not there yet (for the home folder). */
  real: (p: string) => string;
}

const diskFacts: PlaceFacts = {
  sameFolder: (a, b) => {
    const x = folderIdentity(realSpellingNative(a));
    const y = folderIdentity(realSpellingNative(b));
    return x !== null && y !== null && sameFolderIdentity(x, y);
  },
  repoTop: (p) => {
    for (let q = realSpellingNative(p); ; q = dirname(q)) {
      if (holdsGit(q)) return q;
      if (dirname(q) === q) return null;
    }
  },
  real: realSpellingNative,
};

/**
 * Where Mi Espacio and the demo are proposed (`madeHome`, from defaultsHome): `<it>/Battuta`, as
 * always, also when it is there with things in it. Not when that folder is Battuta's own
 * installation (a `git clone` into `~/battuta` on a disk that does not tell case apart, Mac and
 * Windows) nor a repository of its own: the demo would show that repository's commits. Then
 * `<it>/Battuta-workspace`, made or adopted with the same care (Projects.prepareParent). A
 * repository that holds both (a home kept in git) changes nothing: the folder next door is in it
 * too. Never stops the start: what cannot be read counts as not there.
 */
export function firstTimeParentOf(madeHome: string, selfRoot: string, facts: PlaceFacts = diskFacts, p: Pick<typeof path, 'join' | 'relative' | 'isAbsolute' | 'sep'> = path): string {  const proposed = p.join(madeHome, 'Battuta');
  const workspace = p.join(madeHome, 'Battuta-workspace');
  if (facts.sameFolder(proposed, selfRoot)) return workspace;
  const top = facts.repoTop(proposed);
  if (top === null) return proposed;
  // The folder next door by where it sits, not through a link of its own: one pointing out of the
  // repository is refused when made, so it never stands in for a `~/Battuta` that works.
  const r = p.relative(foldCase(top), foldCase(p.join(facts.real(madeHome), 'Battuta-workspace')));
  const workspaceInside = r === '' || (r !== '..' && !r.startsWith('..' + p.sep) && !p.isAbsolute(r));
  return workspaceInside ? proposed : workspace;
}
