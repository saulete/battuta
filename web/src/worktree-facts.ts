import { signal } from '@preact/signals';
import type { WorktreeView } from './api.ts';
import type { T, Lang } from '../../src/shared/i18n/t.ts';
import { elapsed } from './format.ts';
import { officeKey, technicalOn } from './modules.ts';

/** The worktree a session works in: its folder or one inside it. */
export const findWorktree = (list: readonly WorktreeView[], cwd: string): WorktreeView | null =>
  list.find((w) => cwd === w.path || cwd.startsWith(`${w.path}/`) || cwd.startsWith(`${w.path}\\`)) ?? null;

/**
 * «hay un stash de su rama» on a parked worktree (spec 6): information only. The
 * stash is the whole repository's and stays when the worktree goes, so it changes no action.
 */
export function stashFact(tr: T, w: Pick<WorktreeView, 'parked' | 'stashes'>): string | null {
  if (!w.parked || !w.stashes) return null;
  return w.stashes === 1 ? tr(officeKey('worktree.stashOne', 'worktree.stashOneOffice')) : tr(officeKey('worktree.stashN', 'worktree.stashNOffice'), { n: w.stashes });
}

/**
 * What a worktree is called on screen: its branch with the developer tools; without them, the name
 * it was made with («battuta/limpia» and «worktree-limpia» are «limpia»).
 */
export function copyName(w: Pick<WorktreeView, 'branch' | 'path'>): string {
  const name = w.branch ?? w.path.split(/[\\/]/).pop() ?? '';
  return technicalOn() ? name : name.replace(/^battuta\//, '').replace(/^worktree-(?=.)/, '');
}

/** Something to bring into main: commits outside it or files without a commit (spec 6). */
export const hasWorkToMerge = (w: WorktreeView | null | undefined): w is WorktreeView => !!w && (!w.merged || !w.clean);

/**
 * Whether the version panel offers «Pedir que lo junte con main»: in a worktree only when
 * it has something to bring into main, and not while its state is still loading; outside one, as
 * before.
 */
export const offersMerge = (onMain: boolean, inWorktree: boolean, w: WorktreeView | null | undefined): boolean =>
  !onMain && (!inWorktree || (w !== undefined && (w === null || hasWorkToMerge(w))));

/** Commits outside main for the panel's sentence: the worktree's own count when loaded. */
export const outsideCount = (w: WorktreeView | null | undefined, fromHistory: number): number => (w ? w.ahead : fromHistory);

/** «3 commits fuera de main · 2 ficheros sin commit», the «Terminó» card's sentence. */
export function mergeFacts(w: WorktreeView, tr: T): string {
  const facts: string[] = [];
  if (w.ahead) facts.push(tr(w.ahead === 1 ? officeKey('worktree.aheadOne', 'worktree.aheadOneOffice') : officeKey('worktree.aheadN', 'worktree.aheadNOffice'), { n: w.ahead }));
  if (w.changed) facts.push(tr(w.changed === 1 ? officeKey('worktree.changedOne', 'worktree.changedOneOffice') : officeKey('worktree.changedN', 'worktree.changedNOffice'), { n: w.changed }));
  return facts.join(' · ');
}

/** Bumped after a merge, a step asked or a session closed: every merge button on screen reads its worktree again. */
export const worktreeEpoch = signal(0);

const DAY = 24 * 60 * 60 * 1000;
/** A parked worktree stopped longer ago than this is shown in another colour, still not counted. */
export const OLD_PARKED_MS = 7 * DAY;

/** Another tool's worktree, or one made by hand: listed apart, with no actions. */
export const isForeign = (w: Pick<WorktreeView, 'owner'>): boolean => w.owner === 'foreign';

/** Parked for more than a week: its line in Te toca takes the subdued warning colour. */
export const isOldParked = (w: Pick<WorktreeView, 'parked' | 'stoppedSince'>, now: number): boolean =>
  w.parked && w.stoppedSince != null && now - w.stoppedSince > OLD_PARKED_MS;

/**
 * How long a parked worktree has been stopped, in words: «parado desde hace 2 h» within
 * a day, «parado desde ayer», «parado desde el lunes» within the week, then «parado desde el 3 nov».
 * Null when it is not known.
 */
export function stoppedText(tr: T, lang: Lang, at: number | null | undefined, now: number): string | null {
  if (at == null) return null;
  const d = Math.max(0, now - at);
  if (d < DAY) return tr(officeKey('worktree.stoppedAgo', 'worktree.stoppedAgoOffice'), { time: elapsed(lang, Math.max(d, 60_000)) });
  const day = (t: number) => { const x = new Date(t); x.setHours(0, 0, 0, 0); return x.getTime(); };
  const days = Math.round((day(now) - day(at)) / DAY);
  if (days <= 1) return tr(officeKey('worktree.stoppedYesterday', 'worktree.stoppedYesterdayOffice'));
  if (days < 7) return tr(officeKey('worktree.stoppedOn', 'worktree.stoppedOnOffice'), { day: new Intl.DateTimeFormat(lang, { weekday: 'long' }).format(new Date(at)) });
  return tr(officeKey('worktree.stoppedOn', 'worktree.stoppedOnOffice'), { day: new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(new Date(at)).replace(/\.$/, '') });
}
