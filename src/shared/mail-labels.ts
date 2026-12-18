/**
 * The labels the inbox shows, and the one place that translates the categories the rules save into
 * them. Archived and discarded are what the person does with a message, not labels either.
 *
 * The category stays a text in `mail.marks`, so a later version can add its own labels without
 * changing what this one stores.
 */
export type MailLabel = 'important' | 'normal' | 'bulletin' | 'spam';

/** The four labels, in the order the screen names them. */
export const mailLabels: readonly MailLabel[] = ['important', 'normal', 'bulletin', 'spam'];

/**
 * The stored categories that end up under each label, for a filter that must read the mailbox and
 * not only its newest marks. «Important» is absent on purpose: any important mark decides it, so its
 * query cannot keep only the important ones.
 */
export const MAIL_CATEGORIES_OF_LABEL: Record<Exclude<MailLabel, 'important'>, readonly string[]> = {
  normal: ['normal', 'notice', 'reply', 'bounce', 'self', 'imported'],
  bulletin: ['list', 'bulletin-manual', 'service', 'auto'],
  spam: ['spam', 'spam-manual', 'auth', 'blocked'],
};

/** Why a rule put a message where it is, or who decided it; the screen words it, never the code. */
export type MailReason =
  | 'criteria'
  | 'moved'
  | 'moved-unverified'
  | 'moved-blocked'
  | 'doubtful'
  | 'budget'
  | 'unpriced'
  | 'failed'
  | 'key'
  | 'unreviewed'
  | 'list'
  | 'service'
  | 'reply'
  | 'bounce'
  | 'automatic'
  | 'server-spam'
  | 'unverified'
  | 'blocked'
  | 'own'
  | 'imported'
  | 'written'
  | 'thread-replied'
  | 'thread-important';

export interface MailLabelView {
  label: MailLabel;
  /** Who decided it and why, when it is known; null when there is no short reason to show. */
  reason: MailReason | null;
}

const VIEWS: Record<string, MailLabelView> = {
  important: { label: 'important', reason: null },
  normal: { label: 'normal', reason: null },
  /** It waits in «Por revisar»; the block uses the reason, the regular list does not show it. */
  review: { label: 'normal', reason: 'doubtful' },
  list: { label: 'bulletin', reason: 'list' },
  /** The person moved it to Boletín: not a mailing list, and the row says so. */
  'bulletin-manual': { label: 'bulletin', reason: 'moved' },
  notice: { label: 'normal', reason: 'service' },
  /** The service-notice switch off: it is a bulletin, and its reason is not a mailing list. */
  service: { label: 'bulletin', reason: 'service' },
  reply: { label: 'normal', reason: 'reply' },
  bounce: { label: 'normal', reason: 'bounce' },
  spam: { label: 'spam', reason: 'server-spam' },
  /** The person's own «Es spam»: it labels, and a later step moves it to the folder after undo. */
  'spam-manual': { label: 'spam', reason: 'moved' },
  auth: { label: 'spam', reason: 'unverified' },
  blocked: { label: 'spam', reason: 'blocked' },
  self: { label: 'normal', reason: 'own' },
  imported: { label: 'normal', reason: 'imported' },
  /** Written by a version before «automático» was split; it was a bulletin then and stays one. */
  auto: { label: 'bulletin', reason: 'automatic' },
};

/**
 * The label and reason of a saved category, and of the label the person put by hand. A category
 * this version does not know is normal, never important: a future label must not make an old screen
 * treat a message as urgent. A manual label wins over the category, but the category's warning
 * (`auth`, `blocked`) stays with it: the person decided the label, not that the sender is verified.
 */
export function mailLabelOf(category: unknown, manualLabel?: unknown): MailLabelView {
  const manual = manualLabel === 'important' || manualLabel === 'normal' || manualLabel === 'bulletin' || manualLabel === 'spam'
    ? manualLabel
    : null;
  if (!manual) return VIEWS[typeof category === 'string' ? category : ''] ?? { label: 'normal', reason: null };
  const reason: MailReason = category === 'auth' ? 'moved-unverified' : category === 'blocked' ? 'moved-blocked' : 'moved';
  return { label: manual, reason };
}
