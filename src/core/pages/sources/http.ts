import { createHash } from 'node:crypto';
import { safeRemoteAddress } from '../../../shared/address.ts';
import { MAX_PAGES, SECRET_REF, SOURCE_LIMITS, fillDates, secretsOf, type SourceDecl } from '../../../shared/pages/sources/index.ts';
import type { Cell, SourceData } from '../../../shared/pages/types.ts';
import { approvedBy, earlierPrint, namedOf, printOf, short, CALL_TIMEOUT_MS, type Approvals, type Called, type CalledError, type Need, type Where } from './calls.ts';
import { mapRows, pathValue } from './rows.ts';

/**
 * A web address read into a page's rows (spec 6, «Páginas»), by Battuta itself: any API that answers
 * JSON or CSV. It goes through the same checked network as a remote connector: https (http only on
 * this computer), no name or password in the address, and a private network or this computer only
 * when the person allows them in Ajustes. A key is named in a header (`{{secret:<name>}}`) and is the
 * one the person keeps in Battuta's secret store for that origin: it never goes in the recipe, the
 * page or its download, and a recipe that sends it elsewhere finds none. A redirect is never
 * followed (it could take a key along). Up to 50 pages of one answer, 30 s each. Approved by its
 * origin: a GET to any of its paths once; a POST by its whole request (its address with its query,
 * its headers, its body and its pages, as written, dates unfilled), since a POST may change things
 * (a GraphQL mutation, a JSON-RPC call) with the person's key. The keys it names are part of it, so a
 * new one is asked (and typed) on its card.
 */

export type WebError = 'no-web' | 'bad-url' | 'private-address' | 'no-secret' | 'redirect' | 'http-status' | 'http-failed' | 'too-big' | CalledError;

export interface WebCalls {
  /** The checked network: every address looked up before its socket opens. */
  fetch(url: string, init: RequestInit): Promise<Response>;
  /** Whether the person lets Battuta reach their private network and this computer. */
  allowPrivate(): boolean;
  /** A key the person keeps for this origin, by its name; null when they keep none. */
  secret(name: string, origin: string): Promise<string | null>;
  /** Where a key of this origin is kept, as an approval names it: an earlier approval covers a request only with the same keys. */
  keyName(name: string, origin: string): string;
}

export type WebRead = Called | { ok: false; error: WebError; detail?: string };

const formatOf = (s: SourceDecl, type: string | null): 'json' | 'csv' | 'tsv' =>
  s.rows?.format ?? (/tab-separated/i.test(type ?? '') ? 'tsv' : /csv/i.test(type ?? '') ? 'csv' : 'json');

/** The answer's text, up to a page's size; null past it. */
async function textOf(res: Response, room: number): Promise<string | null> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > room) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}

/** What a web approval is of, as Ajustes names it: an origin's GET, whatever its path, or a POST to one path (its print holds the rest of its request). */
export const webTool = (method: 'GET' | 'POST', path: string): string => (method === 'GET' ? 'GET' : `${method} ${path}`);

type WebNeed = { ok: true; need: Need; url: URL; method: 'GET' | 'POST'; headersFilled: Record<string, string>; body: unknown } | { ok: false; error: WebError; detail?: string };

/** What a web source needs approved: its origin and method (and its path, but for a GET), with the keys it names. */
export async function webNeed(d: WebCalls | undefined, w: Where, s: SourceDecl, o: { now: number; zone?: string }): Promise<WebNeed> {
  const req = s.request;
  if (!d) return { ok: false, error: 'no-web' };
  if (!req || typeof req.url !== 'string') return { ok: false, error: 'bad-url' };
  const method = req.method === 'POST' ? 'POST' : 'GET';
  let url: URL;
  try {
    url = new URL(String(fillDates(req.url, o.now, o.zone)));
    const open = d.allowPrivate();
    safeRemoteAddress(url.href, { sensitive: secretsOf(req).length > 0, allowPrivate: open, allowLocal: open });
  } catch (e) {
    return { ok: false, error: (e as Error).message === 'private-address' || (e as Error).message === 'local-address' ? 'private-address' : 'bad-url', detail: short(req.url, 200) };
  }
  const origin = url.origin;
  const names = secretsOf(req);
  const headersFilled = fillDates(req.headers ?? {}, o.now, o.zone) as Record<string, string>;
  const body = req.body === undefined ? undefined : fillDates(req.body, o.now, o.zone);
  const tool = webTool(method, url.pathname);
  const what = { kind: 'http' as const, id: origin, tool, ...(names.length ? { keys: names } : {}) };
  const keys = [...names].sort();
  return {
    ok: true, url, method, headersFilled, body,
    need: {
      what, print: method === 'GET' ? printOf({ kind: 'http', origin, tool, keys }) : printOf({ kind: 'http', origin, tool, keys, request: req, pages: s.pages ?? null }),
      shown: async () => {
        const kept = new Map<string, boolean>();
        for (const n of names) kept.set(n, (await d.secret(n, origin)) !== null);
        return {
          ...what, source: namedOf(s),
          detail: { method, url: url.href, ...(req.headers ? { headers: headersFilled } : {}), ...(body !== undefined ? { body } : {}) },
          secrets: names.map((name) => ({ name, kept: kept.get(name) ?? false })),
        };
      },
      // An earlier approval of one request to this origin, naming the same keys (the ones kept for
      // this origin): a GET to any of its paths; a POST only of this very request, never widened.
      covers: async (e) => sameKeys(e.keys, names, origin, d)
        && (method === 'GET' ? e.tool === 'GET' || e.tool.startsWith('GET ') : e.tool === tool && e.print === earlierPrint(s)),
    },
  };
}

const sameKeys = (kept: string[], names: string[], origin: string, d: WebCalls): boolean =>
  kept.length === names.length && names.every((n) => kept.includes(d.keyName(n, origin)));

/** `raw`: the first page's answer, for create_page's `try_source` to show the session. */
export async function readWeb(d: WebCalls | undefined, a: Approvals | undefined, w: Where, s: SourceDecl, o: { zone?: string; now: number; known?: string; signal?: AbortSignal; raw?: (text: string) => void; last?: SourceData }): Promise<WebRead> {
  if (!d) return { ok: false, error: 'no-web' };
  const needed = await webNeed(d, w, s, o);
  if (!needed.ok) return needed;
  const { url, method, headersFilled, body } = needed;
  const origin = url.origin;
  const yes = await approvedBy(a, w, needed.need);
  if (yes !== 'ok') return { ok: false, error: yes };
  // The keys, read again: the card may have kept them just now.
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(headersFilled)) {
    let missing: string | null = null;
    const value = await replaceAsync(v, async (name) => {
      const key = await d.secret(name, origin);
      if (key === null) missing = name;
      return key ?? '';
    });
    if (missing) return { ok: false, error: 'no-secret', detail: missing };
    headers[k] = value;
  }
  if (body !== undefined && typeof body !== 'string' && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json';
  const init = { method, headers, redirect: 'manual' as const, ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) };

  const pages = s.pages;
  const max = Math.min(MAX_PAGES, pages?.max ?? (pages ? MAX_PAGES : 1));
  const texts: string[] = [];
  let columns: SourceData['columns'] | null = null;
  const rows: Cell[][] = [];
  let next: URL | null = url;
  let type: string | null = null;
  let room = SOURCE_LIMITS.bytes;
  for (let i = 0; i < max && next; i++) {
    const at: URL = new URL(next.href);
    if (pages?.param) at.searchParams.set(pages.param, String((pages.start ?? 1) + i));
    const limit = AbortSignal.timeout(CALL_TIMEOUT_MS);
    const signal = o.signal ? AbortSignal.any([o.signal, limit]) : limit;
    let res: Response;
    try {
      res = await d.fetch(at.href, { ...init, signal });
    } catch (e) {
      return limit.aborted ? { ok: false, error: 'timeout' } : { ok: false, error: 'http-failed', detail: short(e instanceof Error ? e.message : String(e)) };
    }
    if (res.status >= 300 && res.status < 400) return { ok: false, error: 'redirect', detail: String(res.status) };
    const text = await textOf(res, room).catch(() => null);
    if (limit.aborted) return { ok: false, error: 'timeout' };
    if (text === null) return { ok: false, error: 'too-big' };
    if (!res.ok) return { ok: false, error: 'http-status', detail: `${res.status}: ${short(text, 300)}` };
    room -= Buffer.byteLength(text);
    if (i === 0) { o.raw?.(text); type = res.headers.get('content-type'); }
    texts.push(text);
    const format = formatOf(s, type);
    const got = mapRows(text, s.rows ?? {}, { format, ...(o.zone ? { zone: o.zone } : {}), empty: i > 0 || o.last ? 'missing' : 'list', ...(o.last ? { columns: o.last.columns } : {}) });
    if (!got.ok) { const { ok: _ok, ...p } = got; return { ok: false, ...p }; }
    columns ??= got.columns;
    rows.push(...got.rows);
    if (rows.length > SOURCE_LIMITS.rows) return { ok: false, error: 'too-big' };
    if (!pages || !got.rows.length) break;
    if (pages.next) {
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { parsed = null; }
      const link = pathValue(parsed, pages.next);
      if (typeof link !== 'string' || !link) break;
      const then = new URL(link, at);
      // The next page is asked of the same origin only: a key never follows an address the answer gives.
      if (then.origin !== origin) return { ok: false, error: 'redirect', detail: then.origin };
      next = then;
    }
  }
  const hash = createHash('sha256').update(texts.join('\u0000')).digest('hex');
  if (o.known && o.known === hash) return { ok: true, changed: false };
  return { ok: true, changed: true, data: { origin: { kind: 'http', host: url.host, readAt: new Date(o.now).toISOString(), sha256: hash }, columns: columns ?? [], rows } };
}

/** `text` with each `{{secret:<name>}}` replaced by what `by` gives for it. */
async function replaceAsync(text: string, by: (name: string) => Promise<string>): Promise<string> {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(new RegExp(SECRET_REF.source, 'g'))) {
    out += text.slice(last, m.index) + await by(m[1]!);
    last = m.index! + m[0].length;
  }
  return out + text.slice(last);
}
