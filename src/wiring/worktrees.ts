import { join } from 'node:path';
import { Worktrees } from '../core/worktrees.ts';
import { PRE_EXISTING_WITHOUT_SESSION } from '../core/worktree-owners.ts';
import { workingIn } from '../core/placement.ts';
import { openTeam, type Team } from '../core/team/index.ts';
import type { Tracing } from '../core/tracing/index.ts';
import type { Routines } from '../core/routines.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { EventHub } from '../server/events.ts';
import { makeT, type Lang } from '../shared/i18n/t.ts';
import { forbiddenPlace } from '../system/changed-files.ts';
import { within, uniqueFolders } from '../system/fsinfo.ts';
import { githubMainProtection } from '../system/github-protection.ts';
import { repoTrusted } from '../system/repo-runners.ts';
import { writeSettings } from '../core/settings-file.ts';
import { list as listWorktrees } from '../system/worktrees.ts';
import type { createAccess } from './access.ts';
import type { createBackground } from './background.ts';
import type { Boot } from './boot.ts';
import type { createLibrary } from './library.ts';
import { withGitEnv, type PersonGit } from './person-git.ts';
import type { createProjects } from './projects.ts';
import type { createRecords } from './records.ts';
import type { StartSettings } from './settings.ts';
import type { createTrust } from './trust.ts';

type Phase<F extends (...a: never[]) => unknown> = Awaited<ReturnType<F>>;

/** What mounting the worktrees and the team uses of the app: its parts as the app made them, and what comes later by lambda. */
export type WorktreesDeps = Pick<Boot, 'paths'> & Pick<StartSettings, 'settings' | 'settingsFile' | 'forbidden'>
  & Pick<Phase<typeof createRecords>, 'owners' | 'sameFolder' | 'ownWorktree'> & {
    personGit: PersonGit;
    hub: EventHub;
    sessions: SessionManager;
    routines: Routines;
    projects: Phase<typeof createProjects>['projects'];
    repoTrust: Phase<typeof createTrust>['repoTrust'];
    rules: Phase<typeof createAccess>['rules'];
    coordinatorCap: Phase<typeof createLibrary>['coordinatorCap'];
    getLang: () => Lang;
    /** The app's sessions (set before this): read at each call, as the team always did. */
    getSessionsRef: () => SessionManager | null;
    /** The outside sessions last seen (the background, made after this): read at each call. */
    getLastLive: Phase<typeof createBackground>['getLastLive'];
    /** The app's team from now on: set once it is open, before the first start's owners are written. */
    setTeamRef: (team: Team) => void;
    /** The traces of each turn: a daughter's first trace links to the turn that created it. */
    tracing: Tracing;
  };

/**
 * The worktrees (spec 6), the team and the parked worktrees, made where the app made them. On the
 * first start with the owners' list, it writes which worktrees are Battuta's (and may be swept) and
 * which are «dudosos» (never swept). A closed session's worktree rule (afterClose) is made here.
 */
export async function mountWorktrees(d: WorktreesDeps) {
  const { paths, settings, settingsFile, forbidden, owners, sameFolder, ownWorktree } = d;
  const { personGit, hub, sessions, routines, projects, repoTrust, rules, coordinatorCap, getLang, getSessionsRef, getLastLive } = d;
  // A worktree is «busy» while a live session works in it, Battuta's or outside (spec 6).
  let liveOutsideCwds = new Set<string>();
  // Any open session counts, dormant ones too (they resume there), and a session in a subfolder too.
  const worktrees = new Worktrees(withGitEnv(personGit, {
    home: paths.battutaHome,
    trashDir: `${paths.battutaHome}/trash`,
    // «Juntar con main» and removing a worktree: only in a repository its person trusts.
    repoTrusted: (repo) => repoTrusted(repo, repoTrust),
    busy: (path) => [...liveOutsideCwds].some((c) => within(c, path)) || sessions.list().some((s) => s.status === 'open' && within(s.cwd, path)),
    // Taken to the terminal: the work goes on there, so the sweep leaves it while remembered.
    kept: (path) => sessions.handedOutFolders().some((c) => within(c, path)),
    mainProtected: githubMainProtection(),
    // The worktree's own session: of those there and not archived, an open one first, then
    // the coordinator before the sessions that answer to it (they share its worktree), then the latest.
    sessionIn: (path) => {
      const rank = (s: { status: string; parentId: string | null }) => (s.status === 'open' ? 0 : 2) + (s.parentId ? 1 : 0);
      const mine = sessions.list().filter((s) => s.status !== 'archived' && within(s.cwd, path))
        .sort((a, b) => rank(a) - rank(b) || (b.lastTurnAt ?? 0) - (a.lastTurnAt ?? 0))[0];
      if (!mine) return null;
      // Anyone working in it now (the sessions that answer to it too, or one from outside) keeps it from merging.
      const outside = JSON.parse(getLastLive() || '[]') as { cwd: string; name: string | null; status: string }[];
      const working = sessions.list().find((s) => s.status === 'open' && within(s.cwd, path) && ['starting', 'running', 'requires_action'].includes(s.state));
      const outsideWorking = outside.find((s) => within(s.cwd, path) && ['busy', 'waiting', 'shell'].includes(s.status));
      const by = working?.name ?? (outsideWorking ? outsideWorking.name ?? '' : null);
      return { id: mine.id, name: mine.name, working: by !== null, workingBy: by || mine.name };
    },
    mainOccupancy: (repo) => {
      const battuta = sessions.list().map((s) => ({ cwd: s.cwd, name: s.name, status: s.status, state: s.state }));
      const outside = JSON.parse(getLastLive() || '[]') as { cwd: string; name: string | null; status: string }[];
      const open = sessions.list().filter((s) => s.status === 'open' && s.cwd === repo).sort((a, b) => (b.lastTurnAt ?? 0) - (a.lastTurnAt ?? 0))[0];
      return { working: workingIn({ path: repo, battuta, outside }), open: open ? { id: open.id, name: open.name } : null };
    },
    ownerOf: (path, others) => owners.ownerOf(path, others),
    onRemoved: (path) => { void owners.forget(path); },
    // Not removed because another checkout lives inside it, or its ignored files are too heavy for the
    // trash: «dudoso» from now on; Battuta's again once the reason is gone.
    onDoubt: (path, _why, others) => { void owners.doubt(path, others); },
    onDoubtCleared: (path) => { void owners.record(path); },
    // «Parado desde…»: when the last Battuta session in it closed.
    stoppedAt: (path) => {
      let at: number | null = null;
      for (const s of sessions.list()) if (s.status !== 'open' && s.closedAt !== null && within(s.cwd, path)) at = Math.max(at ?? 0, s.closedAt);
      return at;
    },
  }));
  await worktrees.load();
  /**
   * The team (spec 6, phase 3): the switch by session, its brakes and what a coordinator answered.
   * Its launch goes through the same door as a proposed session: create checks assistant, model,
   * folder and trust; the team adds the switch, the brakes and the bypass limit.
   */
  const team = await openTeam(join(paths.battutaHome, 'team.json'), { settings, save: () => writeSettings(settingsFile, settings), sessions: () => getSessionsRef()?.list() ?? [], session: (id) => getSessionsRef()?.view(id)?.summary ?? null, launch: async (o) => { const sessionsRef = getSessionsRef(); if (!sessionsRef) throw new Error('not ready'); return sessionsRef.create(o); }, note: (id, text) => getSessionsRef()?.note(id, { type: 'notice', text }), text: (key) => makeT(getLang())(key), worktrees: (projectPath) => worktrees.forProject(projectPath), send: (to, text, from) => getSessionsRef()!.send(to, text, 'after', from), cap: { spend: (id) => coordinatorCap.spend(id), refund: (id) => coordinatorCap.refund(id) }, answer: (id, pid, a) => getSessionsRef()!.answer(id, pid, a), attributeRule: (rid, by) => rules.attribute(rid, by), interrupt: (id) => getSessionsRef()!.interrupt(id), close: (id) => getSessionsRef()!.close(id), archive: (id) => getSessionsRef()!.archive(id), turnLink: (id) => d.tracing.currentTurn(id), changed: () => hub.publish('team', team.view()) });
  d.setTeamRef(team);
  // The first start with the list: the worktrees where a Battuta session
  // (an adopted one included) worked, those of the sessions it let go and the routine runs' own.
  if (owners.status === 'missing') {
    const handedOut: string[] = [];
    for (const cwd of sessions.handedOutFolders()) if (!sameFolder(cwd, await projects.projectOf(cwd))) handedOut.push(cwd);
    // The worktrees that already exist with no Battuta session («dudosos», never swept):
    // every worktree of the projects Battuta knows, its sessions' and its routines' repos.
    const undecided: string[] = [];
    if (PRE_EXISTING_WITHOUT_SESSION === 'unknown') {
      const repos = uniqueFolders([...(await projects.scan().catch(() => [])).filter((p) => p.exists).map((p) => p.path), ...sessions.list().map((s) => s.projectPath), ...routines.view().routines.map((r) => r.projectPath)]);
      for (const repo of repos) {
        if (await forbiddenPlace(repo, forbidden)) continue;
        undecided.push(...(await listWorktrees(repo).catch(() => [])).slice(1).filter((w) => !w.prunable).map((w) => w.path));
      }
    }
    await owners.seed([
      ...sessions.list().filter((s) => !sameFolder(s.cwd, s.projectPath)).map((s) => s.cwd),
      ...handedOut,
      ...routines.view().routines.flatMap((r) => r.runs.map((run) => run.worktree).filter((w): w is string => !!w)),
    ], undecided);
  }
  // One repo may be written two ways (through a link and by its real path): asked about once.
  const routineRepos = () => routines.view().routines.filter((r) => r.where === 'worktree').map((r) => r.projectPath);
  const sessionRepos = () => uniqueFolders([...sessions.list().filter((s) => s.status === 'open' || (s.closedAt ?? 0) > Date.now() - 14 * 864e5).map((s) => s.projectPath), ...routineRepos()]);
  let parkedKey = '';
  let parkedNow: Promise<import('../core/worktrees.ts').WorktreeView[]> | null = null;
  // One refresh at a time; repos of open or recently closed sessions only.
  // Te toca has only Battuta's own: a «dudoso» (unknown, also with the
  // owners list unreadable) keeps its trash on the project page, where `parked` still says so.
  const refreshParked = () => {
    parkedNow ??= (async () => {
      const parked: import('../core/worktrees.ts').WorktreeView[] = [];
      for (const r of sessionRepos()) parked.push(...(await worktrees.forProject(r).catch(() => [])).filter((w) => w.parked && w.owner === 'ours'));
      const key = JSON.stringify(parked);
      if (key !== parkedKey) { parkedKey = key; hub.publish('worktrees-parked', parked); }
      return parked;
    })().finally(() => { parkedNow = null; });
    return parkedNow;
  };
  /** The worktree rule runs git there: never in a forbidden place. */
  const ruleForbidden = async (record: { cwd: string; projectPath: string }) => await forbiddenPlace(record.cwd, forbidden) || await forbiddenPlace(record.projectPath, forbidden);
  const afterCloseRule = async (record: { cwd: string; projectPath: string }) => {
    if (!(await ruleForbidden(record))) await worktrees.onSessionClosed(record.projectPath, record.cwd).catch(() => {});
  };
  /**
   * The worktree rule of a closed session (spec 6). A close waits for the rule only;
   * the parked list (every repo's worktrees, and gh) is refreshed after it, waited for only with `waitParked`.
   */
  const afterClose = async (record: { cwd: string; projectPath: string }, waitParked = false) => {
    if (record.cwd === record.projectPath || await ruleForbidden(record)) return;
    ownWorktree(record.cwd, record.projectPath);
    const r = await worktrees.onSessionClosed(record.projectPath, record.cwd).catch(() => 'none' as const);
    if (r === 'trashed') hub.publish('worktree-trashed', { repo: record.projectPath, path: record.cwd });
    const parked = refreshParked();
    if (waitParked) await parked;
    else void parked.catch((e: unknown) => console.error('parked worktrees:', e));
  };
  return {
    worktrees, team, routineRepos, refreshParked, afterCloseRule, afterClose,
    /** The folders of the live sessions from outside: written by the background's poll of them. */
    set liveOutsideCwds(next: Set<string>) { liveOutsideCwds = next; },
  };
}
