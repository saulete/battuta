/** Actualizar Battuta desde Battuta: why the checkout Battuta runs from cannot be updated. */
/**
 * `started-unknown`: what Battuta started with could not be read (git did not answer in time).
 * `started-dirty`: Battuta started with uncommitted changes in what runs; `started-gone`: git no
 * longer has the commit it started with, or it could not be kept as a return point. Either way
 * there is no commit to go back to.
 */
export type SelfUpdateRefusal = 'not-git' | 'branch' | 'no-upstream' | 'dirty' | 'diverged' | 'started-dirty' | 'started-gone' | 'started-unknown' | 'offline';
export interface SelfUpdateCommit { sha: string; subject: string; at: number }
/**
 * What there is to apply, and what it takes, counted from what Battuta runs: what the origin has
 * that the checkout does not, and what the checkout has that the running Battuta does not use yet.
 */
export interface SelfUpdateTarget extends SelfUpdateCommit {
  /** Commits from the origin (0: nothing new there, only what is already in the checkout). */
  behind: number;
  /** The newest first, up to 20. */
  commits: SelfUpdateCommit[];
  /**
   * Commits already in the checkout (a `git pull` by hand) that the running server or
   * the page do not use yet, when they need something (docs only: 0). The newest first, up to 20.
   */
  unapplied: number;
  unappliedCommits: SelfUpdateCommit[];
  /** package.json or package-lock.json change: `npm ci`. */
  install: boolean;
  /** The page is rebuilt. */
  build: boolean;
  /** The server changes: Battuta restarts when it is free. */
  restart: boolean;
}
/** Something a restart would cut, which the update waits for. */
export interface SelfUpdateWait { kind: 'working' | 'asking' | 'tasks' | 'crons' | 'routine'; id: string; name: string; n: number }
export type SelfUpdateFailure = 'no-answer' | 'pull-failed' | 'install-failed' | 'build-failed' | 'helper-failed' | 'rollback-failed';
/** How the last update went, kept in `update-result.json` (the helper writes it after a restart). */
export interface SelfUpdateResult {
  ok: boolean; from: string; to: string; at: number;
  reason: SelfUpdateFailure | null;
  /** The end of what failed said (a log tail), for «Ver detalle». */
  detail: string;
  /** Back on `from` after a failure. */
  rolledBack: boolean;
  /** After a rollback with a restart: whether the previous version answered again (null: no restart involved). */
  restarted: boolean | null;
  /** The way back left the branch (the commit is not an ancestor): `checkout --detach`, not `reset --keep`. */
  detached?: boolean;
  seen: boolean;
  /** Refs where commits made on main during the update were parked before going back. */
  saved?: string[];
  /** A plain «Reiniciar Battuta» that did not answer: nothing applied, nothing undone. */
  relaunch?: boolean;
}
/** Commits parked by an update: `git cherry-pick <base>..<ref>` brings back what is in neither main nor the origin. */
export interface SelfUpdateSaved { ref: string; base: string }
/**
 * «Volver a main»: while the folder is on another branch, what the button needs. Only
 * a branch change and a look; it never applies an update nor restarts Battuta.
 */
export interface SelfUpdateSwitch {
  /** The branch the folder is on now, or `HEAD` when a rollback left it detached. */
  branch: string;
  /** The branch to go back to (main). */
  main: string;
  /** Its commits are in main, or in the origin's main: the work is not only here. */
  merged: boolean;
  /** Tracked files with uncommitted changes: while any, the button is not offered. */
  dirty: string[];
}

/**
 * A published version newer than the one that runs. `action`: `update` (the app takes it from
 * «Actualizar»), `installer` (it needs a newer installer: another layout, a minimum version to start
 * from, no package for this computer) or `notify` (a container: a deploy updates it).
 */
export interface ReleaseAvailable {
  version: string;
  date: string;
  notes: { es: string; en: string };
  /** The release's page on GitHub, built from the version (never taken from the manifest). */
  url: string;
  action: 'update' | 'installer' | 'notify';
}
/**
 * Published versions, as the page sees them. `mode`: the app or a container look for them; null is
 * a checkout with git, which follows main as before. `off`: why it does not look (`unsigned`: this
 * build carries no trusted keys, so it never looks by itself and is updated by hand; `env`: the
 * variable BATTUTA_UPDATE_CHECK=0; `setting`: the switch in Ajustes).
 */
export interface ReleaseView {
  mode: 'app' | 'container' | null;
  enabled: boolean;
  off: 'unsigned' | 'env' | 'setting' | null;
  running: string;
  checkedAt: number | null;
  checking: boolean;
  /** How the last look went: `failed` (offline, a closed network, nothing verified) never reads as «nothing new». */
  result: 'found' | 'none' | 'failed' | null;
  /** The latest version did not come up on this computer before: not offered again. */
  failedHere: string | null;
  /** The version that runs (a download) changed after it was taken: it no longer runs from the next start. */
  damaged: string | null;
  /** «Actualizar» in the app (absent where Battuta does not update itself). */
  update?: ReleaseUpdateView;
  /** The app on a computer of one person: the switch in Ajustes is its own (never on a shared server). */
  canSwitch: boolean;
  available: ReleaseAvailable | null;
  /** The version this person hid from Te toca («Ocultar»); Ajustes still shows it. A newer one comes back. */
  dismissed: string | null;
}

/**
 * «Actualizar» to a published version, in the app. `downloading`: the version is being taken
 * (downloaded and checked whole); `waiting`: Battuta is not free yet (nothing switched); `restarting`:
 * handed over to the helper. `last`: how the last switch ended, until it is seen.
 */
export interface ReleaseUpdateView {
  enabled: boolean;
  phase: 'idle' | 'downloading' | 'waiting' | 'restarting';
  version: string | null;
  /** Why the last «Actualizar» did not go: no room, another install under way, a download that did not check out, the network, the helper. */
  error: 'disk' | 'busy' | 'damaged' | 'network' | 'helper' | null;
  waitingFor: SelfUpdateWait[];
  last: { ok: boolean; from: string; to: string; at: number; seen: boolean; reason: 'no-answer' | 'interrupted' | 'helper-failed' | null } | null;
}

export interface SelfUpdateView {
  /** False in a container (a deploy, not a checkout): the feature is not shown. */
  enabled: boolean;
  refusal: SelfUpdateRefusal | null;
  /** The branch, the changed files or what the fetch said, depending on the refusal. */
  detail: string | null;
  branch: string | null;
  /** On another branch: how to go back to main; null otherwise. */
  switchTo: SelfUpdateSwitch | null;
  head: SelfUpdateCommit | null;
  /** The commit this Battuta started with; a rollback goes back to it. */
  running: SelfUpdateCommit | null;
  /** Null: up to date (or not known). */
  target: SelfUpdateTarget | null;
  checkedAt: number | null;
  checking: boolean;
  /** waiting: nothing touched yet; applying and restarting follow in one go. */
  phase: 'idle' | 'waiting' | 'applying' | 'restarting';
  step: 'pull' | 'install' | 'build' | null;
  /** Restarting now would cut these: the update waits until there are none, or «Reiniciar ya». */
  waitingFor: SelfUpdateWait[];
  last: SelfUpdateResult | null;
  /** The helper's log (`update.log` in Battuta's folder), for the manual recovery. */
  log: string | null;
  /** How many times something started mid-apply and it went back; `gaveUp`: it no longer retries alone. */
  undos: number;
  gaveUp: boolean;
  /** Commits an update parked, still in the checkout to be brought back. */
  saved: SelfUpdateSaved[];
}
