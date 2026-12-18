import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { checkPublicRequest, checkSession, readSession, type AuthConfig } from './auth.ts';

/**
 * A minimal WebSocket server (RFC 6455) for the terminal (spec 6), with no dependency: text and
 * binary messages, fragmentation, ping/pong and close. The same checks as every request (Host,
 * Origin — always present from a browser — and fetch metadata), and the page session in the FIRST
 * message, never in the URL. Nothing is done before that message arrives and checks out, and
 * nothing at all once the connection is closing.
 */
export interface WsConn {
  sendText(s: string): void;
  /** False when the socket's buffer is full: wait for onDrain before sending more (backpressure). */
  sendBinary(b: Buffer): boolean;
  onDrain(cb: () => void): void;
  close(code?: number, reason?: string): void;
  readonly closed: boolean;
}
export interface WsHandlers { onText(s: string): void; onBinary?(b: Buffer): void; onClose(): void }
export interface WsOptions {
  authTimeoutMs?: number;
  /** How often to ping (default 30 s); a connection that sent nothing back since the last ping is closed. */
  pingMs?: number;
}

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 1024 * 1024;
/** Before the session is proven only a small hello is accepted. */
const MAX_HELLO = 4096;
/** Most frames one message may come in: past it, 1009 before their count costs memory or time. */
const MAX_FRAGMENTS = 4096;
/** Messages, and their bytes, kept while the hello's session is checked: past either, the connection closes. */
const MAX_HELD = 64;
const MAX_HELD_BYTES = 128 * 1024;
/** Reads shorter than this wait in a short list, joined into one exact Buffer every TAIL_JOIN of them (see Chunks). */
const SMALL_READ = 1024;
const TAIL_JOIN = 1024;
/** Close codes a peer may send (RFC 6455 7.4): the others are a protocol error. */
const validClose = (code: number) => (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1014) || (code >= 3000 && code <= 4999);
/** Text must be valid UTF-8: a message that is not closes with 1007. */
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const textOf = (b: Buffer): string | null => { try { return utf8.decode(b); } catch { return null; } };
const AUTH_TIMEOUT_MS = 5000;
/**
 * A phone that loses the network never closes its socket: without pings its terminals would hold
 * their places (and the limits) for good.
 */
const PING_MS = 30_000;

function frame(op: number, payload: Buffer): Buffer {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | op, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
  return Buffer.concat([head, payload]);
}

/**
 * The bytes read so far, kept as the chunks they came in, with a count of their bytes, and joined
 * only when a frame's part is all there: a frame that arrives a byte at a time costs as much as one
 * that arrives at once. A big read is kept as it came. Small reads wait in a short list and every
 * TAIL_JOIN of them are joined into one Buffer of exactly their bytes: each byte is copied once, and
 * a peer sending a byte at a time leaves a few objects per KiB, not one per byte.
 */
class Chunks {
  private list: (Buffer | undefined)[] = [];
  private first = 0;
  /** Bytes already taken from the first chunk. */
  private offset = 0;
  private tail: Buffer[] = [];
  private tailBytes = 0;
  length = 0;
  push(b: Buffer): void {
    if (!b.length) return;
    this.length += b.length;
    if (b.length >= SMALL_READ) { this.join(); this.list.push(b); return; }
    this.tail.push(b);
    this.tailBytes += b.length;
    if (this.tail.length >= TAIL_JOIN) this.join();
  }
  /** The small reads waiting, into the list as one exact Buffer. */
  private join(): void {
    if (!this.tail.length) return;
    // A Buffer of its own, of exactly these bytes: one cut from Node's shared pool would keep a whole
    // 8 KiB block alive for each KiB joined.
    if (this.tail.length === 1) this.list.push(this.tail[0]!);
    else {
      const joined = Buffer.allocUnsafeSlow(this.tailBytes);
      let at = 0;
      for (const t of this.tail) { t.copy(joined, at); at += t.length; }
      this.list.push(joined);
    }
    this.tail = [];
    this.tailBytes = 0;
  }
  /** A copy of the first `n` bytes, which stay. */
  peek(n: number): Buffer { return this.copy(n, false); }
  /** The first `n` bytes, copied out and dropped. */
  take(n: number): Buffer { return this.copy(n, true); }
  private copy(n: number, drop: boolean): Buffer {
    this.join();
    const out = Buffer.allocUnsafe(n);
    let i = this.first;
    let off = this.offset;
    for (let at = 0; at < n;) {
      const c = this.list[i]!;
      const end = c.length;
      const k = Math.min(n - at, end - off);
      c.copy(out, at, off, off + k);
      at += k;
      off += k;
      if (off === end) { if (drop) this.list[i] = undefined; i++; off = 0; }
    }
    if (drop) {
      this.first = i;
      this.offset = off;
      this.length -= n;
      if (this.first === this.list.length) { this.list = []; this.first = 0; }
      else if (this.first > 1024 && this.first * 2 > this.list.length) { this.list = this.list.slice(this.first); this.first = 0; }
    }
    return out;
  }
}

/** Refuses with a plain HTTP answer before any upgrade, and drops the socket. */
function refuse(socket: Duplex, status: number, text: string): void {
  // A client gone meanwhile only loses its socket.
  socket.on('error', () => socket.destroy());
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
  setTimeout(() => socket.destroy(), 1000).unref();
}

/**
 * Takes an upgrade request. `onReady` runs once the first message proves a page session; whatever
 * it returns gets the later messages. Returns the connection, or null when the request was refused.
 */
export function acceptWebSocket(req: IncomingMessage, socket: Duplex, cfg: AuthConfig, onReady: (conn: WsConn, hello: Record<string, unknown>) => WsHandlers | null, head?: Buffer, opts: WsOptions = {}): WsConn | null {
  const auth = checkPublicRequest({ method: 'GET', headers: req.headers }, cfg);
  const key = req.headers['sec-websocket-key'];
  if (!auth.ok || !req.headers.origin || typeof key !== 'string' || (req.headers.upgrade ?? '').toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13') {
    refuse(socket, auth.ok ? 400 : 403, auth.ok ? 'Bad Request' : 'Forbidden');
    return null;
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);

  let closed = false;
  let notified = false;
  let handlers: WsHandlers | null = null;
  const input = new Chunks();
  /** Bytes the next step of the frame being read needs: nothing is looked at before they are there. */
  let need = 2;
  let partOp = 0;
  /** The pieces of a fragmented message so far, in a buffer that doubles as it fills (up to the limit). */
  let part: Buffer = Buffer.alloc(0);
  let partLen = 0;
  let partCount = 0;
  /** Removes this socket from the session watch once it closes. */
  let unwatch: (() => void) | undefined;
  const notify = () => { unwatch?.(); if (!notified) { notified = true; handlers?.onClose(); } };
  const conn: WsConn = {
    sendText: (s) => { if (!closed) socket.write(frame(1, Buffer.from(s, 'utf8'))); },
    sendBinary: (b) => (closed ? true : socket.write(frame(2, b))),
    onDrain: (cb) => { socket.once('drain', cb); },
    close: (code = 1000, reason = '') => {
      if (closed) return;
      closed = true;
      clearInterval(pinger);
      const p = Buffer.alloc(2 + Buffer.byteLength(reason));
      p.writeUInt16BE(code);
      p.write(reason, 2);
      // The close frame goes out, then the socket is dropped: nothing more is read.
      socket.end(frame(8, p), () => socket.destroy());
      setTimeout(() => socket.destroy(), 1000).unref();
      notify();
    },
    get closed() { return closed; },
  };
  const timer = setTimeout(() => conn.close(4401, 'no-session'), opts.authTimeoutMs ?? AUTH_TIMEOUT_MS);
  // Anything that comes back (a pong, input) shows the other end is there; silence for a whole
  // round closes it, and its shell with it.
  let heard = true;
  /**
   * The session the first message proved. One that dies since (every device signed out, the token
   * rotated) closes the socket at once through the watch, or at the next ping.
   */
  let proven: string | null = null;
  const sessionGone = (): boolean => {
    if (closed || proven === null || readSession(cfg, proven)) return false;
    conn.close(4401, 'no-session');
    return true;
  };
  const pinger = setInterval(() => {
    if (closed || sessionGone()) return;
    if (!heard) { conn.close(1001, 'no-pong'); return; }
    heard = false;
    socket.write(frame(9, Buffer.alloc(0)));
  }, opts.pingMs ?? PING_MS);
  (pinger as { unref?: () => void }).unref?.();
  // The system's own keepalive too, for a peer gone without a word.
  (socket as { setKeepAlive?: (on: boolean, ms: number) => void }).setKeepAlive?.(true, opts.pingMs ?? PING_MS);
  const fail = (code: number, why: string) => conn.close(code, why);
  // Pongs wait for the socket when its buffer is full (backpressure): while one waits, only the latest
  // ping is answered once it drains, never a pile of them (RFC 6455 5.5.3).
  let pongWaits = false;
  let nextPong: Buffer | null = null;
  const pong = (data: Buffer) => {
    if (closed) return;
    if (pongWaits) { nextPong = data; return; }
    if (socket.write(frame(10, data))) return;
    pongWaits = true;
    socket.once('drain', () => {
      pongWaits = false;
      const later = nextPong;
      nextPong = null;
      if (later) pong(later);
    });
  };

  // The first message proves the session, so what arrives meanwhile waits its turn here, in order.
  let proving = false;
  const held: { op: number; data: Buffer }[] = [];
  let heldBytes = 0;
  const message = (op: number, data: Buffer) => {
    if (!handlers) {
      if (proving) {
        // Kept in order until the session checks out, within a count and a size: a peer that pours
        // messages meanwhile is closed, never held without end.
        if (held.length >= MAX_HELD) { fail(1008, 'too-many'); return; }
        if (heldBytes + data.length > MAX_HELD_BYTES) { fail(1009, 'too-big'); return; }
        held.push({ op, data });
        heldBytes += data.length;
        return;
      }
      // The first message: {"session": "...", ...}, as text.
      clearTimeout(timer);
      let hello: Record<string, unknown> | null = null;
      const said = op === 1 ? textOf(data) : null;
      if (op === 1 && said === null) { fail(1007, 'not-utf8'); return; }
      try { hello = said !== null ? JSON.parse(said) as Record<string, unknown> : null; } catch { /* not JSON */ }
      if (!hello || typeof hello.session !== 'string') { fail(4401, 'no-session'); return; }
      const sessionValue = hello.session;
      proving = true;
      void checkSession(cfg, sessionValue).then((session) => {
        proving = false;
        if (closed) return;
        if (!session.ok) {
          fail(4401, session.reason);
          return;
        }
        proven = sessionValue;
        unwatch = cfg.watch?.add(() => { sessionGone(); });
        handlers = onReady(conn, hello);
        if (!handlers) { fail(4404, 'not-found'); return; }
        // A handler may close the socket on the spot (busy, over the limit): nothing left to check.
        if (closed) return;
        heldBytes = 0;
        for (const m of held.splice(0)) message(m.op, m.data);
      }, () => {
        proving = false;
        fail(4401, 'no-session');
      });
      return;
    }
    if (op === 1) {
      const t = textOf(data);
      if (t === null) { fail(1007, 'not-utf8'); return; }
      handlers.onText(t);
    } else handlers.onBinary?.(data);
  };

  const onData = (chunk: Buffer) => {
    if (closed) return;
    heard = true;
    input.push(chunk);
    const limit = handlers ? MAX_MESSAGE : MAX_HELLO;
    for (;;) {
      if (closed || input.length < need) return;
      const h = input.peek(Math.min(input.length, 10));
      const b0 = h[0]!;
      const fin = (b0 & 0x80) !== 0;
      const op = b0 & 0x0f;
      if (b0 & 0x70) { fail(1002, 'rsv'); return; }
      const masked = (h[1]! & 0x80) !== 0;
      let len = h[1]! & 0x7f;
      let at = 2;
      // A length in the smallest form that holds it, and the 64-bit one with its top bit clear (RFC 6455 5.2).
      if (len === 126) { if (h.length < 4) { need = 4; return; } len = h.readUInt16BE(2); at = 4; if (len < 126) { fail(1002, 'length'); return; } }
      else if (len === 127) {
        if (h.length < 10) { need = 10; return; }
        const big = h.readBigUInt64BE(2);
        if (big >> 63n || big < 65536n) { fail(1002, 'length'); return; }
        if (big > BigInt(limit)) { fail(1009, 'too-big'); return; }
        len = Number(big);
        at = 10;
      }
      // Frames from a browser are always masked.
      if (!masked) { fail(1002, 'unmasked'); return; }
      if (len > limit) { fail(1009, 'too-big'); return; }
      // Control frames: short and never fragmented.
      if (op >= 8 && (len > 125 || !fin)) { fail(1002, 'bad-control'); return; }
      if (op === 0) {
        if (!partOp) { fail(1002, 'no-start'); return; }
        // A fragmented message counts its pieces and their bytes before reading them.
        if (partLen + len > limit || partCount + 1 > MAX_FRAGMENTS) { fail(1009, 'too-big'); return; }
      }
      if (input.length < at + 4 + len) { need = at + 4 + len; return; }
      need = 2;
      input.take(at);
      const mask = input.take(4);
      const data = input.take(len);
      for (let i = 0; i < data.length; i++) data[i]! ^= mask[i % 4]!;
      if (op === 8) {
        // A close's payload: empty, or a valid code and a reason in UTF-8; anything else is the peer's error.
        if (data.length === 1) { fail(1002, 'bad-close'); return; }
        if (data.length >= 2) {
          const code = data.readUInt16BE(0);
          if (!validClose(code)) { fail(1002, 'bad-close'); return; }
          if (textOf(data.subarray(2)) === null) { fail(1007, 'not-utf8'); return; }
        }
        conn.close();
        return;
      }
      if (op === 9) { pong(data); continue; }
      if (op === 10) continue;
      if (op === 0) {
        if (partLen + len > part.length) {
          const grown = Buffer.allocUnsafe(Math.min(Math.max(part.length * 2, partLen + len), limit));
          part.copy(grown, 0, 0, partLen);
          part = grown;
        }
        data.copy(part, partLen);
        partLen += len;
        partCount++;
        if (fin) { const o = partOp; const all = part.subarray(0, partLen); partOp = 0; part = Buffer.alloc(0); partLen = 0; partCount = 0; message(o, all); }
        continue;
      }
      if (op !== 1 && op !== 2) { fail(1002, 'bad-op'); return; }
      if (partOp) { fail(1002, 'interleaved'); return; }
      if (fin) message(op, data);
      else { partOp = op; part = data; partLen = data.length; partCount = 1; }
    }
  };
  socket.on('data', onData);
  // Bytes that came with the upgrade request itself (a client may send its first frame at once).
  if (head?.length) onData(head);
  const gone = () => { clearTimeout(timer); clearInterval(pinger); closed = true; notify(); };
  socket.on('close', gone);
  socket.on('error', gone);
  return conn;
}
