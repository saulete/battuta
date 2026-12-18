import type { RoutineDraftState } from '../routine-draft.ts';
import type { SkillFormState } from '../components/SkillForm.tsx';

/**
 * The rules of an «Automatizar» draft, one piece for its three kinds (routine, recipe, skill): the
 * routine's panel and the recipe's or skill's panel both decide by these, never by copies of their own.
 *
 * When a proposal fills the form by itself (spec 6, U8; decision 5), only the person's own work holds
 * it back:
 * - a value the page sets (a default, the option already chosen clicked again) is never an edit;
 * - a form with nothing written by the person never holds a proposal back, whatever is marked touched,
 *   and one marked dealt with but never applied over such a form fills it again;
 * - what decides is whether this very proposal was dealt with (`appliedFrom`, `handled`, `declined`),
 *   never whether it is older or newer than the form.
 *
 * And «Probar» goes only when the form can be tried; when not, it says the first reason.
 */

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The fields of a change that really change the form: only those count as touched by the person. */
export function editedFields<T extends object>(form: T, patch: Partial<T>): string[] {
  return Object.keys(patch).filter((k) => !same((form as Record<string, unknown>)[k], (patch as Record<string, unknown>)[k]));
}

/** The fields touched by hand after a change: the ones before plus those it really changed (at most 20). */
export const touchedAfter = (touched: string[] | undefined, edited: string[]): string[] => [...new Set([...(touched ?? []), ...edited])].slice(-20);

/** A routine form holds something written: a name, what it does, its recipe and data, its order, its time. */
export function ownRoutineContent(d: RoutineDraftState): boolean {
  return !!d.name.trim() || !!d.prompt.trim() || !!d.recipe || Object.keys(d.values ?? {}).length > 0
    || (d.attachments ?? []).length > 0 || !!d.indications?.trim() || !!d.command?.length || !!d.schedule.trim();
}

/** A recipe's or skill's form holds something written. */
export function ownPieceContent(f: SkillFormState): boolean {
  return !!f.name.trim() || !!f.title.trim() || !!f.description.trim() || !!f.instructions.trim() || f.fields.length > 0;
}

/** What a draft of any kind keeps about its proposals. */
export interface ProposalMarks {
  appliedFrom?: string | undefined;
  handled?: string | undefined;
  declined?: string[] | undefined;
  touched?: string[] | undefined;
}

/**
 * What a proposal does on reaching the tab: nothing (this one was dealt with), fill the form, or ask
 * first naming both. `content`: the form holds something of the person's. `sameName`: it is the same
 * routine or piece the form names (a refinement). `otherKind`: a proposal of another kind than the
 * draft's; it replaces the draft unasked only when the draft holds nothing (no hand work, nothing
 * applied, not a change of something saved).
 */
export function proposalStep(marks: ProposalMarks, id: string, o: ProposalFit): 'skip' | 'apply' | 'ask' {
  // Applied, or the person said no to it («Cancelar» to the question, or «Deshacer»): an explicit act
  // of the person rules, so it is never applied by itself again (it is offered: `offerStep`).
  if (marks.appliedFrom === id || (marks.declined ?? []).includes(id)) return 'skip';
  // Marked as dealt with but neither applied nor declined, over a draft with nothing of the person's: a
  // state an earlier tab could leave (a default written over the applied form from a stale copy).
  // There is nothing of theirs to keep, so the proposal fills the form again; the same for both kinds.
  if (holdsNothing(marks, o)) return 'apply';
  if (marks.handled === id) return 'skip';
  return fitStep(marks, o);
}

/** How a proposal fits the draft, whatever was decided about it before. */
export interface ProposalFit {
  /** The form holds something of the person's. */
  content: boolean;
  /** It is the same routine or piece the form names (a refinement): `sameName`. */
  sameName?: boolean;
  /** A proposal of another kind than the draft's; `fixed`: the draft is a change of something saved. */
  otherKind?: { fixed: boolean };
}

/**
 * The draft holds nothing a proposal would replace: no hand work and, for a proposal of another kind,
 * nothing applied and not a change of something saved.
 */
function holdsNothing(marks: ProposalMarks, o: ProposalFit): boolean {
  const byHand = (marks.touched ?? []).length > 0 && o.content;
  return o.otherKind ? !byHand && !marks.appliedFrom && !o.otherKind.fixed : !o.content;
}

/** Fill it, or ask first: the person's hand work is never replaced unasked, a refinement always is. */
function fitStep(marks: ProposalMarks, o: ProposalFit): 'apply' | 'ask' {
  if (holdsNothing(marks, o)) return 'apply';
  if (o.otherKind) return 'ask';
  const byHand = (marks.touched ?? []).length > 0 && o.content;
  return !byHand || o.sameName ? 'apply' : 'ask';
}

/** The same routine or piece by its name, for the three kinds: trimmed, and capitals aside. */
export function sameName(a: string, b: string): boolean {
  const x = a.trim().toLocaleLowerCase();
  return !!x && x === b.trim().toLocaleLowerCase();
}

/**
 * A proposal waiting that the tab will not apply by itself and is not asking about now (declined,
 * also by a «Cancelar» by mistake; dealt with but not applied; or its question closed without an
 * answer): the tab offers it with «Aplicarla». What the click does: fill the form, or ask first when
 * it would replace the person's hand work, as on arrival. Null: nothing to offer.
 */
export function offerFor(marks: ProposalMarks, id: string, o: ProposalFit, now: { asking: boolean; unanswered: boolean }): 'apply' | 'ask' | null {
  if (now.asking || marks.appliedFrom === id) return null;
  return proposalStep(marks, id, o) === 'skip' || now.unanswered ? fitStep(marks, o) : null;
}

/** The marks after applying a proposal: it is applied and dealt with, and no longer declined. */
export function appliedMarks(marks: ProposalMarks, id: string): Required<Pick<ProposalMarks, 'appliedFrom' | 'handled' | 'touched'>> & { declined?: string[] } {
  const declined = (marks.declined ?? []).filter((x) => x !== id);
  return { appliedFrom: id, handled: id, touched: [], ...(declined.length ? { declined } : {}) };
}

/** The marks after the person's «No» to a proposal (or «Deshacer» of it): dealt with and declined. */
export function declinedMarks(marks: ProposalMarks, id: string): { handled: string; declined: string[] } {
  return { handled: id, declined: [...(marks.declined ?? []).filter((x) => x !== id), id].slice(-20) };
}

/** What a draft's form saved on the server says about its proposals (the page's own `page` record). */
export interface PageMarks { appliedFrom?: string | undefined; handled?: string | undefined; declined?: string[] | undefined }

/**
 * Another tab or device dealt with the proposal waiting now and this tab has not: this tab takes the
 * server's form and marks instead of its own copy, so a copy from before can never write over that
 * decision (a «no» or a default from a stale tab over a proposal applied elsewhere).
 */
export function dealtElsewhere(local: ProposalMarks, page: PageMarks | null | undefined, proposalId: string | undefined): boolean {
  if (!page || !proposalId) return false;
  const dealtThere = page.appliedFrom === proposalId || page.handled === proposalId || (page.declined ?? []).includes(proposalId);
  const dealtHere = local.appliedFrom === proposalId || local.handled === proposalId || (local.declined ?? []).includes(proposalId);
  return dealtThere && !dealtHere;
}

/** A routine's proposal in a routine's draft. */
export function routineProposalStep(d: RoutineDraftState, p: { id: string; draft: { name: string } }): 'skip' | 'apply' | 'ask' {
  return proposalStep(d, p.id, { content: ownRoutineContent(d), sameName: sameName(d.name, p.draft.name) });
}

/** Why «Probar» cannot go now, as the panel words it; null when it can. */
export type TryBlock =
  | { why: 'sends' } | { why: 'not-applied' } | { why: 'no-command' }
  | { why: 'problems'; problems: string[] }
  | { why: 'missing'; list: string[] }
  | { why: 'task' }
  | { why: 'assistant' } | { why: 'unready'; assistant: string } | { why: 'live' } | { why: 'locked' } | { why: 'archived' };

/**
 * The first reason «Probar» cannot go, for any kind (routine, recipe, skill): a script whose order
 * sends or publishes something (never tried), a script proposal not applied in the form (or declined:
 * only what the form shows runs, as «Guardar» saves it), a script with no order to try (the server
 * alone names what runs), what «Crear» also asks for (the form's problems, or its missing fields), the
 * trial's own data (a recipe's values and files, a skill's example task), then no assistant, a trial
 * running, the form locked, the session archived.
 */
export function tryBlock(x: {
  sends?: boolean; notApplied?: boolean; noCommand?: boolean; problems?: string[]; missing?: string[]; task?: boolean;
  assistant: boolean;
  /** The name of the assistant chosen for the trial when it is not ready here (others are). */
  unready?: string;
  liveTrial: boolean; locked: boolean; archived: boolean;
}): TryBlock | null {
  if (x.sends) return { why: 'sends' };
  if (x.notApplied) return { why: 'not-applied' };
  if (x.noCommand) return { why: 'no-command' };
  if (x.problems?.length) return { why: 'problems', problems: x.problems };
  if (x.missing?.length) return { why: 'missing', list: x.missing };
  if (x.task) return { why: 'task' };
  if (!x.assistant) return { why: 'assistant' };
  if (x.unready) return { why: 'unready', assistant: x.unready };
  if (x.liveTrial) return { why: 'live' };
  if (x.locked) return { why: 'locked' };
  if (x.archived) return { why: 'archived' };
  return null;
}
