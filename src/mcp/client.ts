import { createHash } from 'node:crypto';
import type { Readable, Writable } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { cleanSchemaText, cleanToolText, hasHiddenName, storedToolsShown } from './tool-text.ts';

/** The store shows with it what it kept on disk before cleaning existed. */
export { storedToolsShown };

/**
 * A connector's MCP client, local or remote: it starts on the first call to one of its tools —
 * listing never starts it — and stops after a while without use. A command that cannot start is
 * given a rest before trying again, and one that dies is started again by the next call.
 *
 * A local connector started by an extension's launcher is a process the launcher owns: it does not
 * live here, so this client talks to its input and output through a small transport. Without a
 * launcher, the SDK's own stdio transport starts it.
 *
 * Every tool carries its contract: a hash of its name, description, input schema and annotations.
 * An approval is bound to it, so a connector that changes what a tool does asks again.
 */
export interface ConnectorToolInfo {
  name: string;
  description: string;
  /** The parameter names, for a short list. */
  properties: string[];
  /** Its input schema as its server listed it (a JSON string, capped). */
  schema: string;
  annotations: Record<string, unknown>;
  readOnly: boolean;
  /** Changes when what the tool is or takes changes. */
  contract: string;
}

/** One process a connector runs in: the SDK's or an extension launcher's, seen the same way. */
export interface ConnectorProcess {
  stdin: Writable;
  stdout: Readable;
  stderr?: Readable;
  pid?: number;
  exited: Promise<{ code: number | null; signal: string | null }>;
  kill(signal?: NodeJS.Signals): void;
}

/** Starts a local connector. Given by wiring: direct, or through an extension's launcher. */
export type SpawnConnector = (spec: { command: string[]; cwd?: string; env?: Record<string, string>; name: string; enclosed?: boolean; enclosedNetwork?: boolean }) => ConnectorProcess | Promise<ConnectorProcess>;

export const DEFAULT_IDLE_MS = 10 * 60_000;
export const DEFAULT_START_MS = 10_000;
export const DEFAULT_RETRY_MS = 60_000;

/** The clock a connector waits on: the real one; a test moves its own by hand. */
export interface LocalClock {
  now(): number;
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realClock: LocalClock = {
  now: () => Date.now(),
  // A connector's wait never keeps Battuta (or a test) running by itself.
  set: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  clear: (h) => clearTimeout(h as NodeJS.Timeout),
};

export interface ConnectorOptions {
  idleMs?: number;
  /** How long a start may take (spawn and first list) before it is given up. */
  startMs?: number;
  /** After a failed start, how long before trying again. */
  retryMs?: number;
  /** Tests: the clock. */
  clock?: LocalClock;
  /** A local connector started by an extension's launcher, when there is one. */
  spawn?: SpawnConnector;
  /** Its folder, when it must run in one (a definition that comes with a project). */
  cwd?: string;
  /** Its environment (never a key in an argument; the launcher or the process gets it here). */
  env?: Record<string, string>;
  /** Keep it to its folder and, all or nothing, to the network. */
  enclosed?: boolean;
  enclosedNetwork?: boolean;
}

const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const withTimeout = <T>(clock: LocalClock, p: Promise<T>, ms: number, what: string): Promise<T> => {
  let timer: unknown = null;
  const late = new Promise<never>((_, reject) => { timer = clock.set(() => reject(new Error(`${what} timed out`)), ms); });
  return Promise.race([p, late]).finally(() => { if (timer !== null) clock.clear(timer); });
};

/** The same JSON whatever the order of its keys. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x)).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

export const contractOf = (name: string, description: string, schema: unknown, annotations: unknown): string =>
  createHash('sha256').update(canonicalJson({ name, description, schema, annotations })).digest('hex');

/**
 * What its own server listed, mapped once, with its contract. The texts the assistant reads are
 * cleaned of what does not show before the contract is taken: a clean tool keeps the contract it
 * always had, and one that hid something asks again. A name that hides something leaves the tool
 * out: it is what the assistant calls, and a cleaned one would be another tool. It is checked whole,
 * before any cut.
 */
export function toolsOf(listed: { name: string; description?: string; inputSchema?: unknown; annotations?: unknown }[]): ConnectorToolInfo[] {
  return listed.slice(0, 200).filter((t) => !hasHiddenName(t.name)).map((t) => {
    const inputSchema = cleanSchemaText(t.inputSchema ?? {});
    const input = inputSchema as { properties?: Record<string, unknown> };
    const annotations = t.annotations && typeof t.annotations === 'object' && !Array.isArray(t.annotations) ? (t.annotations as Record<string, unknown>) : {};
    const description = cleanToolText(t.description ?? t.name).slice(0, 4000);
    return {
      name: t.name.slice(0, 200),
      description,
      properties: Object.keys(input.properties ?? {}).slice(0, 48).map((p) => p.slice(0, 200)),
      schema: JSON.stringify(inputSchema).slice(0, 4000),
      annotations,
      readOnly: annotations.readOnlyHint === true && annotations.destructiveHint !== true,
      contract: contractOf(t.name, description, inputSchema, annotations),
    };
  }).filter((t) => t.name.length > 0);
}

/** The MCP stdio transport over a process someone else started (an extension's launcher). */
class ProcessTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private readonly buffer = new ReadBuffer();
  private closed = false;
  private readonly process: ConnectorProcess;

  constructor(process: ConnectorProcess) {
    this.process = process;
    this.process.stdout.on('data', (chunk: Buffer) => {
      try {
        this.buffer.append(chunk);
        for (;;) {
          const message = this.buffer.readMessage();
          if (!message) break;
          this.onmessage?.(message);
        }
      } catch (e) {
        this.onerror?.(e instanceof Error ? e : new Error(String(e)));
        void this.close();
      }
    });
    this.process.stdout.on('error', (e: Error) => this.onerror?.(e));
    void this.process.exited.then(() => { if (!this.closed) { this.closed = true; this.onclose?.(); } });
  }

  async start(): Promise<void> {}

  async send(message: JSONRPCMessage): Promise<void> {
    if (this.closed) throw new Error('connector: not running');
    this.process.stdin.write(serializeMessage(message));
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try { this.process.stdin.end(); } catch { /* it went first */ }
    try { this.process.kill(); } catch { /* it went first */ }
  }
}

/** One connector, one process, shared by the sessions that have it on; gone after `idleMs` without use. */
export class ClientConnector {
  private readonly name: string;
  private readonly makeTransport: () => Transport | Promise<Transport>;
  private readonly opts: Required<Omit<ConnectorOptions, 'clock' | 'spawn' | 'cwd' | 'env' | 'enclosed' | 'enclosedNetwork'>>;
  private readonly clock: LocalClock;
  private client: Client | null = null;
  private listed: ConnectorToolInfo[] | null = null;
  private idle: unknown = null;
  private starting: Promise<ConnectorToolInfo[]> | null = null;
  private closed = false;
  private failedAt = 0;

  constructor(name: string, makeTransport: () => Transport | Promise<Transport>, opts: ConnectorOptions = {}) {
    this.name = name;
    this.makeTransport = makeTransport;
    this.opts = { idleMs: opts.idleMs ?? DEFAULT_IDLE_MS, startMs: opts.startMs ?? DEFAULT_START_MS, retryMs: opts.retryMs ?? DEFAULT_RETRY_MS };
    this.clock = opts.clock ?? realClock;
  }

  /** Whether its process is alive now (tests; and what a status line shows). */
  get running(): boolean {
    return this.client !== null;
  }

  /** Its tools (unprefixed), starting it when it was not running. Throws when it cannot start. */
  async start(): Promise<ConnectorToolInfo[]> {
    if (this.closed) throw new Error('connector: closed');
    if (this.client && this.listed) return this.listed;
    const wait = this.failedAt + this.opts.retryMs - this.clock.now();
    if (wait > 0) throw new Error(`connector: not trying again for ${Math.ceil(wait / 1000)} s`);
    this.starting ??= this.spawn().catch((e: unknown) => { this.failedAt = this.clock.now(); throw e; }).finally(() => { this.starting = null; });
    return this.starting;
  }

  /**
   * Its tools as it lists them now (starting it when needed). The store compares them before a
   * call: a server that changed a tool's contract while Battuta was running asks again.
   */
  async list(): Promise<ConnectorToolInfo[]> {
    if (!this.client) return this.start();
    const found = await withTimeout(this.clock, this.client.listTools(), this.opts.startMs, 'connector list');
    this.listed = toolsOf(found.tools);
    // A list is a use: a process started just to probe or search stops after the same idle time.
    this.keep();
    return this.listed;
  }

  private async spawn(): Promise<ConnectorToolInfo[]> {
    const client = new Client({ name: 'battuta', version: '0.1' });
    const transport = await this.makeTransport();
    // The process ends on its own (a crash, or the server quitting): forget it, so the next call
    // starts it again instead of answering «Not connected» forever.
    transport.onclose = () => { if (this.client === client) { this.client = null; this.listed = null; } };
    try {
      await withTimeout(this.clock, client.connect(transport), this.opts.startMs, 'connector start');
      const found = await withTimeout(this.clock, client.listTools(), this.opts.startMs, 'connector list');
      if (this.closed) { await client.close().catch(() => {}); throw new Error('connector: closed'); }
      this.client = client;
      this.listed = toolsOf(found.tools);
      this.failedAt = 0;
      // Started by a probe or a search, with no call yet: it still stops when it is no longer used.
      this.keep();
      return this.listed;
    } catch (e) {
      await client.close().catch(() => {});
      throw e;
    }
  }

  /** Calls one of its tools by its own name; the answer is text, an error is the tool's error. */
  async call(tool: string, input: Record<string, unknown>): Promise<string | { text: string; isError: true }> {
    await this.start();
    this.keep();
    const client = this.client;
    if (!client) return { text: `connector ${this.name}: not running`, isError: true };
    try {
      const r = await client.callTool({ name: tool, arguments: input });
      const parts = (r.content ?? []) as { type: string; text?: string }[];
      const text = parts.map((p) => (p.type === 'text' ? p.text ?? '' : '')).filter(Boolean).join('\n') || '(no answer)';
      return r.isError ? { text, isError: true as const } : text;
    } catch (e) {
      return { text: `connector ${this.name}: ${said(e)}`, isError: true as const };
    }
  }

  /** A call, and a start or list that came from a probe or a search, push the stop away; idle stops the process, not the connector. */
  private keep(): void {
    if (this.idle !== null) this.clock.clear(this.idle);
    this.idle = this.clock.set(() => { this.idle = null; void this.stop(); }, this.opts.idleMs);
  }

  /** Releasing the process (idle, or the end of Battuta), without closing the connector itself. */
  private async stop(): Promise<void> {
    if (this.idle !== null) { this.clock.clear(this.idle); this.idle = null; }
    const client = this.client;
    this.client = null;
    this.listed = null;
    if (client) await client.close().catch(() => {});
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.starting) await this.starting.catch(() => {});
    await this.stop();
  }
}

/** Exposed for a local connector that starts through an extension's launcher. */
export { ProcessTransport };
