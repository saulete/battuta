/**
 * A session's name and the coordinator it answers to (spec 6, «Responde a»): renaming, setting or
 * taking off its coordinator, and whether a session can answer to another (there, open, reachable,
 * never a routine's run, never a cycle). Writes `name`, `parentId` and `origin`, which sessions.json keeps.
 */
import type { SessionRecord } from '../sessions-file.ts';
import { working, type SessionIo } from './core.ts';
import { SessionError } from './deps.ts';
import type { Live } from './live.ts';

/** What renaming and «Responde a» use of the session manager. */
export type ParentIo = Pick<SessionIo, 'd' | 'live' | 'get' | 'assistants' | 'touch' | 'send' | 'historyItems'>;

export async function rename(io: ParentIo, id: string, name: string): Promise<void> {
  const l = io.get(id);
  const clean = name.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!clean) throw new SessionError('empty-name');
  l.record.name = clean;
  l.record.nameSource = 'user';
  await io.touch(l);
  // Through its own engine (Claude Code's writes it in the transcript, so the IDE and the terminal
  // show the same name); none when its engine is not here.
  await io.assistants.ownEngine(l.record.assistant)?.rename(id, clean).catch((e: unknown) => console.error('rename:', e));
}

/**
 * «Responde a» after the launch (spec 6): the session answers to a
 * coordinator session from now on, or to none. Only open Battuta sessions, of any project (the
 * coordinator sees its answers and its state, never its files), never a routine's run, and never a
 * cycle. The coordinator gets the session's last answer, unless the session is working: that
 * answer reaches it when the turn ends, so it is not woken twice.
 */
export async function setParent(io: ParentIo, id: string, parentId: string | null): Promise<void> {
  const l = io.get(id);
  if (l.record.status !== 'open') throw new SessionError('closed');
  if (l.record.origin === 'routine') throw new SessionError('routine-run');
  if ((l.record.parentId ?? null) === parentId) return;
  let parent: Live | undefined;
  if (parentId !== null) {
    const why = coordinatorError(io, l.record, parentId);
    if (why) throw new SessionError(why);
    parent = io.live.get(parentId)!;
    l.record.parentId = parentId;
    if (l.record.origin === 'battuta') l.record.origin = 'child';
  } else {
    delete l.record.parentId;
    if (l.record.origin === 'child') l.record.origin = 'battuta';
  }
  // Working (a turn, a message just written, a launch): its answer comes at turn end, so the
  // coordinator is woken once. Looked at before and after the awaits: a turn that ended in
  // between already sent its answer (its lastAnswer changed), and one may have started.
  const busy = () => working(l) && l.state !== 'orphan';
  const wasBusy = busy();
  const before = l.lastAnswer;
  await io.touch(l);
  if (!parent || wasBusy) return;
  const answer = before ?? await lastAnswerFromHistory(io, l);
  // No other await from here to the send: still its coordinator, still open, nothing new.
  if (!answer || busy() || l.lastAnswer !== before || l.record.parentId !== parent.record.id || parent.record.status !== 'open' || parent.ending) return;
  void io.send(parent.record.id, io.d.t('engine.childAttached', { name: l.record.name, text: answer.slice(0, 20_000) }), 'after', l.record.name).catch(() => {});
}

/**
 * After a restart nothing has ended here yet: the last answer is the last text of the
 * conversation, if the last turn did not fail (spec 6).
 */
export async function lastAnswerFromHistory(io: ParentIo, l: Live): Promise<string | null> {
  if (l.lastTurnOk === false) return null;
  if (!l.historyLoaded && !l.launching && io.assistants.hasHistory(l)) {
    const before = await io.historyItems(l);
    // As in viewWithHistory: whatever arrived meanwhile stays after the history.
    if (!l.historyLoaded) { l.items = [...before, ...l.items]; l.historyLoaded = true; }
  }
  for (let i = l.items.length - 1; i >= 0; i--) {
    const it = l.items[i]!;
    if (it.kind === 'turn' && !it.ok) return null;
    if (it.kind === 'user') return null;
    if (it.kind === 'assistant' && !it.streaming && it.text.trim()) return it.text;
  }
  return null;
}

/**
 * Why `record` cannot answer to the session `parentId` now (spec 6), or null: it is gone, not
 * open or being closed, finishing outside or also open outside (its messages would not get
 * through: send refuses both), or parentError says no. For «Responde a…» and for a launch with it.
 */
export function coordinatorError(io: Pick<SessionIo, 'live'>, record: SessionRecord, parentId: string): 'not-found' | 'closed' | 'orphan' | 'also-outside' | 'routine-run' | 'cycle' | null {
  return coordinatorState(io, parentId) ?? parentError(io, record, io.live.get(parentId)!);
}

/** The coordinator's own part of coordinatorError: there, open and not closing, reachable. */
export function coordinatorState(io: Pick<SessionIo, 'live'>, parentId: string): 'not-found' | 'closed' | 'orphan' | 'also-outside' | null {
  const parent = io.live.get(parentId);
  if (!parent) return 'not-found';
  if (parent.record.status !== 'open' || parent.ending) return 'closed';
  if (parent.orphanPid || parent.state === 'orphan') return 'orphan';
  if (parent.alsoOutside) return 'also-outside';
  return null;
}

/**
 * Why `record` cannot answer to `parent` (spec 6), or null: a routine's run on either side, or a
 * cycle. Any project. Walked by id, so it also holds for a record not in `live` yet
 * (one coming back from the terminal or the trash), and it stops on a loop already there.
 */
function parentError(io: Pick<SessionIo, 'live'>, record: SessionRecord, parent: Live): 'routine-run' | 'cycle' | null {
  if (record.origin === 'routine' || parent.record.origin === 'routine') return 'routine-run';
  const seen = new Set<string>();
  for (let at: string | undefined = parent.record.id; at; at = io.live.get(at)?.record.parentId) {
    if (at === record.id || seen.has(at)) return 'cycle';
    seen.add(at);
  }
  return null;
}

/**
 * A session coming back (from the terminal, from the trash) keeps answering to its coordinator
 * only if it still could (spec 6): meanwhile that one may be gone, or answer to it now.
 */
export function keepParentIfValid(io: Pick<SessionIo, 'live'>, record: SessionRecord): void {
  if (!record.parentId) return;
  const parent = io.live.get(record.parentId);
  if (parent && !parentError(io, record, parent)) return;
  delete record.parentId;
  if (record.origin === 'child') record.origin = 'battuta';
}
