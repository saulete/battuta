import { z } from 'zod';
import { ASSISTANTS, LEGACY_ASSISTANT } from '../shared/assistants.ts';
import { LEVELS } from '../shared/levels.ts';
import type { SaveFailure } from '../shared/api.ts';

/** sessions.json: Battuta's own index of sessions (spec 4). */
export const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions', 'auto'] as const;
/**
 * The assistants this Battuta can run (spec 5). A record naming another one (written by a newer
 * Battuta) does not validate, so it is kept aside instead of being run as Claude Code, and comes back
 * once a Battuta that knows it loads the file. No version writes a new value until the published
 * version before it already reads this field (the way back).
 */
export const ASSISTANT_IDS = ASSISTANTS;

export const SessionRecordSchema = z.object({
  id: z.string().uuid(),
  projectPath: z.string(),
  cwd: z.string(),
  worktree: z.string().optional(),
  name: z.string(),
  nameSource: z.enum(['first-message', 'claude', 'user']),
  /** Which assistant runs it; records written before the field are Claude Code's. */
  assistant: z.enum(ASSISTANT_IDS).default(LEGACY_ASSISTANT),
  /**
   * The assistant's own id of the conversation, when it is not this record's id (an ACP agent gives
   * its own); it resumes the conversation. Claude Code takes the record's id, so it never has one.
   */
  assistantSessionId: z.string().max(200).optional(),
  /**
   * What the conversation had cost in dollars, as its assistant last said (an ACP agent's running
   * total): given back on resume, so the next turn is counted from it and not from nothing.
   */
  assistantCostUsd: z.number().nonnegative().optional(),
  model: z.string().optional(),
  /** The level it was launched with (spec 6, phase 2), and the reserves behind its model. */
  level: z.enum(LEVELS).optional(),
  modelChain: z.array(z.string().max(300)).max(50).optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  /** Ultracode on (spec 6). */
  ultracode: z.boolean().optional(),
  permissionMode: z.enum(PERMISSION_MODES),
  status: z.enum(['open', 'closed', 'archived']),
  origin: z.enum(['battuta', 'child', 'routine', 'adopted']),
  /** It started without its folder's settings (not trusted, or they changed at the start). */
  withoutSettings: z.boolean().optional(),
  /** Battuta wrote its first message: the person's words, then Battuta's context, which the page never paints as theirs. */
  battutaContext: z.literal(true).optional(),
  /** «Nuevo flujo»: the flows its folder had, and when each was written, before its first turn; its drawing takes only one it created or changed. */
  flowsAtStart: z.record(z.string().max(64), z.number()).optional(),
  /**
   * A session opened for a flow («Nuevo flujo», «Pasarla a pasos», «Arreglarla», «Editar con IA»):
   * it reads and writes in `.battuta-project/flujos/` without asking. `name` is the flow's folder
   * when it already exists; without it, the session is writing one and any of that folder is its own.
   * A mark that does not validate is dropped, never the session with it: without it, it asks.
   */
  flowDraft: z.object({ name: z.string().max(64).optional() }).optional().catch(undefined),
  /**
   * The mark of an «Automatizar» draft's trial (spec 6): the session whose draft it runs and the
   * trial's id. Hidden from the lists, read by the cleanup. Never a new value of `origin`. A field
   * this version does not know (the old builder's `builder` mark) is dropped on the next save.
   */
  automation: z.object({
    kind: z.literal('routine'),
    role: z.literal('trial'),
    sessionId: z.string().uuid(),
    trialId: z.string().max(200),
  }).optional(),
  /** Where an adopted one was born (its `entrypoint`): «Devolver al IDE» or «Llevar a la terminal». */
  entrypoint: z.string().optional(),
  /**
   * Battuta's custody of the conversation: since when it is Battuta's now (createdAt if
   * unset), and the earlier periods, before it was taken out and brought back. Uso counts those
   * turns as Battuta's, never again as outside ones.
   */
  custodySince: z.number().optional(),
  custodyBefore: z.array(z.object({ from: z.number(), to: z.number() })).optional(),
  parentId: z.string().optional(),
  routineId: z.string().optional(),
  /**
   * The run of that routine this session is (routines.json's `Run.id`): its traces hang from the
   * run's tree. Absent in sessions that are not a run, and in runs from before this field.
   */
  routineRunId: z.string().max(200).optional(),
  /**
   * The turn of the session that created it (its trace and root span), written when a coordinator
   * launches it: its first trace links to that turn. Never a parent span, which cannot cross a trace.
   */
  spawnedIn: z.object({ traceId: z.string().regex(/^[0-9a-f]{32}$/), spanId: z.string().regex(/^[0-9a-f]{16}$/) }).optional(),
  /** The recipe it was launched from (4B): its runs are listed on that recipe's page. Absent on older records. */
  recipe: z.object({ name: z.string().max(200), layer: z.string().max(4200) }).optional(),
  /**
   * What Battuta attached to it, recorded when attaching (never found in a message's text):
   * the uploads of its launch and, for a session in a worktree, the project's files and folders a
   * recipe or a routine gave it. read_document reads these besides the session's own folder.
   */
  readable: z.array(z.object({ path: z.string().max(4096), folder: z.boolean() })).max(50).optional(),
  /**
   * How its proposals ended: only ids and a word, never their text, newest last and capped
   * (MAX_OUTCOMES). The chat rebuilt from the transcript after a restart says it on their cards.
   */
  proposalOutcomes: z.array(z.object({
    id: z.string().max(200),
    outcome: z.enum(['created', 'saved', 'launched', 'discarded']),
    sessionId: z.string().max(200).optional(),
  })).optional(),
  /**
   * Messages another session wrote into it: a hash of each (never its text) and that
   * session's name, newest last and capped (MAX_PEER_MARKS). The chat rebuilt from the transcript
   * after a restart shows them as that session's again.
   */
  peerMarks: z.array(z.object({ h: z.string().max(64), from: z.string().max(200), n: z.literal(1).optional() })).max(1000).optional(),
  /** Created by a Battuta that keeps those marks: its first message is another session's only by its own mark. */
  peerMarked: z.literal(true).optional(),
  /**
   * Opened without a first message (spec 6, «Editar» of a routine, recipe or skill with no session of
   * its own): its assistant has not started yet, so the first launch starts the conversation instead of
   * resuming it. Gone once it starts. An older version that drops it would try to resume and say why
   * it could not, with the person's message back in the box.
   */
  unstarted: z.literal(true).optional(),
  /**
   * A session that waited and whose assistant was asked to start (the person sent a message), even if
   * it then failed to start or ended before its first answer: it holds the person's words and why it
   * did not start, so it is never removed as an empty one.
   */
  tried: z.literal(true).optional(),
  /**
   * The row a session opened without a first message shows of what is being changed («Cambiar X»),
   * while it waits: a Claude Code session has no transcript yet to keep it across a restart. Gone
   * once it starts.
   */
  waitingRow: z.object({ id: z.string().max(100), text: z.string().max(2000) }).optional(),
  /** Remote Control was turned on: it comes back on when Battuta starts (spec 5). */
  remoteControl: z.boolean().optional(),
  interruptedByRestart: z.boolean().optional(),
  /** What cut it, when it was not a restart: «Saltarse los permisos» turned off. */
  cutBy: z.literal('bypass-off').optional(),
  /**
   * A prepared restart (spec 5) stopped it at a safe point, cleanly: its card says «Detenida por el
   * reinicio» and its «Seguir» asks it to go on (or say it had finished). An older Battuta ignores it
   * and shows the plain «Parada» card.
   */
  stoppedForRestart: z.literal(true).optional(),
  /** Stopped by «Cerrar Battuta», not a restart: its card and the message when it goes on say so. */
  stoppedBy: z.literal('close').optional(),
  /**
   * A prepared restart (spec 5) will resume it at the next start, if that restart is the one in
   * `restartDone` and is recent enough. `asking`: it was waiting for the user (it is asked to ask again).
   */
  resumeAfterRestart: z.object({ id: z.string(), asking: z.literal(true).optional() }).optional(),
  /** The last message of a turn cut by a restart, shown on its card. */
  interruptedText: z.string().optional(),
  /** Background tasks and the session's own scheduled tasks that a restart cut. */
  cutTasks: z.array(z.string()).optional(),
  cutCrons: z.array(z.object({ prompt: z.string(), schedule: z.string() })).optional(),
  /**
   * Its proposals still waiting for an answer when a restart cut or stopped it, by name: the
   * message that resumes it says they were lost. Goes with the next message into the session.
   */
  lostProposals: z.array(z.string().max(300)).max(50).optional(),
  /**
   * What the session has working right now, written as it changes: a stop without
   * warning (a crash, a container killed) leaves it here, and the next start turns it into
   * «Parada». An orderly stop writes the cut itself.
   */
  inFlight: z.object({
    turn: z.boolean(),
    text: z.string().optional(),
    tasks: z.array(z.string()),
    crons: z.array(z.object({ prompt: z.string(), schedule: z.string() })),
  }).optional(),
  /** When the last turn ended: «sesión parada» in Te toca until the chat is opened. */
  lastTurnAt: z.number().optional(),
  /**
   * The last answer's text, cut to LAST_TEXT_MAX characters, and whether the last turn went well (issue
   * 247): after a restart Te toca still knows a coordinator's answer was forwarded (and collected), and
   * its card keeps its words. An older Battuta drops them and shows the card without them.
   */
  lastText: z.string().optional(),
  lastTurnOk: z.boolean().optional(),
  /** The last turn ended because a permission was denied: not a failure; cleared at the next turn. */
  lastTurnDenied: z.literal(true).optional(),
  /** Its last turn: the model declined to answer (not done, said in its own words). */
  lastTurnRefused: z.literal(true).optional(),
  archivedAt: z.number().optional(),
  /** Status before archiving, for Deshacer. */
  statusBeforeArchive: z.enum(['open', 'closed']).optional(),
  totalCostUsd: z.number().default(0),
  createdAt: z.number(),
  updatedAt: z.number(),
  closedAt: z.number().optional(),
});
export type SessionRecord = z.infer<typeof SessionRecordSchema>;

/**
 * heldBy: «stop» (after Parar, the user decides), «limit» (the plan limit; it goes by itself when it
 * ends), «cap» (a coordinator session's cap, spec 6; it goes with «Seguir»), «restart» (it was
 * waiting when Battuta stopped, in order or not; what came from another session goes with the next
 * message the session gets, spec 6) or «outside» (an answer for a coordinator ending outside Battuta
 * or open also outside; it goes by itself once it is Battuta's alone, and is held by the restart at
 * start). An older Battuta reads «restart» and «outside» as held without a reason.
 */
export const QueuedSchema = z.object({ id: z.string(), text: z.string(), held: z.boolean(), heldBy: z.enum(['stop', 'limit', 'cap', 'restart', 'outside']).optional(), createdAt: z.number(), from: z.string().max(300).optional(), battuta: z.literal(true).optional(),
  /** Left by the user before a prepared restart (spec 5): it goes after the resumed turn, by itself. */
  afterResume: z.literal(true).optional() });

/**
 * A session Battuta let go: its name and folder for the outside list, and what it had
 * here, back when «Seguir en Battuta» brings it in again: how it ran, and its box and queue as a draft.
 */
export const HandedOutSchema = z.object({
  name: z.string(),
  cwd: z.string(),
  /** When it was let go. */
  at: z.number(),
  draft: z.string().optional(),
  settings: SessionRecordSchema.pick({
    nameSource: true, assistant: true, model: true, effort: true, ultracode: true, permissionMode: true, worktree: true,
    parentId: true, origin: true, entrypoint: true, createdAt: true, totalCostUsd: true,
  }).partial().default({}),
  /** Every period it was Battuta's, the last one ending at `at`. */
  custody: z.array(z.object({ from: z.number(), to: z.number() })).default([]),
});
export type HandedOut = z.infer<typeof HandedOutSchema>;

/**
 * What Battuta keeps of an outside session (spec 4: «las de fuera, solo lo que Battuta les añade»):
 * archived, and when (spec 6). It cannot close another app's session, so archiving
 * only hides it; new activity in its transcript brings it back.
 */
export const OutsideArchivedSchema = z.object({ at: z.number(), projectPath: z.string().optional() });
export type OutsideArchived = z.infer<typeof OutsideArchivedSchema>;

export const SessionsFileSchema = z.object({
  version: z.literal(1),
  /** Validated one by one on load, so a bad record is skipped instead of losing the file. */
  sessions: z.array(z.unknown()),
  /**
   * "Al acabar" and held messages, per session: they survive a restart (spec 6). Validated item by
   * item on load, so one odd message never sets the whole file aside.
   */
  queues: z.unknown().optional(),
  /**
   * Sessions taken out with «Llevar a la terminal» or «Devolver al IDE», by id: listed
   * outside with the name and folder Battuta had, and never as automatic (born in the SDK, sdk-ts).
   * Validated one by one on load, like the sessions.
   */
  handedOut: z.unknown().optional(),
  /**
   * Outside sessions the person archived (spec 4 and 6.5), by id: `at` is when, so
   * new activity brings them back. Validated one by one on load, like the sessions.
   */
  outsideArchived: z.unknown().optional(),
  /**
   * What did not validate on load: a session, a queued message or a handed-out entry,
   * kept here as it was (the last 200; when more would be dropped, the whole file is copied aside
   * first and Estado says so) instead of dropped, as routines.json does.
   */
  broken: z.unknown().optional(),
  /**
   * The file was not readable at all on some start (not JSON, cut short, another version): it was
   * set aside as `copy`, and Battuta started without it. Estado and `battuta doctor` say so for 7 days.
   */
  damaged: z.unknown().optional(),
  /**
   * A prepared restart went ahead (spec 5): its id and when. At the next start the sessions marked
   * with that id are resumed by themselves if it is recent enough; then it is cleared.
   */
  restartDone: z.unknown().optional(),
});
export type SessionsFile = z.infer<typeof SessionsFileSchema>;
/**
 * The shapes of its parts, checked one by one on load: a part that does not fit is
 * kept aside as it was, never the reason the whole file is set aside.
 */
export const SessionsFileParts = {
  queues: z.record(z.string(), z.unknown()),
  handedOut: z.record(z.string(), z.unknown()),
  outsideArchived: z.record(z.string(), z.unknown()),
  broken: z.array(z.unknown()),
  damaged: z.object({ copy: z.string(), at: z.number() }),
  restartDone: z.object({ id: z.string(), at: z.number(), kind: z.literal('close').optional() }),
};
export const emptySessionsFile = (): SessionsFile => ({ version: 1, sessions: [], queues: {}, handedOut: {}, outsideArchived: {}, broken: [], damaged: undefined });

/** How often the batched writes of sessions.json may run, and how long a retry waits after a failure. */
export const SAVE_SOON_MS = 500;
export const SAVE_RETRY_MS = [1000, 5000, 30_000, 60_000];

export interface SessionSaverDeps {
  file: string;
  snapshot: () => unknown;
  writeJson: (file: string, data: unknown) => Promise<void>;
  now: () => number;
  onFailure?: (failure: SaveFailure | null) => void;
  saveSoonMs?: number;
  saveSoonTimer?: (run: () => void, ms: number) => { cancel(): void };
  retryMs?: number[];
  retryTimer?: (run: () => void, ms: number) => { cancel(): void };
}

/**
 * Writes sessions.json, atomically through `writeJson`, with two paths: `saveNow` for what must be
 * on disk before the caller goes on, and `saveSoon` for activity that can wait one short interval.
 * A failed write keeps the state dirty and retries; `saveKept` reports the write that just ran.
 */
export class SessionSaver {
  private readonly d: SessionSaverDeps;
  private saving: Promise<void> = Promise.resolve();
  private dirty = false;
  private soon: { cancel(): void } | null = null;
  private retry: { cancel(): void } | null = null;
  private attempt = 0;
  private failed: SaveFailure | null = null;
  private stopped = false;

  constructor(d: SessionSaverDeps) {
    this.d = d;
  }

  /** Writes now and resolves after that write landed or failed. */
  saveNow(): Promise<void> {
    this.cancelSoon();
    this.dirty = false;
    const data = this.d.snapshot();
    const write = this.saving.then(() => this.d.writeJson(this.d.file, data));
    this.saving = write.then(() => this.landed(), (e: unknown) => this.saveFailed(e));
    return this.saving;
  }

  /** Marks a change for the next batched write; at most one timer is waiting. */
  saveSoon(): void {
    this.dirty = true;
    if (this.stopped || this.soon) return;
    this.soon = this.soonTimer(() => {
      this.soon = null;
      if (this.dirty) void this.saveNow();
    }, this.d.saveSoonMs ?? SAVE_SOON_MS);
  }

  /** saveNow(), and whether this very write reached the disk. */
  async saveKept(): Promise<boolean> {
    await this.saveNow();
    return this.failed === null;
  }

  /** Cancels the batch timer, writes what is pending and waits for every write already queued. */
  async flush(): Promise<void> {
    this.cancelSoon();
    for (;;) {
      if (this.dirty) await this.saveNow();
      else await this.saving;
      // A failed write leaves its retry waiting; flushing does not spin on it.
      if (this.failed || !this.dirty) return;
    }
  }

  /** Battuta is stopping: no more retries or batch timers; flush() writes what is pending. */
  stop(): void {
    this.stopped = true;
    this.cancelSoon();
    this.retry?.cancel();
    this.retry = null;
  }

  failure(): SaveFailure | null {
    return this.failed;
  }

  private cancelSoon(): void {
    this.soon?.cancel();
    this.soon = null;
  }

  private landed(): void {
    this.attempt = 0;
    this.retry?.cancel();
    this.retry = null;
    if (!this.failed) return;
    this.failed = null;
    console.error('sessions.json: written again');
    this.d.onFailure?.(null);
  }

  private saveFailed(e: unknown): void {
    const code = (e as NodeJS.ErrnoException | null)?.code ?? 'other';
    const was = this.failed;
    // Said once per reason, not at every try; while stopping, always: there is no try after it.
    if (this.stopped) console.error('sessions.json, not written while stopping (what changed since the last write is lost):', e);
    else if (was?.code !== code) console.error('sessions.json:', e);
    this.failed = { at: was?.code === code ? was.at : this.d.now(), code };
    this.dirty = true;
    if (was?.code !== code) this.d.onFailure?.(this.failed);
    if (this.retry || this.stopped) return;
    const steps = this.d.retryMs ?? SAVE_RETRY_MS;
    const ms = steps[Math.min(this.attempt++, steps.length - 1)]!;
    const run = () => { this.retry = null; if (!this.stopped) void this.saveNow(); };
    this.retry = this.retryTimer(run, ms);
  }

  private soonTimer(run: () => void, ms: number): { cancel(): void } {
    return this.d.saveSoonTimer?.(run, ms) ?? this.defaultTimer(run, ms);
  }

  private retryTimer(run: () => void, ms: number): { cancel(): void } {
    return this.d.retryTimer?.(run, ms) ?? this.defaultTimer(run, ms);
  }

  private defaultTimer(run: () => void, ms: number): { cancel(): void } {
    const t = setTimeout(run, ms);
    t.unref?.();
    return { cancel: () => clearTimeout(t) };
  }
}

/**
 * One queued message as loaded: as written, or, with a reason to be held that this
 * Battuta does not know (a newer or older one wrote it), held without a reason. Null: not a message.
 */
export function queuedOnLoad(raw: unknown): z.infer<typeof QueuedSchema> | null {
  const ok = QueuedSchema.safeParse(raw);
  if (ok.success) return ok.data;
  const loose = QueuedSchema.omit({ heldBy: true }).safeParse(raw);
  return loose.success && typeof raw === 'object' && raw !== null && 'heldBy' in raw ? { ...loose.data, held: true } : null;
}
