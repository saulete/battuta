/**
 * A routine's send without the person's click, behind one door: the engine (engine.ts), its rows in
 * the data store (store.ts) and who counts as known (known.ts). Outside this folder only this file
 * is imported.
 */
export {
  MailRoutineSend, MailRoutineSendError,
  type MailRoutineAuthor, type MailRoutineSendDeps, type MailRoutineSendOutcome, type MailRoutineSendErrorCode,
} from './engine.ts';
export { MAIL_ROUTINE_SEND_SPACE, MAIL_ROUTINE_SENDS_SPACE } from './store.ts';
