// The real sessions.json schema of 0.2.1, as `git show v0.2.1:src/core/sessions-file.ts` gives it.
// Kept as a fixture so the way back is checked against the schema that version really reads, not a
// paraphrase of it.
import { z } from 'zod';

/** sessions.json: Battuta's own index of sessions (spec 4.2). */
export const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions', 'auto'] as const;

export const SessionRecordSchema = z.object({
  id: z.string().uuid(),
  projectPath: z.string(),
  cwd: z.string(),
  worktree: z.string().optional(),
  name: z.string(),
  nameSource: z.enum(['first-message', 'claude', 'user']),
  model: z.string().optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  /** Ultracode on (spec 6.22). */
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
  /** Remote Control was turned on: it comes back on when Battuta starts (spec 5.8). */
  remoteControl: z.boolean().optional(),
  interruptedByRestart: z.boolean().optional(),
  /** What cut it, when it was not a restart: «Saltarse los permisos» turned off. */
  cutBy: z.literal('bypass-off').optional(),
  /** The last message of a turn cut by a restart, shown on its card. */
  interruptedText: z.string().optional(),
  /** Background tasks and the session's own scheduled tasks that a restart cut. */
  cutTasks: z.array(z.string()).optional(),
  cutCrons: z.array(z.object({ prompt: z.string(), schedule: z.string() })).optional(),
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
 * ends) or «cap» (a coordinator session's cap, spec 6.3; it goes with «Seguir»).
 */
export const QueuedSchema = z.object({ id: z.string(), text: z.string(), held: z.boolean(), heldBy: z.enum(['stop', 'limit', 'cap']).optional(), createdAt: z.number(), from: z.string().max(300).optional() });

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
    nameSource: true, model: true, effort: true, ultracode: true, permissionMode: true, worktree: true,
    parentId: true, origin: true, entrypoint: true, createdAt: true, totalCostUsd: true,
  }).partial().default({}),
  /** Every period it was Battuta's, the last one ending at `at`. */
  custody: z.array(z.object({ from: z.number(), to: z.number() })).default([]),
});
export type HandedOut = z.infer<typeof HandedOutSchema>;

/**
 * What Battuta keeps of an outside session (spec 4.2: «las de fuera, solo lo que Battuta les añade»):
 * archived, and when (spec 6.5). It cannot close another app's session, so archiving
 * only hides it; new activity in its transcript brings it back.
 */
export const OutsideArchivedSchema = z.object({ at: z.number(), projectPath: z.string().optional() });
export type OutsideArchived = z.infer<typeof OutsideArchivedSchema>;

export const SessionsFileSchema = z.object({
  version: z.literal(1),
  /** Validated one by one on load, so a bad record is skipped instead of losing the file. */
  sessions: z.array(z.unknown()),
  /**
   * "Al acabar" and held messages, per session: they survive a restart (spec 6.7). Validated item by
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
   * Outside sessions the person archived (spec 4.2 and 6.5), by id: `at` is when, so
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
});
export type SessionsFile = z.infer<typeof SessionsFileSchema>;
/**
 * The shapes of its parts, checked one by one on load (Fable): a part that does not fit is
 * kept aside as it was, never the reason the whole file is set aside.
 */
export const SessionsFileParts = {
  queues: z.record(z.string(), z.unknown()),
  handedOut: z.record(z.string(), z.unknown()),
  outsideArchived: z.record(z.string(), z.unknown()),
  broken: z.array(z.unknown()),
  damaged: z.object({ copy: z.string(), at: z.number() }),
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
