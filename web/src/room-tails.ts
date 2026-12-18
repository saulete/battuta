import { signal } from '@preact/signals';
import { applyChat, type ChatInput, type ChatItem } from '../../src/shared/chat.ts';
import { api } from './api.ts';

/**
 * The tails of the sessions on Sesiones' tiles (issue 189) and of the run whose «Qué hizo» is open,
 * kept in the page only while one of them is on screen. They start from one request when it opens,
 * then follow the live chat events every tab already gets; leaving it drops them. Outside sessions
 * send no events to Battuta: their tails are read again from their transcripts every few seconds,
 * while the room is open. Nothing is added to the sessions' list or its event.
 */
export const roomTails = signal<Record<string, ChatItem[]>>({});

/** Items kept per session: enough for the tile's lines, whatever a long turn writes. */
const KEPT = 40;
/** How often the outside sessions' tails are read again while the room is open. */
export const OUTSIDE_EVERY_MS = 5000;

let watched = new Set<string>();
/** Events that arrive for a session while its tail is being fetched: applied after it, in order. */
const pending = new Map<string, { seq: number; e: ChatInput }[]>();
/** The hub's seq each tail was taken at: an event at or below it is already in the tail (a replay). */
const floor = new Map<string, number>();
/** Which fetch of a session's tail is the last asked: an older one that answers late is dropped. */
const asked = new Map<string, number>();
let fetches = 0;
let outside: string[] = [];
let poll: ReturnType<typeof setInterval> | null = null;

const keep = (items: ChatItem[]): ChatItem[] => (items.length > KEPT ? items.slice(-KEPT) : items);

function setTail(id: string, items: ChatItem[]): void {
  roomTails.value = { ...roomTails.value, [id]: keep(items) };
}

async function seed(ids: string[]): Promise<void> {
  const mine = ++fetches;
  for (const id of ids) { pending.set(id, []); asked.set(id, mine); }
  let got: { seq: number; seqs?: Record<string, number>; tails: Record<string, ChatItem[]> } = { seq: 0, tails: {} };
  try {
    got = await api.sessionTails(ids);
  } catch {
    // Without its tail a tile still shows what the session does now; the live events fill it.
  }
  for (const id of ids) {
    // Asked again meanwhile (the tile went and came back, a refresh): the newer fetch answers.
    if (asked.get(id) !== mine) continue;
    asked.delete(id);
    const waiting = pending.get(id) ?? [];
    pending.delete(id);
    if (!watched.has(id)) continue;
    const at = got.seqs?.[id] ?? got.seq;
    floor.set(id, at);
    let items = got.tails[id] ?? roomTails.value[id] ?? [];
    for (const { seq, e } of waiting) if (!seq || seq > at) items = applyChat(items, e);
    setTail(id, items);
  }
}

/**
 * The page asked for its whole state again (a reconnect, lost events, another server): the tiles'
 * tails may have missed events, so they are asked again, and the floors start from the new answer.
 */
export function reseedRoom(): void {
  if (!watched.size) return;
  floor.clear();
  void seed([...watched]);
  void readOutside();
}

async function readOutside(): Promise<void> {
  if (!outside.length) return;
  try {
    const got = await api.externalTails(outside);
    for (const [id, items] of Object.entries(got.tails)) if (outside.includes(id)) setTail(id, items);
  } catch {
    // Next time.
  }
}

/** Who follows these sessions now (the room, the phone's strip, an open run card), and which: their union is what is followed. */
const owners = new Map<symbol, { ids: readonly string[]; outside: readonly string[] }>();
const ROOM = Symbol('room');

/**
 * `owner` shows these sessions (Battuta's) and these outside ones: their tails are kept, the new ones
 * fetched, the ones no owner shows any more dropped.
 */
export function watchRoom(ids: readonly string[], outsideIds: readonly string[], owner: symbol = ROOM): void {
  owners.set(owner, { ids, outside: outsideIds });
  follow();
}

function follow(): void {
  const all = [...owners.values()];
  const ids = [...new Set(all.flatMap((o) => o.ids))];
  const want = new Set(ids);
  const fresh = ids.filter((id) => !watched.has(id));
  watched = want;
  outside = [...new Set(all.flatMap((o) => o.outside))];
  for (const id of [...floor.keys()]) if (!want.has(id)) floor.delete(id);
  const kept = Object.fromEntries(Object.entries(roomTails.value).filter(([id]) => want.has(id) || outside.includes(id)));
  if (Object.keys(kept).length !== Object.keys(roomTails.value).length) roomTails.value = kept;
  if (fresh.length) void seed(fresh);
  if (outside.length && !poll) { void readOutside(); poll = setInterval(() => void readOutside(), OUTSIDE_EVERY_MS); }
  if (!outside.length && poll) { clearInterval(poll); poll = null; }
}

/** `owner` left the screen; with no one showing tiles, nothing is kept or read any more. */
export function unwatchRoom(owner: symbol = ROOM): void {
  owners.delete(owner);
  if (owners.size) { follow(); return; }
  watched = new Set();
  outside = [];
  pending.clear();
  floor.clear();
  asked.clear();
  if (poll) { clearInterval(poll); poll = null; }
  roomTails.value = {};
}

/**
 * A live chat event of any session (events.ts): followed only for the sessions on the room's tiles.
 * The letter-by-letter text is left out: the whole message that follows carries it.
 */
export function roomChatEvent(sessionId: string, e: ChatInput, seq: number): void {
  if (!watched.has(sessionId) || e.type === 'text-delta') return;
  const waiting = pending.get(sessionId);
  if (waiting) { waiting.push({ seq, e }); return; }
  // Already in the tail: an event held during a refresh and replayed after it, or one taken with it.
  const at = floor.get(sessionId);
  if (seq && at !== undefined && seq <= at) return;
  setTail(sessionId, applyChat(roomTails.value[sessionId] ?? [], e));
}
