/**
 * The open tabs of Ficheros and how they are remembered when you come back.
 *
 * *Decision (spec 6):* remembered in this browser (`localStorage`), one list
 * per page of Ficheros (a project, a session, an outside session). Only the paths and which one was
 * open: never a file's contents or a draft, so nothing of the person is kept on Battuta's disk and a
 * shared computer's browser holds no text of the files. At most `MAX_TABS`; a file that is gone is
 * dropped quietly when the panel finds out.
 */
export const MAX_TABS = 20;
const KEY = 'battuta.files.tabs.';

export interface TabsMemory { paths: string[]; active: string | null }
export type TabsScope = `${'session' | 'project' | 'outside' | 'deliverable'}:${string}`;

export const tabsScope = (kind: string, id: string): TabsScope => `${kind as 'session'}:${id}`;

const fine = (p: unknown): p is string => typeof p === 'string' && p.length > 0 && p.length < 1024 && !p.includes('\0');

/** What this browser remembers for a page of Ficheros; nothing (or anything odd) reads as no tabs. */
export function loadTabs(scope: TabsScope): TabsMemory {
  try {
    const raw = localStorage.getItem(KEY + scope);
    if (!raw) return { paths: [], active: null };
    const v = JSON.parse(raw) as { paths?: unknown; active?: unknown };
    const paths = [...new Set(Array.isArray(v.paths) ? v.paths.filter(fine) : [])].slice(0, MAX_TABS);
    return { paths, active: fine(v.active) && paths.includes(v.active) ? v.active : paths[0] ?? null };
  } catch {
    return { paths: [], active: null };
  }
}

/** Remembers the tabs (paths only, capped); no tabs, nothing stored. A full or closed storage is not an error. */
export function saveTabs(scope: TabsScope, mem: TabsMemory): void {
  try {
    const paths = [...new Set(mem.paths.filter(fine))].slice(0, MAX_TABS);
    if (!paths.length) { localStorage.removeItem(KEY + scope); return; }
    localStorage.setItem(KEY + scope, JSON.stringify({ paths, active: mem.active && paths.includes(mem.active) ? mem.active : paths[0] }));
  } catch { /* private window or full: the tabs live as long as the page */ }
}

/**
 * `path` among the tabs: where it is, or right after the open one (as editors do). Past the cap, the
 * leftmost tab that can go quietly goes (not the open one, not one `kept` says has unsaved changes).
 */
export function withTab(paths: readonly string[], path: string, active: string | null, kept: (p: string) => boolean = () => false): string[] {
  if (paths.includes(path)) return [...paths];
  const at = active ? paths.indexOf(active) : -1;
  const out = at < 0 ? [...paths, path] : [...paths.slice(0, at + 1), path, ...paths.slice(at + 1)];
  while (out.length > MAX_TABS) {
    const drop = out.findIndex((p) => p !== path && p !== active && !kept(p));
    if (drop < 0) break;
    out.splice(drop, 1);
  }
  return out;
}

/** The tabs without `path`, and the one open after it: the same if another was closed, else its right-hand neighbour, else its left. */
export function withoutTab(paths: readonly string[], path: string, active: string | null): TabsMemory {
  const i = paths.indexOf(path);
  if (i < 0) return { paths: [...paths], active };
  const rest = paths.filter((p) => p !== path);
  if (active !== path) return { paths: rest, active };
  return { paths: rest, active: rest[i] ?? rest[i - 1] ?? null };
}

/** The tab `step` places from the open one, going round. */
export function nextTab(paths: readonly string[], active: string | null, step: number): string | null {
  if (!paths.length) return null;
  const i = active ? paths.indexOf(active) : -1;
  if (i < 0) return paths[0]!;
  return paths[(((i + step) % paths.length) + paths.length) % paths.length]!;
}
