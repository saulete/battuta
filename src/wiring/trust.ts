import { join } from 'node:path';
import { mainCheckout } from '../system/git.ts';
import { realFolder } from '../system/worktrees.ts';
import { FolderTrust, linkedWorktreeMain, notLoaded as folderNotLoaded, worktreeRoot } from '../system/folder-trust/index.ts';
import { repoRunners, repoTrusted } from '../system/repo-runners.ts';
import { forbiddenPlace } from '../system/changed-files.ts';
import { HttpError } from '../server/http.ts';
import { folderTrustView } from '../server/routes/folder-trust.ts';
import type { RepoTrustStateView } from '../shared/api.ts';
import type { EventHub } from '../server/events.ts';
import type { Boot } from './boot.ts';
import type { StartSettings } from './settings.ts';

export type TrustDeps = Pick<Boot, 'paths'> & Pick<StartSettings, 'forbidden'> & {
  hub: EventHub;
  /** Whether a new session of this assistant reads the folder's own settings, so the gate asks first. */
  readsFolderSettings: (assistant: string) => boolean;
};

/**
 * Folder and repository trust (spec 3): this person's answers about a folder's settings and
 * about Battuta writing in a repository, the gate of a new session and what the routes share.
 */
export async function createTrust(d: TrustDeps) {
  const { paths, forbidden, hub, readsFolderSettings } = d;
  // Folder trust: this person's answers, in their data folder. Mi Espacio and the demo project
  // bring nothing that runs, so they are never asked about; whatever is added to them later is.
  const folderTrust = new FolderTrust({
    file: join(paths.battutaHome, 'folder-trust.json'),
    home: paths.userHome,
    // A worktree goes with its main folder only when that folder points back at it (never a forged .git).
    worktreeOf: async (cwd) => {
      const root = await worktreeRoot(cwd);
      if (!root) return null;
      const main = await linkedWorktreeMain(root);
      return main && main !== root ? { root, main } : null;
    },
    // A folder trusted for its settings: its repository's own yes, for what it brings now.
    onFolderTrusted: (folder) => repoYesOf(folder),
  });
  /**
   * The repository of a folder the person trusted for its settings gets its own recorded yes, for what
   * it brings now, only when the folder is the repository's top: a subfolder of a larger
   * repository would hand over the larger one's hooks. A «No» the person gave the repository for that
   * same content stays: the two trusts are apart. 'failed' when it could not be told (git did not answer).
   */
  async function repoYesOf(folder: string): Promise<'granted' | 'skipped' | 'failed'> {
    const r = await repoRunners(folder).catch(() => undefined);
    if (r === undefined) return 'failed';
    if (!r || r.top !== await realFolder(folder)) return 'skipped';
    if (folderTrust.repoDecision(r.repo, r.fingerprint) === 'untrusted') return 'skipped';
    await folderTrust.decideRepo(r.repo, r.fingerprint, true);
    return 'granted';
  }
  await folderTrust.load();
  // Once, on the update: the folders already trusted keep their repository trusted, now as its own
  // answer. Waited for a few seconds at most, so a slow disk never holds the start; the rest goes on
  // in the background (a git write meanwhile is refused and asked, never let through).
  const reposMigrated = folderTrust.migrateRepos(repoYesOf).catch((e: unknown) => console.error('folder-trust: repositories not migrated:', e));
  await Promise.race([reposMigrated, new Promise((r) => setTimeout(r, 5_000).unref())]);
  /**
   * Whether Battuta may write in a repository: this person's yes for what it brings now
   * (given in the panel, Te toca, a routine's form, with a folder's «Sí, confío», or born with a
   * repository Battuta made or cloned).
   */
  const repoTrust = {
    decision: (repo: string, fp: string) => folderTrust.repoDecision(repo, fp),
    decide: (repo: string, fp: string, trust: boolean) => folderTrust.decideRepo(repo, fp, trust),
  };
  /** Whether Battuta may write in a project's repository, for the form and Te toca; null without one. */
  const repoTrustStateOf = async (projectPath: string): Promise<RepoTrustStateView | null> => {
    const root = await mainCheckout(projectPath).catch(() => null);
    if (!root) return null;
    if (await repoTrusted(root, repoTrust)) return { trusted: true, fingerprint: '', items: [] };
    const r = await repoRunners(root).catch(() => undefined);
    if (r === undefined) return { trusted: false, fingerprint: '', items: [], unchecked: true };
    return r ? { trusted: false, fingerprint: r.fingerprint, items: r.items } : null;
  };
  // Folder trust: what the routes and the gate of a new session share.
  const trustRouteDeps = {
    trust: folderTrust,
    notLoaded: (cwd: string) => folderNotLoaded(cwd, { home: paths.userHome }),
    forbidden: async (p: string) => forbiddenPlace(p, forbidden),
    changed: () => hub.publish('folder-trust', { review: folderTrust.review().map((r) => r.folder) }),
  };
  /**
   * A new Claude Code session in a folder whose settings run something and are not trusted:
   * 409 with what it brings, for the page to ask. «No: abrir sin sus ajustes» is remembered for this
   * content. Routines and recipes never come here: they start without the settings and say it. Only
   * «Probar ahora una vez» from «Nueva rutina» does (a session the person launches from the page).
   */
  const trustGate = async (cwd: string, assistant: string, choice?: 'without'): Promise<void> => {
    if (!readsFolderSettings(assistant)) return;
    // A folder that cannot be looked at is refused by the session itself, in its own words.
    const c = await folderTrust.check(cwd).catch(() => null);
    if (!c || c.trusted || c.decided) return;
    if (choice === 'without' && await folderTrust.decide(cwd, false, c.files.map((f) => f.hash)) === 'ok') { trustRouteDeps.changed(); return; }
    throw new HttpError(409, 'folder-trust', { trust: await folderTrustView(trustRouteDeps, cwd) });
  };
  return { folderTrust, repoTrust, repoTrustStateOf, trustRouteDeps, trustGate };
}
