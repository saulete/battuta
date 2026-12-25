import { useState } from 'preact/hooks';
import type { CatalogEntry } from '../../../src/mcp/catalog.ts';
import { CATALOG_CATEGORIES, type CatalogCategory } from '../../../src/shared/connectors.ts';
import { catalogKey, type Key } from '../../../src/shared/i18n/t.ts';
import type { ConnectorsView } from '../../../src/shared/connectors.ts';
import { api } from '../api.ts';
import { Input } from '../design/primitives.tsx';
import { errorsFor, fieldsOf } from '../builder/server-fields.ts';
import { technicalOn } from '../modules.ts';
import { t } from '../store.ts';
import type { Act } from './connector-actions.ts';
import { CatalogCard } from './connector-catalog-card.tsx';

type CategoryChoice = CatalogCategory | 'all';

/** Without developer tools, the office ones first; an entry of another group keeps its order, after them. */
const OFFICE_FIRST: readonly CatalogCategory[] = ['work', 'payments', 'files'];
const officeRank = (c: CatalogCategory | undefined): number => { const i = c ? OFFICE_FIRST.indexOf(c) : -1; return i < 0 ? OFFICE_FIRST.length : i; };

/**
 * The catalogue, on the screen: a search, the groups, and one card per entry with its name, a line of
 * what it does and how it signs in. The ones already added say so and open their detail. With no
 * connectors yet, it is the screen; with some, it follows the list.
 */
export function CatalogGrid({ view, busy, act, onOpen, onGeneral, first }: { view: ConnectorsView; busy: string | null; act: Act; onOpen: (name: string) => void; onGeneral?: (text: string) => void; first: boolean }) {
  const tr = t.value;
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<CategoryChoice>('all');
  // The card just added gets the focus on its «Abrir».
  const [justAdded, setJustAdded] = useState<string | null>(null);
  // Added means added from this entry, or a connector at the same address (one brought from
  // another assistant under another name): never just a connector that happens to have its id.
  const mine = view.connectors.filter((c) => c.source !== 'project');
  const addedAs = (e: CatalogEntry): string | undefined =>
    (mine.find((c) => c.catalog === e.id) ?? (e.start.kind === 'remote' ? mine.find((c) => c.kind === 'remote' && c.url === (e.start as { url: string }).url) : undefined))?.name;
  const catalog = technicalOn() ? view.catalog : [...view.catalog].sort((a, b) => officeRank(a.category) - officeRank(b.category));
  const groups = technicalOn() ? CATALOG_CATEGORIES : [...CATALOG_CATEGORIES].sort((a, b) => officeRank(a) - officeRank(b));
  const present = groups.filter((c) => view.catalog.some((e) => e.category === c));
  const words = query.trim().toLowerCase();
  const shown = catalog.filter((e) => {
    if (category !== 'all' && e.category !== category) return false;
    if (!words) return true;
    const text = [tr(catalogKey(e.nameKey)), tr(catalogKey(e.descriptionKey)), e.category ? tr(`connectors.category.${e.category}` as Key) : ''].join(' ').toLowerCase();
    return words.split(/\s+/).every((w) => text.includes(w));
  });
  const add = async (entry: CatalogEntry, values: Record<string, string>): Promise<Record<string, string> | null> => {
    const r = await act(`add:${entry.id}`, () => api.connectors.add({ name: entry.id, catalog: entry.id, values }), 'connectors.added');
    if (!r.ok) {
      const got = errorsFor(fieldsOf(r.error), tr, Object.fromEntries(entry.fields.map((f) => [`values.${f.key}`, f.key])));
      if (Object.keys(got.byField).length) return got.byField;
      if (got.general.length) onGeneral?.(got.general.join(' · '));
      return null;
    }
    // The name it got: its id, or with a number when one of the person's already had it.
    const name = (r.result as { name?: string } | undefined)?.name ?? entry.id;
    // One that enters with an account opens its detail, where «Entrar» is; any other keeps the
    // focus on its card, now on «Abrir».
    if (entry.auth === 'oauth') onOpen(name);
    else setJustAdded(entry.id);
    return null;
  };
  return (
    <section class="cn-catalog-wrap" aria-labelledby="cn-catalog-title">
      <div class="cn-catalog-head">
        <h2 id="cn-catalog-title" class="cn-subtitle">{tr(first ? 'connectors.catalogFirst' : 'connectors.catalogTitle')}</h2>
        <p class="meta">{tr('connectors.catalogIntro')}</p>
      </div>
      <Input
        class="cn-search"
        type="search"
        aria-label={tr('connectors.searchLabel')}
        placeholder={tr('connectors.searchPlaceholder')}
        value={query}
        onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
      />
      {present.length > 1 && (
        <div class="cn-cats" role="group" aria-label={tr('connectors.categoriesLabel')}>
          {(['all', ...present] as CategoryChoice[]).map((c) => (
            <button key={c} type="button" class={`cn-cat-chip${category === c ? ' on' : ''}`} aria-pressed={category === c} onClick={() => setCategory(c)}>
              {c === 'all' ? tr('connectors.categoryAll') : tr(`connectors.category.${c}` as Key)}
            </button>
          ))}
        </div>
      )}
      {shown.length === 0 ? <p class="meta" role="status">{tr('connectors.catalogNothing')}</p> : (
        <div class="cn-catalog">
          {shown.map((entry) => {
            const as = addedAs(entry);
            return <CatalogCard key={entry.id} entry={entry} added={as !== undefined} focus={justAdded === entry.id && as !== undefined} busy={busy} onAdd={(values) => add(entry, values)} onOpen={() => onOpen(as ?? entry.id)} />;
          })}
        </div>
      )}
    </section>
  );
}
