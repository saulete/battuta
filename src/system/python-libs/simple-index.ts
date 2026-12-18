import { downloadTo, getCapped, type Fetch } from '../releases.ts';
import { normalName } from '../../shared/python-name.ts';
import { canonicalAddress, isAlwaysBlocked, isCloudMetadata, isPublicHost } from '../../shared/address.ts';
import { isThisComputer, type SafeLookupOptions } from '../safe-net/lookup.ts';
import { WHEEL_MAX_BYTES, type FoundWheel } from './pypi.ts';

/**
 * A declared wheel from another index than PyPI (spec 6, «Los frenos»: the person allowed it on the
 * card, seeing the address): a simple repository, as pip reads one (PEP 691 in JSON, or PEP 503 in
 * HTML). The project's page is `<index>/<normal name>/`; the file is found there by the sha256 the
 * flow declares (`hashes.sha256`, or `#sha256=` in the link), never by its name alone, and it is
 * checked by that sha256 as it arrives, before anything opens it. Its fetch is the checked one
 * (src/system/safe-net/, indexNet): the public Internet, and a private network only when whoever
 * administers Battuta allows it («Los flujos pueden llegar a la red privada»); never this computer
 * nor a cloud's metadata, which may hold keys.
 */

export interface IndexOptions {
  fetch: Fetch; signal?: AbortSignal; totalMs?: number; stallMs?: number;
  /** The setting «Los flujos pueden llegar a la red privada» now; absent: off. */
  privateOk?: () => boolean;
}

const PAGE_MAX_BYTES = 8 * 1024 * 1024;
/**
 * The network of another index, with the code steps' rule (flow-step/net-proxy.ts, addressProblem):
 * each address in its canonical form, never this computer, a cloud's metadata or link-local, and a
 * private network only with the setting. Its lookup (safe-net) holds it for what a name answers; and
 * every address, the first, each redirect and each file's, is refused as written too (hostAllowed),
 * since one given as a number opens no name to look up.
 */
export const indexNet = (privateOk: () => boolean): SafeLookupOptions => ({ allowPrivate: privateOk, allowLocal: false, neverThisComputer: true, neverLinkLocal: true });
const neverReached = (host: string): boolean => { const a = canonicalAddress(host); return isThisComputer(a) || isCloudMetadata(a) || isAlwaysBlocked(a); };
const hostAllowed = (host: string, privateOk: boolean): boolean => !neverReached(host) && (privateOk || isPublicHost(canonicalAddress(host)));
const net = (o: IndexOptions) => ({ fetch: o.fetch, hosts: 'index' as const, also: (u: URL) => hostAllowed(u.hostname, o.privateOk?.() === true), totalMs: o.totalMs ?? 10 * 60_000, stallMs: o.stallMs ?? 60_000, ...(o.signal ? { signal: o.signal } : {}) });

/** The host of an index, for what the person reads: never its path (it may carry a token some indexes put there). */
const hostOf = (index: string) => { try { return new URL(index).host; } catch { return 'the index'; } };
const unreachable = (index: string, e: unknown): Error => new Error(`network: the index ${hostOf(index)} could not be reached (${(e instanceof Error ? e.message : String(e)).slice(0, 120)})`);

interface Listed { filename: string; url: string; sha256: string | null }

/** The files of a project's page: JSON (PEP 691) when it is one, else the links of its HTML (PEP 503). */
export function listedFiles(body: string, page: string): Listed[] {
  const abs = (href: string) => { try { return new URL(href, page).toString(); } catch { return null; } };
  const trimmed = body.trimStart();
  if (trimmed.startsWith('{')) {
    let files: unknown;
    try { files = (JSON.parse(trimmed) as { files?: unknown }).files; } catch { return []; }
    if (!Array.isArray(files)) return [];
    return files.flatMap((f: { filename?: unknown; url?: unknown; hashes?: { sha256?: unknown } }) => {
      const url = typeof f.url === 'string' ? abs(f.url) : null;
      if (typeof f.filename !== 'string' || !url) return [];
      return [{ filename: f.filename, url, sha256: typeof f.hashes?.sha256 === 'string' ? f.hashes.sha256.toLowerCase() : null }];
    });
  }
  const out: Listed[] = [];
  for (const m of body.matchAll(/<a\s[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([^<]*)<\/a>/gi)) {
    const href = (m[1] ?? m[2] ?? '').replaceAll('&amp;', '&');
    const url = abs(href);
    if (!url) continue;
    const u = new URL(url);
    const sha256 = /(?:^|&)sha256=([0-9a-fA-F]{64})(?:&|$)/.exec(u.hash.slice(1))?.[1]?.toLowerCase() ?? null;
    u.hash = '';
    const named = m[3]!.trim() || decodeURIComponent(u.pathname.split('/').pop() ?? '');
    out.push({ filename: named, url: u.toString(), sha256 });
  }
  return out;
}

/** The file of `name` on the index with this sha256: a wheel, or an error that says why not. */
export async function findIndexWheel(index: string, name: string, version: string, sha256: string, o: IndexOptions): Promise<FoundWheel> {
  const page = `${index.replace(/\/+$/, '')}/${normalName(name)}/`;
  const host = (() => { try { return new URL(index).hostname; } catch { return ''; } })();
  // Said before anything is asked: in a private network with the setting off, who can open it.
  if (host && !hostAllowed(host, o.privateOk?.() === true) && !neverReached(host)) {
    throw new Error(`network: the index ${hostOf(index)} is in a private network, and Battuta's setting «Los flujos pueden llegar a la red privada» (flowsPrivateNetworks) is off: whoever administers Battuta can turn it on`);
  }
  let body: Buffer | null;
  try { body = await getCapped(page, PAGE_MAX_BYTES, { ...net(o), accept: 'application/vnd.pypi.simple.v1+json, text/html;q=0.1' }); } catch (e) { throw unreachable(index, e); }
  if (!body) throw new Error(`missing: «${name}» is not on the index ${hostOf(index)}`);
  const file = listedFiles(body.toString('utf8'), page).find((f) => f.sha256 === sha256);
  if (!file) throw new Error(`sha256: no file of «${name}» ${version} on the index ${hostOf(index)} has the sha256 the flow declares`);
  if (!file.filename.endsWith('.whl')) {
    throw new Error(`sdist: the file of «${name}» ${version} with that sha256 is a source package (${file.filename.slice(0, 120)}), not a wheel: Battuta installs only wheels, which run nothing to be installed`);
  }
  return { filename: file.filename, url: file.url, size: 0 };
}

/** The wheel into `file` (created new, owner only), exactly the declared sha256 and within the size a wheel may have; anything else throws. */
export async function downloadIndexWheel(index: string, w: FoundWheel, sha256: string, file: string, o: IndexOptions): Promise<void> {
  try {
    await downloadTo(w.url, file, { maxSize: WHEEL_MAX_BYTES, sha256 }, net(o));
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (/^(sha256|size):/.test(m)) throw new Error(`sha256: the wheel «${w.filename.slice(0, 120)}» that arrived is not the one the flow declares`);
    throw unreachable(index, e);
  }
}
