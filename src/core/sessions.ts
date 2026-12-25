import { sessionAssistants } from './session-assistants.ts';
import { type SessionHandle, type SendWhen } from '../engine/engine.ts';
import type { Effort, PermissionMode } from '../shared/events.ts';
import { applyChat, type ChatItem, type ChatInput } from '../shared/chat.ts';
import { restoreProposalCards } from '../shared/proposal-cards.ts';
import type { SaveFailure, SessionSummary } from '../shared/api.ts';
import { markPeerMessages } from './peer-marks.ts';
import type { HandedOut } from './sessions-file.ts';
import { ASSISTANT_NAMES, type AssistantId } from '../shared/assistants.ts';
import type { ResumeSlots, RestartKind } from './restart-prep.ts';
import { keptLastText, LAST_TEXT_MAX } from './session-last-text.ts';
import { RestartCoordinator, flushAfter, releaseRestart, releaseCap, releaseLimit, releasePersonLimit, type Live, type ConnectorDecision, SessionError, type AskAnswer, type PeerNow, type SendResult, type SendOpts, type RegistryView, type SessionTrash, type SessionManagerDeps, withTimeout, turnPending, working, apply, touch, publishSummary, logReady, type SessionIo, SessionStore, SeenLists, connectorAsk as connectorCard, battutaToolAsk as battutaToolCard, couldRun as couldRunIn, answer as answerCard, rename as renameSession, setParent as setParentOf, OutsideCustody, relaunchIfQuiet, OrphanWatch, SessionProcess, SessionLifecycle, type RemoveOptions, SessionSender, SessionCreator, SessionEvents, sessionSummary, note as noteIn, briefToolCall, type CreateOpts, ending, afterEnding, refusedStart, nextReserve as nextReserveOf, setModel as setModelOf, setEffort as setEffortOf, setMode as setModeOf, dropBypass as dropBypassOf, projectLimitsChanged as projectLimitsChangedIn } from './session-runtime/index.ts';

export type { ConnectorDecision };

export { keptLastText, LAST_TEXT_MAX, briefToolCall };
export type { CreateOpts };

export { SessionError };
export type { AskAnswer, PeerNow, SendResult, SendOpts, RegistryView, SessionTrash, SessionManagerDeps };

/** How often an open session's slash commands may be asked again. */
const COMMANDS_EVERY_MS = 5000;
/** How long an ask for them may take before the box gets what the session said last. */
const COMMANDS_TIMEOUT_MS = 10_000;

/**
 * Battuta's sessions (spec 5): one live query each, the queue ("Ahora" / "Al acabar" / held after
 * stopping), state, chat items and sessions.json: launch, write, stop, model, mode, close.
 */
export class SessionManager {
  private live = new Map<string, Live>();
  private readonly now: () => number;
  private readonly d: SessionManagerDeps;
  /** sessions.json and seen.json (session-runtime/persist.ts). */
  private readonly store: SessionStore;
  /** The one door the session runtime's pieces get to this manager (session-runtime/core.ts). */
  private readonly io: SessionIo = ((m) => {
    const io: SessionIo = {
      get d() { return m.d; },
      now: () => m.now(),
      get live() { return m.live; },
      get seen() { return m.store.seen; },
      get unanswered() { return m.store.unanswered; },
      stopping: () => m.process.stopping,
      get assistants() { return m.assistants; },
      save: () => m.save(),
      saveSoon: () => m.saveSoon(),
      summary: (l) => m.summary(l),
      apply: (l, e) => apply(io, l, e),
      touch: (l) => touch(io, l),
      publishSummary: (l) => publishSummary(io, l),
      ensureHandle: (l, resume) => m.ensureHandle(l, resume),
      writeOut: (l, h, text, from, battuta, parts, when, peerNow) => m.writeOut(l, h, text, from, battuta, parts, when, peerNow),
      relaunchIfQuiet: (l, turnEnded) => relaunchIfQuiet(io, l, turnEnded),
      flushAfter: (l) => m.flushAfter(l),
      send: (id, text, mode, from, opts) => m.send(id, text, mode, from, opts),
      reopen: (id) => m.reopen(id),
      setMode: (id, mode) => m.setMode(id, mode),
      get restartDone() { return m.restart.done; },
      set restartDone(v) { m.restart.done = v; },
      checkOrphans: () => m.checkOrphans(),
      saveSeen: () => m.saveSeen(),
      get: (id) => m.get(id),
      afterEnding: (id) => afterEnding(io, id),
      historyItems: (l) => m.historyItems(l),
      detach: (l, graceMs) => m.detach(l, graceMs),
      ending: (l, body) => ending(l, body),
      onEvent: (l, e) => m.events.onEvent(l, e),
      refusedStart: (l, code) => refusedStart(io, l, code),
      get orphans() { return m.orphans; },
    };
    return io;
  })(this);
  /** Seen and «Para luego» (session-runtime/seen.ts). */
  private readonly seenLists = new SeenLists(this.io);
  /** Orphans, following outside, hibernating and making room (session-runtime/orphans.ts). */
  private readonly orphans = new OrphanWatch(this.io);
  /** The sessions it let go and the outside ones archived, adopting and letting go (session-runtime/outside.ts). */
  private readonly custody: OutsideCustody;
  /** The process of each session: launching, writing, letting go, closing, stopping (session-runtime/process.ts). */
  private readonly process: SessionProcess;
  /** Reopening, archiving, removing, restoring, «Seguir» and «Reintentar» (session-runtime/lifecycle.ts). */
  private readonly lifecycle: SessionLifecycle;
  /** Messages to a session, its queue and «Detener» (session-runtime/send.ts). */
  private readonly sender: SessionSender;
  /** New sessions, and one waiting for its first message (session-runtime/create.ts). */
  private readonly creator: SessionCreator;
  /** The events of each session's process (session-runtime/events.ts). */
  private readonly events: SessionEvents;

  constructor(deps: SessionManagerDeps) {
    this.d = deps;
    this.now = deps.now ?? Date.now;
    this.store = new SessionStore(this.io);
    this.custody = new OutsideCustody(this.io, this.store);
    this.process = new SessionProcess(this.io, this.store, this.restart);
    this.lifecycle = new SessionLifecycle(this.io, this.process);
    this.sender = new SessionSender(this.io, this.store, this.process);
    this.creator = new SessionCreator(this.io, this.process);
    this.events = new SessionEvents(this.io, this.process);
  }

  /**
   * Reads sessions.json. Returns whether it was clean: readable and, besides, no record set aside
   * now. A caller that cleans up builder sessions on the strength of this list must not do it on a
   * file that lost records (their builder sessions would look orphaned).
   */
  load(): Promise<boolean> {
    return this.store.load();
  }

  /** The file itself could not be read at this start: its records are unknown until a newer one reads it. */
  fileLostAtStart(): boolean {
    return this.store.fileLostAtStart();
  }

  /** The ids of the session records kept aside, now or by an earlier start: one of them may exist. */
  keptAsideSessionIds(): Set<string> {
    return this.store.keptAsideSessionIds();
  }

  /** Whether anything makes an absence untrustworthy: records kept aside or a lost file, while fresh. */
  hasSessionsAside(): boolean {
    return this.store.hasSessionsAside();
  }

  // — lifecycle —

  /** Retomar (session-runtime/lifecycle.ts). */
  reopen(id: string): Promise<void> {
    return this.lifecycle.reopen(id);
  }

  /** Archivar = close and hide now; Deshacer puts back what it was (session-runtime/lifecycle.ts). */
  archive(id: string): Promise<void> {
    return this.lifecycle.archive(id);
  }

  /** «Vuelve sola con actividad nueva» (spec 6; session-runtime/lifecycle.ts). */
  wakeArchived(mtimeOf: (id: string) => Promise<number | null>): Promise<string[]> {
    return this.lifecycle.wakeArchived(mtimeOf);
  }

  unarchive(id: string): Promise<void> {
    return this.lifecycle.unarchive(id);
  }

  /** A draft's trial let go (spec 6; session-runtime/lifecycle.ts). */
  removeTrial(id: string, o: { waitMs?: number } = {}): Promise<void> {
    return this.lifecycle.removeTrial(id, o);
  }

  /** Borrar: the whole session to the trash for 7 days; `close`, an open one too (session-runtime/lifecycle.ts). */
  remove(id: string, o: RemoveOptions = {}): Promise<void> {
    return this.lifecycle.remove(id, o);
  }

  /** Borrar de verdad: nothing to the trash, what could not be erased answered (session-runtime/lifecycle.ts). */
  erase(id: string): Promise<string[]> {
    return this.lifecycle.erase(id);
  }

  /** Whether a record kept in the trash can come back (session-runtime/lifecycle.ts). */
  restorable(raw: unknown): boolean {
    return this.lifecycle.restorable(raw);
  }

  /** Brings back a session restored from the trash (session-runtime/lifecycle.ts). */
  restoreRecord(raw: unknown): Promise<string | null> {
    return this.lifecycle.restoreRecord(raw);
  }

  /** The chat was looked at; `left`: without writing (seen.ts). Returns what both were, for Deshacer. */
  markSeen(id: string, o: { left?: boolean } = {}): Promise<{ before: number | null; unanswered: number | null }> {
    return this.seenLists.markSeen(id, o);
  }

  restoreSeen(id: string, before: number | null, unanswered?: number | null): Promise<void> {
    return this.seenLists.restoreSeen(id, before, unanswered);
  }

  /** The person wrote in it from its box, and the message was taken: out of «Vistas sin contestar». */
  answered(id: string): void {
    this.seenLists.answered(id);
  }

  /** «Listo» on one of «Vistas sin contestar»: out of it; what it was, for Deshacer. */
  unansweredDone(id: string): Promise<number | null> {
    return this.seenLists.unansweredDone(id);
  }

  /** «Listo todas»: every one out at once; what they were, for Deshacer. */
  unansweredDoneAll(): Promise<Record<string, number>> {
    return this.seenLists.unansweredDoneAll();
  }

  /** Deshacer of «Listo» or «Listo todas»: back as they were, for the sessions still here. */
  unansweredRestore(entries: Record<string, number>): Promise<void> {
    return this.seenLists.unansweredRestore(entries);
  }

  rename(id: string, name: string): Promise<void> {
    return renameSession(this.io, id, name);
  }

  /** «Responde a» after the launch (spec 6; session-runtime/parent.ts). */
  setParent(id: string, parentId: string | null): Promise<void> {
    return setParentOf(this.io, id, parentId);
  }

  /**
   * Takes a trial's mark off (spec 6): it shows as a normal session again. Not one that is outside
   * Battuta (its process is another's now); a missing one is a not-found error.
   */
  async unmark(id: string): Promise<void> {
    const l = this.get(id);
    if (l.orphanPid || l.state === 'orphan') throw new SessionError('orphan');
    if (l.alsoOutside) throw new SessionError('also-outside');
    if (!l.record.automation) return;
    delete l.record.automation;
    await this.io.touch(l);
  }

  /** Adds something of Battuta's own to a session's chat (session-runtime/create.ts). */
  note(id: string, input: ChatInput): void {
    noteIn(this.io, id, input);
  }

  /** The chat as the transcript (or Battuta's own record) has it, each proposal call followed by its card. */
  private async historyItems(l: Live): Promise<ChatItem[]> {
    if (!this.assistants.claudeFiles(l)) return this.loggedItems(l);
    // A Claude Code session waiting for its first message has no transcript yet: its row of what is
    // being changed is kept in its record.
    if (l.record.unstarted && l.record.waitingRow) {
      return applyChat([], { type: 'local-user', id: l.record.waitingRow.id, text: l.record.waitingRow.text, delivered: true });
    }
    const read = await this.assistants.historyOf(l)!(l.record.id).catch(() => []);
    const { events, truncated } = Array.isArray(read) ? { events: read, truncated: false } : read;
    const items = restoreProposalCards(events.reduce<ChatItem[]>((acc, e) => applyChat(acc, e), []), l.record.proposalOutcomes ?? []);
    // The first message read is the session's first only when the whole transcript was read; a
    // session created with marks has its first message marked when it was the coordinator's.
    const firstFrom = truncated || l.record.peerMarked ? undefined : this.launchedBy(l);
    return markPeerMessages(items, l.record.peerMarks ?? [], firstFrom);
  }

  /**
   * An ACP session's chat from Battuta's own record. Trusted only when its last line is
   * not older than the last turn's end (`lastTurnAt`): a turn ended after it means a Battuta that kept
   * no record went on with the session (a version from before), and a clock gone back is the same
   * doubt; either way it is dropped, and the agent is asked for the conversation again on resume.
   * Without a record, the chat says so (`view`), and nothing fails.
   */
  private loggedItems(l: Live): Promise<ChatItem[]> {
    l.logRead ??= this.readLog(l);
    return l.logRead;
  }

  private async readLog(l: Live): Promise<ChatItem[]> {
    const log = this.d.chatLog!;
    const r = await log.read(l.record.id).catch(() => null);
    const last = r?.entries.at(-1)?.at;
    const fresh = !!r && last !== undefined && (l.record.lastTurnAt === undefined || last >= l.record.lastTurnAt);
    l.chatLogged = fresh;
    // A record not to be trusted is kept until the conversation is asked for again (a look never
    // drops it); none at all is fine to start from.
    if (!fresh && r) { l.logState = 'stale'; l.chatMissing = true; return []; }
    logReady(this.io, l);
    if (!fresh) { l.chatMissing = true; return []; }
    // What was on its way when its process ended did not arrive, as when a process closes.
    let items = [...r.entries.map((x) => x.e), { type: 'closed', reason: 'ended' } as ChatInput].reduce<ChatItem[]>((acc, e) => applyChat(acc, e), []);
    if (r.cut) items = [...applyChat([], { type: 'notice', text: this.d.t('engine.chatCut') }), ...items];
    return markPeerMessages(restoreProposalCards(items, l.record.proposalOutcomes ?? []), l.record.peerMarks ?? [], undefined);
  }

  /** The note on the first look at a session with no record of its chat to show. */
  private chatMissingNote(l: Live): void {
    if (!l.chatMissing) return;
    l.chatMissing = false;
    if (l.ranHere) return;
    const name = ASSISTANT_NAMES[l.record.assistant] ?? l.record.assistant;
    l.items = [...applyChat([], { type: 'notice', text: this.d.t('engine.chatNotKept', { assistant: name }) }), ...l.items];
  }

  /**
   * The coordinator's name when this session was launched from its proposal: its first message
   * is the coordinator's. Known from the outcome the coordinator wrote down, also for a session
   * launched before Battuta kept marks.
   */
  private launchedBy(l: Live): string | undefined {
    const parent = l.record.parentId ? this.live.get(l.record.parentId)?.record : undefined;
    return parent?.proposalOutcomes?.some((o) => o.outcome === 'launched' && o.sessionId === l.record.id) ? parent.name : undefined;
  }

  /**
   * «Abrir en la app de Claude» (spec 5): starts the process if needed and turns Remote Control on
   * or off. Null when this SDK cannot (the option then disappears in the page).
   */
  async remoteControl(id: string, on: boolean): Promise<string | null> {
    const l = await this.io.afterEnding(id);
    if (l.record.status !== 'open') throw new SessionError('closed');
    if (l.orphanPid || l.alsoOutside) throw new SessionError(l.orphanPid ? 'orphan' : 'also-outside');
    if (!on && !l.handle) { l.remoteUrl = null; l.record.remoteControl = false; await this.io.touch(l); return null; }
    const h = await this.ensureHandle(l, true);
    if (!h.remoteControl) return null;
    const r = await h.remoteControl(on, l.record.name);
    // Let go meanwhile (its assistant turned off): no link kept for a process that is gone.
    if (l.handle !== h) return null;
    l.remoteUrl = on ? r?.url ?? null : null;
    l.record.remoteControl = on && !!l.remoteUrl;
    await this.io.touch(l);
    return l.remoteUrl;
  }

  /**
   * The slash commands of this session (empty until its process has started once). With a live,
   * idle process they are asked again, so a skill saved in Biblioteca meanwhile is there:
   * once after each Library change, otherwise at most once every few seconds; one ask at a
   * time per session and never while it works (then, and if it does not answer, what it said last).
   */
  async commands(id: string, now = this.now()): Promise<import('../shared/api.ts').CommandOption[]> {
    const l = this.get(id);
    const h = l.handle;
    const v = l.commandsV ?? 0;
    if (l.commandsAsk?.v !== v && h?.alive && h.catalog && !l.launching && !working(l) && now - (l.commandsAt ?? 0) >= COMMANDS_EVERY_MS) {
      const gen = l.gen;
      l.commandsAt = now;
      // An answer from before a Library change is not kept; one that never comes does not hold the box;
      // an empty one (catalog() gives [] when supportedCommands() fails) does not wipe the list.
      const ask = { v, done: withTimeout(h.catalog(), COMMANDS_TIMEOUT_MS).then((c) => { if (l.gen === gen && (l.commandsV ?? 0) === v && c.commands.length) l.commands = c.commands; }, () => {}) };
      l.commandsAsk = ask;
      void ask.done.then(() => { if (l.commandsAsk === ask) l.commandsAsk = undefined; });
    }
    if (l.commandsAsk?.v === v) await l.commandsAsk.done;
    return l.commands;
  }

  /** The Library reached the open sessions (its reload answered): their next ask is not held back. */
  commandsChanged(): void {
    for (const l of this.live.values()) { l.commandsAt = 0; l.commandsV = (l.commandsV ?? 0) + 1; }
  }

  /** How full the context is, while the session has a process; null otherwise (nothing is started for it). */
  async contextUsage(id: string): Promise<{ used: number; max: number; percent: number } | null> {
    const l = this.get(id);
    if (!l.handle?.contextUsage || l.launching) return null;
    return l.handle.contextUsage().catch(() => null);
  }

  /** A prepared restart begins (spec 5): who works is told to stop at a safe point; returns the ids marked (session-runtime/restart.ts). */
  prepareForRestart(restartId: string, o: { markAsking?: boolean; kind?: RestartKind } = {}): Promise<string[]> {
    return this.restart.prepare(restartId, o);
  }

  /** A deploy took the prepared restart over (spec 5): one still waiting for the user when it goes keeps its card. */
  restartAdopted(restartId: string): void {
    this.restart.adopted(restartId);
  }

  /** While a prepared restart waits (spec 5): a marked session answered meanwhile is told to stop too. */
  followRestart(restartId: string): void {
    this.restart.follow(restartId);
  }

  /** The prepared restart goes ahead (spec 5): the marks and cards it leaves, and the restart written with its time. */
  restartGoes(restartId: string, kind?: RestartKind): Promise<void> {
    return this.restart.goes(restartId, kind);
  }

  /** The prepared restart is cancelled, or did not restart (spec 5): its marks go and who got the notice goes on. */
  cancelRestart(restartId: string): Promise<void> {
    return this.restart.cancel(restartId);
  }

  /** After «Cerrar Battuta»: when it was and the sessions a start would resume; null if the last one was not a close. */
  afterClose(max: number): { at: number; ids: string[] } | null {
    return this.restart.afterClose(max);
  }

  /** At start (spec 5): the sessions the prepared restart marked go on by themselves, if it is recent enough. */
  resumeAfterRestart(o: { maxAgeMs: number; max: number; slots: ResumeSlots; owner?: string; afterClear?: () => Promise<void> }): Promise<{ resumed: string[] }> {
    return this.restart.resume(o);
  }

  /** The restart's state (session-runtime/restart.ts). */
  private readonly restart = new RestartCoordinator(this.io);

  /** What the restart held goes back to waiting (spec 6), saved and shown; quiet with a process, it goes now. Returns how many. */
  releaseRestartHolds(id: string, kinds: { sessions?: boolean; user?: boolean }): number {
    return releaseRestart(this.get(id), kinds, this.io);
  }

  /** «Seguir» (spec 6): what the cap held in a coordinator's queue goes, as «Al acabar» would have. */
  releaseCapHolds(id: string): void {
    releaseCap(this.get(id), this.io);
  }

  /** The limit ended: what it held goes, session by session, as «Al acabar» would have. */
  releaseLimitHolds(): void {
    releaseLimit(this.io);
  }

  /** The person's messages a queue saved before held «Retenido por límite» go; others' stay. */
  releasePersonLimitHolds(): void {
    releasePersonLimit(this.io);
  }

  /** At start: the sessions that had Remote Control get it back (spec 5). */
  async resumeRemote(max = 3): Promise<void> {
    // A few at most (each keeps a process); the most recent first. A failure turns it off for good
    // rather than trying again at every start.
    const want = [...this.live.values()].filter((l) => l.record.remoteControl).sort((a, b) => b.record.updatedAt - a.record.updatedAt);
    for (const [i, l] of want.entries()) {
      const ok = i < max && l.record.status === 'open' && !l.orphanPid && !l.alsoOutside;
      if (ok) {
        const url = await this.remoteControl(l.record.id, true).catch((e: unknown) => { console.error('remote control:', e); return null; });
        if (url) continue;
      }
      l.record.remoteControl = false;
      await this.io.touch(l);
    }
  }

  /** What Battuta attached to a session (read_document); empty for one it does not know. */
  readableOf(id: string): { path: string; folder: boolean }[] {
    return this.live.get(id)?.record.readable ?? [];
  }

  /** True if Battuta owns this conversation (its own or adopted). */
  owns(id: string): boolean {
    return this.live.has(id);
  }

  /** The ids of sessions kept aside (a record this version does not read): they come back by themselves. */
  asideIds(): Set<string> {
    return this.store.keptAsideSessionIds();
  }

  /**
   * Which assistant a session is of, open, closed or archived, or let go (Uso reads its lines
   * written before the field with it). Undefined for a session this register no longer has.
   */
  assistantOf(id: string): AssistantId | undefined {
    return this.live.get(id)?.record.assistant ?? this.store.handedOut.get(id)?.settings.assistant;
  }

  /**
   * Its box may be saved now: Battuta's, and not being deleted or let go.
   * Kept apart from `owns`, which also tells the outside list and the registry it is Battuta's.
   */
  takesDrafts(id: string): boolean {
    const l = this.live.get(id);
    return !!l && !l.releasing && !l.removing;
  }

  /** The ids of the conversations Battuta owns. */
  ownedIds(): string[] {
    return [...this.live.keys()];
  }

  /** Whether any session was handed out (session-runtime/outside.ts). */
  hasHandedOut(): boolean {
    return this.custody.hasHandedOut();
  }

  /** A session Battuta let go: its name, folder, provider and custody, for the outside list and Uso. */
  handedOutOf(id: string): { name: string; cwd: string; provider: string | null; custody: { from: number; to: number }[] } | undefined {
    return this.custody.handedOutOf(id);
  }

  /** Uso (spec 6): a turn of this conversation at that time is an outside one. */
  outsideTurn(id: string, at: number): boolean {
    return this.custody.outsideTurn(id, at);
  }

  /** What Battuta keeps of one it let go, as it is (for the trash to keep it with the session). */
  handedOutEntry(id: string): HandedOut | undefined {
    return this.custody.handedOutEntry(id);
  }

  /** «Borrar…» on one it let go: no longer remembered while it is in the trash. */
  forgetHandedOut(id: string): Promise<void> {
    return this.custody.forgetHandedOut(id);
  }

  /** Back from the trash: remembered again as one Battuta let go, unless it is Battuta's now. */
  rememberHandedOut(id: string, raw: unknown): Promise<void> {
    return this.custody.rememberHandedOut(id, raw);
  }

  /** «Archivar» on an outside one (spec 5 and 6.5): only hidden. Returns when, for Deshacer. */
  archiveOutside(id: string, projectPath?: string): Promise<number> {
    return this.custody.archiveOutside(id, projectPath);
  }

  /** Deshacer of «Archivar»: back in the outside lists, at once. */
  unarchiveOutside(id: string): Promise<void> {
    return this.custody.unarchiveOutside(id);
  }

  /** When an outside session was archived, or undefined: the outside lists leave it out. */
  outsideArchivedAt(id: string): number | undefined {
    return this.custody.outsideArchivedAt(id);
  }

  /** «Vuelve sola con actividad nueva» (spec 6) for an outside one whose transcript moved. */
  wakeOutsideArchived(mtimeOf: (id: string) => Promise<number | null>): Promise<string[]> {
    return this.custody.wakeOutsideArchived(mtimeOf);
  }

  /** The ids of the sessions it let go and still remembers (Entregables keeps their files, spec 6). */
  handedOutIds(): string[] {
    return this.custody.handedOutIds();
  }

  /** The folders of the sessions it let go: the daily sweep leaves their worktrees alone (spec 6). */
  handedOutFolders(): string[] {
    return this.custody.handedOutFolders();
  }

  /** «Seguir en Battuta» (spec 5): a conversation from the IDE or the terminal becomes Battuta's. */
  adopt(v: { id: string; cwd: string; name: string; permissionMode?: PermissionMode; entrypoint?: string | null }): Promise<void> {
    return this.custody.adopt(v);
  }

  /** «Llevar a la terminal» and «Devolver al IDE» (spec 5): lets the conversation go. */
  release(id: string): Promise<void> {
    return this.custody.release(id);
  }

  /**
   * A message was written (or a process is starting for one) and the turn has not shown yet: the
   * state still reads idle, but a restart now would cut it (what «free» waits for).
   */
  turnPending(id: string): boolean {
    return turnPending(this.io, id);
  }

  /** Open to new work again (a hold ended): what waited «Al acabar» goes (session-runtime/send.ts). */
  reopened(): void {
    this.sender.reopened();
  }

  /** «Parada · Seguir», or drop the card (session-runtime/lifecycle.ts). */
  resendInterrupted(id: string, send: boolean): Promise<void> {
    return this.lifecycle.resendInterrupted(id, send);
  }

  /** «Reintentar» (spec 5; session-runtime/lifecycle.ts). */
  retryTurn(id: string): Promise<void> {
    return this.lifecycle.retryTurn(id);
  }

  /** Looks again at the sessions an outside process still runs (session-runtime/orphans.ts). */
  checkOrphans(given?: RegistryView[]): Promise<boolean> {
    return this.orphans.checkOrphans(given);
  }

  /** «Pararlo…» (after the page confirms): ends that process; the session can then be resumed. */
  stopOrphan(id: string): Promise<void> {
    return this.orphans.stopOrphan(id);
  }

  /** A project's limits changed (its app said so): its sessions start again held to them (session-runtime/project-limits.ts). */
  projectLimitsChanged(projectPath: string): void {
    projectLimitsChangedIn(this.io, projectPath);
  }

  /** Hibernation (spec 5): closes idle processes cleanly; they resume when written to. */
  hibernateIdle(): Promise<void> {
    return this.orphans.hibernateIdle();
  }

  /** The conversation's own id in its assistant, when it gave one (OpenCode's): what erasing it asks. */
  assistantSessionOf(id: string): string | null {
    return this.live.get(id)?.record.assistantSessionId ?? null;
  }

  list(): SessionSummary[] {
    return [...this.live.values()].map((l) => this.summary(l)).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  view(id: string): { summary: SessionSummary; items: ChatItem[] } | null {
    const l = this.live.get(id);
    return l ? { summary: this.summary(l), items: l.items } : null;
  }

  /** Like view, but first loads the history of a session whose chat is not in memory. */
  async viewWithHistory(id: string): Promise<{ summary: SessionSummary; items: ChatItem[] } | null> {
    const l = this.live.get(id);
    if (!l) return null;
    if (!l.historyLoaded && !l.launching && this.assistants.hasHistory(l)) {
      const before = await this.historyItems(l);
      // Whatever arrived meanwhile stays after the history, never replaced by it.
      if (!l.historyLoaded) { l.items = [...before, ...l.items]; l.historyLoaded = true; }
    }
    this.chatMissingNote(l);
    return this.view(id);
  }

  /** A new session: its checks, its worktree and its first message (session-runtime/create.ts). */
  create(opts: CreateOpts): Promise<string> {
    return this.creator.create(opts);
  }

  /** A session that waits for its first message (spec 6; session-runtime/create.ts). */
  createWaiting(opts: { cwd: string; permissionMode: PermissionMode; assistant?: AssistantId; name: string; battutaContext?: true; flowDraft?: { name?: string } }): Promise<string> {
    return this.creator.createWaiting(opts);
  }

  /** The chat's row of what is being changed («Cambiar X»), without spending a turn (session-runtime/create.ts). */
  noteChangeRow(id: string, text: string): void {
    this.creator.noteChangeRow(id, text);
  }

  /** A waiting session that holds nothing of the person's goes, whole; whether it went (session-runtime/create.ts). */
  dropWaiting(id: string, o: { waitMs?: number } = {}): Promise<boolean> {
    return this.creator.dropWaiting(id, o);
  }

  /** A message to a session: into its turn, or into its queue (session-runtime/send.ts). */
  send(id: string, text: string, mode: 'now' | 'after', from?: string, opts: SendOpts = {}): Promise<SendResult> {
    return this.sender.send(id, text, mode, from, opts);
  }

  /**
   * The first message of a session Battuta opened waiting (a flow's «Arreglarla», «Editar con IA»,
   * «Buscar mejoras»): as `create`'s, if its assistant does not start (no model, a provider without
   * its key) the message goes back to its box whole, the person's words and Battuta's context, so a
   * retry sends it as it was. The error still comes back.
   */
  async sendFirst(id: string, text: string): Promise<void> {
    try {
      await this.sender.send(id, text, 'now');
    } catch (e) {
      if (!(e instanceof SessionError)) this.io.d.onDraft?.(id, text);
      throw e;
    }
  }

  /** «Cancelar» on a message of the person still on its way (session-runtime/send.ts). */
  cancelMessage(id: string, messageId: string): Promise<boolean> {
    return this.sender.cancelMessage(id, messageId);
  }

  /** Answers a card. Returns the id of the rule saved by «Permitir siempre», for Deshacer (session-runtime/asks.ts). */
  answer(id: string, pid: string, a: AskAnswer): Promise<{ ruleId?: string }> {
    return answerCard(this.io, id, pid, a);
  }

  /** The × of a background task (spec 6): stops that task only (session-runtime/send.ts). */
  stopTask(id: string, taskId: string): Promise<void> {
    return this.sender.stopTask(id, taskId);
  }

  /** «Detener»: what waits is held, and the turn is told to stop (session-runtime/send.ts). */
  interrupt(id: string): Promise<void> {
    return this.sender.interrupt(id);
  }

  /** «Enviar ahora» from the queue (session-runtime/send.ts). */
  sendQueued(id: string, qid: string): Promise<SendResult> {
    return this.sender.sendQueued(id, qid);
  }

  /** Out of the queue (session-runtime/send.ts). */
  discardQueued(id: string, qid: string): Promise<SendResult> {
    return this.sender.discardQueued(id, qid);
  }

  /** The next entry of the session's model reserve becomes its model (session-runtime/settings.ts). */
  nextReserve(id: string): Promise<string | null> {
    return nextReserveOf(this.io, id);
  }

  /** Same provider: from the next turn; another provider: its process goes and the next message starts it there. */
  setModel(id: string, model: string): Promise<void> {
    return setModelOf(this.io, id, model);
  }

  /** Effort and ultracode, in the running process at once (spec 6). */
  setEffort(id: string, effort: Effort | null, ultracode: boolean): Promise<void> {
    return setEffortOf(this.io, id, effort, ultracode);
  }

  setMode(id: string, mode: PermissionMode): Promise<void> {
    return setModeOf(this.io, id, mode);
  }

  /** «Permitir saltarse los permisos» turned off in Ajustes (spec 6): every session in it goes to Manual now. */
  dropBypass(): Promise<void> {
    return dropBypassOf(this.io);
  }

  /** Cerrar (session-runtime/process.ts). */
  close(id: string): Promise<void> {
    return this.process.close(id);
  }

  /** Orderly stop of Battuta (spec 5): what works is given `graceMs` to end its turn (session-runtime/process.ts). */
  shutdown(graceMs = 10_000, save = true): Promise<void> {
    return this.process.shutdown(graceMs, save);
  }

  /** Lets go of a session's process; its connector credential is revoked (session-runtime/process.ts). */
  private detach(l: Live, graceMs?: number): Promise<void> {
    return this.process.detach(l, graceMs);
  }

  private get(id: string): Live {
    return this.process.get(id);
  }

  /** A message on its way to the process (session-runtime/process.ts). */
  private writeOut(l: Live, h: SessionHandle, text: string, from?: string, battuta?: boolean, parts: string[] = [text], when: SendWhen = 'now', peerNow = false): void {
    this.process.writeOut(l, h, text, from, battuta, parts, when, peerNow);
  }

  /** The session's live process, launched if there is none (session-runtime/process.ts). */
  private ensureHandle(l: Live, resume: boolean): Promise<SessionHandle> {
    return this.process.ensureHandle(l, resume);
  }

  /** What the sessions do as their assistant is turned off and on (session-assistants.ts). */
  private readonly assistants = ((m) => sessionAssistants({
    get d() { return m.d; },
    lives: () => m.live.values(),
    refused: (l) => m.io.refusedStart(l, 'assistant-unavailable'),
    notice: (l, text) => m.io.apply(l, { type: 'notice', text }),
    detach: (l) => m.detach(l),
    save: () => m.save(),
    publishSummary: (l) => m.io.publishSummary(l),
    ensureHandle: (l, resume) => m.ensureHandle(l, resume),
    flushAfter: (l) => m.flushAfter(l),
  }))(this);

  /** How many of an assistant's sessions have a process now, for «N sesiones en marcha». */
  assistantRunning(assistant: AssistantId): number {
    return this.assistants.running(assistant);
  }

  /** An assistant turned off: its sessions let their process go, say so and sleep (session-assistants.ts). */
  assistantOff(assistant: AssistantId): Promise<void> {
    return this.assistants.off(assistant);
  }

  /** An assistant turned on again: what waited in its sessions' queues goes now (session-assistants.ts). */
  assistantBackOn(assistant: AssistantId): void {
    this.assistants.backOn(assistant);
  }

  /** A connector's tool waiting for the person: its card, one per call (session-runtime/asks.ts). */
  connectorAsk(sessionId: string, r: Parameters<typeof connectorCard>[2]): Promise<ConnectorDecision> {
    return connectorCard(this.io, sessionId, r);
  }

  /** One of Battuta's own tools waiting for the person (try_flow): a command's card, «Permitir» or «Denegar». */
  battutaToolAsk(sessionId: string, r: Parameters<typeof battutaToolCard>[2]): Promise<ConnectorDecision> {
    return battutaToolCard(this.io, sessionId, r);
  }

  /** Whether this session could run a command itself now with no card: bypass, or a rule that covers it (session-runtime/asks.ts). */
  couldRun(sessionId: string, command: readonly string[]): Promise<boolean> {
    return couldRunIn(this.io, sessionId, command);
  }

  /** After a turn: the «Al acabar» messages go out together, unless the turn was stopped (session-runtime/queue.ts). */
  private flushAfter(l: Live): void {
    flushAfter(l, this.io);
  }

  /** What every page gets of a session (session-runtime/summary.ts). */
  private summary(l: Live): SessionSummary {
    return sessionSummary(this.io, this.seenLists, l);
  }

  /** For Estado and `battuta doctor`: sessions.json was set aside, and where its copy is. */
  damage(): { copy: string; at: number } | null {
    return this.store.damage();
  }

  private saveSeen(): Promise<void> {
    return this.store.saveSeen();
  }

  /** Writes sessions.json now; the callers that await it need it on disk before going on. */
  private save(): Promise<void> {
    return this.store.save();
  }

  /** Marks activity for the next batched write (at most one every few hundred milliseconds). */
  private saveSoon(): void {
    this.store.saveSoon();
  }

  /** For Estado: sessions.json could not be written since `at`, and why (an errno code, or `other`). */
  saveFailure(): SaveFailure | null {
    return this.store.saveFailure();
  }

  /** Waits for pending writes (tests and shutdown; session-runtime/process.ts). */
  flush(): Promise<void> {
    return this.process.flush();
  }
}

/**
 * What turning `assistant` off cuts (sessions-turnoff.ts): re-exported here for the callers that
 * already import the session manager from this module.
 */
export { turnOffImpact } from './sessions-turnoff.ts';
