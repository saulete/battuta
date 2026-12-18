import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { crc32, deflateRawSync } from 'node:zlib';
import type { Fetch } from '../../src/system/releases.ts';

/**
 * Wheels made in the test and a local server that stands in for PyPI (its JSON list of a version and
 * its host of files), so the libraries of a flow are tried without leaving this computer. The fetch
 * it gives sends PyPI's two hosts to the local server and refuses any other address: nothing here
 * reaches the internet.
 */

export interface ZipEntry { name: string; data?: Buffer | string; mode?: number }

/** A ZIP made on Unix (each entry's mode kept), deflated. */
export function zip(entries: readonly ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const raw = Buffer.from(e.data ?? '');
    const packed = deflateRawSync(raw);
    const crc = crc32(raw);
    const mode = e.mode ?? (e.name.endsWith('/') ? 0o040755 : 0o100644);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE((3 << 8) | 20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x800, 8); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((mode & 0xffff) << 16) >>> 0, 38); central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    offset += 30 + name.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

export interface MadeWheel { name: string; version: string; filename: string; bytes: Buffer; sha256: string }

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/**
 * A wheel of `name` `version`: its METADATA (with `requires`), WHEEL and RECORD, a module named after
 * it that says its version, and `extra` entries as given (a `..`, a link…).
 */
export function wheel(name: string, version: string, o: { tags?: string; requires?: string[]; files?: Record<string, string>; extra?: ZipEntry[] } = {}): MadeWheel {
  const dist = name.replace(/[-.]+/g, '_');
  const mod = dist.toLowerCase();
  const info = `${dist}-${version}.dist-info`;
  const meta = [`Metadata-Version: 2.1`, `Name: ${name}`, `Version: ${version}`, ...(o.requires ?? []).map((r) => `Requires-Dist: ${r}`), '', 'A library made in a test.'].join('\n');
  const files: ZipEntry[] = [
    { name: `${mod}/__init__.py`, data: `VERSION = ${JSON.stringify(version)}\n` },
    ...Object.entries(o.files ?? {}).map(([n, data]) => ({ name: n, data })),
    ...(o.extra ?? []),
    { name: `${info}/METADATA`, data: meta },
    { name: `${info}/WHEEL`, data: 'Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n' },
    { name: `${info}/RECORD`, data: '' },
  ];
  const bytes = zip(files);
  return { name, version, filename: `${dist}-${version}-${o.tags ?? 'py3-none-any'}.whl`, bytes, sha256: sha(bytes) };
}

interface Listed { filename: string; packagetype: string; sha256: string; served: Buffer }

/** The local PyPI: what each version lists, and what its host of files serves. */
export async function fakePyPI(): Promise<{ fetch: Fetch; add(w: MadeWheel, o?: { packagetype?: string; served?: Buffer }): void; offline(on: boolean): void; requests: string[]; close(): Promise<void> }> {
  const versions = new Map<string, Listed[]>();
  const files = new Map<string, Buffer>();
  const requests: string[] = [];
  let down = false;
  const server: Server = createServer((req, res) => {
    const url = req.url ?? '';
    requests.push(url);
    const list = /^\/pypi\/([^/]+)\/([^/]+)\/json$/.exec(url);
    if (list) {
      const key = `${decodeURIComponent(list[1]!).toLowerCase()}/${decodeURIComponent(list[2]!)}`;
      const got = versions.get(key);
      if (!got) { res.writeHead(404).end(); return; }
      const body = JSON.stringify({ urls: got.map((f) => ({ filename: f.filename, packagetype: f.packagetype, size: f.served.length, url: `https://files.pythonhosted.org/packages/${f.filename}`, digests: { sha256: f.sha256 } })) });
      res.writeHead(200, { 'content-type': 'application/json' }).end(body);
      return;
    }
    const file = /^\/files\/packages\/(.+)$/.exec(url);
    const bytes = file ? files.get(decodeURIComponent(file[1]!)) : undefined;
    if (!bytes) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-length': String(bytes.length) }).end(bytes);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const fetchLocal: Fetch = async (url, init) => {
    if (down) throw new TypeError('fetch failed');
    const u = new URL(url);
    if (u.protocol !== 'https:') throw new Error(`the test refuses ${u.protocol}`);
    const path = u.hostname === 'pypi.org' ? u.pathname : u.hostname === 'files.pythonhosted.org' ? `/files${u.pathname}` : null;
    if (path === null) throw new Error(`the test reaches no other host: ${u.hostname}`);
    return fetch(`http://127.0.0.1:${port}${path}`, init);
  };
  return {
    fetch: fetchLocal,
    add(w, o = {}) {
      const key = `${w.name.toLowerCase()}/${w.version}`;
      const served = o.served ?? w.bytes;
      versions.set(key, [...(versions.get(key) ?? []), { filename: w.filename, packagetype: o.packagetype ?? 'bdist_wheel', sha256: w.sha256, served }]);
      files.set(w.filename, served);
    },
    offline(on) { down = on; },
    requests,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
