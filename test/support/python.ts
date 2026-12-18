import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PythonRuntime, PYTHON_RELEASE, pythonPlatform } from '../../src/system/python/index.ts';

/**
 * The real Python Battuta brings, for the tests that run a step of code: downloaded once from its
 * pinned release (checked like in Battuta) into a cache in the system's temporary folder, then
 * checked whole before each use. Not in node_modules: the tree is read-only, and `npm ci` could
 * not remove it. Null when it cannot be had here (no network, no package for
 * this system): the test that needs it says so, and fails where the enclosure is required.
 */
const CACHE = join(tmpdir(), 'battuta-test-python');

let runtime: Promise<PythonRuntime | null> | undefined;

export function battutaPython(): Promise<PythonRuntime | null> {
  runtime ??= (async () => {
    const platform = pythonPlatform();
    if (!platform) return null;
    await mkdir(CACHE, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') await chmod(CACHE, 0o700);
    const python = new PythonRuntime({ home: CACHE, release: PYTHON_RELEASE, platform, fetch: (u, i) => fetch(u, i) });
    try { await python.ensure(); return python; } catch (e) {
      console.error('battutaPython:', (e as Error).message);
      return null;
    }
  })();
  return runtime;
}

/** With BATTUTA_TEST_ENCLOSURE_REQUIRED=1 (the CI on Linux and macOS) a missing enclosure is a failure, not a skip. */
export const ENCLOSURE_REQUIRED = process.env.BATTUTA_TEST_ENCLOSURE_REQUIRED === '1';

const PACKAGES = join(tmpdir(), 'battuta-test-python-packages');

/**
 * The network of a Battuta under test that sets up its own Python (`pythonDownload`): the pinned
 * package, fetched from GitHub once and kept in the system's temporary folder, then served from
 * there, so each test instance takes the tree out as an installation does without downloading
 * 100 MB again. Only the package of the release, only with its size and sha256; anything else fails.
 */
export async function cachedPythonPackage(url: string, init?: RequestInit): Promise<Response> {
  const asset = Object.values(PYTHON_RELEASE.assets).find((a) => a && url === `${PYTHON_RELEASE.base}/${a.file}`);
  if (!asset) throw new Error(`not the pinned package: ${url}`);
  const file = join(PACKAGES, asset.file);
  let bytes = await readFile(file).catch(() => null);
  if (!bytes || bytes.length !== asset.size || createHash('sha256').update(bytes).digest('hex') !== asset.sha256) {
    // Followed here: the package is checked below, and only its bytes leave this function.
    const got = await fetch(url, init?.signal ? { signal: init.signal } : {});
    if (!got.ok) return got;
    bytes = Buffer.from(await got.arrayBuffer());
    if (bytes.length !== asset.size || createHash('sha256').update(bytes).digest('hex') !== asset.sha256) throw new Error('the package is not the pinned one');
    await mkdir(PACKAGES, { recursive: true, mode: 0o700 });
    const part = `${file}.${process.pid}.part`;
    await writeFile(part, bytes, { mode: 0o600 });
    await rename(part, file);
  }
  return new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-length': String(bytes.length) } });
}

/** Removes a tree with read-only folders in it (Battuta's Python takes the write bit away): `rm -rf` alone fails there. */
export async function removeReadOnly(dir: string): Promise<void> {
  const open = async (d: string): Promise<void> => {
    const entries = await readdir(d, { withFileTypes: true }).catch(() => null);
    if (!entries) return;
    await chmod(d, 0o700).catch(() => {});
    for (const e of entries) if (e.isDirectory()) await open(join(d, e.name));
  };
  if (process.platform !== 'win32') await open(dir);
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
