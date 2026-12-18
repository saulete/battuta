import { z } from 'zod';

/** Why a worktree stayed after its daughter closed. */
const TeamWorktreeReason = z.enum(['changes', 'unmerged', 'changes-and-unmerged']);

/** One answer a coordinator gave for a daughter, as team.json keeps it (never the request's text). */
export const TeamAnswerSchema = z.object({
  ask: z.string().max(200),
  kind: z.enum(['permission', 'question', 'plan']),
  what: z.string().max(500),
  option: z.string().max(500),
  by: z.object({ id: z.string().max(200), name: z.string().max(200) }),
  bypass: z.boolean(),
  at: z.number(),
  /** How many calls one grouped line stands for (what trust let through). */
  count: z.number().int().min(1).max(1_000_000).optional(),
});
/** A daughter closed or archived by its coordinator: who, when, and the worktree the rule kept. */
export const TeamActionSchema = z.object({
  action: z.enum(['closed', 'archived']),
  by: z.object({ id: z.string().max(200), name: z.string().max(200) }),
  at: z.number(),
  worktree: z.object({ reason: TeamWorktreeReason, changed: z.number(), ahead: z.number() }).optional(),
});
/** What team.json keeps of one session: its switch and, as a daughter, what was answered or done to it. */
export const TeamEntrySchema = z.object({
  enabled: z.boolean().optional(),
  stoppedAt: z.number().nullable().optional(),
  answers: z.array(TeamAnswerSchema).max(200).optional(),
  actions: z.array(TeamActionSchema).max(200).optional(),
});
export const TeamFileSchema = z.object({
  version: z.literal(1),
  sessions: z.record(z.string().max(200), TeamEntrySchema).default({}),
});
export type TeamEntry = z.infer<typeof TeamEntrySchema>;
export type TeamFile = z.infer<typeof TeamFileSchema>;
