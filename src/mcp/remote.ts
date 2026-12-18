import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ClientConnector, type ConnectorOptions } from './client.ts';
import type { ConnectorAccount } from './oauth.ts';

/**
 * A remote MCP connector: a URL that speaks MCP over Streamable HTTP. Same life as a local one:
 * it starts on the first call, stops after a while without use, and its tools' contracts are kept.
 * A key never goes in the URL: it goes in a header, from the secret store. An account signs in
 * through the fixed callback and its access token lives only in memory.
 *
 * The SDK is told to keep redirects within the same origin. It sees no `authProvider`: the account's
 * own fetch adds the bearer and refreshes once behind its lock, so two calls that meet a 401 never
 * refresh twice.
 */
export interface RemoteCommand {
  /** Its id, also the prefix of its tools: `[a-z][a-z0-9-]`. */
  name: string;
  url: string;
  /** Its headers, never a key of the person's written here by hand. */
  headers?: Record<string, string>;
  /** Its account, when its catalogue entry enters with OAuth. */
  account?: ConnectorAccount;
  /** Its checked HTTP, shared with its account; the SDK's own `fetch` when absent (tests). */
  fetch?: FetchLike;
}

export class RemoteConnector extends ClientConnector {
  constructor(spec: RemoteCommand, opts: ConnectorOptions = {}) {
    const send = spec.account?.fetch ?? spec.fetch;
    super(spec.name, async () => new StreamableHTTPClientTransport(new URL(spec.url), {
      // Same origin only: a remote server cannot send the bearer to another host by redirecting.
      redirectPolicy: 'same-origin',
      ...(spec.headers ? { requestInit: { headers: spec.headers } } : {}),
      ...(send ? { fetch: send } : {}),
    }), opts);
  }
}

