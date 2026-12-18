/**
 * The drafts in the account's Drafts folder: one door. `MailAccountDrafts` keeps Battuta's copy of
 * the drafts (drafts.ts) and the folder the same; box.ts has the commands, read.ts reads the folder.
 */
export { MailAccountDrafts, type MailAccountDraftsDeps } from './engine.ts';
export { MADE_FOLDER } from './box.ts';
