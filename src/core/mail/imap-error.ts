/** What the IMAP client refuses or cannot do, with a code the screens word; never a password or a body. */
export type ImapErrorCode =
  | 'connect' | 'tls' | 'timeout' | 'closed' | 'bad-response' | 'line-too-long'
  | 'literal-too-big' | 'injection' | 'login' | 'no' | 'bad' | 'unsupported'
  | 'cancelled' | 'idle-timeout' | 'busy';

export class ImapError extends Error {
  readonly code: ImapErrorCode;
  constructor(code: ImapErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'ImapError';
    this.code = code;
  }
}
