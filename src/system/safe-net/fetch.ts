import { isIP } from 'node:net';
import { Agent, buildConnector, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';
import { blockedAnswer, safeLookup, type Resolve, type SafeLookupOptions } from './lookup.ts';

/** The fetch a remote connector's requests go through, and the sockets it opened. */
export interface SafeNet {
  fetch: (url: string | URL, init?: RequestInit) => Promise<Response>;
  close: () => Promise<void>;
}

/**
 * A remote connector's HTTP client: `undici` keeps the streaming, SSE, abort and redirect semantics
 * of the `fetch` Node already uses, while its `Agent` takes the DNS lookup that checks every address
 * before the socket opens. An address typed as an IP has no lookup (the socket goes straight to it),
 * so every connection, a redirect's too, checks it by the same rule first. `undici` is imported here
 * only; the rest of Battuta goes on using `fetch`.
 */
export function safeNet(o: SafeLookupOptions = {}, resolve?: Resolve): SafeNet {
  const base = buildConnector({ lookup: safeLookup(o, resolve) });
  const connect: buildConnector.connector = (opts, callback) => {
    const host = opts.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && blockedAnswer(opts.hostname, host, o)) {
      callback(Object.assign(new Error(`connector: ${host} is a blocked address`), { code: 'EBLOCKED' }), null);
      return;
    }
    base(opts, callback);
  };
  const agent = new Agent({ connect });
  return {
    fetch: async (url, init) => {
      try {
        return await undiciFetch(url, { ...init, dispatcher: agent } as UndiciRequestInit) as unknown as Response;
      } catch (e) {
        // `fetch` wraps the lookup's refusal: keep its words, so the person sees why the address was
        // not opened instead of a generic network failure.
        const cause = (e as { cause?: { code?: string; message?: string } }).cause;
        // Its own words already start with «connector: »: said once.
        if (cause?.code === 'EBLOCKED') throw new Error(cause.message ?? 'connector: the address is blocked');
        throw e;
      }
    },
    close: () => agent.close(),
  };
}
