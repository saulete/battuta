import type { Options, Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Sdk } from '../src/engine/sdk-engine.ts';

/**
 * A stand-in for the Claude Code SDK, without the real one: no process, no connection. A test hands
 * it to an `SdkEngine` (its `query` and the MCP builders) and then writes what «Claude» says.
 */

/** A stand-in for the SDK's MCP server and tool builders: it keeps what it was given. */
export const fakeMcp = {
  servers: [] as { name: string; tools: unknown[] }[],
  createSdkMcpServer: ((o: { name: string; tools?: unknown[] }) => { const s = { name: o.name, tools: o.tools ?? [] }; fakeMcp.servers.push(s); return { type: 'sdk', name: o.name, instance: s }; }) as unknown as Sdk['createSdkMcpServer'],
  tool: ((name: string, description: string, shape: unknown, handler: (a: Record<string, unknown>) => Promise<unknown>, extras?: unknown) => ({ name, description, shape, handler, extras })) as unknown as Sdk['tool'],
};

/**
 * A fake query: the messages it yields are pushed by the test, it records the calls made on it and
 * what it was launched with, and it ends when its input ends (as the CLI does) unless told to hang.
 */
export function fakeQuery(over: Record<string, unknown> = {}) {
  const calls: string[] = [];
  let launched: { prompt: AsyncIterable<SDKUserMessage>; options: Options } | null = null;
  const out: unknown[] = [];
  let wake: (() => void) | null = null;
  let finished = false;
  let failure: Error | null = null;
  const control = {
    calls,
    /** The messages the process read from its input. */
    read: [] as string[],
    get launched() { return launched!; },
    /** What the process writes back to Battuta. */
    emit(m: unknown) { out.push(m); wake?.(); },
    end() { finished = true; wake?.(); },
    fail(e: Error) { failure = e; wake?.(); },
    hang: false,
  };
  const query = ((args: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
    launched = args;
    // The process ends once its input ends, unless it hangs.
    void (async () => { for await (const m of args.prompt) control.read.push(String(m.message.content)); if (!control.hang) control.end(); })();
    const q = {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          if (out.length) { yield out.shift(); continue; }
          if (failure) throw failure;
          if (finished) return;
          await new Promise<void>((r) => { wake = r; });
          wake = null;
        }
      },
      interrupt: async () => { calls.push('interrupt'); },
      setModel: async (m?: string) => { calls.push(`model:${m}`); },
      setPermissionMode: async (m: string) => { calls.push(`mode:${m}`); },
      applyFlagSettings: async (s: unknown) => { calls.push(`flags:${JSON.stringify(s)}`); },
      stopTask: async (id: string) => { calls.push(`stop:${id}`); },
      close: () => { calls.push('close'); control.end(); },
      supportedModels: async () => [{ value: 'haiku', displayName: 'Haiku' }],
      supportedCommands: async () => { throw new Error('not ready'); },
      accountInfo: async () => ({ email: 'a@b.c' }),
      getContextUsage: async () => ({ totalTokens: 1000, maxTokens: 200_000, percentage: 0.6 }),
      reloadPlugins: async (o?: unknown) => { calls.push(`reload:${JSON.stringify(o ?? null)}`); return { plugins: [], error_count: 0, commands: [] }; },
      ...over,
    };
    return q as unknown as Query;
  }) as unknown as Sdk['query'];
  const renamed: string[] = [];
  const sdk: Sdk = { query, renameSession: (async (id: string, t: string) => { renamed.push(`${id}:${t}`); }) as Sdk['renameSession'], createSdkMcpServer: fakeMcp.createSdkMcpServer, tool: fakeMcp.tool };
  return { control, sdk, renamed };
}
