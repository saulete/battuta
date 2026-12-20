import { z } from 'zod';

/**
 * The mark a run took before «Arreglarla»: «Todo bien» or «Hay algo mal», with what failed. The page
 * no longer shows it, and it is kept so that old runs do not lose what the person wrote.
 */
export const RunMarkSchema = z.object({
  verdict: z.enum(['ok', 'bad']),
  note: z.string().trim().max(2000).optional(),
  at: z.number(),
});
export type RunMark = z.infer<typeof RunMarkSchema>;

/**
 * A routine's run, as it is kept in `routines.json`: what it did, what it left, where it ran and
 * how it ended. It lives apart from the routines so a change to how a run is marked does not make
 * the file that schedules them bigger.
 */
export const NOTIFY = ['problems', 'files', 'always'] as const;
export const NotifySchema = z.enum(NOTIFY);
export type Notify = z.infer<typeof NotifySchema>;

export const RunSchema = z.object({
  id: z.string(),
  routineId: z.string(),
  at: z.number(),
  /** `skipped`: due while the run before was still going; one row per streak. */
  status: z.enum(['running', 'ok', 'failed', 'asked', 'skipped']),
  recovered: z.boolean().default(false),
  /** The clock started it, on time or recovered; absent for «Lanzar ahora» and runs from before. Its failure is told once (spec 6). */
  byClock: z.boolean().optional(),
  sessionId: z.string().optional(),
  logPath: z.string().optional(),
  exitCode: z.number().nullable().optional(),
  durationMs: z.number().optional(),
  /** Why it failed when there is no log or chat to say it (it could not start, Battuta restarted). */
  error: z.string().max(2000).optional(),
  /** The run's card was dismissed («Listo») or opened. */
  seen: z.boolean().default(false),
  /** The person's old mark: kept as it was, no longer shown. Absent in runs from before it. */
  mark: RunMarkSchema.optional(),
  /** «Arreglarla»: the session that looks at this run to find the cause and propose the change. */
  fix: z.object({ sessionId: z.string().min(1).max(80), at: z.number() }).optional(),
  /**
   * The routine's «Al terminar» when the run ended: a later change of the setting holds for the runs
   * that end after it, never for those that already ended. Absent while it goes.
   */
  notify: NotifySchema.optional(),
  /** Set aside from Te toca's «Para ver» to «Para luego»; «Ya está» takes it out, seen. */
  later: z.boolean().optional(),
  /** The worktree it ran in, when the routine runs in a new one each time (spec 6 «Dónde»). */
  worktree: z.string().optional(),
  /** The project it ran in: the routine may move to another afterwards (spec 6), its runs' files stay there. Absent in runs from before. */
  projectPath: z.string().max(4096).optional(),
  /**
   * «Lo que dejó»: the files it left, relative to the folder it ran in (the project, or
   * its worktree), newest first. Absent in runs from before, or not looked at yet: nothing.
   */
  files: z.array(z.object({ path: z.string().max(4096), at: z.number() })).optional(),
  /** The walk stopped at its limits (a big or synced folder): the list may miss something. */
  filesPartial: z.boolean().optional(),
  /** «Lo que dijo»: a script's last log lines, an AI run's last message. */
  said: z.string().max(2000).optional(),
  /**
   * When its window starts, if not at `at`: after its worktree was made, so the checkout's files are
   * not «left». Kept with the run, so a restart in the middle of an AI run still knows it.
   */
  windowStart: z.number().optional(),
  /** A skipped row: how many times in a row, the last one, and the run that was still going. */
  skipped: z.number().int().min(1).optional(),
  lastSkipAt: z.number().optional(),
  skippedFor: z.string().optional(),
  /** That run's session, for the row's link (an AI run). */
  skippedSession: z.string().optional(),
  /** A recipe's run that did not start: what its form needs and the routine does not have. */
  missing: z.array(z.string().max(200)).max(50).optional(),
});
export type Run = z.infer<typeof RunSchema>;

/**
 * On disk, «si deja algo nuevo» is `notify: 'problems'` plus `notifyFiles: true`: an older version,
 * which knows only the first two values, keeps running the routine «solo si falla o pregunta» and
 * drops the mark, instead of setting the routine aside.
 */
export const notifyToDisk = <T extends { notify?: Notify }>(x: T): T | (Omit<T, 'notify'> & { notify: 'problems'; notifyFiles: true }) =>
  (x.notify === 'files' ? { ...x, notify: 'problems', notifyFiles: true } : x);
export const notifyFromDisk = (x: unknown): unknown => {
  if (!x || typeof x !== 'object') return x;
  const { notifyFiles, ...rest } = x as Record<string, unknown>;
  return notifyFiles === true && rest.notify === 'problems' ? { ...rest, notify: 'files' } : rest;
};
/** A proposal as written: the same for its draft. */
export const proposalFromDisk = (x: unknown): unknown => (x && typeof x === 'object' ? { ...(x as Record<string, unknown>), draft: notifyFromDisk((x as { draft?: unknown }).draft) } : x);
