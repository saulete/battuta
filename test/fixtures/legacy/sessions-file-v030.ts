// The real sessions.json schema of 0.3.0 (the state of main before the builder), as `git show
// 16f491c:src/core/sessions-file.ts` gives it. Kept as a fixture so the way back is checked against
// the schema that version really reads, not a paraphrase of it. Only the import path is adjusted.
import { z } from 'zod';
import { ASSISTANTS } from '../../../src/shared/assistants.ts';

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
  assistant: z.enum(ASSISTANT_IDS).default('claude-code'),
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
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  /** Ultracode on (spec 6). */
  ultracode: z.boolean().optional(),
  permissionMode: z.enum(PERMISSION_MODES),
  status: z.enum(['open', 'closed', 'archived']),
  origin: z.enum(['battuta', 'child', 'routine', 'adopted']),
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
  peerMarks: z.array(z.object({ h: z.string().max(64), from: z.string().max(200) })).max(1000).optional(),
  /** Created by a Battuta that keeps those marks: its first message is another session's only by its own mark. */
  peerMarked: z.literal(true).optional(),
  /** Remote Control was turned on: it comes back on when Battuta starts (spec 5). */
  remoteControl: z.boolean().optional(),
  interruptedByRestart: z.boolean().optional(),
  /** What cut it, when it was not a restart: «Saltarse los permisos» turned off. */
  cutBy: z.literal('bypass-off').optional(),
  /**
   * A prepared restart (spec 5) stopped it at a safe point, cleanly: its card says «Detenida por el
   * reinicio» and its «Seguir» asks it to go on (or say it had finished). An older Battuta ignores it
   * and shows the plain «Turno cortado» card.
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
   * «Turno cortado». An orderly stop writes the cut itself.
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
 * ends), «cap» (a coordinator session's cap, spec 6; it goes with «Seguir») or «restart» (it was
 * waiting when Battuta stopped, in order or not; what came from another session goes with the next
 * message the session gets, spec 6). An older Battuta reads «restart» as held without a reason.
 */
export const QueuedSchema = z.object({ id: z.string(), text: z.string(), held: z.boolean(), heldBy: z.enum(['stop', 'limit', 'cap', 'restart']).optional(), createdAt: z.number(), from: z.string().max(300).optional(), battuta: z.literal(true).optional(),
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
