import type { HistoryMiss, HistoryMissed } from './engine.ts';

/** The text of a miss, one sentence per reason, in the person's language. */
const KEY: Record<HistoryMiss, string> = {
  outside: 'engine.historyNotKeptOutside',
  forbidden: 'engine.historyNotKeptForbidden',
  'too-big': 'engine.historyNotKeptTooBig',
  late: 'engine.historyNotKeptLate',
  failed: 'engine.historyNotKeptFailed',
};
const ENGLISH: Record<HistoryMiss, string> = {
  outside: 'the file is outside the session\'s folder',
  forbidden: 'it is in a place Battuta does not touch',
  'too-big': 'it is too big for History',
  late: 'there was no time to copy it',
  failed: 'its copy could not be saved (is the disk full?)',
};

/** The chat notice of a file Historial could not keep, with its reason; both engines use it. */
export function historyNotice(say: ((key: string, vars?: Record<string, string>) => string) | undefined, miss: HistoryMissed): string {
  const file = miss.path.split(/[\\/]/).filter(Boolean).at(-1) ?? miss.path;
  return say?.(KEY[miss.why], { file }) ?? `History kept no version of ${file} before this change: ${ENGLISH[miss.why]}. It cannot be undone from History.`;
}
