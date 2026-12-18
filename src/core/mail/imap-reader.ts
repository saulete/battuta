import type { Socket } from 'node:net';
import { ImapError } from './imap-error.ts';

/**
 * The bytes of one IMAP connection, cut by lines and by the exact length of a literal, never by
 * guesses. The client of `imap.ts` owns one; it moves with the socket when STARTTLS wraps it, and it
 * pauses the socket while a big literal has not been taken, so a slow reader never grows the buffer
 * without limit.
 */
interface Waiter { resolve: () => void; reject: (e: Error) => void; timer: NodeJS.Timeout; signal?: AbortSignal; onAbort?: () => void }

export class Reader {
  private socket: Socket;
  private readonly maxLine: number;
  private readonly maxLiteral: number;
  private readonly maxBuffer: number;
  /** Data is kept in chunks; a chunk is copied only when a line or a literal crosses it. */
  private chunks: Buffer[] = [];
  private size = 0;
  private scan = 0;
  private waiters = new Set<Waiter>();
  private error: Error | null = null;
  private paused = false;
  private readingLiteral = false;
  private readonly onData = (chunk: Buffer) => {
    this.chunks.push(chunk);
    this.size += chunk.length;
    if (!this.readingLiteral && this.size > this.maxBuffer && !this.paused) { this.socket.pause(); this.paused = true; }
    for (const w of [...this.waiters]) { this.settle(w); w.resolve(); }
  };

  constructor(socket: Socket, maxLine: number, maxLiteral: number, maxBuffer: number) {
    this.socket = socket;
    this.maxLine = maxLine;
    this.maxLiteral = maxLiteral;
    this.maxBuffer = maxBuffer;
    socket.on('data', this.onData);
  }

  attach(socket: Socket): void {
    this.detach();
    this.socket = socket;
    this.error = null;
    this.chunks = [];
    this.size = 0;
    this.scan = 0;
    this.readingLiteral = false;
    socket.on('data', this.onData);
  }

  detach(): void { this.socket.off('data', this.onData); }

  discard(): void {
    this.chunks = [];
    this.size = 0;
    this.scan = 0;
    this.readingLiteral = false;
    if (this.paused) { this.socket.resume(); this.paused = false; }
  }

  fail(e: Error): void {
    this.error = e;
    for (const w of [...this.waiters]) { this.settle(w); w.reject(e); }
  }

  close(): void { this.fail(new ImapError('closed')); }

  async line(timeout: number, signal?: AbortSignal): Promise<string> {
    const deadline = Date.now() + timeout;
    for (;;) {
      if (this.error) throw this.error;
      const at = this.findNewline();
      if (at >= 0) {
        const bytes = this.take(at + 1);
        const end = bytes.length > 0 && bytes[bytes.length - 1] === 0x0a && bytes.length > 1 && bytes[bytes.length - 2] === 0x0d ? bytes.length - 2 : bytes.length - 1;
        const line = bytes.subarray(0, end).toString('utf8');
        if (line.length > this.maxLine) throw new ImapError('line-too-long', String(line.length));
        if (Date.now() >= deadline) throw new ImapError('timeout');
        return line;
      }
      if (this.size > this.maxLine) throw new ImapError('line-too-long', String(this.size));
      const left = deadline - Date.now();
      if (left <= 0) throw new ImapError('timeout');
      await this.wait(left, signal);
    }
  }

  async bytes(n: number, timeout: number, signal?: AbortSignal): Promise<Buffer> {
    if (n > this.maxLiteral) throw new ImapError('literal-too-big', String(n));
    // An accepted literal is the real cap: the socket must keep flowing even past maxBuffer, or
    // the bytes it waits for never arrive.
    this.readingLiteral = true;
    if (this.paused) { this.socket.resume(); this.paused = false; }
    const deadline = Date.now() + timeout;
    try {
      while (this.size < n) {
        if (this.error) throw this.error;
        const left = deadline - Date.now();
        if (left <= 0) throw new ImapError('timeout');
        await this.wait(left, signal);
      }
      if (Date.now() >= deadline) throw new ImapError('timeout');
      return this.take(n);
    } finally { this.readingLiteral = false; }
  }

  private findNewline(): number {
    let offset = 0;
    for (const chunk of this.chunks) {
      const from = Math.max(0, this.scan - offset);
      const at = chunk.indexOf(0x0a, from);
      if (at >= 0) return offset + at;
      offset += chunk.length;
    }
    this.scan = this.size;
    return -1;
  }

  private take(n: number): Buffer {
    const out = Buffer.allocUnsafe(n);
    let filled = 0;
    while (filled < n) {
      const first = this.chunks[0]!;
      const use = Math.min(first.length, n - filled);
      first.copy(out, filled, 0, use);
      filled += use;
      if (use === first.length) this.chunks.shift();
      else this.chunks[0] = first.subarray(use);
    }
    this.size -= n;
    this.scan = Math.max(0, this.scan - n);
    if (this.paused && this.size < this.maxBuffer / 2) { this.socket.resume(); this.paused = false; }
    return out;
  }

  private wait(timeout: number, signal?: AbortSignal): Promise<void> {
    if (this.error) return Promise.reject(this.error);
    if (signal?.aborted) return Promise.reject(new ImapError('cancelled'));
    return new Promise<void>((resolve, reject) => {
      const w: Waiter = { resolve, reject, timer: setTimeout(() => { this.settle(w); reject(new ImapError('timeout')); }, timeout) };
      w.timer.unref?.();
      if (signal) {
        w.signal = signal;
        w.onAbort = () => { this.settle(w); reject(new ImapError('cancelled')); };
        signal.addEventListener('abort', w.onAbort, { once: true });
      }
      this.waiters.add(w);
    });
  }

  private settle(w: Waiter): void {
    if (!this.waiters.delete(w)) return;
    clearTimeout(w.timer);
    if (w.signal && w.onAbort) w.signal.removeEventListener('abort', w.onAbort);
  }
}
