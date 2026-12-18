/** The label and the reason a thread shows: pure rules over its marks. */
import type { MailThreadRow } from '../../../shared/mail.ts';
import { mailLabelOf, type MailReason } from '../../../shared/mail-labels.ts';

/**
 * The short reason of an important thread: the model, with the person's criteria, or a
 * correction of theirs. Anything else is a rule whose reason is in its category.
 */
export function importantReason(mark: { data: Record<string, unknown> }, corrections: Set<string>): MailReason | null {
  // A move of the person's own is what the row says, even when a rule or a model had a say before;
  // the rule's warning about the sender is not lost.
  if (mark.data.manual === true) {
    if (mark.data.category === 'blocked') return 'moved-blocked';
    if (mark.data.category === 'auth') return 'moved-unverified';
    return 'moved';
  }
  const why = mark.data.reason;
  if (why === 'written' || why === 'thread-replied' || why === 'thread-important') return why;
  const model = mark.data.model;
  if (typeof model === 'string' && model.trim()) return 'criteria';
  const from = String(mark.data.from ?? '').trim().toLowerCase();
  return from && corrections.has(from) ? 'moved' : null;
}

/** The saved reason of a review row, in the codes the screen words. */
export function reviewReasonOf(reason: unknown): 'doubtful' | 'budget' | 'unpriced' | 'failed' | 'key' {
  const value = String(reason ?? '');
  return value === 'budget' || value === 'unpriced' || value === 'failed' || value === 'key'
    ? value
    : 'doubtful';
}

/** The newest manual label in a thread: it decides the row even when a later message arrived. */
export function manualOf<T extends { data: Record<string, unknown> }>(marks: T[]): T | null {
  let best: T | null = null;
  let when = -1;
  for (const mark of marks) {
    const label = mark.data.manualLabel;
    if (label !== 'important' && label !== 'normal' && label !== 'bulletin' && label !== 'spam') continue;
    const at = Number(mark.data.movedAt ?? 0);
    if (!best || at > when) { best = mark; when = at; }
  }
  return best;
}

/** The label of a thread: the latest Spam first, then the person's manual label, then the rest. */
export function shownOf<T extends { data: Record<string, unknown> }>(
  latest: T | null,
  marks: T[],
  corrections: Set<string>,
): { label: MailThreadRow['label']; reason: MailReason | null; important: boolean } {
  const latestLabel = mailLabelOf(latest?.data.category);
  const latestManual = typeof latest?.data.manualLabel === 'string'
    && (latest.data.manualLabel === 'important' || latest.data.manualLabel === 'normal' || latest.data.manualLabel === 'bulletin' || latest.data.manualLabel === 'spam');
  // A later unverified or blocked message is what the person sees, even in a thread moved by
  // hand: the warning is not hidden behind the manual label. The moved message itself keeps it.
  if (latestLabel.label === 'spam' && !latestManual) return { ...latestLabel, important: false };
  const manual = manualOf(marks);
  if (manual) {
    const view = mailLabelOf(manual.data.category, manual.data.manualLabel);
    return { ...view, important: view.label === 'important' };
  }
  if (latestLabel.label === 'spam') return { ...latestLabel, important: false };
  // An important message anywhere in the thread still wins over a later doubt or an expired row.
  const important = marks.find((mark) => mark.data.important === true) ?? null;
  if (important) return { label: 'important', reason: importantReason(important, corrections), important: true };
  const normalWhy = latest?.data.reason;
  if (latestLabel.label === 'normal'
    && (normalWhy === 'unreviewed' || normalWhy === 'doubtful' || normalWhy === 'failed' || normalWhy === 'key' || normalWhy === 'unpriced')) {
    return { label: 'normal', reason: normalWhy, important: false };
  }
  return { ...latestLabel, important: false };
}
