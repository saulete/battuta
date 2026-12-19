import { isAbsolute } from 'node:path';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { runnableAt, which } from '../system/exec.ts';
import {
  ClientConnector, ProcessTransport, DEFAULT_IDLE_MS, DEFAULT_RETRY_MS, DEFAULT_START_MS,
  type ConnectorOptions, type ConnectorToolInfo, type LocalClock, type SpawnConnector,
} from './client.ts';

/**
 * A local MCP connector: a command that speaks MCP by stdio. It starts on the first call to one of
 * its tools — listing never starts it — and stops the process after a while without use. No key ever
 * lives here: the command is the whole configuration, and what it needs from the person goes in its
 * environment (never an argument, which the process list shows).
 */
export interface LocalCommand {
  /** Its id, also the prefix of its tools: `[a-z][a-z0-9-]`. */
  name: string;
  /** The program and its arguments, never a shell. */
  command: string[];
}

export type LocalToolInfo = ConnectorToolInfo;
export type LocalOptions = ConnectorOptions;

export { DEFAULT_IDLE_MS, DEFAULT_RETRY_MS, DEFAULT_START_MS };
export type { LocalClock, SpawnConnector };

/** One command, one process; started by the SDK, or by an extension's launcher when there is one. */
export class LocalConnector extends ClientConnector {
  constructor(spec: LocalCommand, opts: LocalOptions = {}) {
    const [command, ...args] = spec.command;
    super(spec.name, async () => {
      if (!command) throw new Error('connector: no command');
      if (opts.spawn) {
        const child = await opts.spawn({ command: spec.command, ...(opts.cwd ? { cwd: opts.cwd } : {}), ...(opts.env ? { env: opts.env } : {}), name: spec.name, ...(opts.enclosed ? { enclosed: true, ...(opts.enclosedNetwork !== undefined ? { enclosedNetwork: opts.enclosedNetwork } : {}) } : {}) });
        return new ProcessTransport(child);
      }
      if (await missingOnWindows(command, opts.env)) throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
      return new StdioClientTransport({
        command, args,
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
        ...(opts.env ? { env: opts.env } : {}),
        stderr: 'ignore',
      });
    }, opts);
  }
}

/**
 * Windows only: the SDK starts a program it cannot find through cmd.exe there, and its absence then
 * shows as a closed connection. Looked for first, it is ENOENT, as Node says it on Linux and macOS.
 * A path relative to the folder it runs in is left to the start.
 */
async function missingOnWindows(command: string, env: Record<string, string | undefined> | undefined): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  if (isAbsolute(command)) return !(await runnableAt(command));
  if (/[\\/]/.test(command)) return false;
  return (await which(command, env?.PATH || env?.Path ? env : process.env)) === null;
}
