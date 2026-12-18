import { downloadTo, getCapped, type Fetch } from '../releases.ts';

/**
 * A declared wheel fetched from PyPI (plan of Flujos, second part, A2): only over HTTPS, only from
 * PyPI's index (`pypi.org`) and its host of files (`files.pythonhosted.org`), never through a
 * redirect elsewhere (releases.ts). The file is found in the version's list by the sha256 the flow
 * declares, never by what PyPI says: a source package (sdist) with that sha256 is refused, and the
 * wheel is checked by its sha256 as it arrives, before anything opens it.
 */

export const PYPI_INDEX = 'https://pypi.org/pypi';
/** The most one wheel may weigh. */
export const WHEEL_MAX_BYTES = 256 * 1024 * 1024;
const LIST_MAX_BYTES = 8 * 1024 * 1024;

export interface PyPIOptions { fetch: Fetch; signal?: AbortSignal; totalMs?: number; stallMs?: number }

export interface FoundWheel { filename: string; url: string; size: number }

interface ListedFile { filename?: unknown; url?: unknown; packagetype?: unknown; size?: unknown; digests?: { sha256?: unknown } }

const net = (o: PyPIOptions) => ({ fetch: o.fetch, hosts: 'pypi' as const, totalMs: o.totalMs ?? 10 * 60_000, stallMs: o.stallMs ?? 60_000, ...(o.signal ? { signal: o.signal } : {}) });

/** A network failure in the words the person reads: PyPI could not be reached. */
const unreachable = (e: unknown): Error => new Error(`network: PyPI could not be reached (${(e instanceof Error ? e.message : String(e)).slice(0, 120)})`);

/** The file of `name` `version` on PyPI with this sha256: a wheel, or an error that says why not. */
export async function findWheel(name: string, version: string, sha256: string, o: PyPIOptions): Promise<FoundWheel> {
  let body: Buffer | null;
  try { body = await getCapped(`${PYPI_INDEX}/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`, LIST_MAX_BYTES, net(o)); } catch (e) { throw unreachable(e); }
  if (!body) throw new Error(`missing: «${name}» ${version} is not on PyPI`);
  let files: ListedFile[];
  try {
    const parsed = JSON.parse(body.toString('utf8')) as { urls?: unknown };
    files = Array.isArray(parsed.urls) ? parsed.urls as ListedFile[] : [];
  } catch { throw new Error(`network: PyPI's list of «${name}» ${version} could not be read`); }
  const file = files.find((f) => f.digests?.sha256 === sha256);
  if (!file || typeof file.filename !== 'string' || typeof file.url !== 'string') {
    throw new Error(`sha256: no file of «${name}» ${version} on PyPI has the sha256 the flow declares`);
  }
  if (file.packagetype !== 'bdist_wheel' || !file.filename.endsWith('.whl')) {
    throw new Error(`sdist: the file of «${name}» ${version} with that sha256 is a source package (${file.filename.slice(0, 120)}), not a wheel: Battuta installs only wheels, which run nothing to be installed`);
  }
  const size = Number(file.size);
  if (!Number.isInteger(size) || size <= 0) throw new Error(`network: PyPI does not say the size of «${file.filename.slice(0, 120)}»`);
  if (size > WHEEL_MAX_BYTES) throw new Error(`wheel: «${file.filename.slice(0, 120)}» weighs more than the ${WHEEL_MAX_BYTES / 1024 / 1024} MB allowed`);
  return { filename: file.filename, url: file.url, size };
}

/** The wheel into `file` (created new, owner only), exactly the declared sha256; anything else throws. */
export async function downloadWheel(w: FoundWheel, sha256: string, file: string, o: PyPIOptions): Promise<void> {
  try {
    await downloadTo(w.url, file, { size: w.size, sha256 }, net(o));
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (/^(sha256|size):/.test(m)) throw new Error(`sha256: the wheel «${w.filename.slice(0, 120)}» that arrived is not the one the flow declares`);
    throw unreachable(e);
  }
}
