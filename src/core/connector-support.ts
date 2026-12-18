import { createHash } from 'node:crypto';
import { canonicalJson } from '../mcp/client.ts';
import type { Action } from './access.ts';

/** What a connector call tells about its wait: its own process or server, and the person's card. */
export interface ConnectorTiming {
  /** The connector and the tool that were found, by the names the connector file keeps. */
  connector?: string;
  tool?: string;
  /** The connector's own MCP `tools/call`, once it was reached. */
  callMs?: number;
  /** The card the person had to answer, when there was one. */
  permissionMs?: number;
  /** Its transport: a local process or a remote server. */
  transport?: 'tcp' | 'pipe';
}

/** The same JSON whatever the order of its keys, as a fingerprint. */
export const hashOf = (v: unknown): string => createHash('sha256').update(canonicalJson(v)).digest('hex');

/** The connector's definition: what it is and how it starts. Never a value of a key. */
export type Def = { kind: string; command?: string[]; url?: string; catalog?: string; version?: string; values?: Record<string, string>; integrity?: string; auth?: string; env?: string[]; headers?: { name: string; prefix?: string }[] };

export const definitionOf = (e: Def): string =>
  hashOf({ kind: e.kind, command: e.command ?? null, url: e.url ?? null, catalog: e.catalog ?? null, version: e.version ?? null, values: e.values ?? null, integrity: e.integrity ?? null, auth: e.auth ?? 'none', ...(e.env?.length ? { env: e.env } : {}), ...(e.headers?.length ? { headers: e.headers } : {}) });

/** The whole connector: its definition and every tool's contract. «Permitir todo» is bound to it. */
export const connectorPrint = (e: Def, tools: readonly { contract: string }[]): string =>
  hashOf({ definition: definitionOf(e), tools: tools.map((t) => t.contract) });

/** One tool, bound to the definition and its own contract: «Permitir siempre» and each choice. */
export const toolPrint = (e: Def, tool: { contract: string }): string =>
  hashOf({ definition: definitionOf(e), tool: tool.contract });

/** What a tool does, in the common permissions' vocabulary. */
export const actionOf = (t: { readOnly: boolean; annotations: Record<string, unknown> }): Action =>
  (t.readOnly ? 'see' : t.annotations.destructiveHint === true ? 'delete' : 'change');

/** A server's error text may echo a credential back: the value after a scheme or a key-like name is covered. */
export const coverCredentials = (s: string): string =>
  s.replace(/\b(Bearer|Basic|Token)\s+[^\s"',;}]+/gi, '$1 …')
    .replace(/\b(access_token|refresh_token|id_token|api[_-]?key|token|secret|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"',;}&]+/gi, '$1$2…');

/**
 * A header a key may go in. The ones that frame the request or name its host or session are never
 * a key's place: `Host` would pick another virtual host on the same address.
 */
const NOT_KEY_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'content-type', 'accept', 'cookie', 'upgrade', 'te', 'trailer', 'keep-alive', 'expect', 'origin', 'referer']);
export const keyHeaderAllowed = (name: string): boolean => {
  const n = name.trim().toLowerCase();
  return /^[!#$%&'*+.^_`|~0-9a-z-]{1,200}$/.test(n) && !NOT_KEY_HEADERS.has(n) && !n.startsWith('mcp-') && !n.startsWith('proxy-') && !n.startsWith('sec-');
};
