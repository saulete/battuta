import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Lang } from '../shared/i18n/t.ts';

/**
 * The language a person chose, as read before anything else runs: the start's texts and
 * the desktop launcher's dialogs. Their `ui.json` first (where Ajustes and the first start keep it
 * now), then `settings.json` (where a version before kept it, and the server's default). Null: no
 * choice; the caller goes on to the browser's or the system's. Never throws.
 */
export function chosenLang(home: string): Lang | null {
  for (const file of ['ui.json', 'settings.json']) {
    try {
      const v = (JSON.parse(readFileSync(join(home, file), 'utf8')) as { language?: unknown }).language;
      if (v === 'es' || v === 'en') return v;
    } catch { /* none, or unreadable: the next one */ }
  }
  return null;
}
