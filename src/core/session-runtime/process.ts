/**
 * A session's process once it is Battuta's (spec 5): getting one (`ensureHandle`, which launches),
 * writing to it, letting it go (its connector credential revoked), closing a session with its
 * worktree rule, Battuta's orderly stop, and the forbidden places and the folder the engine reports.
 * The marks `launching`, `closing`, `ending`, `releasing` and `removing` keep their contract here.
 */
import { resolve } from 'node:path';
import type { SessionHandle, SendWhen } from '../../engine/engine.ts';
import { RECIPE_CALL, recipeBlock } from '../../shared/recipes.ts';
import { realSpellingNow } from '../../system/fsinfo.ts';
import { forbiddenPlace, inside, forbiddenRootsCache, type ForbiddenRoots } from '../../system/changed-files.ts';
import { gitRun, mainCheckout } from '../../system/git.ts';
import { peerMark, withPeerMark } from '../peer-marks.ts';
import type { SessionIo } from './core.ts';
import { SessionError } from './deps.ts';
import type { Live } from './live.ts';
import { launch, launchFailed, type LaunchIo } from './launch.ts';
import type { SessionStore } from './persist.ts';
import { inFlightOf, markCut, clearCut, noteLost, type RestartCoordinator } from './restart.ts';

/** What the process of a session uses of the session manager (a launch's too: it starts one). */
export type ProcessIo = LaunchIo & Pick<SessionIo, 'unanswered' | 'saveSeen'>;

export class SessionProcess {
  private readonly io: ProcessIo;
  /** sessions.json: stopped and flushed at shutdown. */
  private readonly store: SessionStore;
  /** The prepared restart: what it noted as lost is said again at shutdown. */
  private readonly restart: RestartCoordinator;

  constructor(io: ProcessIo, store: SessionStore, restart: RestartCoordinator) {
    this.io = io;
    this.store = store;
    this.restart = restart;
  }

  async close(id: string): Promise<void> {
    const l = this.io.get(id);
    await this.io.ending(l, () => this.closeNow(l));
  }

  /** Cerrar's own steps, the worktree rule included, inside `ending`. */
  async closeNow(l: Live): Promise<void> {
    const id = l.record.id;
    // A start still waiting for its place is given up, not waited for.
    l.launchAbort?.abort();
    await l.launching?.catch(() => {});
    // No longer open (archived, or closed by another tab meanwhile): nothing to close, and an
    // archived one stays where it is (in order).
    if (l.record.status !== 'open') return;
    l.record.status = 'closed';
    l.record.closedAt = this.io.now();
    // Out of «Vistas sin contestar».
    if (this.io.unanswered.delete(id)) void this.io.saveSeen();
    l.state = 'closed';
    // The queue is not lost: it goes back to the box as a draft (spec 6).
    if (l.queue.length) { this.io.d.onDraft?.(id, l.queue.map((q) => q.text).join('\n\n')); l.queue = []; }
    // Closing ends Remote Control too: it does not come back when the session is reopened.
    l.record.remoteControl = false;
    l.remoteUrl = null;
    await this.io.detach(l);
    await this.io.touch(l);
    await this.closeRule(l);
  }

  /**
   * The worktree rule of a closed session, waited for inside `ending`: a
   * worktree is marked for the trash before anything can resume the session and take it out again.
   * At most `closeRuleMs`, so whatever waits for the close never waits for ever on a hung git.
   */
  async closeRule(l: Live): Promise<void> {
    const limit = this.io.d.closeRuleMs ?? 30_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((r) => { timer = setTimeout(() => r('late'), limit); timer.unref?.(); });
    const rule = Promise.resolve(this.io.d.onClosed?.(l.record)).catch((e: unknown) => console.error('after close:', e));
    const r = await Promise.race([rule, late]);
    clearTimeout(timer);
    if (r !== 'late') return;
    console.error(`after close: the worktree rule of ${l.record.id} took over ${limit} ms; not waited for any longer`);
    // It may still end, and mark the worktree for the trash after the session came back: then the
    // mark is undone, as at a start in that folder.
    void rule.then(async () => { if (l.record.status === 'open' && this.io.live.get(l.record.id) === l) await this.io.d.onStart?.(l.record.cwd, l.record.projectPath).catch(() => {}); });
  }

  /**
   * Orderly stop of Battuta (spec 5): idle ones close; working ones are interrupted and given
   * `graceMs` to end their turn, then closed; their last message is kept for «Reenviar». So a
   * restart leaves no orphan behind.
   */
  async shutdown(graceMs = 10_000, save = true): Promise<void> {
    // From now on nothing new starts: a process launched now would outlive Battuta.
    this.stopping = true;
    this.store.stop();
    for (const l of this.io.live.values()) l.launchAbort?.abort();
    await Promise.all([...this.io.live.values()].map((l) => l.launching?.catch(() => {})));
    // Cut: a working turn, and also a quiet session whose background or scheduled tasks die with it.
    const cut = [...this.io.live.values()].map((l) => [l, inFlightOf(l)] as const).filter(([, f]) => f !== null);
    const busy = cut.filter(([, f]) => f!.turn).map(([l]) => l);
    for (const [l, f] of cut) { markCut(l, f!); noteLost(l, this.io.d.lostProposalsOf?.(l.record.id) ?? []); }
    // Stopped cleanly for the restart: answered or dismissed since it went ahead (an update downloading) is not lost.
    for (const id of this.restart.notedLost) { const l = this.io.live.get(id); if (l?.record.stoppedForRestart && !cut.some(([c]) => c === l)) noteLost(l, this.io.d.lostProposalsOf?.(l.record.id) ?? []); }
    for (const l of busy) {
      // Stopped, not finished: whatever waits «Al acabar» is held, never sent now; by the restart,
      // unless something else already held it.
      l.interrupted = true;
      for (const q of l.queue) if (!q.held) { q.held = true; q.heldBy = 'restart'; }
    }
    for (const l of this.io.live.values()) delete l.record.inFlight;
    if (save) await this.io.save();
    const deadline = Date.now() + graceMs;
    await Promise.all(busy.map(async (l) => {
      this.cancelPending(l);
      const ended = new Promise<void>((resolve) => { l.onTurnEnd = resolve; });
      await l.handle?.interrupt().catch(() => {});
      await Promise.race([ended, new Promise((r) => setTimeout(r, Math.max(0, deadline - Date.now())).unref())]);
    }));
    // One grace in all (spec 5): what has not ended by now is ended.
    await Promise.all([...this.io.live.values()].map((l) => this.io.detach(l, Math.max(500, deadline - Date.now()))));
    if (save) { await this.io.save(); await this.flush(); await this.io.saveSeen(); }
  }

  stopping = false;

  /**
   * Lets go of a session's process: what waits is released, its events are ignored from now on, and
   * `closing` lasts until it has exited, so nothing is relaunched on the same conversation meanwhile.
   */
  async detach(l: Live, graceMs?: number): Promise<void> {
    this.cancelPending(l);
    this.successorGone(l);
    // Its process goes, and its «closed» never comes here: the next stretch takes another session's «now».
    delete l.peerNow;
    const h = l.handle;
    l.handle = null;
    // What a gone process applied is no longer in force: the chosen effort shows.
    delete l.appliedEffort;
    // Its process goes: the connector credential of that launch stops working at once.
    this.io.d.mcp?.()?.revoke?.(l.record.id);
    // A process waiting to be let go is gone: the next one starts clean (it must not go after its first turn).
    l.relaunch = false;
    l.sent = false;
    l.gen++;
    l.tasks.clear();
    this.trackInFlight(l);
    if (!h) { await l.closing; return; }
    const closing = h.close(graceMs).catch(() => {}).finally(() => { if (l.closing === closing) l.closing = null; });
    l.closing = closing;
    await closing;
  }

  /**
   * The turn that took a superseded one's place will not end with a result (its process went): the
   * queue is free again, and the work has an outcome (not done), so a routine's run ends.
   */
  successorGone(l: Live): void {
    if (!l.successorPending) return;
    delete l.successorPending;
    if (l.lastTurnOk === null) {
      l.lastTurnOk = false;
      l.record.lastTurnOk = false;
      void this.io.saveSoon();
    }
  }

  /** Releases whatever waits, so the CLI is not left blocked in canUseTool or a hook. */
  cancelPending(l: Live): void {
    for (const p of [...l.pending.values()]) p.settle('cancelled', p.ask === 'question' ? { deny: this.io.d.t('engine.denied') } : { behavior: 'deny', message: this.io.d.t('engine.denied') });
  }

  get(id: string): Live {
    const l = this.io.live.get(id);
    if (!l) throw new SessionError('not-found');
    return l;
  }

  /**
   * A message on its way: a recipe's `/battuta:` line, for an assistant that has no `/battuta:` of its
   * own, takes the recipe's body pasted after it; the chat keeps the line as written. One whose
   * recipe cannot be read now sends nothing: said in the chat, the line back to the draft. Messages
   * after one waiting for its recipe wait too, so they never overtake it.
   */
  writeOut(l: Live, h: SessionHandle, text: string, from?: string, battuta?: boolean, parts: string[] = [text], when: SendWhen = 'now', peerNow = false): void {
    // The person's own messages only: another session's answer or Battuta's notice is never a launch.
    const m = !this.io.assistants.battutaCommands(l) && this.io.d.recipeFor && !from && !battuta ? parts.map((p) => RECIPE_CALL.exec(p)).find((x) => x) ?? null : null;
    if (!m && !l.outgoingCount) { this.write(l, h, text, from, battuta, text, when, peerNow); return; }
    l.outgoingCount = (l.outgoingCount ?? 0) + 1;
    // Let go, closing or closed meanwhile: nothing goes to a process that is no longer this session's.
    const gone = () => l.handle !== h || l.record.status !== 'open' || !!l.ending || !!l.releasing;
    l.outgoing = (l.outgoing ?? Promise.resolve()).then(async () => {
      if (gone()) { if (!battuta) this.io.d.onDraft?.(l.record.id, text); return; }
      if (!m) { this.write(l, h, text, from, battuta, text, when, peerNow); return; }
      const name = m[1]!;
      const r = await this.io.d.recipeFor!(name, l.record.id).catch(() => null);
      if (gone()) { this.io.d.onDraft?.(l.record.id, text); return; }
      // Not a recipe but a plain skill: OpenCode has it as a skill, so the line goes as written.
      if (r === 'skill') { this.write(l, h, text, from, battuta, text, when, peerNow); return; }
      if (!r) {
        const said = this.io.d.t('engine.recipeUnreadable', { name });
        this.io.apply(l, { type: 'notice', text: said });
        this.io.d.onDraft?.(l.record.id, text);
        // A routine's run has nobody to read that: its turn fails, so the run ends and says why.
        if (l.record.origin === 'routine' && !l.inTurn && !l.items.some((i) => i.kind === 'turn')) this.io.onEvent(l, { type: 'result', ok: false, subtype: 'error_during_execution', text: said, error: said, durationMs: 0, turnCostUsd: null, usage: null });
        this.io.publishSummary(l);
        return;
      }
      // The others of its folder that the assistant did not get: one notice, never two, with what was
      // left out and its reason, and any other name that did not arrive at all (there was no copy).
      const copiedNames = (r.files ?? []).map((f) => f.name);
      const told = new Set([...copiedNames, ...(r.left ?? []).map((x) => x.name)]);
      const missing = r.otherFiles.filter((n) => !told.has(n) && !copiedNames.some((f) => f.startsWith(`${n}/`)));
      const why = (k: string): string => this.io.d.t(`engine.recipeFileWhy.${k}` as 'engine.recipeFileWhy.link');
      const lost = [
        ...(r.left ?? []).map((x) => `${x.name} (${why(x.why)})`),
        ...missing.map((n) => n),
      ].slice(0, 10);
      if (lost.length) this.io.apply(l, { type: 'notice', text: this.io.d.t('engine.recipeFilesLeft', { name, files: lost.join(', ') }) });
      this.write(l, h, text, from, battuta, `${text}\n\n${recipeBlock(r)}`, when, peerNow);
    }).catch((e: unknown) => { console.error(`session ${l.record.id}: a message could not go out:`, e instanceof Error ? e.message : e); }).finally(() => { l.outgoingCount = Math.max(0, (l.outgoingCount ?? 1) - 1); });
  }

  private write(l: Live, h: SessionHandle, text: string, from?: string, battuta?: boolean, sent: string = text, when: SendWhen = 'now', peerNow = false): void {
    // Writing is activity: hibernation counts its idle time from here.
    l.lastActivity = this.io.now();
    // The same id for the chat and the engine: its echo and a cancel name it.
    const uuid = this.io.d.newId();
    const localId = `local-${uuid}`;
    // The turn this message starts (one written into a running turn joins it): a good one lifts
    // the limits noticed before it.
    // Not the state: after a result it still reads «running» until «idle» comes, when the queue goes.
    if (!l.inTurn) {
      l.turnStartedAt = this.io.now();
      l.turnModel = l.model;
      delete l.turnOverage;
      // A turn under way has no outcome yet: one cut by a restart never comes back as the one before.
      delete l.record.lastTurnOk;
      delete l.record.lastTurnDenied;
      delete l.record.lastTurnRefused;
      l.lastTurnOk = null;
      // Nor anything an earlier turn said about its failure.
      delete l.turnSaid;
      delete l.nowInTurn;
      l.failStreak = 0;
      l.deniedToolUses?.clear();
    } else if (when === 'now') {
      l.nowInTurn = true;
    }
    // Another session's message into the running turn: one per stretch of work, and its card says so.
    const joined = peerNow && !!from && !battuta && when === 'now' && l.inTurn;
    if (joined) l.peerNow = true;
    l.inTurn = true;
    l.turnEffects = false;
    // Under a limit the person's message is tried; with extra usage on, it goes on what is charged.
    if (!from && !battuta && this.io.assistants.planHolds(l) && this.io.d.overageEnabled?.()) this.io.apply(l, { type: 'notice', text: this.io.d.t('engine.overageSpend') });
    this.io.apply(l, { type: 'local-user', id: localId, text, ...(from ? { from } : {}), ...(battuta ? { battuta: true } : {}), ...(joined ? { joined: true } : {}), at: this.io.now() });
    // From another session: marked, so the chat rebuilt after a restart says so too.
    if (from) { l.record.peerMarks = withPeerMark(l.record.peerMarks ?? [], peerMark(text, from, joined)); void this.io.saveSoon(); }
    l.interrupted = false;
    // Every message entering the session passes here: a new one leaves «Parada» behind (spec 5).
    if (l.record.interruptedByRestart || l.record.interruptedText !== undefined) {
      clearCut(l);
      void this.io.saveSoon();
    } else if (l.record.lostProposals) {
      // Still working when a restart went ahead: only what it lost goes, how it stopped stays.
      delete l.record.lostProposals;
      void this.io.saveSoon();
    }
    // What the engine gets: the same text, or with a recipe's body pasted (writeOut).
    l.begun = (l.begun ?? 0) + 1;
    h.send(sent, uuid, when);
    // Until the process says the turn started, the state still reads idle: this says a message is in flight.
    l.sent = true;
  }

  ensureHandle(l: Live, resume: boolean): Promise<SessionHandle> {
    if (l.handle?.alive) return Promise.resolve(l.handle);
    if (l.launching) return l.launching;
    if (this.stopping) return Promise.reject(new SessionError('stopping'));
    if (l.releasing) return Promise.reject(new SessionError('released'));
    if (l.orphanPid) return Promise.reject(new SessionError('orphan'));
    // Its assistant turned off: no process of it starts, whatever asks (a message, Remote Control,
    // a queue let go, a reopened restart); the session waits, never closed for it.
    if (!this.io.assistants.ready(l.record.assistant)) return Promise.reject(new SessionError('assistant-unavailable'));
    l.state = 'starting';
    this.io.publishSummary(l);
    l.launchAbort = new AbortController();
    // A waiting session asked to start holds the person's words from now on: never removed as empty,
    // whether it starts, fails to start or ends before its first answer.
    if (l.record.unstarted && !l.record.tried) { l.record.tried = true; void this.io.save(); }
    // One opened without a first message has no conversation to resume yet: its first launch starts it.
    l.launching = launch(this.io, this, l, resume && !l.record.unstarted);
    return l.launching;
  }

  /** Any of these folders in or under a forbidden place, as given or through its links (spec 6). */
  async inForbidden(...paths: string[]): Promise<boolean> {
    if (!this.io.d.forbidden?.length) return false;
    // The roots' spellings kept while their identities hold (forbiddenRootsCache); the paths
    // checked are looked at afresh every time.
    this.forbiddenNow ??= forbiddenRootsCache(this.io.d.forbidden);
    const roots = await this.forbiddenNow();
    for (const p of new Set(paths)) if (await forbiddenPlace(p, roots)) return true;
    return false;
  }
  private forbiddenNow: (() => Promise<ForbiddenRoots>) | null = null;

  /** A launch never goes on in a forbidden place: the session closes and its chat says why. */
  async stopIfForbidden(l: Live): Promise<void> {
    if (await this.inForbidden(l.record.cwd, l.record.projectPath)) {
      launchFailed(this.io, this, l, new SessionError('forbidden'), this.io.d.t('engine.folderForbidden', { path: l.record.cwd }));
    }
  }

  /**
   * The folder the engine reports becomes the session's only when it is its project's own folder or
   * the root of a worktree of the same repository (a new worktree, spec 6), and not in a forbidden
   * place: a stray one (Claude Code's memory folder, say) would be where the session resumes,
   * or why it closes, after a restart. A folder inside them is where a command went (`cd`), not where
   * the session lives: adopting it moved every relative path of the chat and of show_file, and a
   * scratch folder that is cleaned would take the session's folder with it. Compared by real spelling
   * on both sides (a project reached through a link, a system folder that is itself a link, the case
   * of a disk that does not tell it apart). flush() waits for it.
   */
  followCwd(l: Live, cwd: string): void {
    const p = this.checkCwd(l, cwd).catch((e: unknown) => {
      console.error(`session ${l.record.id}: the folder ${cwd} the engine reported was not checked: ${e instanceof Error ? e.message : String(e)}`);
    }).finally(() => this.following.delete(p));
    this.following.add(p);
  }
  private readonly following = new Set<Promise<void>>();

  private async checkCwd(l: Live, cwd: string): Promise<void> {
    const before = l.record.cwd;
    const refuse = () => console.error(`session ${l.record.id}: the engine reported the folder ${cwd}, outside of its project; kept ${before}`);
    // Never asked to git, nor resolved, in a forbidden place.
    if (await this.inForbidden(cwd)) return refuse();
    const real = (x: string) => realSpellingNow(x).catch(() => resolve(x));
    const [here, project, current] = await Promise.all([real(cwd), real(l.record.projectPath), real(before)]);
    if (here !== project) {
      // The root of a worktree of the same repository, wherever it lives; the project may be a
      // subfolder of its repository. Without git there are no worktrees.
      const [top, a, b] = await Promise.all([gitRun(cwd, ['rev-parse', '--show-toplevel']), mainCheckout(cwd), mainCheckout(l.record.projectPath)]);
      const sameRepo = !!a && !!b && (await real(a)) === (await real(b));
      if (!sameRepo && !inside(here, project) && !inside(here, current)) return refuse();
      // Inside the project or a worktree, but not a worktree's root: a command's folder, kept quiet.
      if (!sameRepo || !top || (await real(resolve(top))) !== here) return;
    }
    // Moved meanwhile (a relaunch's folder fallback): that one stands.
    if (l.record.cwd !== before || cwd === before) return;
    l.record.cwd = cwd;
    void this.io.save();
    this.io.publishSummary(l);
  }

  /** Written as it changes, so a stop without warning still leaves it. Frozen while stopping. */
  trackInFlight(l: Live): void {
    if (this.stopping) return;
    const now = inFlightOf(l) ?? undefined;
    if (JSON.stringify(now) === JSON.stringify(l.record.inFlight)) return;
    if (now) l.record.inFlight = now;
    else delete l.record.inFlight;
    void this.io.save();
  }

  /** Waits for pending writes (tests and shutdown). */
  flush(): Promise<void> {
    // A folder the engine reported, still being looked at, saves when it is done.
    return Promise.all([...this.following]).then(() => this.store.flush()).then(() => {});
  }
}
