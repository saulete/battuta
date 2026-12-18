import type { MailAccountReason, MailSyncLine } from '../../src/shared/mail.ts';
import type { Key } from '../../src/shared/i18n/t.ts';

/**
 * One account's reason in plain words, the same in the inbox and in Ajustes › Correo: a title with
 * the account's name, a hint, a short chip and the way out. Never «missing password» when the
 * server refused one that is stored.
 */
export type MailReasonAction = 'password' | 'review' | 'retry' | 'sign-in' | 'to-imap';
export interface MailReasonText { title: Key; hint: Key | null; chip: Key; action: MailReasonAction }

export const MAIL_REASONS: Record<MailAccountReason, MailReasonText> = {
  missing: { title: 'mail.reason.missingTitle', hint: null, chip: 'mail.reason.missingChip', action: 'password' },
  locked: { title: 'mail.reason.lockedTitle', hint: 'mail.reason.lockedHint', chip: 'mail.reason.lockedChip', action: 'retry' },
  rejected: { title: 'mail.reason.rejectedTitle', hint: 'mail.reason.rejectedHint', chip: 'mail.reason.rejectedChip', action: 'review' },
  unreachable: { title: 'mail.reason.unreachableTitle', hint: 'mail.reason.unreachableHint', chip: 'mail.reason.unreachableChip', action: 'retry' },
  tls: { title: 'mail.reason.tlsTitle', hint: 'mail.reason.tlsHint', chip: 'mail.reason.tlsChip', action: 'review' },
  'needs-sign-in': { title: 'mail.reason.signInTitle', hint: 'mail.reason.signInHint', chip: 'mail.reason.signInChip', action: 'sign-in' },
  'needs-admin': { title: 'mail.reason.adminTitle', hint: 'mail.reason.adminHint', chip: 'mail.reason.adminChip', action: 'review' },
  'bad-app': { title: 'mail.reason.appTitle', hint: 'mail.reason.appHint', chip: 'mail.reason.appChip', action: 'review' },
  // «Pasar a IMAP» is asked and confirmed in Ajustes › Correo: the inbox's button goes there.
  pop: { title: 'mail.reason.popTitle', hint: 'mail.reason.popHint', chip: 'mail.reason.popChip', action: 'to-imap' },
};

/** The one-line reason a check gives for one side (receive or send). */
export const MAIL_CHECK_REASON: Record<MailAccountReason | 'other', Key> = {
  missing: 'mail.reason.missingChip',
  locked: 'mail.reason.lockedTitleShort',
  rejected: 'mail.reason.rejectedCheck',
  unreachable: 'mail.reason.unreachableCheck',
  tls: 'mail.reason.tlsCheck',
  'needs-sign-in': 'mail.reason.signInCheck',
  'needs-admin': 'mail.reason.adminHint',
  'bad-app': 'mail.reason.appHint',
  pop: 'mail.reason.popCheck',
  other: 'mail.reason.otherCheck',
};

export const ACTION_LABEL: Record<MailReasonAction, Key> = {
  password: 'mail.reason.actionPassword',
  review: 'mail.reason.actionReview',
  retry: 'mail.retry',
  'sign-in': 'mail.reason.actionSignIn',
  'to-imap': 'mail.reason.actionToImap',
};

/** An account line that needs the person's eye: stopped, waiting after an error, or failing. */
export function troubled(line: MailSyncLine | undefined): boolean {
  return !!line && (line.state === 'needs-action' || line.state === 'waiting' || line.state === 'error');
}
