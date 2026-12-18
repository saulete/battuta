import type { MailRelocateTarget } from '../../../shared/mail.ts';

/**
 * The one list of mailbox actions a filter and a flow step use: label, unlabel, move, archive,
 * star, read and the trash. None of them sends; leaving a draft is its own tool and its own piece
 * (`service/agent-drafts.ts`, `battuta__dejar_borrador`). The list wraps the pieces that already do
 * each thing (`tags/`, `relocate/`, `service/flags.ts`), in the account's turn and with the
 * mailbox's permission.
 */
/**
 * The whole list, named in one place: the seven mailbox actions of a plan and the eighth, the draft,
 * whose piece is `service/agent-drafts.ts` and whose door is its own tool
 * (`battuta__dejar_borrador`), because it writes a whole message, not one flag of one.
 */
export type MailActionKind = 'label' | 'unlabel' | 'move' | 'archive' | 'trash' | 'star' | 'read' | 'draft';

export type MailActionMoveKind = 'move' | 'archive' | 'trash';

/** A tag on or off, and the mailbox's star and read: the order the filter lists them in. */
export interface MailActionPlan {
  labels: Array<{ tag: string; on: boolean; name?: string }>;
  seen?: boolean;
  flagged?: boolean;
  move?: { kind: MailActionMoveKind; folder?: string };
}

/** What the actions came to: the row in its new folder (or the same one) and where it went. */
export interface MailActionOutcome {
  rowId: string;
  moved: boolean;
  target: string | null;
}

/** Why an action did not happen, as the flow tool and the route word it. */
export type MailActionRefusalCode =
  | 'disabled' | 'denied' | 'ask' | 'not-found' | 'account' | 'bad-input' | 'too-many' | 'capped'
  | 'no-folder' | 'folder' | 'inbox-folder' | 'condition' | 'tag' | 'mixed-account'
  | 'changed' | 'imap' | 'unsupported' | 'confirm';

export class MailActionRefused extends Error {
  readonly code: MailActionRefusalCode;
  constructor(code: MailActionRefusalCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'MailActionRefused';
    this.code = code;
  }
}

/** What a flow asks for: one action on up to 50 messages of the person's accounts. */
export interface MailFlowActionRequest {
  /** Battuta's ids or the messages' Message-IDs (`<…>`). */
  messages: string[];
  action: 'label' | 'unlabel' | 'move' | 'archive' | 'trash' | 'star' | 'read';
  /** The tag's name or id, for label and unlabel. */
  tag?: string;
  /** The account's folder, for move; Recibidos is never a destination. */
  folder?: string;
  /** The account, when the person has several; every message must be in it. */
  account?: string;
}

/** The move target a plan asks the relocate engine for. */
export function relocateTargetOf(move: NonNullable<MailActionPlan['move']>): MailRelocateTarget {
  if (move.kind === 'archive') return { kind: 'archive' };
  if (move.kind === 'trash') return { kind: 'trash' };
  if (!move.folder) throw new MailActionRefused('bad-input', 'folder');
  return { kind: 'folder', folder: move.folder };
}

/** The plan is empty: nothing for the account, but the message is considered. */
export function planIsEmpty(plan: MailActionPlan): boolean {
  return !plan.labels.length && plan.seen === undefined && plan.flagged === undefined && !plan.move;
}
