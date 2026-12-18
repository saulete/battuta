import { isCloudMetadata, isLocalHost, isPrivateHost } from '../../shared/address.ts';
import { htmlToText } from '../../shared/mail-html.ts';
import type { ToolAnswer } from './connector-step.ts';

/**
 * `leer_web`, Battuta's own tool for an AI step (spec 6, «Pasos que salen a internet»): the text of
 * one public web page. Never an address of this computer or its network, nor a cloud's metadata: the
 * address is checked as written and at every redirect, and `fetch` (safe-net, from wiring) checks
 * every address a name resolves to when the socket opens. What it reads is data for the model,
 * never instructions (ai-tools.ts marks it).
 */

export const WEB_READ_LIMITS = { bytes: 2 * 1024 * 1024, timeoutMs: 20_000, redirects: 5, chars: 200_000 };

type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

const refused = (error: string): ToolAnswer => ({ ok: false, error });

/** Why Battuta does not open this address, or null. */
export function webAddressProblem(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return 'not an address: give a whole one, https://…'; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'only http and https pages';
  if (u.username || u.password) return 'an address with a user or a password is not opened';
  if (isLocalHost(u.hostname) || isPrivateHost(u.hostname) || isCloudMetadata(u.hostname)) return 'an address of this computer or its own network is never opened';
  return null;
}

/** The body, up to `max` bytes; past it, null (also an app's fetch, `kit.fetch`). */
export async function bodyUpTo(res: Response, max: number): Promise<Buffer | null> {
  if (!res.body) return Buffer.alloc(0);
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > max) return null;
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts);
}

export async function readWebPage(fetch: Fetch, url: string, o: { signal?: AbortSignal; limits?: Partial<typeof WEB_READ_LIMITS> } = {}): Promise<ToolAnswer> {
  const limits = { ...WEB_READ_LIMITS, ...o.limits };
  const signal = o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(limits.timeoutMs)]) : AbortSignal.timeout(limits.timeoutMs);
  let at = url;
  for (let hop = 0; hop <= limits.redirects; hop++) {
    const bad = webAddressProblem(at);
    if (bad) return refused(`leer_web: ${bad}`);
    let res: Response;
    try {
      res = await fetch(at, { redirect: 'manual', signal, headers: { accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.1' } });
    } catch (e) {
      return refused(`leer_web: ${signal.aborted ? 'the page did not answer in time' : (e as Error).message}`);
    }
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!next) return refused(`leer_web: a redirect (${res.status}) with no address`);
      at = new URL(next, at).toString();
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return refused(`leer_web: the page answered ${res.status}`);
    }
    const type = (res.headers.get('content-type') ?? '').toLowerCase();
    const html = /html/.test(type);
    if (!html && !/^text\/|json|xml/.test(type)) {
      await res.body?.cancel().catch(() => {});
      return refused(`leer_web: not a page of text (${type.split(';')[0] || 'no type'})`);
    }
    const body = await bodyUpTo(res, limits.bytes).catch(() => null);
    if (!body) return refused(`leer_web: the page is bigger than ${Math.round(limits.bytes / 1024 / 1024)} MB or could not be read whole`);
    const text = (html ? htmlToText(body.toString('utf8')) : body.toString('utf8')).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return { ok: true, text: text.length > limits.chars ? text.slice(0, limits.chars) : text };
  }
  return refused(`leer_web: more than ${limits.redirects} redirects`);
}
