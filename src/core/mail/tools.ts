import { z } from 'zod';
import type { BattutaTool } from '../../engine/engine.ts';
import { AGENT_DRAFT_MAX_RECIPIENTS, AGENT_DRAFTS_PER_HOUR, MailAgentDraftError, type MailAgentDraftCode, type MailDraftOrder } from './service/agent-drafts.ts';
import type { MailFlowActionRequest } from './action-list/index.ts';
import { MailRoutineSendError, type MailRoutineSendOutcome } from './routine-send/index.ts';
import { MAIL_ROUTINE_MAX_RECIPIENTS, type MailRoutineAskReason } from '../../shared/mail-routine-send.ts';

/**
 * «Dejar un borrador» (spec 6, «Correo · Dejar un borrador»): `mail_draft`, Battuta's tool for a
 * session, the same for every assistant. It leaves a new message or a reply in the Drafts folder of
 * one of the person's accounts, and never sends: the person opens it, sends it or discards it, here
 * or in any other mail program and on the phone.
 *
 * The tool gets only the function that leaves a draft, already bound to who calls (the session and
 * its person, the name Battuta shows): never the mail service, its sender or its door. Its answer
 * says the draft is there and nothing of what it holds.
 */

export const MAIL_DRAFT_NOTE = 'To leave an email for the user to review and send (never send it yourself), use Battuta\'s tool mail_draft (load it with ToolSearch "select:mcp__battuta__mail_draft" if it is not loaded): the draft goes to the Drafts folder of their account and they send it from there.';

const REFUSED: Record<MailAgentDraftCode, (accounts: string[]) => string> = {
  off: () => 'Not left: the user has Correo turned off in Battuta, or it is not ready. Nothing was saved; give the user the text instead.',
  ask: () => 'Not left: the user asks before drafts are left in this account (Ajustes › Permisos). Put a visto_bueno before this step, or the user allows it there.',
  'no-store': () => 'Not left: Correo cannot keep drafts right now. Nothing was saved; try again later or give the user the text.',
  'no-accounts': () => 'Not left: the user has no mail account in Battuta. Nothing was saved; they can add one in Ajustes › Correo, or take the text from this chat.',
  'choose-account': (accounts) => `Not left: the user has several accounts. Call again with \`account\` set to one of: ${accounts.join(', ')}. If you do not know which one, ask the user.`,
  'unknown-account': () => 'Not left: no account of the user has that id, address or name. Leave `account` out to see the list.',
  'thread-account': () => 'Not left: a reply is saved in the account of the message it answers. Leave `account` out, or give that account.',
  denied: () => 'Not left: the user does not allow this here (Ajustes › Permisos), or that account or message is not theirs. Nothing was saved.',
  'bad-recipient': () => 'Not left: an address is not valid. Give bare addresses (name@example.com), without names or angle brackets. Nothing was saved.',
  'no-recipient': () => 'Not left: the draft needs at least one recipient in `to` or `cc`; `bcc` alone cannot be sent (a reply takes the sender when `to` is left out). Nothing was saved.',
  'too-many': () => `Not left: a draft takes at most ${AGENT_DRAFT_MAX_RECIPIENTS} recipients in all. Nothing was saved.`,
  empty: () => 'Not left: the text is empty. Nothing was saved.',
  'too-long': () => 'Not left: the text is too long for one email. Nothing was saved.',
  'not-found': () => 'Not left: there is no message with that id or Message-ID in the user\'s mail in Battuta. Nothing was saved.',
  attachments: () => 'Not left: drafts with attached files cannot be left yet. Leave `attachments` out and say in the text which files to attach, or tell the user. Nothing was saved.',
  capped: () => `Not left: ${AGENT_DRAFTS_PER_HOUR} drafts were already left in this account in the last hour by sessions and flows. Nothing was saved; stop and tell the user.`,
};

/** Why a draft was not left, in words for the model (the tool) or a flow's case (its step). */
export function mailDraftRefusal(e: unknown): string {
  if (e instanceof MailAgentDraftError) return REFUSED[e.code](e.accounts);
  console.error('mail draft:', e);
  return 'Not left: the draft could not be saved. Nothing was sent.';
}

/** The arguments of a draft as a tool or a flow step gives them (`to` may be one address), checked again inside. */
export function draftOrderOf(args: Record<string, unknown>): MailDraftOrder {
  const list = (v: unknown): string[] | undefined => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);
  const to = list(args.to); const cc = list(args.cc); const bcc = list(args.bcc); const files = list(args.attachments);
  return {
    text: typeof args.text === 'string' ? args.text : '',
    ...(typeof args.account === 'string' ? { account: args.account } : {}),
    ...(to ? { to } : {}), ...(cc ? { cc } : {}), ...(bcc ? { bcc } : {}), ...(files ? { attachments: files } : {}),
    ...(typeof args.subject === 'string' ? { subject: args.subject } : {}),
    ...(typeof args.reply_to === 'string' ? { replyTo: args.reply_to } : {}),
  };
}

/** What a flow's AI step and a card are told about Battuta's own draft tool. */
export const MAIL_DRAFT_FLOW_TOOL = {
  /** As a flow names a connector's tool (`connector__tool`): a step `conector`, or an AI step's `herramientas`. */
  tool: 'battuta__dejar_borrador',
  description: 'Leaves an email as a draft in the Drafts folder of one of the person\'s accounts; it never sends: the person sends or discards it. The text is kept as it is. Files cannot be attached yet.',
  schema: JSON.stringify({
    type: 'object', required: ['text'],
    properties: {
      account: { type: 'string', description: 'address, name or id; none for the only account, or for a reply' },
      to: { type: 'array', items: { type: 'string' } }, cc: { type: 'array', items: { type: 'string' } }, bcc: { type: 'array', items: { type: 'string' } },
      subject: { type: 'string' }, text: { type: 'string' },
      reply_to: { type: 'string', description: 'Battuta\'s id or the Message-ID (<…>) of the message it answers' },
    },
  }),
};

/** What a flow's AI step and a card are told about Battuta's send tool: the draft's arguments, the same. */
export const MAIL_SEND_FLOW_TOOL = {
  tool: 'battuta__enviar_correo',
  description: 'Sends an email from one of the person\'s accounts as this routine. It only goes out by itself when the person allowed this routine to send without asking, to at most 10 people they already write to or who are in the thread it answers, within its cap per 24 hours; otherwise it is left as a draft for the person to send, edit or discard, and the answer says why. The text is kept as it is. Files cannot be attached yet.',
  schema: MAIL_DRAFT_FLOW_TOOL.schema,
};

const ASK_REASON: Record<MailRoutineAskReason, string> = {
  'no-permission': 'this routine may not send without the person\'s click',
  'steps-changed': 'its steps changed since the person allowed it to send, so it asks again',
  capped: 'it reached its cap of emails in 24 hours',
  'new-address': 'a recipient is somebody the person never wrote to and who is not in the thread',
  'too-many': `it has more than ${MAIL_ROUTINE_MAX_RECIPIENTS} recipients`,
  automatic: 'it answers an automatic message (a bounce, an automatic reply or a notice)',
};

/** What a flow step is told when its send went, or was left as a draft (not a failure: the person decides). */
export function mailSendAnswer(outcome: MailRoutineSendOutcome): string {
  return outcome.sent
    ? JSON.stringify({ enviado: 'sí' })
    : JSON.stringify({ enviado: 'no', borrador: 'en Borradores, la persona lo envía o lo descarta desde Te toca', motivo: ASK_REASON[outcome.reason] });
}

/** Why a send was refused, or may have gone: in words for a flow's case. Nothing is to be tried again. */
export function mailSendRefusal(e: unknown): string {
  if (e instanceof MailRoutineSendError) {
    if (e.code === 'denied') return 'Not sent: the user does not allow this routine to use that mailbox (Ajustes › Permisos). No draft was left.';
    if (e.code === 'unknown') return 'Perhaps sent: the server did not confirm it. Do not send it again; the user checks Enviados.';
    if (e.code === 'no-store') return 'Not sent: Correo cannot keep its records right now. Nothing was sent.';
    console.error('mail routine send:', e);
    return 'Not sent: the account did not take it. Nothing was sent; tell the user.';
  }
  return mailDraftRefusal(e);
}

/** What a flow's AI step and a card are told about Battuta's mailbox-action tool. */
export const MAIL_ACTION_FLOW_TOOL = {
  tool: 'battuta__accion_correo',
  description: 'Acts on up to 50 messages of the user\'s mail: labels or unlabels them with one of their tags, moves them to a folder, archives them, stars them, marks them read or sends them to the trash. It never sends. A message of another person is not found. Trash is limited: 100 messages per hour and account across all flows.',
  schema: JSON.stringify({
    type: 'object', required: ['action'],
    properties: {
      action: { type: 'string', enum: ['label', 'unlabel', 'move', 'archive', 'trash', 'star', 'read'] },
      messages: { type: 'array', items: { type: 'string' }, description: 'Battuta ids or Message-IDs (<…>); one message is a one-item list' },
      message: { type: 'string', description: 'one id or Message-ID, when it is a single message' },
      tag: { type: 'string', description: 'the tag\'s name or id, for label and unlabel' },
      folder: { type: 'string', description: 'the account\'s folder, for move; Recibidos is not a destination' },
      account: { type: 'string', description: 'its address, name or id; none for the message\'s account' },
    },
  }),
};

/** A message list or a single message, as a flow step gives them; the service checks the rest. */
export function flowActionRequestOf(args: Record<string, unknown>): MailFlowActionRequest {
  const one = (v: unknown): string[] => typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  const messages = [...one(args.message), ...one(args.messages)];
  return {
    messages,
    action: args.action as MailFlowActionRequest['action'],
    ...(typeof args.tag === 'string' ? { tag: args.tag } : {}),
    ...(typeof args.folder === 'string' ? { folder: args.folder } : {}),
    ...(typeof args.account === 'string' ? { account: args.account } : {}),
  };
}

/** Why an action was refused, in words for the model (the tool) or a flow's case (its step). */
export function mailActionRefusal(e: unknown): string {
  const code = (e as { code?: unknown })?.code;
  switch (code) {
    case 'not-found': return 'Not done: there is no message with that id or Message-ID in the user\'s mail in Battuta, or it is not theirs.';
    case 'denied': return 'Not done: the user does not allow this flow to change that mailbox (Ajustes › Permisos).';
    case 'ask': return 'Not done: the user asks before this flow changes the mailbox. Put a visto_bueno before this step, and run it from the case\'s card, or the user allows it in Ajustes › Permisos.';
    case 'capped': return 'Not done: the flows already sent 100 messages to the trash in this account in the last hour. Stop and tell the user.';
    case 'no-folder': return 'Not done: the account has no such folder now.';
    case 'inbox-folder': return 'Not done: Recibidos cannot be the destination of a move.';
    case 'tag': return 'Not done: the user has no such tag in that account. Ask the user, or leave `tag` out.';
    case 'account': return 'Not done: that account is not the user\'s. Leave `account` out to use the message\'s.';
    case 'mixed-account': return 'Not done: the messages are in more than one account. Do one call per account.';
    case 'too-many': return 'Not done: one call acts on 1 to 50 messages.';
    case 'changed': return 'Not done: the message is not as the filter left it. Nothing was written.';
    case 'bad-input': return 'Not done: the action is missing something it needs (a tag, a folder, or a message).';
    case 'confirm': return 'Not done: the filter puts messages in the trash and the user has not confirmed it.';
    case 'disabled': return 'Not done: Battuta\'s Correo is off or not ready.';
    default:
      console.error('mail action:', e);
      return 'Not done: the account did not take the action. Nothing was sent; tell the user.';
  }
}

const address = z.string().min(3).max(320);

export interface MailDraftToolDeps {
  /** Leaves the draft as this session; Battuta knows who calls. */
  leave: (order: MailDraftOrder) => Promise<{ id: string; account: string }>;
  /** A session that is a builder's trial: it runs the draft and leaves nothing, as a flow's trial. */
  trial?: () => boolean;
}

/** What a trial is told: nothing saved, and it goes on. */
export const MAIL_DRAFT_TRIAL = 'Trial: no draft is left in a trial, so nothing was saved or sent. Go on as if it were in the user\'s Drafts.';

export function mailDraftTool(d: MailDraftToolDeps): BattutaTool {
  return {
    name: 'mail_draft',
    description: 'Leaves an email as a draft in the Drafts folder of one of the user\'s accounts, for the user to review and send. It never sends: the user sends it from Battuta\'s Correo or from any mail program, also on the phone, or discards it. Say "it is in your Drafts" instead of pasting the email in the chat. `to`, `cc`, `bcc`: bare addresses. `subject` and `text`: plain text; the text is kept as it is, as data. `reply_to`: Battuta\'s id or the Message-ID (<…>) of a message the user received: the draft answers it, takes «Re:» and its subject, and goes to its sender when `to` is left out. `account`: its address, name or id; leave it out when the user has one, or for a reply. Files cannot be attached yet.',
    shape: {
      account: z.string().min(1).max(320).optional(),
      to: z.array(address).max(AGENT_DRAFT_MAX_RECIPIENTS).optional(),
      cc: z.array(address).max(AGENT_DRAFT_MAX_RECIPIENTS).optional(),
      bcc: z.array(address).max(AGENT_DRAFT_MAX_RECIPIENTS).optional(),
      subject: z.string().max(400).optional(),
      text: z.string().max(200_000),
      reply_to: z.string().min(3).max(1000).optional(),
      attachments: z.array(z.string().max(4096)).max(20).optional(),
    },
    run: async (args) => {
      if (d.trial?.()) return MAIL_DRAFT_TRIAL;
      try {
        await d.leave(draftOrderOf(args));
      } catch (e) {
        return { text: mailDraftRefusal(e), isError: true };
      }
      return 'Left in the user\'s Drafts: it is in the Drafts folder of their account and in Battuta\'s Correo, marked as prepared by this session. Nothing was sent: the user reviews it and sends it, or discards it. Tell them in one line that it is in their Drafts.';
    },
  };
}
