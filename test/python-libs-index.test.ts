import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, readFile, realpath } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { networkInterfaces } from 'node:os';
import { PythonLibraries } from '../src/system/python-libs/index.ts';
import { listedFiles } from '../src/system/python-libs/simple-index.ts';
import { indexNet } from '../src/system/python-libs/index.ts';
import { safeLookup, safeNet } from '../src/system/safe-net/index.ts';
import { pythonPlatform } from '../src/system/python/index.ts';
import type { Library } from '../src/core/flows/index.ts';
import { tempDir } from './helpers.ts';
import { removeReadOnly } from './support/python.ts';
import { fakePyPI, wheel, type MadeWheel } from './support/wheels.ts';

/**
 * «Flujos, tanda 2», libraries from another index than PyPI (the person turned that brake off): a
 * simple repository read as pip reads it, in JSON (PEP 691) or HTML (PEP 503), the file found by the
 * declared sha256 and checked as it arrives, through the checked network of the public Internet only
 * (INDEX_NET): never this computer, a private network nor a cloud's metadata, written or looked up.
 * A library without an index still comes from PyPI. The index here is a server on this computer,
 * reached under a public name by the test's fetch (the real one would refuse it, as tested below).
 */

const PUBLIC = 'https://indice.ejemplo.invalid';

const PLATFORM = pythonPlatform() ?? 'linux-x64';
const posix = process.platform !== 'win32';

/** A simple index on this computer: `/simple/<name>/` in JSON or HTML, files under `/f/`. */
async function fakeIndex(json: boolean, at = PUBLIC): Promise<{ url: string; fetch: typeof fetch; add(w: MadeWheel, served?: Buffer): void; requests: string[]; redirect: Map<string, string>; fileAt: Map<string, string>; outside: string[]; close(): Promise<void> }> {
  const listed = new Map<string, MadeWheel[]>();
  const files = new Map<string, Buffer>();
  const requests: string[] = [];
  const redirect = new Map<string, string>();
  const fileAt = new Map<string, string>();
  const outside: string[] = [];
  const server: Server = createServer((req, res) => {
    const url = req.url ?? '';
    requests.push(`${url} ${req.headers.accept ?? ''}`);
    const to = redirect.get(url);
    if (to) { res.writeHead(302, { location: to }).end(); return; }
    const page = /^\/simple\/([^/]+)\/$/.exec(url);
    if (page) {
      const got = listed.get(page[1]!);
      if (!got) { res.writeHead(404).end(); return; }
      if (json) {
        res.writeHead(200, { 'content-type': 'application/vnd.pypi.simple.v1+json' }).end(JSON.stringify({ meta: { 'api-version': '1.0' }, name: page[1], files: got.map((w) => ({ filename: w.filename, url: fileAt.get(w.filename) ?? `../../f/${w.filename}`, hashes: { sha256: w.sha256 } })) }));
      } else {
        res.writeHead(200, { 'content-type': 'text/html' }).end(`<!DOCTYPE html><html><body>${got.map((w) => `<a href="/f/${w.filename}#sha256=${w.sha256}">${w.filename}</a><br/>`).join('')}</body></html>`);
      }
      return;
    }
    const file = /^\/f\/(.+)$/.exec(url);
    const bytes = file ? files.get(decodeURIComponent(file[1]!)) : undefined;
    if (!bytes) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-length': String(bytes.length) }).end(bytes);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `${at}/simple/`,
    // The public name, to this server; any other address is never reached (the test fails if it is).
    fetch: (async (u: string | URL, i?: RequestInit) => {
      const to = String(u);
      if (!to.startsWith(at)) { outside.push(to); throw new Error(`reached ${to}`); }
      return fetch(`http://127.0.0.1:${port}${to.slice(at.length)}`, i);
    }) as typeof fetch,
    redirect, fileAt, outside,
    add(w, served) { const n = w.name.toLowerCase().replace(/[-_.]+/g, '-'); listed.set(n, [...(listed.get(n) ?? []), w]); files.set(w.filename, served ?? w.bytes); },
    requests,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function world(json: boolean, o: { at?: string; privateOk?: () => boolean } = {}) {
  const t = await tempDir('battuta-libs-index-');
  const home = await realpath(t.dir);
  if (posix) await chmod(home, 0o700);
  const pypi = await fakePyPI();
  const index = await fakeIndex(json, o.at);
  const libs = new PythonLibraries({ home, platform: PLATFORM, pythonVersion: '3.13.1', fetch: pypi.fetch, indexFetch: index.fetch, ...(o.privateOk ? { indexPrivate: o.privateOk } : {}) });
  return {
    pypi, index, libs, home,
    cleanup: async () => { await pypi.close(); await index.close(); await removeReadOnly(home); await t.cleanup(); },
  };
}

for (const json of [true, false]) {
  test(`a library from another index (${json ? 'JSON, PEP 691' : 'HTML, PEP 503'}) beside one from PyPI: each from its own, by its fingerprint`, async () => {
    const w = await world(json);
    try {
      const own = wheel('Propia_Lib', '1.0.0');
      const pub = wheel('one', '1.0.0');
      w.index.add(own);
      w.pypi.add(pub);
      const libs: Library[] = [
        { nombre: own.name, version: own.version, indice: w.index.url, wheels: { todas: own.sha256 } },
        { nombre: pub.name, version: pub.version, wheels: { todas: pub.sha256 } },
      ];
      const done = await w.libs.install(libs, 'v-' + 'c'.repeat(64));
      const site = await w.libs.site(done);
      assert.match(await readFile(join(site, 'propia_lib', '__init__.py'), 'utf8'), /1\.0\.0/);
      assert.match(await readFile(join(site, 'one', '__init__.py'), 'utf8'), /1\.0\.0/);
      // The project's page by its normal name, asking for JSON first; never PyPI for the indexed one.
      assert.ok(w.index.requests.some((r) => r.startsWith('/simple/propia-lib/ application/vnd.pypi.simple.v1+json')), w.index.requests.join('\n'));
      assert.ok(!w.pypi.requests.some((r) => /propia/i.test(r)));
    } finally { await w.cleanup(); }
  });
}

test('another index: the file that arrives is the declared one or nothing; a source package or a name not there is refused', async () => {
  const w = await world(false);
  try {
    const good = wheel('propia', '1.0.0');
    const evil = wheel('propia', '1.0.0', { files: { 'propia/evil.py': 'import os\n' } });
    w.index.add(good, evil.bytes);
    await assert.rejects(w.libs.install([{ nombre: 'propia', version: '1.0.0', indice: w.index.url, wheels: { todas: good.sha256 } }], 'v-' + 'd'.repeat(64)), /^Error: sha256: the wheel .* that arrived is not the one the flow declares/);
    await assert.rejects(w.libs.install([{ nombre: 'propia', version: '1.0.0', indice: w.index.url, wheels: { todas: '0'.repeat(64) } }], 'v-' + 'd'.repeat(64)), /^Error: sha256: no file of «propia» 1\.0\.0 on the index indice\.ejemplo\.invalid has the sha256/);
    await assert.rejects(w.libs.install([{ nombre: 'nada', version: '1.0.0', indice: w.index.url, wheels: { todas: good.sha256 } }], 'v-' + 'd'.repeat(64)), /^Error: missing: «nada» is not on the index/);
    const sdist = { ...wheel('fuente', '1.0.0'), filename: 'fuente-1.0.0.tar.gz' };
    w.index.add(sdist);
    await assert.rejects(w.libs.install([{ nombre: 'fuente', version: '1.0.0', indice: w.index.url, wheels: { todas: sdist.sha256 } }], 'v-' + 'd'.repeat(64)), /^Error: sdist:/);
  } finally { await w.cleanup(); }
});

test('only the public Internet: this computer, a private network or a cloud\'s metadata is never asked, written as the index, as a file, in a redirect or as what a name looks up to', async () => {
  const w = await world(true);
  try {
    const one = wheel('one', '1.0.0');
    const install = (indice: string, sha = one.sha256) => w.libs.install([{ nombre: 'one', version: '1.0.0', indice, wheels: { todas: sha } }], 'v-' + 'e'.repeat(64));
    // Written as the index: refused before any request.
    for (const indice of ['http://localhost:9/simple/', 'https://127.0.0.1/simple/', 'https://[::1]/simple/', 'https://10.0.0.5/simple/', 'https://192.168.1.2/simple/', 'https://[fd00::1]/simple/', 'https://169.254.169.254/simple/', 'https://metadata.google.internal/simple/']) {
      await assert.rejects(install(indice), /^Error: network:/, indice);
    }
    assert.deepEqual(w.index.requests, [], 'none reached');
    // The page of a public index names a file in a private network, or sends its page there: refused, never asked.
    w.index.add(one);
    w.index.fileAt.set(one.filename, 'https://10.0.0.7/f/one.whl');
    await assert.rejects(install(w.index.url), /^Error: network:/);
    w.index.fileAt.clear();
    w.index.redirect.set('/simple/one/', 'https://192.168.0.3/simple/one/');
    await assert.rejects(install(w.index.url), /^Error: network:/);
    w.index.redirect.clear();
    assert.ok(await install(w.index.url), 'from the public index itself it installs');
    assert.deepEqual(w.index.outside, [], 'no request ever left for another address');
  } finally { await w.cleanup(); }
  // Battuta's own network for an index: a public name that looks up to a private address is refused when the socket opens.
  for (const address of ['10.0.0.5', '127.0.0.1', '169.254.169.254']) {
    const net = safeNet(indexNet(() => false), (_h, _o, cb) => cb(null, [{ address, family: 4 }]));
    try {
      await assert.rejects(net.fetch('https://indice.ejemplo.invalid/simple/one/'), /blocked address/, address);
    } finally { await net.close(); }
  }
});

test('«Los flujos pueden llegar a la red privada»: on, an index in a private network installs; off, it is said who can turn it on and nothing is asked', async () => {
  const one = wheel('one', '1.0.0');
  let on = true;
  const w = await world(true, { at: 'https://10.1.2.3', privateOk: () => on });
  try {
    w.index.add(one);
    const install = () => w.libs.install([{ nombre: 'one', version: '1.0.0', indice: w.index.url, wheels: { todas: one.sha256 } }], 'v-' + 'f'.repeat(64));
    on = false;
    await assert.rejects(install(), /^Error: network: the index 10\.1\.2\.3 is in a private network, and Battuta's setting «Los flujos pueden llegar a la red privada» \(flowsPrivateNetworks\) is off/);
    assert.deepEqual(w.index.requests, [], 'nothing asked with it off');
    on = true;
    assert.ok(await install(), 'read at each request: on now, it installs');
    // On, a public index still cannot send the file to this computer or a cloud's metadata.
    const own = Object.values(networkInterfaces()).flat().find((i) => i && !i.internal && i.family === 'IPv4')?.address;
    const two = wheel('two', '1.0.0');
    w.index.add(two);
    // This computer's own address inside an IPv6 (`[::ffff:192.168.1.146]`) is still this computer; link-local is never, as for the code steps.
    const mine = own ? [`https://${own}/f/two.whl`, `https://[::ffff:${own}]/f/two.whl`] : [];
    for (const there of ['https://127.0.0.1/f/two.whl', 'https://[::ffff:127.0.0.1]/f/two.whl', 'https://0.0.0.0/f/two.whl', 'https://169.254.169.254/f/two.whl', 'https://169.254.10.20/f/two.whl', 'https://[fe80::1]/f/two.whl', ...mine]) {
      w.index.fileAt.set(two.filename, there);
      await assert.rejects(w.libs.install([{ nombre: 'two', version: '1.0.0', indice: w.index.url, wheels: { todas: two.sha256 } }], 'v-' + '9'.repeat(64)), /^Error: network:/, there);
    }
    assert.deepEqual(w.index.outside, [], 'never asked');
  } finally { await w.cleanup(); }
  // The lookup when the socket opens: a private network with it on, never this computer or a cloud's metadata.
  const looked = (privateOk: boolean, address: string) => new Promise<string | null>((done) => {
    const family = address.includes(':') ? 6 : 4;
    safeLookup(indexNet(() => privateOk), (_h, _o, cb) => cb(null, [{ address, family }]))('indice.oficina.example', { all: true }, (e) => done(e ? (e as NodeJS.ErrnoException).code ?? 'error' : null));
  });
  assert.equal(await looked(true, '10.0.0.5'), null);
  assert.equal(await looked(true, '192.168.1.20'), null);
  assert.equal(await looked(false, '10.0.0.5'), 'EBLOCKED');
  const own = Object.values(networkInterfaces()).flat().find((i) => i && !i.internal && i.family === 'IPv4')?.address;
  for (const address of ['127.0.0.1', '127.0.1.1', '::1', '::ffff:127.0.0.1', '0.0.0.0', '169.254.169.254', '169.254.10.20', 'fe80::1', ...(own ? [own, `::ffff:${own}`] : [])]) {
    assert.equal(await looked(true, address), 'EBLOCKED', address);
  }
});

test('the links of a simple page: relative or absolute, the sha256 from the fragment, entities decoded', () => {
  const page = 'https://indice.ejemplo.invalid/simple/x/';
  const sha = 'b'.repeat(64);
  assert.deepEqual(listedFiles(`<a href="../../p/x-1.0-py3-none-any.whl#sha256=${sha.toUpperCase()}" data-requires-python="&gt;=3.8">x-1.0-py3-none-any.whl</a>`, page), [
    { filename: 'x-1.0-py3-none-any.whl', url: 'https://indice.ejemplo.invalid/p/x-1.0-py3-none-any.whl', sha256: sha },
  ]);
  assert.deepEqual(listedFiles(`<a href='https://cdn.ejemplo.invalid/x.whl?a=1&amp;b=2#md5=1&sha256=${sha}'></a>`, page), [
    { filename: 'x.whl', url: 'https://cdn.ejemplo.invalid/x.whl?a=1&b=2', sha256: sha },
  ]);
  assert.deepEqual(listedFiles('{"files":[{"filename":"x.whl","url":"/f/x.whl","hashes":{}}]}', page), [{ filename: 'x.whl', url: 'https://indice.ejemplo.invalid/f/x.whl', sha256: null }]);
  assert.deepEqual(listedFiles('{roto', page), []);
});
