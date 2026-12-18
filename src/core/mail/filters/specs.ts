import { z } from 'zod';
import type { MailFilterConditionView } from '../../../shared/mail.ts';

/** The person's filters: simple rules that act on the mail as it arrives, after the classification and before the notices. A filter has one condition (its account, a piece of the sender, the
 * recipients or the subject, and whether it carries an attachment) and one or more actions, all of
 * them from the one action list (`action-list/`). No action sends.
 *
 * The match is a case-insensitive piece of text, never a regular expression: what the person writes
 * is data. The filters live in `mail.json` beside the accounts and the rules, because they are the
 * person's and a copy carries them.
 */
export const MAIL_FILTERS_MAX = 100;
export const MAIL_FILTER_ACTIONS_MAX = 10;

const Piece = z.string().trim().min(1).max(320);
const ConditionSchema = z.object({
  account: z.string().min(1).max(100).optional(),
  from: Piece.optional(),
  to: Piece.optional(),
  subject: z.string().trim().min(1).max(200).optional(),
  hasAttachment: z.boolean().optional(),
}).passthrough().refine(
  (c) => !!(c.from || c.to || c.subject || c.hasAttachment !== undefined),
  { message: 'a condition beside the account' },
);

const ActionSchema = z.object({
  kind: z.enum(['label', 'unlabel', 'move', 'archive', 'trash', 'star', 'read']),
  tag: z.string().min(1).max(100).optional(),
  folder: z.string().min(1).max(1_000).optional(),
}).passthrough().superRefine((a, ctx) => {
  if ((a.kind === 'label' || a.kind === 'unlabel') && !a.tag) ctx.addIssue({ code: 'custom', message: 'a tag' });
  if (a.kind === 'move' && !a.folder) ctx.addIssue({ code: 'custom', message: 'a folder' });
});

export const MailFilterDraftSchema = z.object({
  name: z.string().trim().min(1).max(100),
  enabled: z.boolean().default(true),
  condition: ConditionSchema,
  actions: z.array(ActionSchema).min(1).max(MAIL_FILTER_ACTIONS_MAX),
}).passthrough();

export const MailFilterSchema = MailFilterDraftSchema.extend({
  id: z.string().min(1).max(100),
  createdAt: z.number().int().nonnegative(),
  lastRunAt: z.number().int().nonnegative().default(0),
  lastRunCount: z.number().int().nonnegative().default(0),
  warnedAt: z.number().int().nonnegative().default(0),
  warnedFor: z.enum(['folder', 'trash', 'failed']).nullable().default(null),
}).passthrough();

export const MailFiltersSchema = z.array(MailFilterSchema).max(MAIL_FILTERS_MAX).default([]);

export type MailFilterRecord = z.infer<typeof MailFilterSchema>;
export type MailFilterDraft = z.infer<typeof MailFilterDraftSchema>;
export type MailFilterAction = MailFilterDraft['actions'][number];

/** What a filter reads of one message: what the sync kept, never the body. */
export interface MailFilterMessage {
  account: string;
  from: string;
  fromName: string;
  to: string[];
  cc: string[];
  subject: string;
  hasAttachments: boolean;
}

/** Whether the filter's condition matches: every piece it names, and the account when it names one. */
export function filterMatches(message: MailFilterMessage, condition: MailFilterConditionView): boolean {
  if (condition.account && message.account !== condition.account) return false;
  if (condition.from && !contains(message.from, condition.from) && !contains(message.fromName, condition.from)) return false;
  if (condition.to && !message.to.some((a) => contains(a, condition.to!)) && !message.cc.some((a) => contains(a, condition.to!))) return false;
  if (condition.subject && !contains(message.subject, condition.subject)) return false;
  if (condition.hasAttachment !== undefined && message.hasAttachments !== condition.hasAttachment) return false;
  return true;
}

/** A piece of text without its capitals, accents kept: the store's addresses are ASCII and the person's words are not. */
function contains(text: string, piece: string): boolean {
  return text.toLowerCase().includes(piece.trim().toLowerCase());
}

/** The view a message gives the matcher: its addresses as the store keeps them (JSON), parsed once. */
export function filterMessageOf(data: Record<string, unknown>): MailFilterMessage {
  return {
    account: String(data.account ?? ''),
    from: String(data.from ?? ''),
    fromName: String(data.fromName ?? ''),
    to: addressesOf(data.to),
    cc: addressesOf(data.cc),
    subject: String(data.subject ?? ''),
    hasAttachments: data.hasAttachments === true,
  };
}

function addressesOf(value: unknown): string[] {
  if (typeof value !== 'string' || !value) return [];
  try {
    const raw = JSON.parse(value) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((one) => {
      if (typeof one === 'string') return [one];
      if (!one || typeof one !== 'object') return [];
      const a = one as { address?: unknown; name?: unknown };
      return [typeof a.address === 'string' ? a.address : '', typeof a.name === 'string' ? a.name : ''].filter(Boolean);
    });
  } catch { return []; }
}

/** Why a draft is not a filter, in the words the route turns into an answer. */
export type MailFilterProblem = 'condition' | 'tag' | 'folder' | 'inbox-folder' | 'unsupported' | 'account';

/**
 * What the draft needs besides its shape: a tag that belongs to the filter's account (a tag is one
 * account's), a folder that exists and is not Recibidos (a filter never files mail into the inbox),
 * and nothing of another person's.
 */
export async function checkFilterDraft(
  draft: MailFilterDraft,
  o: {
    accountKnown: (id: string) => boolean;
    folderOf: (account: string | undefined, folder: string) => Promise<'ok' | 'missing' | 'inbox' | 'trash' | 'unsupported'>;
    /** The tag's account, when the condition names one: a tag lives in one account only. */
    tagExists: (account: string | undefined, tag: string) => boolean;
  },
): Promise<MailFilterProblem | null> {
  if (draft.condition.account && !o.accountKnown(draft.condition.account)) return 'account';
  for (const action of draft.actions) {
    if (action.kind === 'label' || action.kind === 'unlabel') {
      if (!action.tag || !o.tagExists(draft.condition.account, action.tag)) return 'tag';
    }
    if (action.kind === 'move' && action.folder) {
      const where = await o.folderOf(draft.condition.account, action.folder);
      if (where === 'inbox') return 'inbox-folder';
      if (where === 'missing') return 'folder';
      if (where === 'unsupported') return 'unsupported';
    }
  }
  return null;
}

/** The actions a filter actually has, in the order the screen gave them; no duplicates of a tag or a move. */
export function normalizedActions(actions: MailFilterAction[]): MailFilterAction[] {
  const tags = new Map<string, MailFilterAction>();
  const out: MailFilterAction[] = [];
  for (const action of actions) {
    if (action.kind === 'label' || action.kind === 'unlabel') {
      if (!action.tag) continue;
      tags.set(action.tag, action);
      continue;
    }
    out.push(action);
  }
  return [...tags.values(), ...out];
}

