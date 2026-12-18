import { serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { isLocalHost } from '../shared/address.ts';

/**
 * `battuta mcp`: the stdio bridge for an assistant that only speaks MCP over a process. It is given
 * the gateway's address and the session's own credential in the environment (never in a file nor in
 * this command), forwards each message to that HTTP gateway, and writes back only MCP messages on
 * stdout. Nothing of Battuta's server, database or wiring is loaded: this runs once per assistant
 * session that needs it.
 *
 * A terminal or editor outside a session has no such credential: those are not covered yet. Here, without
 * both variables, it says so on stderr and exits without writing on stdout.
 */
export interface BridgeEnv {
  MCP_BATTUTA_URL?: string;
  MCP_BATTUTA_KEY?: string;
  /** Older names, accepted when someone sets one by hand. */
  BATTUTA_MCP_URL?: string;
  BATTUTA_MCP_KEY?: string;
}

export class BridgeError extends Error {}

const requestId = (m: JSONRPCMessage): string | number | null => {
  if (!('id' in m)) return null;
  const id = (m as { id?: unknown }).id;
  return typeof id === 'string' || typeof id === 'number' ? id : null;
};

/** One message to the gateway; the answer is an array of MCP messages (usually one). */
async function forward(url: string, key: string, message: JSONRPCMessage): Promise<JSONRPCMessage[]> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${key}`,
    },
    body: serializeMessage(message),
    redirect: 'manual',
  });
  if (res.status === 202) { await res.body?.cancel().catch(() => {}); return []; }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new BridgeError(`connector gateway answered ${res.status}`);
  }
  const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim();
  if (type === 'text/event-stream') {
    const text = await res.text();
    const out: JSONRPCMessage[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice('data:'.length).trim();
      if (!data || data === '[DONE]') continue;
      try { out.push(JSON.parse(data) as JSONRPCMessage); } catch { /* not a message of this bridge */ }
    }
    return out;
  }
  const body = (await res.json()) as JSONRPCMessage | JSONRPCMessage[];
  return Array.isArray(body) ? body : [body];
}

export interface BridgeIo {
  stdin: NodeJS.ReadableStream;
  stdout: { write(chunk: string): boolean };
  stderr: { write(chunk: string): boolean };
}

/**
 * Runs until the input closes and every answer is written. A message with an id that cannot be
 * forwarded gets one JSON-RPC error with that id; a notification just leaves a line on stderr.
 */
export async function runMcpBridge(env: BridgeEnv, io: BridgeIo): Promise<void> {
  const raw = (env.MCP_BATTUTA_URL ?? env.BATTUTA_MCP_URL)?.trim();
  const key = (env.MCP_BATTUTA_KEY ?? env.BATTUTA_MCP_KEY)?.trim();
  if (!raw || !key) throw new BridgeError('battuta mcp: this command only works inside a Battuta session');
  let url: URL;
  try { url = new URL(raw); } catch { throw new BridgeError('battuta mcp: MCP_BATTUTA_URL is not an address'); }
  if (url.protocol !== 'http:' || !isLocalHost(url.hostname)) throw new BridgeError('battuta mcp: MCP_BATTUTA_URL must be the local gateway over http');
  if (!key || key.length > 4096 || /[\r\n]/.test(key)) throw new BridgeError('battuta mcp: MCP_BATTUTA_KEY is not a key');
  const target = url.toString();

  const pending = new Set<Promise<void>>();
  let writing: Promise<void> = Promise.resolve();
  const write = (message: JSONRPCMessage): void => {
    const frame = serializeMessage(message);
    writing = writing.then(() => { io.stdout.write(frame); });
  };
  const fail = (message: JSONRPCMessage, why: unknown): void => {
    const id = requestId(message);
    if (id !== null) write({ jsonrpc: '2.0', id, error: { code: -32000, message: why instanceof Error ? why.message : String(why) } } as JSONRPCMessage);
    else io.stderr.write(`battuta mcp: ${why instanceof Error ? why.message : String(why)}\n`);
  };
  const handle = (message: JSONRPCMessage): void => {
    const run = forward(target, key, message).then((answers) => { for (const answer of answers) write(answer); }, (e: unknown) => fail(message, e)).finally(() => { pending.delete(run); });
    pending.add(run);
  };

  // One JSON message per line (MCP over stdio). A line that is not JSON is said on stderr and the
  // bridge keeps going: one broken write of the assistant does not end the session's tools.
  let buffer = '';
  const take = (line: string): void => {
    if (!line.trim()) return;
    try { handle(JSON.parse(line) as JSONRPCMessage); }
    catch { io.stderr.write('battuta mcp: a line was not JSON and was ignored\n'); }
  };
  await new Promise<void>((resolve, reject) => {
    io.stdin.on('data', (chunk: Buffer | string) => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      for (;;) {
        const at = buffer.indexOf('\n');
        if (at < 0) break;
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        take(line);
      }
    });
    io.stdin.on('error', reject);
    io.stdin.on('end', () => { if (buffer) take(buffer); buffer = ''; resolve(); });
  });
  await Promise.all(pending);
  await writing;
}
