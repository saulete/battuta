/** Ajustes › Datos › Trazas, as the page and the server both read it (spec 6). */

/** A header's name as HTTP allows it (a token). */
export const TRACING_HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;
/** A header's value: printable ASCII, never a line break (it would start another header). */
export const TRACING_HEADER_VALUE = /^[\x20-\x7e]{1,2000}$/;
export const TRACING_HEADERS_MAX = 20;

/** Why a send failed, in a word: never the address, never what the destination answered. */
export type TracingFailure = 'timeout' | 'refused' | 'network' | 'secrets' | `http-${number}`;

export interface TracingView {
  /** Whoever administers this Battuta changes it; anyone else sees it as it is. */
  administers: boolean;
  on: boolean;
  url: string | null;
  text: boolean;
  /** Each header's name and the last characters of its value (none for a short one); never the value. */
  headers: { name: string; hint: string }[];
  /** The last batch sent since the start, if any. */
  last: { at: number; ok: boolean; reason?: TracingFailure } | null;
  /** No secret can be saved here (`BATTUTA_SECRETS=env`): headers cannot be added in the page. */
  secretsReadOnly: boolean;
}

export type TracingTest = { ok: true } | { ok: false; reason: TracingFailure | 'no-address' | 'bad-address' };

/** One call through Battuta's connector gateway, measured where it runs: the exact time and the real error. */
export interface GatewayCall {
  sessionId: string;
  /** The gateway's tool name, bare: `show_file`, `run_tool`, `propose_routine`… */
  tool: string;
  /** Milliseconds since the epoch, when the gateway began and finished the call. */
  start: number;
  end: number;
  /** The class of the failure (`_OTHER`, `cancelled`, `not_recorded`, `failed`), never its text. */
  error?: string;
  /** The connector behind `run_tool`, by its name: what it is, never its key. */
  connector?: GatewayConnector;
}

/** What a connector call tells about its wait: its own process or server, and the person's card. */
export interface GatewayConnector {
  name: string;
  tool: string;
  /** The connector's own MCP `tools/call`, once it was reached. */
  callMs?: number;
  /** The person's card, when the call waited for it. */
  permissionMs?: number;
  transport?: 'tcp' | 'pipe';
}
