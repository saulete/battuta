import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { acceptWebSocket, type WsConn } from './ws.ts';
import { checkPublicRequest, type AuthConfig } from './auth.ts';
import type { SeenRequest } from './http.ts';
import type { PanelScope } from './routes/panels.ts';
import { MODULE_DISABLED } from './routes/modules.ts';
import type { Pty, spawnPty } from '../system/pty.ts';
import { TERMINAL_CLOSE, TERMINAL_LIMITS, type TerminalLimits } from '../shared/terminal.ts';

/**
 * Terminal (spec 6): one WebSocket and one shell, which end together. Several per project,
 * session and Estado («+ otra terminal»), each with its number:
 * `/api/terminal/<kind>/<id>/<n>`, n from 1 to 9 (without it, 1). The server holds each
 * (kind, id, n) once and caps how many shells live at a time, per place and in all; the page's own
 * limit is only a courtesy. Every terminal opens the same way, the first one or the fifth: the same
 * WebSocket checks (Host, Origin, the page session in the first message), the same folder and its
 * forbidden-place check, and the same spawn with the same environment without Battuta's keys.
 */
/** The number is one digit, 1 to TERMINAL_MAX_N (9). */
export const TERMINAL_ROUTE = /^\/api\/terminal\/(session|project|home)\/([A-Za-z0-9_-]{1,80})(?:\/([1-9]))?$/;

export { TERMINAL_LIMITS, type TerminalLimits } from '../shared/terminal.ts';

type Refusal = 'busy' | 'limit-scope' | 'limit-all';
/** One (kind, id, n) taken by a connection: from its first message until its socket or its shell ends. */
interface Slot { readonly key: string; readonly scope: string; readonly conn: WsConn; pty: Pty | null }

/** The terminals alive (or starting) now, by (kind, id, n). */
export class TerminalSlots {
  private readonly slots = new Map<string, Slot>();
  private readonly limits: TerminalLimits;
  constructor(limits: TerminalLimits = TERMINAL_LIMITS) { this.limits = limits; }

  /** Takes (kind, id, n) at once, before anything is awaited, so two connections never both pass a limit. */
  take(kind: string, id: string, n: number, conn: WsConn): Slot | Refusal {
    const scope = `${kind}/${id}`;
    const key = `${scope}/${n}`;
    if (this.slots.has(key)) return 'busy';
    let here = 0;
    for (const s of this.slots.values()) if (s.scope === scope) here++;
    if (here >= this.limits.perScope) return 'limit-scope';
    if (this.slots.size >= this.limits.total) return 'limit-all';
    const slot: Slot = { key, scope, conn, pty: null };
    this.slots.set(key, slot);
    return slot;
  }

  /** Lets (kind, id, n) go; only the connection that holds it can. */
  free(slot: Slot): void {
    if (this.slots.get(slot.key) === slot) this.slots.delete(slot.key);
  }

  /**
   * Ends every shell (Terminal turned off, Battuta stopping); their sockets close as the shells exit.
   * One still starting has its socket closed now, and its shell is ended as soon as it is up.
   */
  killAll(): void {
    for (const s of [...this.slots.values()]) {
      if (s.pty) s.pty.kill();
      else s.conn.close(1001, 'stopping');
    }
  }

  /** `kind/id/n` of each terminal held now. */
  keys(): string[] {
    return [...this.slots.keys()];
  }
}

export interface TerminalDeps {
  auth: AuthConfig;
  slots: TerminalSlots;
  /** The module that is off and would open this door, or null. */
  disabled(): string | null;
  /** The folder of a project or session; `home/me` is handled here. */
  scope(kind: string, id: string): Promise<PanelScope | null>;
  /** Estado's terminal: the user's own folder. */
  home: string;
  /** In or under a forbidden place of spec 6. */
  forbidden(path: string): Promise<boolean>;
  /** The environment for the shell: Battuta's own, without its keys (childEnv). */
  env(): Record<string, string | undefined>;
  spawn: typeof spawnPty;
  /** Where to run `npm install node-pty` when it is missing. */
  installDir: string;
  /** Every open terminal socket, to close them when Battuta stops. */
  sockets: Set<WsConn>;
  /**
   * The audit. The first message proves the page session, so at
   * the upgrade nobody has: the line is anonymous. Fire and forget: the upgrade never waits for it.
   */
  onRequest?: (r: SeenRequest) => void | Promise<void>;
  /**
   * The one-person door, the same as the API's: a terminal of another person is a 404 before
   * any WebSocket, the module gate or a shell. Absent: one person, always true.
   */
  owns?: (req: IncomingMessage) => Promise<boolean>;
}

const notFound = (socket: Duplex, body = '') =>
  socket.end(`HTTP/1.1 404 Not Found\r\nConnection: close\r\n${body ? 'Content-Type: application/json\r\n' : ''}Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`, () => socket.destroy());

const forbidden = (socket: Duplex) =>
  socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n', () => socket.destroy());

/** Takes an upgrade request for a terminal. Anything else, or a malformed number, is a 404 before any WebSocket. */
export function terminalUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, deps: TerminalDeps): void {
  // For the socket's whole life: a client that drops while it is refused or waited for (EPIPE,
  // ECONNRESET) must only lose its socket; an error with nobody listening would stop Battuta.
  socket.on('error', () => socket.destroy());
  const m = TERMINAL_ROUTE.exec(new URL(req.url ?? '/', 'http://127.0.0.1').pathname);
  if (!m) { notFound(socket); return; }
  void Promise.resolve(deps.onRequest?.({ req, method: 'GET', path: '/api/terminal/:kind/:id/:n', access: 'session', signedIn: false })).catch(() => {});
  // Another site or an unknown Host gets the WebSocket's own 403 before anything else: neither the
  // sign-in is asked nor the module gate answers, so it cannot tell whether the terminal is on.
  if (!checkPublicRequest({ method: 'GET', headers: req.headers }, deps.auth).ok) { forbidden(socket); return; }
  // Without a person to tell apart, nothing to wait for.
  if (!deps.owns) { openTerminal(req, socket, head, deps, m); return; }
  // Bytes the client sends meanwhile wait in the socket, unread until the WebSocket takes it.
  void deps.owns(req).catch(() => false).then((mine) => {
    if (socket.destroyed) return;
    if (!mine) { notFound(socket); return; }
    openTerminal(req, socket, head, deps, m);
  });
}

/** The terminal itself, once the request may have it. */
function openTerminal(req: IncomingMessage, socket: Duplex, head: Buffer, deps: TerminalDeps, m: RegExpExecArray): void {
  const kind = m[1]!;
  const id = m[2]!;
  const n = Number(m[3] ?? 1);
  // Terminal off: no shell is opened, from a panel or from Estado.
  const off = deps.disabled();
  if (off) { notFound(socket, JSON.stringify({ error: MODULE_DISABLED, module: off })); return; }
  const conn = acceptWebSocket(req, socket, deps.auth, (c, hello) => {
    const slot = deps.slots.take(kind, id, n, c);
    if (typeof slot === 'string') {
      c.close(slot === 'busy' ? TERMINAL_CLOSE.busy : TERMINAL_CLOSE.limit, slot);
      return { onText: () => {}, onClose: () => {} };
    }
    let gone = false;
    const end = () => {
      gone = true;
      deps.slots.free(slot);
      slot.pty?.kill();
    };
    // Closed from here, the socket may not reach onClose (before onReady has returned): let go first.
    const refuse = (code: number, why: string) => { end(); c.close(code, why); };
    void (async () => {
      const scope = kind === 'home' ? (id === 'me' ? { root: deps.home, writable: true } : null) : await deps.scope(kind, id);
      if (gone) return;
      if (!scope || !scope.writable) { refuse(TERMINAL_CLOSE.notFound, 'not-found'); return; }
      // Each one looks again: a folder may have become a link to a forbidden place since the last.
      if (await deps.forbidden(scope.root)) { refuse(TERMINAL_CLOSE.forbidden, 'forbidden'); return; }
      if (gone) return;
      const size = (v: unknown, d: number) => (typeof v === 'number' && v >= 2 && v <= 1000 ? Math.floor(v) : d);
      let failed = '';
      const pty = await deps.spawn(scope.root, deps.env(), size(hello.cols, 80), size(hello.rows, 24)).catch((e: unknown) => { failed = e instanceof Error ? e.message : String(e); return null; });
      if (gone) { pty?.kill(); return; }
      // Missing node-pty and a shell that cannot start are told apart.
      if (!pty) { c.sendText(JSON.stringify(failed ? { type: 'failed', detail: failed.slice(0, 300) } : { type: 'unavailable', detail: deps.installDir })); refuse(1000, ''); return; }
      slot.pty = pty;
      pty.onData((d) => {
        // Backpressure: a flood (`yes`) waits for the socket instead of filling memory.
        if (!c.sendBinary(Buffer.from(d, 'utf8'))) { pty.pause(); c.onDrain(() => pty.resume()); }
      });
      pty.onExit(() => { deps.slots.free(slot); c.sendText(JSON.stringify({ type: 'exit' })); c.close(1000); });
      c.sendText(JSON.stringify({ type: 'ready' }));
    })().catch(() => { if (!gone) refuse(TERMINAL_CLOSE.notFound, 'not-found'); });
    return {
      onText: (text) => {
        let msg: { type?: string; data?: unknown; cols?: unknown; rows?: unknown };
        try { msg = JSON.parse(text) as typeof msg; } catch { return; }
        if (msg.type === 'input' && typeof msg.data === 'string') slot.pty?.write(msg.data);
        // «¿Qué corre aquí?» before closing a tab: the page asks, then decides.
        else if (msg.type === 'ask-close') c.sendText(JSON.stringify({ type: 'process', id: (msg as { id?: number }).id ?? 0, name: slot.pty?.process() ?? '' }));
        else if (msg.type === 'resize' && typeof msg.cols === 'number' && typeof msg.rows === 'number') slot.pty?.resize(Math.min(1000, Math.max(2, msg.cols | 0)), Math.min(1000, Math.max(2, msg.rows | 0)));
      },
      onClose: end,
    };
  }, head);
  if (conn) { deps.sockets.add(conn); socket.once('close', () => deps.sockets.delete(conn)); }
}
