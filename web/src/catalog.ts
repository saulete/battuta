import { signal } from '@preact/signals';
import { api } from './api.ts';
import type { Catalog } from '../../src/shared/api.ts';
import { draftSaver } from './draft-saver.ts';

/** Models and sign-in as Claude Code reports them (spec 6); pushed with the `catalog` event. */
export const catalog = signal<Omit<Catalog, 'commands'>>({ models: [], account: null });
/** Drafts of every session's box (spec 6), from ~/.battuta/drafts.json. */
export const drafts = signal<Record<string, string>>({});

/**
 * The box's draft, saved half a second after the last key; `draftSaved` before leaving, closing,
 * archiving or deleting, `dropDraft` once a session is gone. The page's copy changes
 * only once the server has the text.
 */
const saver = draftSaver({
  save: (id, text) => api.saveDraft(id, text),
  onSaved: (id, text) => { drafts.value = { ...drafts.value, [id]: text }; },
  setTimer: (f, ms) => window.setTimeout(f, ms),
  clearTimer: (t) => window.clearTimeout(t as number),
});
export const saveDraftLater = saver.later;
export const dropDraft = saver.drop;
/** True once the server has what was pending in the box of `id` (see `draftSaved`, which says so when not). */
export const flushDraft = saver.flush;

/**
 * A message taken back goes to the box of `id`: after what is already written there, never
 * over it.
 */
export async function putInBox(id: string, text: string): Promise<void> {
  await flushDraft(id).catch(() => false);
  const cur = drafts.value[id] ?? '';
  const next = cur.trim() ? `${cur.replace(/\s+$/, '')}\n\n${text}` : text;
  // In the box first: a save that fails does not lose the text (the box saves it again as it is edited).
  drafts.value = { ...drafts.value, [id]: next };
  await api.saveDraft(id, next).catch(() => {});
}

export async function loadCatalog(): Promise<void> {
  const [c, d] = await Promise.all([api.catalog(), api.drafts()]);
  catalog.value = c;
  drafts.value = d;
}
