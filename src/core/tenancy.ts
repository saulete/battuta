/**
 * The four questions the single-user core must not answer for itself: who acts, where their data lives, how a process starts as them,
 * and where an action is audited. The single-user app answers all four the same way; the private
 * multiuser layer will answer them per person.
 */
export interface Principal {
  id: string;
  name: string;
}

/** Who acts in a request, from an extension's own sign-in; null when nobody. */
export type PersonSessionLookup = (req: import('node:http').IncomingMessage) => Promise<Principal | null>;

export interface Identity {
  /** Who is acting now. One person on a computer; one per session on a server. */
  current(): Principal;
}

export interface DataRoot {
  /** Where this person's data lives; never another person's. */
  forPrincipal(p: Principal): string;
}

export interface LaunchSpec {
  program: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string | undefined>;
}

export interface LaunchResult {
  /** Exit code, or null when the program could not start. */
  code: number | null;
}

/**
 * An assistant to start as a person (contract 2): its program (the one the core downloaded and
 * checked), its arguments, its folder, its environment already cut by the core, the session it serves
 * and which assistant it is. The environment carries the provider's key: the launcher uses it to start
 * this process and nothing else (it never logs, copies or moves it into arguments). The core never puts
 * a key in the arguments (keysOnlyInEnv refuses such a start); they are still treated as confidential.
 */
export interface AgentSpawnSpec {
  program: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  /** The session it serves (for the launcher's own records). */
  label: string;
  /** What the process is for: an assistant, or a connector that speaks MCP by stdio. */
  purpose: 'opencode' | 'claude-code' | 'connector';
  /** Keep it to its folder and, all or nothing, to the network (contract 6). */
  enclosed?: boolean;
  /** With `enclosed`: whether it may use the network. On by default. */
  enclosedNetwork?: boolean;
  /** Aborted when the start is given up (the session closed): a slow start stops. */
  signal?: AbortSignal;
}

/**
 * The assistant the launcher started. A start that fails rejects; `exited` always resolves; `pid`, when
 * given, is the assistant's own as the core sees it (never a `docker exec` client's); `ref` is opaque
 * (letters, digits and `._:-`, at most 128): no path, no secret. `kill` ends its whole tree.
 */
export interface AgentHandle {
  stdin: import('node:stream').Writable;
  stdout: import('node:stream').Readable;
  /** Its error output, for «Detalle»; absent, «Detalle» is empty. */
  stderr?: import('node:stream').Readable;
  ref: string;
  pid?: number;
  exited: Promise<{ code: number | null; signal: string | null }>;
  kill(signal?: NodeJS.Signals): void;
}

/** Who a person's assistant runs as: the core checks the person's folders against these. */
export interface AgentHome { uid: number; gid: number }

export interface ProcessLauncher {
  /** Starts a program as this person; a launcher with permissions does it on a server. */
  launch(p: Principal, spec: LaunchSpec): Promise<LaunchResult>;
  /** Optional (contract 2): starts an assistant as this person, its input and output connected. */
  spawnAgent?(p: Principal, spec: AgentSpawnSpec): Promise<AgentHandle>;
  /**
   * Optional (contract 6): what this launcher covers for «Enclosed». Without it, a connector the core
   * asks the launcher to enclose is not covered, and the view says so.
   */
  enclosure?: { reads: boolean; writes: boolean; network: boolean };
  /**
   * Optional (contract 2): whether an assistant it started still runs, asked by any Battuta process of
   * the server; undefined when it cannot tell now, but an assistant that ended must end up `false`.
   */
  agentAlive?(ref: string): Promise<boolean | undefined>;
  /**
   * Optional (contract 2): makes the folders a person's assistant writes (`data`, `state`, `cache`,
   * `tmp`, `home` under `dir`) the person's, 0700, and the core's `config` and `system` there of the
   * person's own group; says that user and group. Idempotent; never follows a link.
   */
  prepareAgentHome?(p: Principal, dir: string): Promise<AgentHome>;
  /**
   * Optional (contract 2): `true` when the assistants it starts see the same tree of files as Battuta,
   * at the same paths (another user on the same machine). Without it, Battuta cannot check where an
   * assistant reads, and every read and search of one it started is a card: a container needs
   * a mapping of paths first.
   */
  sameFileTree?: boolean;
}

export interface AuditEvent {
  at: number;
  principal: string;
  action: string;
  detail?: string;
}

export interface AuditSink {
  /** What happened, never the content of a conversation. One person: nothing to keep. */
  record(e: AuditEvent): Promise<void> | void;
  /**
   * A company that must not act without the record: a failed or
   * late line refuses the request (503). Default: fail-open, the request goes on.
   */
  required?: boolean;
}

export interface Tenancy {
  identity: Identity;
  data: DataRoot;
  launcher: ProcessLauncher;
  audit: AuditSink;
}
