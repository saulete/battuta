import type { z } from 'zod';
import { parseCron } from '../shared/cron.ts';
import { DraftSchema, type Routine } from './routine-schema.ts';

/**
 * Everything a routine's proposal is checked by, without keeping it (spec 6): `propose_routine`'s card
 * and the builder's chat, which uses the same checks before it writes the draft into its link. The
 * routines it may change, whether «Saltarse los permisos» is allowed and where a routine may never be
 * are the caller's (core/routines.ts).
 */
export interface DraftChecks {
  routines: readonly Routine[];
  allowBypass?: (() => boolean) | undefined;
  placeForbidden?: ((projectPath: string) => Promise<boolean>) | undefined;
}

/** The proposal as the routines take it, or why not (a code the session is told in words). */
export async function checkDraft(c: DraftChecks, projectPath: string, input: unknown): Promise<z.infer<typeof DraftSchema> | string> {
  const p = DraftSchema.safeParse(input);
  if (!p.success) return 'invalid';
  const d = p.data;
  if (!parseCron(d.schedule)) return 'bad-schedule';
  if (d.kind === 'ai' && !d.prompt?.trim() && !d.recipe) return 'needs-prompt';
  if (d.kind === 'script' && d.recipe) return 'invalid';
  if (d.kind === 'script' && !d.command?.length) return 'needs-command';
  // A flow: its folder, and nothing of the other kinds (it runs its stored copy, in main).
  if ((d.kind === 'flow') !== (d.flujo !== undefined)) return d.kind === 'flow' ? 'needs-flow' : 'invalid';
  if (d.kind === 'flow' && (d.prompt || d.command || d.recipe || d.where === 'worktree' || d.projectPath)) return 'invalid';
  // Only a change moves a routine: a move names the routine it moves.
  if (d.projectPath && !d.replaces) return 'move-needs-routine';
  if (d.permissionMode === 'bypassPermissions' && !c.allowBypass?.()) return 'bypass-off';
  // A session changes only a routine of its own project.
  const target = d.replaces ? c.routines.find((r) => r.id === d.replaces && r.projectPath === projectPath) : undefined;
  if (d.replaces && !target) return 'unknown-routine';
  // A routine with steps changes only into another flow, and a flow never takes an AI or script routine's
  // place through a change: that is `converts`, which leaves the old one paused and can be undone.
  if (target && (target.kind === 'flow') !== (d.kind === 'flow')) return d.kind === 'flow' ? 'flow-replaces' : 'replaces-flow';
  // Never a routine in a forbidden place: the session is told now, not at «Crear».
  if (await c.placeForbidden?.(projectPath) || (d.projectPath && await c.placeForbidden?.(d.projectPath))) return 'forbidden';
  return d;
}
