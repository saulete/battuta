import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
};

export type StaticReader = ((relPath: string) => Promise<{ body: Buffer; type: string } | null>) & {
  /** A short hash of the page's shell (`app.js` and `app.css`): the HTML asks for them with it. */
  version?: () => Promise<string>;
};

/** Serves files from one folder only. Symlinks are resolved before checking they stay inside. */
export function createStaticReader(root: string): StaticReader {
  const rootAbs = resolve(root);
  const reader: StaticReader = async (relPath) => {
    if (!relPath || relPath.includes('\0') || relPath.includes('%') || isAbsolute(relPath)) return null;
    const type = TYPES[extname(relPath).toLowerCase()];
    if (!type) return null;
    const candidate = resolve(join(rootAbs, relPath));
    try {
      const [realRoot, real] = await Promise.all([realpath(rootAbs), realpath(candidate)]);
      const rel = relative(realRoot, real);
      if (rel.startsWith('..') || isAbsolute(rel)) return null;
      if (!(await stat(real)).isFile()) return null;
      return { body: await readFile(real), type };
    } catch {
      return null;
    }
  };
  // A deploy changes the bundle: the HTML then asks for another URL and no browser or cache serves
  // the old page until its four hours pass. The files do not change while this process runs.
  let version: Promise<string> | null = null;
  reader.version = () => version ??= (async () => {
    const [js, css] = await Promise.all(['app.js', 'app.css'].map((name) => readFile(join(rootAbs, name)).catch(() => null)));
    if (!js && !css) return '';
    return createHash('sha256').update(js ?? Buffer.alloc(0)).update(css ?? Buffer.alloc(0)).digest('base64url').slice(0, 12);
  })();
  return reader;
}
