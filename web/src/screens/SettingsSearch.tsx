import type { ComponentChildren } from 'preact';
import { signal } from '@preact/signals';
import { routeId, routeQuery, t } from '../store.ts';
import { EmptyNotice, Input, ListRow } from '../design/primitives.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { optionHref, placeOf, searchOptions } from './settings-options.ts';
import { askAgain, opened } from './settings-find.ts';

/**
 * The search of Ajustes: any option by ordinary words, and the way to it. One piece on the desk's menu, next
 * to the phone's picker and in «Avanzado»; what is typed in each stays while Ajustes is open, so going
 * back finds it as it was.
 */

export type SearchPlace = 'menu' | 'phone' | 'advanced';
const asked = { menu: signal(''), phone: signal(''), advanced: signal('') };
/** On the phone, the address its results were left for: they give way to the page that was chosen. */
const left = signal('');

/** Leaving Ajustes: the next time starts with nothing typed. */
export const forgetSearch = (): void => { for (const x of Object.values(asked)) x.value = ''; left.value = ''; };

/** `children`: what is there while nothing is asked. */
export function SettingsSearch({ place, children }: { place: SearchPlace; children?: ComponentChildren }) {
  const tr = t.value;
  const query = asked[place];
  const typed = query.value.trim();
  // Read so that another address draws it again.
  void routeId.value; void routeQuery.value;
  const away = place === 'phone' && left.value !== '' && left.value === location.hash;
  const found = typed && !away ? searchOptions(typed) : [];
  const choose = (e: MouseEvent) => {
    const href = (e.target as Element).closest('a')?.getAttribute('href');
    if (!href) return;
    opened(href);
    // The same address again changes nothing by itself: it goes to the option once more.
    if (location.hash === href) askAgain();
    if (place === 'phone') left.value = href;
  };
  return (
    <>
      <Input type="search" class="st-search" size="sm" aria-label={tr('settings.searchLabel')} placeholder={tr('settings.searchPlaceholder')} value={query.value}
        onInput={(e) => { query.value = (e.target as HTMLInputElement).value; left.value = ''; }}
        onKeyDown={(e) => {
          // Escape takes away what is typed first; with nothing typed it is the page's, that closes.
          if (e.key === 'Escape' && query.value) { e.preventDefault(); e.stopPropagation(); query.value = ''; }
        }} />
      {typed && !away && <span class="sr-only" role="status">{tr(found.length === 1 ? 'settings.searchFoundOne' : 'settings.searchFound', { n: found.length })}</span>}
      {typed && !away && !found.length && <EmptyNotice>{tr('settings.searchNothing', { query: typed })}</EmptyNotice>}
      {found.length > 0 && (
        <div class={place === 'menu' ? 'st-results' : 'panel st-options'} onClick={choose}>
          {found.map((x) => <ListRow key={`${x.section} ${x.id}`} href={optionHref(x)} title={x.name} subtitle={placeOf(x)} trailing={place === 'menu' ? undefined : <DesignIcon name="chevron-right" size={14} />} />)}
        </div>
      )}
      {!typed && children}
    </>
  );
}
