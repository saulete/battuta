import { randomBytes } from 'node:crypto';
import type { ServerEvent } from '../shared/api.ts';

type Listener = (e: ServerEvent) => void;

/**
 * A chat's letter-by-letter text: sent live to every tab, never kept for catch-up. The whole
 * message that follows carries the same text, and a tab that reconnects reads its chat again, so
 * one long answer no longer pushes the events a tab needs out of the buffer.
 */
const isTransient = (type: string, data: unknown): boolean =>
  type === 'chat' && (data as { event?: { type?: unknown } } | null)?.event?.type === 'text-delta';

const sseEvent = (e: { seq: number; type: string; data: unknown }) => `id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e.data)}\n\n`;
/**
 * The event being published, as the stream sends it: worked out once for every tab and for the
 * buffer's budget, and forgotten once every tab has it (kept, the buffer would hold each event twice).
 */
const frames = new WeakMap<ServerEvent, string>();
/** An event as the stream sends it. */
export const frameOf = (e: ServerEvent): string => frames.get(e) ?? sseEvent(e);

/** What the catch-up buffer may hold, in characters of the stream: about 16 MB. */
const BUFFER_BUDGET = 16 * 1024 * 1024;

/**
 * One stream of numbered events with a ring buffer so a reconnecting tab can catch up. The buffer
 * keeps the last `size` events and no more than `budget` characters of them (a busy
 * day's tool results and whole messages filled 5 000 places with tens of MB): past either, the
 * oldest go, and a tab that missed one of them reloads the state.
 */
export class EventHub {
  private seq = 0;
  private buffer: ServerEvent[] = [];
  /** The size of each event in `buffer`, in the same order, and their sum. */
  private sizes: number[] = [];
  private chars = 0;
  /** The newest event that fell out of the buffer: a tab that saw less than that must reload. */
  private dropped = 0;
  private listeners = new Set<Listener>();
  private readonly size: number;
  private readonly budget: number;
  private readonly transient: (type: string, data: unknown) => boolean;
  /** Changes on every start, so a tab can tell a restart from a short disconnection. */
  readonly bootId = randomBytes(6).toString('hex');

  constructor(size = 5000, transient = isTransient, budget = BUFFER_BUDGET) {
    this.size = size;
    this.transient = transient;
    this.budget = budget;
  }

  publish<T>(type: string, data: T): number {
    const e: ServerEvent = { seq: ++this.seq, type, data };
    const kept = !this.transient(type, data);
    // A letter of an answer with no tab open goes nowhere: not even turned into text.
    if (!kept && this.listeners.size === 0) return e.seq;
    const frame = sseEvent(e);
    if (kept) {
      const n = frame.length;
      this.buffer.push(e);
      this.sizes.push(n);
      this.chars += n;
      while (this.buffer.length > this.size || (this.chars > this.budget && this.buffer.length)) {
        this.dropped = this.buffer.shift()!.seq;
        this.chars -= this.sizes.shift()!;
      }
    }
    frames.set(e, frame);
    try {
      for (const l of this.listeners) l(e);
    } finally {
      frames.delete(e);
    }
    return e.seq;
  }

  /** Characters the catch-up buffer holds now. */
  get bufferedChars(): number {
    return this.chars;
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  /**
   * Events after `lastSeq` that a tab needs, or null if some are no longer in the buffer (reload the
   * state). Numbers of transient events are skipped: they were never kept.
   */
  since(lastSeq: number): ServerEvent[] | null {
    if (!Number.isInteger(lastSeq) || lastSeq < 0 || lastSeq > this.seq) return null;
    if (lastSeq < this.dropped) return null;
    if (lastSeq === this.seq) return [];
    return this.buffer.filter((e) => e.seq > lastSeq);
  }

  /** Open tabs listening right now. */
  get subscribers(): number {
    return this.listeners.size;
  }

  get lastSeq(): number {
    return this.seq;
  }
}

/** What the stream writer needs of a response; Node's `ServerResponse` has it. */
export interface SseSink {
  write(chunk: string): boolean;
  readonly writableLength: number;
  once(event: 'drain', listener: () => void): unknown;
}

/** Bytes a tab may leave unread before it is told to reload instead. */
const SSE_MAX_PENDING = 4 * 1024 * 1024;

/** Tells a tab to read the whole state again. */
export const RESET = 'event: reset\ndata: {}\n\n';

/**
 * One tab's stream with a bounded backlog. The socket takes what it can; what it has not
 * taken waits in the response, up to `max` bytes. A tab further behind than that (asleep, stuck)
 * gets nothing more: the backlog is not grown, and once the socket drains it gets `reset`, which
 * makes it read the whole state again. So no event is lost for it without it knowing.
 *
 * The last chunk written does not count when deciding: one event bigger than `max` (a huge
 * message) still waits whole in the socket when the next one comes, and a tab that reads well was
 * told to reload for it. So a slow tab holds at most `max` plus its last two chunks (with tool
 * results capped at the source, normalize.ts, an event is rarely more than a few hundred KB).
 */
export class SseWriter {
  private behind = false;
  /**
   * The length of the last chunk written, in characters. Where `writableLength` counts bytes, a
   * chunk with accents counts for less than it holds: the safe side (closer to counting it all).
   */
  private last = 0;
  private readonly sink: SseSink;
  private readonly max: number;

  constructor(sink: SseSink, max = SSE_MAX_PENDING) {
    this.sink = sink;
    this.max = max;
  }

  event(e: ServerEvent): void {
    this.send(frameOf(e));
  }

  send(chunk: string): void {
    if (this.behind) return;
    if (this.sink.writableLength - this.last >= this.max) {
      this.behind = true;
      this.sink.once('drain', () => {
        this.behind = false;
        this.write(RESET);
      });
      return;
    }
    this.write(chunk);
  }

  private write(chunk: string): void {
    this.sink.write(chunk);
    this.last = chunk.length;
  }

  /** The keep-alive comment, only on a stream with nothing waiting (a busy one is alive anyway). */
  beat(): void {
    if (!this.behind && this.sink.writableLength === 0) this.write(': keep-alive\n\n');
  }

  /** Too far behind: dropping events until the socket drains, then `reset`. */
  get dropping(): boolean {
    return this.behind;
  }
}
