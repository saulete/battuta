import type { RoutineDraft } from './chat.ts';
import type { RoutineView, SkillDraft } from './api.ts';
import { savedAssistant } from './assistants.ts';

/**
 * Whether a proposal still asks for something (spec 6): a routine it would create may already be
 * there, and a change may be applied whole or in part by another way. Worked out from what the page
 * has — the draft, the routines and the skill or recipe as it was when the proposal was checked —
 * so a proposal kept on disk is judged again when it comes back, and nothing is written for it.
 */

/** What a routine's proposal still lacks: the card names them with the words of its own fields. */
export type RoutineMissing = 'kind' | 'name' | 'schedule' | 'prompt' | 'command' | 'notify' | 'missed' | 'model' | 'effort' | 'permissionMode' | 'where' | 'assistant' | 'recipe';
/** What a skill's or recipe's change still lacks, by the parts its card shows. */
export type PieceMissing = 'title' | 'description' | 'instructions' | 'fields' | 'needsFiles';
export interface Staleness<T extends string> {
  state: 'exists' | 'applied' | 'partial';
  missing: T[];
  /** `exists`: the routine already there, and whether it has the same name or does the same work. */
  existing?: { id: string; by: 'name' | 'work' };
}

/** A proposal nobody has to answer any more: what it asked for is there, whole. */
export const isObsolete = (s: Staleness<string> | null): boolean => s?.state === 'exists' || s?.state === 'applied';

/** A value as text, with the keys in an order of their own: two forms of the same data compare equal. */
const canonical = (v: unknown): unknown => Array.isArray(v)
  ? v.map(canonical)
  : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])]))
    : v;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const sameList = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => a?.length === b?.length && (a ?? []).every((x, i) => x === b?.[i]);

/** What a routine does when it runs: the same order, the same prompt or the same recipe. */
const sameWork = (draft: RoutineDraft, r: RoutineView): boolean => draft.kind !== r.kind
  ? false
  : draft.kind === 'script'
    ? sameList(draft.command, r.command)
    : draft.recipe !== undefined || r.recipe !== undefined
      ? same(draft.recipe, r.recipe)
      : (draft.prompt ?? '').trim() === (r.prompt ?? '').trim();

/**
 * A routine's proposal: `exists` when one just like it is already there (same name in the same
 * project, or the same order and schedule); a change is `applied` when nothing it says differs from
 * its routine, and `partial` with the fields that still do. Null when there is nothing to say.
 */
export function routineStaleness(draft: RoutineDraft, routines: readonly RoutineView[], projectPath: string): Staleness<RoutineMissing> | null {
  if (draft.replaces) {
    const r = routines.find((x) => x.id === draft.replaces);
    if (!r) return null;
    const missing: RoutineMissing[] = [];
    if (draft.kind !== r.kind) missing.push('kind');
    if (draft.name.trim() !== r.name) missing.push('name');
    if (draft.schedule !== r.schedule) missing.push('schedule');
    if (draft.kind === 'ai' && draft.recipe === undefined && draft.prompt !== undefined && draft.prompt.trim() !== (r.prompt ?? '').trim()) missing.push('prompt');
    if (draft.kind === 'script' && draft.command !== undefined && !sameList(draft.command, r.command)) missing.push('command');
    if (draft.notify !== undefined && draft.notify !== r.notify) missing.push('notify');
    if (draft.missed !== undefined && draft.missed !== r.missed) missing.push('missed');
    if (draft.model !== undefined && draft.model !== r.model) missing.push('model');
    if (draft.effort !== undefined && draft.effort !== r.effort) missing.push('effort');
    if (draft.permissionMode !== undefined && draft.permissionMode !== r.permissionMode) missing.push('permissionMode');
    if (draft.where !== undefined && draft.where !== (r.where ?? 'main')) missing.push('where');
    if (draft.assistant !== undefined && draft.assistant !== savedAssistant(r.assistant)) missing.push('assistant');
    // A recipe it brings, or one its routine has: both must be the same, or accepting it would change it.
    if ((draft.recipe !== undefined || r.recipe !== undefined) && !same(draft.recipe, r.recipe)) missing.push('recipe');
    return { state: missing.length ? 'partial' : 'applied', missing };
  }
  const sameName = routines.find((r) => r.projectPath === projectPath && r.name === draft.name.trim());
  if (sameName) return { state: 'exists', missing: [], existing: { id: sameName.id, by: 'name' } };
  const sameJob = routines.find((r) => r.projectPath === projectPath && r.schedule === draft.schedule && sameWork(draft, r));
  if (sameJob) return { state: 'exists', missing: [], existing: { id: sameJob.id, by: 'work' } };
  return null;
}

/**
 * A skill's or recipe's change: `applied` when the piece already has what the draft asks for, and
 * `partial` with the parts that still differ. The model switch is left out: the snapshot the check
 * keeps of the piece does not carry it, so nothing can be said about it here.
 */
export function pieceStaleness(draft: SkillDraft): Staleness<PieceMissing> | null {
  const before = draft.before;
  if (!draft.replaces || !before) return null;
  const missing: PieceMissing[] = [];
  if (draft.description.trim() !== before.description.trim()) missing.push('description');
  if (draft.instructions.trim() !== before.instructions.trim()) missing.push('instructions');
  if (draft.recipe) {
    if (!before.recipe) missing.push('title', 'fields', 'needsFiles');
    else {
      if ((draft.recipe.title ?? '') !== (before.recipe.title ?? '')) missing.push('title');
      if (!same(draft.recipe.fields, before.recipe.fields)) missing.push('fields');
      if (draft.recipe.needsFiles !== before.recipe.needsFiles) missing.push('needsFiles');
    }
  }
  return { state: missing.length ? 'partial' : 'applied', missing };
}
