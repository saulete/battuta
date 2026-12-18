import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { isNewer, parseVersion, verifyManifest, MANIFEST_MAX_BYTES, SIGNATURE_MAX_BYTES, type Manifest, type ReleaseKey } from './release-manifest.ts';

/**
 * Where Battuta looks for its published versions: the latest release of this repository, by
 * its download address. Not GitHub's API, which allows 60 requests an hour per address: an office of
 * thirty computers behind one address would run out. Nothing about the person is sent. Nothing
 * outside the code changes the address or the keys: the caller passes RELEASE_KEYS.
 */
export const RELEASE_REPO = 'saulete/battuta';

export const latestUrl = (name: string): string => `https://github.com/${RELEASE_REPO}/releases/latest/download/${name}`;
/** A version's own package: from its tag, never «latest» (a release published meanwhile cannot slip in). */
export const downloadUrl = (version: string, file: string): string => `https://github.com/${RELEASE_REPO}/releases/download/v${version}/${file}`;
/** The release's own page: built from the version, never from anything the manifest says. */
export const releasePage = (version: string): string => `https://github.com/${RELEASE_REPO}/releases/tag/v${version}`;

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * GitHub's own hosts: the site, and where it serves the files of a release. `*.githubusercontent.com`
 * also serves content anyone can write (raw files, gists): what comes from here is trusted only
 * because it is then checked (the manifest's signature, a package's sha256 from the signed manifest).
 * Never use getCapped for anything that is not checked that way.
 */
function allowedUrl(u: URL, hosts: Hosts = 'github'): boolean {
  // Another index of Python libraries the person allowed: any host over https (its files may be on
  // another), http only on this computer; what arrives is believed only by its sha256 from the flow.
  // Its fetch is the checked one (src/system/safe-net/), and its caller refuses more (`also`).
  if (hosts === 'index') return !u.username && !u.password && (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)));
  if (u.protocol !== 'https:' || u.port !== '' || u.username || u.password) return false;
  const host = u.hostname;
  // PyPI, for a flow's libraries: its index and the host of its files, nothing else.
  if (hosts === 'pypi') return host === 'pypi.org' || host === 'files.pythonhosted.org';
  // The npm registry, for what a version leaves out: that one host, nothing it redirects to.
  if (hosts === 'npm') return host === 'registry.npmjs.org';
  return host === 'github.com' || host.endsWith('.githubusercontent.com');
}

type Hosts = 'github' | 'npm' | 'pypi' | 'index';

const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export interface GetOptions {
  fetch: Fetch;
  /** One file, from the first byte asked to the last received (each file of a look has its own). */
  totalMs?: number;
  /** Nothing received for this long, before or after the headers: given up. */
  stallMs?: number;
  /** Which servers it may reach: GitHub's (default), only the npm registry, only PyPI, or another index of Python libraries. */
  hosts?: Hosts;
  /** What it asks the server for (default: the file's bytes). */
  accept?: string;
  /** Another index: each address, the first and every redirect, must also pass this. */
  also?: (u: URL) => boolean;
  /** Stops it from outside (Battuta closing). */
  signal?: AbortSignal;
}

/**
 * A file from GitHub, at most `cap` bytes. Redirects are followed here, only over HTTPS and only to
 * GitHub's hosts, five at most; their addresses carry signed queries and are never logged. A missing
 * file is null. Anything else (network, a stall, too large, a status) throws a short reason.
 */
export async function getCapped(url: string, cap: number, o: GetOptions): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  return (await receive(url, cap, o, (b) => { chunks.push(Buffer.from(b)); })) ? Buffer.concat(chunks) : null;
}

/**
 * A package from GitHub into `file` (created new, owner only), checked as it arrives: exactly `size`
 * bytes with this `sha256`, both from the signed manifest. Anything else throws, and the file must
 * then be thrown away by the caller. `onProgress` hears the bytes written so far, after each chunk.
 */
export async function downloadTo(url: string, file: string, want: { size: number; sha256: string } | { maxSize: number; sha256: string } | { maxSize: number; integrity: string }, o: GetOptions, onProgress?: (received: number) => void): Promise<void> {
  const fh = await open(file, 'wx', 0o600);
  const h256 = createHash('sha256');
  const h512 = createHash('sha512');
  const cap = 'size' in want ? want.size : want.maxSize;
  let size = 0;
  try {
    let found: boolean;
    try { found = await receive(url, cap, o, async (b) => { size += b.length; h256.update(b); h512.update(b); await fh.write(b); onProgress?.(size); }); } catch (e) {
      throw (e as Error).message === 'too-large' ? new Error(`size: more than the ${cap} bytes allowed`) : e;
    }
    if (!found) throw new Error('missing');
  } finally { await fh.close(); }
  if ('size' in want || 'sha256' in want) {
    if ('size' in want && size !== want.size) throw new Error(`size: ${size} bytes, the manifest says ${want.size}`);
    const got = h256.digest('hex');
    if (got !== want.sha256) throw new Error(`sha256: ${got} is not the manifest's`);
  } else {
    // npm's integrity: «sha512-» and the digest in base64, as package-lock.json and the manifest have it.
    const got = `sha512-${h512.digest('base64')}`;
    if (got !== want.integrity) throw new Error('sha512: the package from npm is not the one the manifest signed');
  }
}

/** The body of a file from GitHub or the npm registry, chunk by chunk, at most `cap` bytes; false when it is not there. */
async function receive(url: string, cap: number, o: GetOptions, onChunk: (b: Uint8Array) => void | Promise<void>): Promise<boolean> {
  const ctrl = new AbortController();
  const outside = () => ctrl.abort(new Error('aborted'));
  if (o.signal?.aborted) outside();
  o.signal?.addEventListener('abort', outside, { once: true });
  const total = setTimeout(() => ctrl.abort(new Error('timeout')), o.totalMs ?? 60_000);
  total.unref?.();
  let stall: ReturnType<typeof setTimeout> | null = null;
  const arm = () => {
    if (stall) clearTimeout(stall);
    stall = setTimeout(() => ctrl.abort(new Error('stalled')), o.stallMs ?? 20_000);
    stall.unref?.();
  };
  try {
    let at = url;
    for (let hop = 0; ; hop++) {
      let u: URL;
      try { u = new URL(at); } catch { throw new Error('redirect'); }
      if (!allowedUrl(u, o.hosts) || (o.also && !o.also(u))) throw new Error('redirect');
      arm();
      const res = await o.fetch(at, { redirect: 'manual', signal: ctrl.signal, headers: { accept: o.accept ?? 'application/octet-stream' } });
      if (REDIRECTS.has(res.status)) {
        const next = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        if (!next || hop >= MAX_REDIRECTS) throw new Error('redirect');
        try { at = new URL(next, at).toString(); } catch { throw new Error('redirect'); }
        continue;
      }
      if (res.status === 404) { await res.body?.cancel().catch(() => {}); return false; }
      if (res.status !== 200 || !res.body) { await res.body?.cancel().catch(() => {}); throw new Error(`status ${res.status}`); }
      const declared = Number(res.headers.get('content-length') ?? '0');
      if (declared > cap) { await res.body.cancel().catch(() => {}); throw new Error('too-large'); }
      let size = 0;
      const reader = res.body.getReader();
      for (;;) {
        arm();
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > cap) { await reader.cancel().catch(() => {}); throw new Error('too-large'); }
        await onChunk(value);
      }
      return true;
    }
  } catch (e) {
    const reason = ctrl.signal.aborted ? (ctrl.signal.reason as Error)?.message ?? 'aborted' : (e as Error)?.message ?? String(e);
    throw new Error(reason);
  } finally {
    clearTimeout(total);
    if (stall) clearTimeout(stall);
    o.signal?.removeEventListener('abort', outside);
    ctrl.abort();
  }
}

export type ReleaseLook =
  /** The manifest as signed and its signature come along: an install verifies them again itself. */
  | { kind: 'newer'; manifest: Manifest; bytes?: Buffer; sig?: Buffer }
  | { kind: 'none' }
  | { kind: 'failed'; reason: 'network' | 'redirect' | 'too-large' | 'signature' | 'manifest' | 'no-keys' };

/**
 * The latest published version, if a trusted key signed it and it is newer than `running`. No
 * release yet, or the same or an older version: none. Never throws: a failure is quiet (offline, a
 * closed network) and the next look tries again. Without trusted keys (a build before the keys
 * exist) nothing could verify, so nothing is asked.
 */
export async function lookLatest(o: { fetch: Fetch; keys: readonly ReleaseKey[]; running: string } & Omit<GetOptions, 'fetch'>): Promise<ReleaseLook> {
  if (o.keys.length === 0) return { kind: 'failed', reason: 'no-keys' };
  if (!parseVersion(o.running)) return { kind: 'failed', reason: 'manifest' };
  let bytes: Buffer | null;
  let sig: Buffer | null;
  try {
    bytes = await getCapped(latestUrl('release.json'), MANIFEST_MAX_BYTES, o);
    if (!bytes) return { kind: 'none' };
    sig = await getCapped(latestUrl('release.json.sig'), SIGNATURE_MAX_BYTES, o);
    if (!sig) return { kind: 'failed', reason: 'signature' };
  } catch (e) {
    const m = (e as Error).message;
    return { kind: 'failed', reason: m === 'redirect' ? 'redirect' : m === 'too-large' ? 'too-large' : 'network' };
  }
  const v = verifyManifest(bytes, sig, o.keys);
  if (!v.ok) return { kind: 'failed', reason: v.reason === 'manifest' ? 'manifest' : v.reason === 'too-large' ? 'too-large' : 'signature' };
  return isNewer(v.manifest.version, o.running) ? { kind: 'newer', manifest: v.manifest, bytes, sig } : { kind: 'none' };
}
