/** What a search or a page beyond the cap can say, with a code the route words. */
export type MailSearchErrorCode = 'not-found' | 'cancelled' | 'unsupported-charset' | 'denied' | 'failed';

export class MailSearchError extends Error {
  readonly code: MailSearchErrorCode;
  constructor(code: MailSearchErrorCode) {
    super(code);
    this.name = 'MailSearchError';
    this.code = code;
  }
}
