import type { Key } from '../../../src/shared/i18n/t.ts';
import es from '../../../src/shared/i18n/messages/es/pages.json' with { type: 'json' };
import en from '../../../src/shared/i18n/messages/en/pages.json' with { type: 'json' };

/**
 * The box's own words: only the `pages.*` texts, in the reader's language (the box carries no more of
 * Battuta's dictionary than it says). The same lookup and `{name}` filling as Battuta's.
 */

export type PageKey = Extract<Key, `pages.${string}`>;
export type Tr = (key: PageKey, vars?: Record<string, string | number>) => string;

const DICTS: Record<string, Record<string, unknown>> = { es: { ...es }, en: { ...en } };

/**
 * An installed app's words for its templates' views: only the `pages` part of each of its top-level
 * keys (`<id>.pages.*`), which the build takes from its messages; nothing else of it travels.
 */
export function addPageTexts(app: string, lang: 'es' | 'en', texts: Record<string, { pages: unknown }>): void {
  // Only keys of its own, as its messages are read (src/system/app-folders.ts): never `pages`, never another's.
  const own = (k: string) => k.startsWith(app) || k.startsWith(app.replace(/-/g, ''));
  for (const [k, v] of Object.entries(texts)) if (own(k) &&!Object.hasOwn(DICTS[lang]!, k)) DICTS[lang]![k] = { pages: v.pages };
}

function lookup(dict: unknown, key: string): string | undefined {
  let node: unknown = dict;
  for (const part of key.split('.')) {
    if (!node || typeof node !== 'object') return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' ? node : undefined;
}

export const pageLang = (lang: string): 'es' | 'en' => (lang.toLowerCase().startsWith('es') ? 'es' : 'en');

export function pagesT(lang: string): Tr {
  const dict = DICTS[pageLang(lang)];
  return (key, vars) => {
    const text = lookup(dict, key) ?? lookup(DICTS.en, key) ?? key;
    return vars ? text.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m)) : text;
  };
}

/** The names of the months and the weekdays, as the page writes them («ene.», «L»). */
export const calendarWords = (tr: Tr) => ({
  months: tr('pages.months').split(','),
  monthsLong: tr('pages.monthsLong').split(','),
  weekdays: tr('pages.weekdays').split(','),
  weekdaysShort: tr('pages.weekdaysShort').split(','),
});
