import type { Key, T } from './i18n/t.ts';
import type { TaskEventView } from './tasks.ts';

/**
 * A task's history in the person's words (its page and its exported document): the notes Battuta
 * keeps for itself (the state of the session, a refusal's code, a folder's path, a field's name, an
 * id) are said or left out; what somebody wrote stays whole.
 */
export interface TaskEventWords {
  label: string;
  /** Who did it, unless the label already says it. */
  who: string | null;
  note: string | null;
}

/** Why something did not go through, by the code its note keeps. */
const WHY: Record<string, Key> = {
  'not-a-repo': 'tasks.startNeedsGit',
  'worktrees-off': 'tasks.startWorktreesOff',
  'repo-untrusted': 'tasks.startRepoUntrusted',
  'open-children': 'tasks.openChildren',
  'session-missing': 'tasks.happened.sessionGone',
  'session-removed': 'tasks.happened.sessionGone',
  'session-closed': 'tasks.happened.sessionClosed',
};

/** The names an edit's note keeps, as the page calls them. */
const FIELD: Record<string, Key> = {
  text: 'tasks.taskTitle', brief: 'tasks.brief', criteria: 'tasks.proposal.field.criteria', project: 'tasks.project',
  group: 'tasks.when', assistant: 'tasks.assistant', model: 'tasks.model',
};

/** What the session does, by its state; the turn it ended says how it went (`idle · ok`). */
const SESSION: [RegExp, Key][] = [
  [/ · failed$/, 'tasks.happened.turnFailed'],
  [/^starting$/, 'tasks.happened.starting'],
  [/^running$/, 'tasks.happened.working'],
  [/^requires_action$/, 'tasks.happened.asking'],
  [/^(closed|orphan)\b/, 'tasks.happened.sessionCloses'],
  [/^(idle|dormant)\b/, 'tasks.happened.turnEnded'],
];

/** What the person, or a tool of theirs, did with its state. */
const MOVED: Record<string, Key> = {
  done: 'tasks.happened.done', open: 'tasks.happened.open', continued: 'tasks.happened.continued',
  review: 'tasks.happened.review', running: 'tasks.happened.working', waiting: 'tasks.happened.asking',
};

/** `placeName`: the project of a folder as the person calls it; null, the folder's own name. */
export function taskEventWords(e: Pick<TaskEventView, 'action' | 'note' | 'actor'>, tr: T, placeName: (path: string) => string | null = () => null): TaskEventWords {
  const raw = e.note?.trim() || null;
  const words: TaskEventWords = { label: tr(`tasks.event.${e.action}` as Key), who: tr(e.actor.kind === 'session' ? 'tasks.bySession' : 'tasks.byPerson'), note: raw };
  const why = (code: string): string => (WHY[code] ? tr(WHY[code]) : tr('tasks.happened.detail', { detail: code }));
  if (e.action === 'stage') {
    const moved = raw ? MOVED[raw] : undefined;
    const session = raw ? SESSION.find(([re]) => re.test(raw))?.[1] : undefined;
    if (session) return { label: tr(session), who: null, note: null };
    if (moved) return { ...words, label: tr(moved), note: null };
    if (raw && WHY[raw]) return { ...words, label: tr('tasks.happened.review'), note: why(raw) };
    return { ...words, label: tr('tasks.happened.stage'), note: raw ? why(raw) : null };
  }
  if (!raw) return words;
  // The title is over the history, and the coordinator has its own link.
  if (e.action === 'discarded' || e.action === 'coordinated') return { ...words, note: null };
  if (e.action === 'edited') return { ...words, note: raw.split(/,\s*/).map((f) => (FIELD[f] ? tr(FIELD[f]).toLowerCase() : f)).join(', ') };
  if (e.action === 'start-failed' || e.action === 'changes-failed') return { ...words, note: why(raw) };
  if ((e.action === 'started' || e.action === 'taken') && /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(raw)) {
    const name = placeName(raw) ?? raw.split(/[\\/]/).filter(Boolean).at(-1) ?? raw;
    return { ...words, note: tr('tasks.happened.in', { name }) };
  }
  return words;
}
