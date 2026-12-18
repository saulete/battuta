/**
 * Attachments of a message, one door: the registry of the files (files.ts), the MIME that carries
 * them (mime.ts) and the rules of names, types and sizes (rules.ts). The bytes stay outside, under
 * `MailAttachmentIo`; nothing here builds a path from a client value.
 */
export {
  MailAttachmentFiles, newAttachmentId, type MailAttachmentFilesOptions, type MailAttachmentIo,
  type MailAttachmentRecord, type MailAttachmentSink,
} from './files.ts';
export { mailBody, withAttachments, base64Lines, type MailMimeBody } from './mime.ts';
export {
  assertParts, messageBytesWith, overMessageLimit, partOf, type MailAttachmentPart,
} from './rules.ts';
