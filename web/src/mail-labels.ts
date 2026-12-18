import type { Key } from '../../src/shared/i18n/t.ts';
import type { MailLabel, MailReason } from '../../src/shared/mail-labels.ts';

/** The one place the page turns a label or a reason code into words; the server never sends text. */
export const MAIL_LABEL_KEY: Record<MailLabel, Key> = {
  important: 'mail.important',
  normal: 'mail.labelNormal',
  bulletin: 'mail.labelBulletin',
  spam: 'mail.labelSpam',
};

/** The short reason beside the label of a row. */
export const MAIL_WHY_KEY: Record<MailReason, Key> = {
  criteria: 'mail.why.criteria',
  moved: 'mail.why.moved',
  'moved-unverified': 'mail.why.moved-unverified',
  'moved-blocked': 'mail.why.moved-blocked',
  doubtful: 'mail.why.doubtful',
  budget: 'mail.why.budget',
  unpriced: 'mail.why.unpriced',
  failed: 'mail.why.failed',
  key: 'mail.why.key',
  unreviewed: 'mail.why.unreviewed',
  list: 'mail.why.list',
  service: 'mail.why.service',
  reply: 'mail.why.reply',
  bounce: 'mail.why.bounce',
  automatic: 'mail.why.automatic',
  'server-spam': 'mail.why.server-spam',
  unverified: 'mail.why.unverified',
  blocked: 'mail.why.blocked',
  own: 'mail.why.own',
  imported: 'mail.why.imported',
  written: 'mail.why.written',
  'thread-replied': 'mail.why.thread-replied',
  'thread-important': 'mail.why.thread-important',
};

/** The full sentence of the reader, with who decided it and why. */
export const MAIL_BECAUSE_KEY: Record<MailReason, Key> = {
  criteria: 'mail.because.criteria',
  moved: 'mail.because.moved',
  'moved-unverified': 'mail.because.moved-unverified',
  'moved-blocked': 'mail.because.moved-blocked',
  doubtful: 'mail.because.doubtful',
  budget: 'mail.because.budget',
  unpriced: 'mail.because.unpriced',
  failed: 'mail.because.failed',
  key: 'mail.because.key',
  unreviewed: 'mail.because.unreviewed',
  list: 'mail.because.list',
  service: 'mail.because.service',
  reply: 'mail.because.reply',
  bounce: 'mail.because.bounce',
  automatic: 'mail.because.automatic',
  'server-spam': 'mail.because.server-spam',
  unverified: 'mail.because.unverified',
  blocked: 'mail.because.blocked',
  own: 'mail.because.own',
  imported: 'mail.because.imported',
  written: 'mail.because.written',
  'thread-replied': 'mail.because.thread-replied',
  'thread-important': 'mail.because.thread-important',
};

/** The reader's sentence when there is no short reason: a plain «It is in …». */
export function mailBecauseKey(label: MailLabel, reason: MailReason | null): Key {
  // A service notice that stayed a bulletin says so without claiming to be Normal.
  if (reason === 'service' && label === 'bulletin') return 'mail.because.service-bulletin';
  // A person's own move can end in any label, not only in Importante.
  if (reason === 'moved' && label === 'spam') return 'mail.because.moved-spam';
  if (reason === 'moved' && label === 'bulletin') return 'mail.because.moved-bulletin';
  if (reason === 'moved' && label === 'normal') return 'mail.because.moved-normal';
  if (reason === 'moved-unverified' || reason === 'moved-blocked') return MAIL_BECAUSE_KEY[reason];
  if (reason) return MAIL_BECAUSE_KEY[reason];
  switch (label) {
    case 'important': return 'mail.because.important';
    case 'normal': return 'mail.because.normal';
    case 'spam': return 'mail.because.spam';
    case 'bulletin': return 'mail.because.bulletin';
  }
}
