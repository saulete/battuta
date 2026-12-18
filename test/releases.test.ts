import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { lookLatest, getCapped, latestUrl, releasePage, RELEASE_REPO, type Fetch } from '../src/system/releases.ts';
import { keyOf, signManifest, signatureFile, LAYOUT, type Manifest, type ReleaseKey } from '../src/system/release-manifest.ts';

function pair(): { key: ReleaseKey; priv: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { key: keyOf(publicKey), priv: privateKey };
}

const manifest = (version: string): Manifest => ({
  product: 'battuta', format: 1, layout: LAYOUT, version, date: '2026-11-14T10:00:00.000Z', commit: 'a'.repeat(40),
  notes: { es: '## Novedades\n\n- Algo.', en: '## What is new\n\n- Something.' },
  packages: [{ platform: 'darwin', arch: 'arm64', file: `battuta-${version}-darwin-arm64.tar.gz`, size: 1000, sha256: 'b'.repeat(64), tree: 'd'.repeat(64), unpacked: { bytes: 2000, entries: 10 }, npm: [] }],
});

/** A fake GitHub: answers by URL, with redirects to the asset host as GitHub does. */
function github(files: Record<string, Buffer | number>, o: { redirectTo?: (name: string) => string } = {}): { fetch: Fetch; asked: string[] } {
  const asked: string[] = [];
  const f: Fetch = async (url, init) => {
    asked.push(String(url));
    assert.equal(init?.redirect, 'manual', 'redirects are followed by hand');
    const u = new URL(String(url));
    if (u.hostname === 'github.com') {
      const name = u.pathname.split('/').pop()!;
      return new Response(null, { status: 302, headers: { location: o.redirectTo ? o.redirectTo(name) : `https://release-assets.githubusercontent.com/x/${name}?sig=secret` } });
    }
    const name = u.pathname.split('/').pop()!;
    const body = files[name];
    if (body === undefined) return new Response('not found', { status: 404 });
    if (typeof body === 'number') return new Response(null, { status: body });
    return new Response(new Uint8Array(body), { status: 200 });
  };
  return { fetch: f, asked };
}

function signed(version: string, priv: KeyObject): Record<string, Buffer> {
  const bytes = Buffer.from(JSON.stringify(manifest(version), null, 2));
  return { 'release.json': bytes, 'release.json.sig': Buffer.from(signatureFile([signManifest(bytes, priv)])) };
}

test('where it looks: the latest release of this repository, by its download address (no API, no limit per IP)', () => {
  assert.equal(latestUrl('release.json'), `https://github.com/${RELEASE_REPO}/releases/latest/download/release.json`);
  assert.equal(releasePage('0.3.1'), `https://github.com/${RELEASE_REPO}/releases/tag/v0.3.1`);
});

test('a newer signed release is found; the same or an older one is not offered', async () => {
  const { key, priv } = pair();
  const r = await lookLatest({ fetch: github(signed('0.3.1', priv)).fetch, keys: [key], running: '0.3.0' });
  assert.equal(r.kind, 'newer');
  assert.equal(r.kind === 'newer' && r.manifest.version, '0.3.1');
  assert.deepEqual(await lookLatest({ fetch: github(signed('0.3.0', priv)).fetch, keys: [key], running: '0.3.0' }), { kind: 'none' });
  // An older signed manifest served again (a replay, or a stale mirror): never a downgrade.
  assert.deepEqual(await lookLatest({ fetch: github(signed('0.2.9', priv)).fetch, keys: [key], running: '0.3.0' }), { kind: 'none' });
});

test('no release published yet: nothing to offer, not a failure', async () => {
  const { key } = pair();
  assert.deepEqual(await lookLatest({ fetch: github({}).fetch, keys: [key], running: '0.3.0' }), { kind: 'none' });
});

test('a release signed by a key that is not trusted is refused', async () => {
  const { key } = pair();
  const other = pair();
  assert.deepEqual(await lookLatest({ fetch: github(signed('0.3.1', other.priv)).fetch, keys: [key], running: '0.3.0' }), { kind: 'failed', reason: 'signature' });
});

test('redirects only to GitHub\'s own hosts, over HTTPS, five at most', async () => {
  const { key, priv } = pair();
  const files = signed('0.3.1', priv);
  for (const to of ['https://evil.example/release.json', 'http://release-assets.githubusercontent.com/release.json', 'https://github.com.evil.example/x', 'https://githubusercontent.com.evil.example/x']) {
    const r = await lookLatest({ fetch: github(files, { redirectTo: () => to }).fetch, keys: [key], running: '0.3.0' });
    assert.deepEqual(r, { kind: 'failed', reason: 'redirect' }, to);
  }
  // A loop of redirects inside github.com.
  const loop: Fetch = async (url) => new Response(null, { status: 302, headers: { location: String(url) } });
  assert.deepEqual(await lookLatest({ fetch: loop, keys: [key], running: '0.3.0' }), { kind: 'failed', reason: 'redirect' });
  // objects.githubusercontent.com is GitHub's too.
  const ok = await lookLatest({ fetch: github(files, { redirectTo: (n) => `https://objects.githubusercontent.com/a/${n}` }).fetch, keys: [key], running: '0.3.0' });
  assert.equal(ok.kind, 'newer');
});

test('a body larger than its cap is cut and refused; a body that stalls is given up', async () => {
  const big: Fetch = async () => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(16 * 1024)); } }), { status: 200 });
  await assert.rejects(getCapped('https://github.com/x', 64 * 1024, { fetch: big }), /too-large/);
  const stall: Fetch = async (_u, init) => new Response(new ReadableStream({
    start(c) { c.enqueue(new Uint8Array(10)); init?.signal?.addEventListener('abort', () => c.error(new Error('aborted'))); },
  }), { status: 200 });
  await assert.rejects(getCapped('https://github.com/x', 1024, { fetch: stall, stallMs: 100 }), /stalled|aborted/);
});

test('a network failure is a quiet failure, never an error thrown at the caller', async () => {
  const { key } = pair();
  const down: Fetch = async () => { throw new TypeError('fetch failed'); };
  assert.deepEqual(await lookLatest({ fetch: down, keys: [key], running: '0.3.0' }), { kind: 'failed', reason: 'network' });
});

test('nothing outside the code changes where it looks or with which keys', async () => {
  for (const f of ['../src/system/releases.ts', '../src/core/release-check.ts']) {
    const src = await readFile(new URL(f, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /process\.env/, f);
  }
  // The wiring and its updates part, where the release check is made.
  const wiring = (await Promise.all(['../src/wiring.ts', '../src/wiring/updates.ts'].map((f) => readFile(new URL(f, import.meta.url), 'utf8')))).join('\n');
  // The only outside switch is turning the look off.
  const envs = [...wiring.matchAll(/env\.(BATTUTA_[A-Z_]*(?:RELEASE|UPDATE)[A-Z_]*)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(envs)], ['BATTUTA_UPDATE_CHECK']);
  // The real look takes only these, with the code's keys: no setting, variable or extension in it.
  assert.match(wiring, /lookLatest\(\{ fetch: \(u, i\) => fetch\(u, i\), keys: RELEASE_KEYS, running: releaseRunning, signal \}\)/);
  // releases.ts depends on nothing but the manifest's module.
  const releases = await readFile(new URL('../src/system/releases.ts', import.meta.url), 'utf8');
  assert.deepEqual([...releases.matchAll(/from '([^']+)'/g)].map((m) => m[1]).filter((m) => !m!.startsWith('node:')), ['./release-manifest.ts']);
  // The extension contract offers nothing about releases.
  const extension = await readFile(new URL('../src/core/extension.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(extension, /release|RELEASE_KEYS|lookLatest/i);
});

test('without trusted keys nothing could verify: nothing is asked at all', async () => {
  let asked = 0;
  const f: Fetch = async () => { asked++; return new Response(null, { status: 404 }); };
  assert.deepEqual(await lookLatest({ fetch: f, keys: [], running: '0.3.0' }), { kind: 'failed', reason: 'no-keys' });
  assert.equal(asked, 0);
});

test('a running version that is not x.y.z: a quiet failure, never a throw', async () => {
  const { key } = pair();
  assert.deepEqual(await lookLatest({ fetch: github({}).fetch, keys: [key], running: 'dev' }), { kind: 'failed', reason: 'manifest' });
});

test('addresses with a port or a user are refused, even on github.com', async () => {
  const ok = async () => new Response(new Uint8Array([1]), { status: 200 });
  for (const u of ['https://github.com:8443/x', 'https://user:pw@github.com/x', 'https://evil@github.com/x']) {
    await assert.rejects(getCapped(u, 10, { fetch: ok }), /redirect/, u);
  }
});

test('redirects: relative ones are followed, five pass and six do not, one without a place or with a broken one is refused', async () => {
  const hops = (n: number): Fetch => async (url) => {
    const k = Number(new URL(url).searchParams.get('k') ?? '0');
    return k < n ? new Response(null, { status: 302, headers: { location: `/x?k=${k + 1}` } }) : new Response(new Uint8Array([7]), { status: 200 });
  };
  assert.deepEqual(await getCapped('https://github.com/x', 10, { fetch: hops(5) }), Buffer.from([7]));
  await assert.rejects(getCapped('https://github.com/x', 10, { fetch: hops(6) }), /redirect/);
  await assert.rejects(getCapped('https://github.com/x', 10, { fetch: async () => new Response(null, { status: 302 }) }), /redirect/);
  await assert.rejects(getCapped('https://github.com/x', 10, { fetch: async () => new Response(null, { status: 302, headers: { location: 'http://[bad' } }) }), /redirect/);
  // 304 is not a redirect: an answer that is not the file.
  await assert.rejects(getCapped('https://github.com/x', 10, { fetch: async () => new Response(null, { status: 304 }) }), /status 304/);
});

test('a declared length above the cap is refused before reading; a server error is a failure', async () => {
  let cancelled = false;
  const lying: Fetch = async () => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1)); }, cancel() { cancelled = true; } }), { status: 200, headers: { 'content-length': '999999' } });
  await assert.rejects(getCapped('https://github.com/x', 100, { fetch: lying }), /too-large/);
  assert.equal(cancelled, true, 'the body is dropped unread');
  const { key } = pair();
  const down: Fetch = async () => new Response('busy', { status: 503 });
  assert.deepEqual(await lookLatest({ fetch: down, keys: [key], running: '0.3.0' }), { kind: 'failed', reason: 'network' });
});

test('the manifest without its signature: a failure, not «nothing new»', async () => {
  const { key, priv } = pair();
  const files = signed('0.3.1', priv);
  delete (files as Record<string, Buffer | undefined>)['release.json.sig'];
  assert.deepEqual(await lookLatest({ fetch: github(files).fetch, keys: [key], running: '0.3.0' }), { kind: 'failed', reason: 'signature' });
});

test('a stall before the answer, and Battuta closing, both cut the request', async () => {
  const hang: Fetch = (_u, init) => new Promise((_r, reject) => { init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))); });
  await assert.rejects(getCapped('https://github.com/x', 10, { fetch: hang, stallMs: 50 }), /stalled/);
  const ctrl = new AbortController();
  const p = getCapped('https://github.com/x', 10, { fetch: hang, signal: ctrl.signal });
  ctrl.abort();
  await assert.rejects(p, /aborted/);
});
