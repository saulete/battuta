/** A path of the Files panel (relative to its folder) as its folder and its file name. */
export function splitPath(rel: string): { dir: string; name: string } {
  const p = rel.replace(/\\/g, '/');
  const i = p.lastIndexOf('/');
  return i < 0 ? { dir: '', name: p } : { dir: p.slice(0, i + 1), name: p.slice(i + 1) };
}

/** A folder shortened from its start, keeping its last `keep` parts: «…/2026-10/monthly/». */
export function shortDir(dir: string, keep = 2): string {
  const parts = dir.split('/').filter(Boolean);
  return parts.length > keep ? `…/${parts.slice(-keep).join('/')}/` : dir;
}

/**
 * Where an image of a markdown document lives, relative to the panel's folder: next to the document
 * (`charts/fig1.png`, `../logo.png`), or from the panel's folder with a leading slash. Null for what
 * is not a file there: another site, a data: image, something above the folder, a broken escape.
 */
export function resolveDocImage(docPath: string, src: string): string | null {
  const raw = src.trim();
  if (!raw || raw.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
  let path: string;
  try { path = decodeURIComponent(raw.replace(/[?#].*$/, '')); } catch { return null; }
  const base = path.startsWith('/') ? [] : splitPath(docPath).dir.split('/').filter(Boolean);
  const out = [...base];
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (!out.length) return null; out.pop(); } else out.push(part);
  }
  return out.length ? out.join('/') : null;
}

export { parsePathRef, findPathRefs, type PathRef } from '../../src/shared/path-refs.ts';
import type { PathRef } from '../../src/shared/path-refs.ts';

/** A line of Grep's answer: `path:12:text` (with line numbers) or just the path. */
export function grepHit(line: string): PathRef {
  const m = /^(.+?):(\d{1,7})[:-]/.exec(line);
  return m ? { path: m[1]!, line: Number(m[2]) } : { path: line };
}

/**
 * A path of the panel in one spelling, so the same file never gets two tabs: `./a.ts`,
 * `src//a.ts` and `src/./a.ts` are `a.ts` and `src/a.ts`. Null when it climbs out (`..`) or is empty.
 */
export function tidyPath(p: string): string | null {
  const parts = p.split('/').filter((x) => x && x !== '.');
  if (!parts.length || parts.includes('..')) return null;
  return (p.startsWith('/') ? '/' : '') + parts.join('/');
}
