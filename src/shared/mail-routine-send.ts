/**
 * «Puede enviar correo sin preguntarme» for one routine with steps (spec 6, «Correo · Enviar desde
 * una rutina»): what the routine's card and «Te toca» read. De serie a routine's send is a draft and
 * a card; with the permission it sends by itself, up to its cap in any 24 hours, only to people the
 * person already deals with.
 */

/** Why a routine's send was left as a draft for the person's click. */
export type MailRoutineAskReason =
  /** The routine has no permission to send by itself (the default). */
  | 'no-permission'
  /** It had one, given for other steps: suspended until the person allows it again. */
  | 'steps-changed'
  /** Its cap of the last 24 hours was reached. */
  | 'capped'
  /** A recipient is somebody the person never wrote to and who is not in the thread it answers. */
  | 'new-address'
  /** More recipients than a send without the person's click may have. */
  | 'too-many'
  /** It answers an automatic message (a bounce, an automatic reply, a notice). */
  | 'automatic';

/** The cap a routine may have, and the one it has de serie. */
export const MAIL_ROUTINE_SEND_CAP = { min: 1, max: 20, default: 5 } as const;
/** The most recipients (To, Cc and Bcc together) a send without the person's click may have. */
export const MAIL_ROUTINE_MAX_RECIPIENTS = 10;

/** One send a routine made without the person's click, as its card lists it. */
export interface MailRoutineSentView {
  at: number;
  recipients: string[];
  subject: string;
  /** `unknown`: a restart came between writing it down and the server's answer; it may have gone. */
  state: 'sending' | 'sent' | 'unknown';
}

/** The routine's section «Correo» on its card. */
export interface MailRoutineSendView {
  /** It sends by itself now: a grant for the steps it runs, on at least one account. */
  allowed: boolean;
  /** It had the permission, given for other steps: it asks until the person allows it again. */
  stale: boolean;
  cap: number;
  /** Sends counted in the last 24 hours. */
  used: number;
  /** The person's accounts, and how many of them the permission covers (an account added later is not). */
  accounts: { total: number; covered: number };
  recent: MailRoutineSentView[];
}

/** A send a routine left as a draft: one row of «Te toca», with Enviar, Editar and Descartar. */
export interface MailRoutineAskView {
  id: string;
  routine: string;
  routineName: string;
  project: string;
  account: string;
  /** The draft in Borradores: «Enviar» sends it, «Editar» opens it, «Descartar» takes it away. */
  draft: string;
  recipients: string[];
  subject: string;
  reason: MailRoutineAskReason;
  at: number;
}
