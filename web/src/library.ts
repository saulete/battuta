import { signal, effect } from '@preact/signals';
import { api, ApiError } from './api.ts';
import type { LibraryView, LibraryLayerView, LibraryPieceView, SkillProposalView } from '../../src/shared/api.ts';
import type { T } from '../../src/shared/i18n/t.ts';

/** Bumps when the Library may have changed (a save, a proposal, the bridge's state): what shows it reads it again. */
export const libraryTick = signal(0);
/** Bumps once a Library change has reached the open sessions (or the module went on or off): the «/» lists are asked again. */
export const commandsTick = signal(0);
/** The last view read, shared by the screen and the proposal cards in the chats. */
export const libraryView = signal<LibraryView | null>(null);

/**
 * The skill and recipe proposals waiting, read at start and at each Library change
 * without the whole view: Te toca and its number need them before anyone opens the Library. Null
 * until read; empty with the Library off or unreadable.
 */
export const libraryProposals = signal<SkillProposalView[] | null>(null);

let reading: Promise<void> | null = null;
/** Reads the view; several ticks together make one read. */
export function loadLibrary(): Promise<void> {
  reading ??= api.library.view().then((v) => { libraryView.value = v; }).finally(() => { reading = null; });
  return reading;
}

let readingProposals: Promise<void> | null = null;
let readAgain = false;
/**
 * Reads the proposals alone. A change while a read is on its way reads again when it ends (that read
 * may predate it). With the Library off, none; a read that fails otherwise keeps what was there.
 */
export function loadLibraryProposals(): Promise<void> {
  if (readingProposals) { readAgain = true; return readingProposals; }
  readingProposals = (async () => {
    do {
      readAgain = false;
      try { libraryProposals.value = (await api.library.proposals()).proposals; } catch (e) {
        if (e instanceof ApiError && e.message === 'module_disabled') libraryProposals.value = [];
      }
    } while (readAgain);
  })().finally(() => { readingProposals = null; });
  return readingProposals;
}
// Every change: the proposals, always; the view, once someone has looked at it.
effect(() => {
  if (libraryTick.value === 0) return;
  void loadLibraryProposals();
  if (libraryView.peek()) void loadLibrary().catch(() => {});
});

/** A layer's name on screen (fixed ids inside, labels here). */
export function layerLabel(tr: T, l: Pick<LibraryLayerView, 'kind' | 'project'>): string {
  if (l.kind === 'library') return tr('library.layer.user');
  if (l.kind === 'project') return tr('library.layer.project', { name: l.project?.name ?? '' });
  if (l.kind === 'builtin') return tr('library.layer.builtin');
  return tr('library.layer.claudeUser');
}

/** The duplicate-name warning (E3), in words, or null. */
export function sameNameText(tr: T, layer: Pick<LibraryLayerView, 'kind'>, p: LibraryPieceView): string | null {
  if (!p.sameNameIn.length || p.kind !== 'skill') return null;
  // A recipe of the kit and one of «Tuya» share the sessions' `/battuta:` name: the person's is used.
  if (layer.kind === 'builtin') return p.sameNameIn.some((x) => x.kind === 'library') ? tr('library.sameNameKitOther') : null;
  if (layer.kind === 'library') {
    const others = p.sameNameIn.filter((x) => x.kind !== 'builtin');
    const kit = p.sameNameIn.some((x) => x.kind === 'builtin') ? tr('library.sameNameKit') : '';
    if (!others.length) return kit || null;
    const where = others.map((x) => (x.kind === 'project' ? tr('library.whereProject', { name: x.label }) : tr('library.whereClaudeUser'))).join(', ');
    return [tr('library.sameName', { where, name: p.name }), kit].filter(Boolean).join(' ');
  }
  return p.sameNameIn.some((x) => x.kind === 'library') ? tr('library.sameNameOther', { name: p.name }) : null;
}

/** Whether a piece matches what is typed in the search box. */
export function matches(p: LibraryPieceView, q: string): boolean {
  const s = q.trim().toLowerCase();
  return !s || p.name.toLowerCase().includes(s) || p.description.toLowerCase().includes(s);
}

/** The problems that keep a piece out of the sessions (the bridge hands only well-formed ones). */
export const BLOCKING = new Set(['bad-name', 'no-name', 'name-not-folder', 'no-front-matter', 'unsafe-link']);

/** A line diff (longest common subsequence), for a changed skill's card; null when too long to compare here. */
export function lineDiff(before: string, after: string, max = 1500): { kind: 'same' | 'del' | 'add'; text: string }[] | null {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length > max || b.length > max) return null;
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: { kind: 'same' | 'del' | 'add'; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push({ kind: 'same', text: a[i]! }); i++; j++; }
    else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ kind: 'del', text: a[i++]! });
    else out.push({ kind: 'add', text: b[j++]! });
  }
  while (i < a.length) out.push({ kind: 'del', text: a[i++]! });
  while (j < b.length) out.push({ kind: 'add', text: b[j++]! });
  return out;
}
