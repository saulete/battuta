/** The only door of the mail module for code outside the folder. */
export { MailService } from './service.ts';
export { MailActionRefused } from './action-list/index.ts';
export type { MailFlowActionRequest } from './action-list/index.ts';
export { MailFilterDraftSchema } from './filters/specs.ts';
export { MailActionError } from './actions.ts';
export { MailRoutineSendError } from './routine-send/index.ts';
export type { MailRoutineSendOutcome } from './routine-send/index.ts';
export { MailAccessError } from './access.ts';
export { MailTagError } from './tags/index.ts';
export { MailReplyError } from './reply.ts';
export { MailSendError } from './send.ts';
export { bodyDoc, MAIL_BODY_POLICY } from './body-html.ts';
export { MailAccountError } from './accounts.ts';
export { MailSettingsError } from './settings.ts';
export { MailMoveError } from './moves.ts';
export { MailSummaryError } from './summary.ts';
export { MailSearchError } from './search/index.ts';
export type { MailAttachmentSink, MailAttachmentIo } from './attachments/index.ts';
export { MailAgentDraftError, mailDraftAuthorFor } from './service/agent-drafts.ts';
export type { MailDraftOrder } from './service/agent-drafts.ts';
export {
  MAIL_ACTION_FLOW_TOOL, MAIL_DRAFT_FLOW_TOOL, MAIL_SEND_FLOW_TOOL, MAIL_DRAFT_NOTE, draftOrderOf,
  flowActionRequestOf, mailActionRefusal, mailDraftRefusal, mailSendAnswer, mailSendRefusal, mailDraftTool,
} from './tools.ts';
export type { ResolveMx } from './mx.ts';
