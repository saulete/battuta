import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import type { BattutaTool, ToolCallMeta } from '../engine/engine.ts';
import type { GatewayCall } from '../shared/tracing.ts';

/**
 * The connector gateway: the one MCP server a session
 * sees, always called `battuta`, over HTTP on 127.0.0.1 — never a file of the engine's (`.mcp.json`,
 * `~/.claude.json`). It serves Battuta's own tools and a `ping` that proves the round trip; the real
 * catalogue comes in the next phases.
 *
 * A master key is made here at start and stays in memory; each launch of a session gets its own
 * credential, derived from it and from a random part. It never goes in an assistant's arguments,
 * which every user of the machine can read: Claude Code gets it in its initialize request and
 * OpenCode in session/new, both over stdin. One that leaks anyway reaches that session and that
 * launch only: a new launch replaces it, closing the session or the end of its process revokes it,
 * and a restart of Battuta makes a new master. The address is `/mcp/<session>`, and a session Battuta does not have open is
 * a 404. Only this machine may call it: a request from elsewhere, or that says it was forwarded, is
 * refused even with a good credential.
 */
export interface GatewayDeps {
  /** What the session `id` sees now: Battuta's tools and its project's connectors. */
  toolsFor(id: string): BattutaTool[] | Promise<BattutaTool[]>;
  /** Whether Battuta has that session open; anything else is 404. */
  sessionOpen(id: string): boolean;
  /** One line per call that arrives: the tool's name, never its arguments. False when it failed. */
  audit(tool: string): Promise<boolean>;
  /** A tenancy that must not act without the record: an unrecorded call does not run. */
  auditRequired?: boolean;
  /** One call that ended: its exact time, its error and what a tool said of its connector. */
  trace?: (call: GatewayCall) => void;
  /** Tests: the clock the exact time is measured with. */
  now?: () => number;
}

export interface Gateway {
  /** `http://127.0.0.1:<port>`: the session's address is this plus `/mcp/<session>`. */
  url: string;
  /** The credential of one session's current launch: it opens that session's tools only. */
  keyFor(sessionId: string): string;
  /** A new launch of the session: a new credential, and the one before stops working. */
  rotate(sessionId: string): string;
  /** The session's process is gone: its credential stops working. */
  revoke(sessionId: string): void;
  close(): Promise<void>;
}

const MAX_BODY = 1024 * 1024;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const FORWARDED = ['x-forwarded-for', 'x-forwarded-host', 'forwarded', 'x-real-ip'];
const ROUTE = /^\/mcp\/([A-Za-z0-9_-]{1,80})$/;
/** What a tool name may be once prefixed; anything else is left out, not given to the client. */
const TOOL_NAME = /^[A-Za-z0-9_-]{1,120}$/;

const sameSecret = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const reply = (res: ServerResponse, status: number, error: string): void => {
  try {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ error }));
  } catch { /* the socket went first */ }
};

/** The body, up to the cap; the transport gets it parsed, so nothing is read twice nor unbounded. */
async function readJson(req: IncomingMessage): Promise<{ ok: true; body: unknown } | { ok: false; status: number; error: string }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > MAX_BODY) return { ok: false, status: 413, error: 'too-large' };
    chunks.push(c);
  }
  try { return { ok: true, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }; } catch { return { ok: false, status: 400, error: 'bad-json' }; }
}

/** One MCP server for one session: `ping` and Battuta's own tools, each call audited first. */
async function sessionServer(deps: GatewayDeps, session: string, signal: AbortSignal): Promise<McpServer> {
  const server = new McpServer({ name: 'battuta', version: '0.1' });
  // A name that cannot go over MCP or is already taken is left out with a line: one bad tool of one
  // connector never turns every session's list into a 500.
  const taken = new Set<string>();
  type Register = (register: McpServer['registerTool'], name: string, config: unknown, run: (args: Record<string, unknown>) => Promise<unknown>) => void;
  const registerOne: Register = (_r, _n, c, cb) => { void _r(_n, c as never, cb as never); };
  const register = (name: string, config: unknown, run: (args: Record<string, unknown>) => Promise<unknown>): void => {
    if (!TOOL_NAME.test(name)) { console.error(`gateway: tool name skipped: ${JSON.stringify(name.slice(0, 120))}`); return; }
    if (taken.has(name)) { console.error(`gateway: tool name skipped twice: ${name}`); return; }
    try { registerOne(server.registerTool.bind(server), name, config, run); taken.add(name); } catch (e) {
      console.error(`gateway: tool ${name}:`, e instanceof Error ? e.message : String(e));
    }
  };

  const call = async (tool: string, run: (meta: ToolCallMeta) => Promise<string | { text: string; isError: true }>) => {
    const at = deps.now ?? Date.now;
    const started = at();
    const meta: ToolCallMeta = {};
    let error: string | undefined;
    try {
      const ok = await deps.audit(tool);
      if (!ok && deps.auditRequired) {
        error = 'not_recorded';
        return { content: [{ type: 'text' as const, text: 'audit: the call was not recorded' }], isError: true };
      }
      const out = await run(meta);
      if (typeof out !== 'string' && out.isError) error = signal.aborted ? 'cancelled' : '_OTHER';
      return typeof out === 'string'
        ? { content: [{ type: 'text' as const, text: out }] }
        : { content: [{ type: 'text' as const, text: out.text }], isError: true };
    } catch (e) {
      error = 'failed';
      throw e;
    } finally {
      // A trace never breaks the call it describes.
      try {
        deps.trace?.({
          sessionId: session, tool, start: started, end: at(),
          ...(error ? { error } : {}),
          ...(meta.trace?.connector ? { connector: meta.trace.connector } : {}),
        });
      } catch { /* the tool answered; its trace did not */ }
    }
  };

  register('ping', {
    title: 'Ping',
    description: 'Answers pong: the gateway is alive and the session can reach it.',
    inputSchema: { message: z.string().max(200).optional() },
  }, async ({ message }) => call('ping', async () => (message ? `pong: ${message}` : 'pong')));

  for (const tool of await deps.toolsFor(session)) {
    register(tool.name, {
      description: tool.description,
      inputSchema: tool.shape,
      ...(tool.readOnly ? { annotations: { readOnlyHint: true } } : {}),
    }, async (args) => call(tool.name, (meta) => tool.run((args ?? {}) as Record<string, unknown>, signal, meta)));
  }
  // The list is fixed before the connection and never changes during it: do not announce a change
  // notification that cannot come.
  server.server.registerCapabilities({ tools: { listChanged: false } });
  return server;
}

/** Starts the gateway on a free loopback port. One per Battuta, closed with it. */
export async function startGateway(deps: GatewayDeps): Promise<Gateway> {
  const master = randomBytes(32);
  const live = new Map<string, string>();
  const rotate = (sessionId: string): string => {
    const key = createHmac('sha256', master).update(`${sessionId}\0${randomBytes(16).toString('hex')}`).digest('base64url');
    live.set(sessionId, key);
    return key;
  };
  const keyFor = (sessionId: string): string => live.get(sessionId) ?? rotate(sessionId);
  const sockets = new Set<Socket>();
  let port = 0;

  /**
   * One request, start to end. A rejection here (a cut body, a tool that cannot be registered, a
   * `toolsFor` that throws) answers 500 if it can and never takes the process down.
   * The request has no answer only when the other end is already gone.
   */
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // Only this machine and only its own name: another page cannot reach it by DNS rebinding.
    if (req.headers.host !== `127.0.0.1:${port}`) return reply(res, 403, 'bad-host');
    // A page elsewhere (another Origin) is refused even with a good key: only MCP clients call this.
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `http://127.0.0.1:${port}`) return reply(res, 403, 'bad-origin');
    // Only from this machine, and never through a proxy (a forwarded request came from elsewhere).
    if (!LOOPBACK.has(req.socket.remoteAddress ?? '') || FORWARDED.some((h) => req.headers[h] !== undefined)) return reply(res, 403, 'not-local');
    const m = ROUTE.exec(new URL(req.url ?? '/', 'http://127.0.0.1').pathname);
    if (!m) return reply(res, 401, 'bad-key');
    const session = m[1]!;
    // The credential first: without it every address is 401, so nobody can list which sessions are
    // open by watching 404 against 401.
    const auth = req.headers.authorization ?? '';
    const current = live.get(session);
    if (!current || !sameSecret(auth, `Bearer ${current}`)) return reply(res, 401, 'bad-key');
    if (!deps.sessionOpen(session)) return reply(res, 404, 'no-session');
    if (req.method !== 'POST') return reply(res, 405, 'post-only');
    const read = await readJson(req);
    if (!read.ok) return reply(res, read.status, read.error);
    // Stateless: one server and one transport per request, gone with it. A request that ends before
    // its answer (the turn was stopped) cancels what it was waiting on: a connector's card closes.
    const aborter = new AbortController();
    const server = await sessionServer(deps, session, aborter.signal);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { if (!res.writableEnded) aborter.abort(); void transport.close(); void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, read.body);
  };

  const http: Server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      console.error('gateway:', e instanceof Error ? e.message : String(e));
      if (!res.headersSent) reply(res, 500, 'failed');
      else res.destroy();
    });
  });
  http.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  // A socket that ends mid-body is its own event; the request handler above sees the rejection.
  http.on('clientError', (_e, s) => { s.destroy(); });

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(0, '127.0.0.1', () => resolve());
  });
  port = (http.address() as AddressInfo).port;
  // A listener does not keep the process alive by itself (a test that forgets to close the app).
  (http as { unref?: () => void }).unref?.();

  let closed = false;
  return {
    url: `http://127.0.0.1:${port}`,
    keyFor,
    rotate,
    revoke: (sessionId) => { live.delete(sessionId); },
    close: async () => {
      if (closed) return;
      closed = true;
      for (const s of sockets) s.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}
