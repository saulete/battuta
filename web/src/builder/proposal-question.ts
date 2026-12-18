import { signal } from '@preact/signals';
import { askConfirm } from '../confirm.ts';
import { t } from '../store.ts';

/**
 * «¿Reemplazar el borrador?» for a proposal, the same in a routine's, a recipe's and a skill's draft.
 * «Reemplazar» applies it; «Cancelar» is the person's «no» (the panel keeps it as declined); closed
 * without an answer (Esc, a click outside, dropped from a full queue) nothing is kept, and the tab
 * offers it with «Aplicarla» and asks again on the next visit.
 */

/** Proposals being asked about now: never asked twice at once. */
const asking = new Set<string>();
/** Proposals whose question was closed without an answer in this visit: the tab offers them. */
const unanswered = new Set<string>();
/** Bumped when a question opens or closes, so the panels draw the offer again. */
export const proposalQuestions = signal(0);
const changed = () => { proposalQuestions.value += 1; };

export const isAsking = (id: string): boolean => asking.has(id);
export const leftUnanswered = (id: string): boolean => unanswered.has(id);

export function askAboutProposal(o: { id: string; mine: string; theirs: string; onYes: () => void; onNo: () => void }): void {
  if (asking.has(o.id)) return;
  const tr = t.value;
  asking.add(o.id);
  unanswered.delete(o.id);
  changed();
  const done = () => { asking.delete(o.id); changed(); };
  askConfirm({
    title: tr('builder.automate.replaceTitle'),
    body: tr('builder.automate.replaceBody', { mine: o.mine.trim() || tr('builder.automate.untitled'), theirs: o.theirs.trim() || tr('builder.automate.untitled') }),
    action: tr('builder.automate.replace'),
    onYes: () => { done(); o.onYes(); },
    onNo: () => { done(); o.onNo(); },
    onDismiss: () => { unanswered.add(o.id); done(); },
  });
}

/** A new visit (a test): nothing being asked, nothing left unanswered. */
export function resetProposalQuestions(): void {
  asking.clear();
  unanswered.clear();
  changed();
}
