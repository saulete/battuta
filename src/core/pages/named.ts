import { basename } from 'node:path';
import type { T } from '../../shared/i18n/t.ts';
import { findPages, knownPages, type KeptPage } from './open.ts';
import type { Refreshed, RefreshResult } from './refresh.ts';

/**
 * `battuta page-refresh <panel>` (spec 6, «Páginas»): a page of this person's, named by its title,
 * its file or its id, brought up to date now, every source that calls out asked whatever its age. A
 * routine of kind script runs it inside Battuta (no program is started, no key is needed); from a
 * terminal it asks the running Battuta. A name that fits several pages refreshes none and lists them.
 */

/** The panel a routine's command names, when it is `battuta page-refresh <panel>`. */
export const pageNamed = (command: readonly string[]): string | null =>
  command[0] === 'battuta' && command[1] === 'page-refresh' ? command.slice(2).join(' ').trim() : null;

/**
 * The routines whose `battuta page-refresh <panel>` finds the page at `path`, as a run would find it
 * now: a name that fits several pages refreshes none, so it is not counted.
 */
export async function routinesRefreshing(pages: KeptPage[], routines: readonly { name: string; command?: readonly string[] }[], path: string): Promise<string[]> {
  const names: string[] = [];
  for (const r of routines) {
    const q = pageNamed(r.command ?? []);
    if (!q) continue;
    const hits = await findPages(pages, q);
    if (hits.length === 1 && hits[0]!.page.path === path) names.push(r.name);
  }
  return names;
}

export type NamedRefresh =
  | { ok: true; title: string; project: string; state: Refreshed; failed: string[] }
  | { ok: false; error: 'empty' | 'none' | 'many' | 'off'; q: string; pages: string[] };

export interface NamedDeps {
  pages: () => Promise<KeptPage[]>;
  refresh: (id: string, o: { force: boolean }) => Promise<RefreshResult | null>;
}

const named = (title: string, page: KeptPage) => `«${title}» (${basename(page.projectPath)})`;

export async function refreshNamed(d: NamedDeps, q: string): Promise<NamedRefresh> {
  if (!q.trim()) return { ok: false, error: 'empty', q, pages: [] };
  const all = await d.pages();
  const hits = await findPages(all, q);
  if (hits.length !== 1) {
    const list = hits.length ? hits : await knownPages(all);
    return { ok: false, error: hits.length ? 'many' : 'none', q, pages: list.slice(0, 20).map((f) => named(f.title, f.page)) };
  }
  const f = hits[0]!;
  const r = await d.refresh(f.page.id, { force: true });
  if (!r) return { ok: false, error: 'none', q, pages: [] };
  return { ok: true, title: f.title, project: basename(f.page.projectPath), state: r.state, failed: Object.keys(r.problems ?? {}) };
}

/** What it says, in the person's language: one line, or the pages to choose from. */
export function namedRefreshText(tr: T, r: NamedRefresh): string {
  if (r.ok) {
    const line = tr(`cli.pageRefresh.${r.state}`, { title: r.title, project: r.project });
    return r.failed.length ? `${line} ${tr('cli.pageRefresh.failed', { sources: r.failed.join(', ') })}` : line;
  }
  if (r.error === 'empty') return tr('cli.pageRefresh.usage');
  if (r.error === 'off') return tr('cli.pageRefresh.off');
  const head = tr(r.error === 'many' ? 'cli.pageRefresh.many' : 'cli.pageRefresh.none', { q: r.q });
  return r.pages.length ? `${head}\n${r.pages.map((p) => `  ${p}`).join('\n')}` : head;
}
