import { createHash } from 'node:crypto';
import { normalize } from 'node:path';
import { canonicalJson, type ConnectorToolInfo } from '../mcp/client.ts';
import type { CatalogEntry } from '../mcp/catalog.ts';
import type { InstalledConnector } from '../system/connector-install.ts';
import type { Action } from './access.ts';
import type { FileEntry } from './connector-schema.ts';
import type { EncloseTarget } from './connector-enclosure.ts';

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

/** A copy of a connector's definition: changing it never changes the one kept. */
export const publicEntry = (e: FileEntry): FileEntry => ({ ...e, ...(e.command ? { command: [...e.command] } : {}), values: { ...e.values }, secretFields: [...e.secretFields], env: [...e.env], headers: e.headers.map((h) => ({ ...h })), secretNames: [...e.secretNames], projects: [...e.projects], off: [...e.off], reads: e.reads.map((m) => ({ ...m })), tools: e.tools.map((t) => ({ ...t, properties: [...t.properties], annotations: { ...t.annotations } })) });

/** Where an «Encerrada» connector writes: its catalogue's folder or the project's. */
export const targetOf = (entry: { data: FileEntry; project?: { cwd: string } }): EncloseTarget => ({
  ...(entry.data.values.path ? { path: entry.data.values.path } : {}),
  ...(entry.project ? { cwd: entry.project.cwd } : {}),
});

/** The fingerprints of a connector now, by tool (`undefined`: the whole connector). */
export function printsOf(entry: FileEntry): (tool?: string) => string | undefined {
  const connector = connectorPrint(entry, entry.tools);
  const tools = new Map(entry.tools.map((t) => [t.name, toolPrint(entry, t)]));
  return (tool) => tool === undefined ? connector : tools.get(tool);
}

export const localUnavailableText = (why: 'extension-old' | 'extension-no-launcher'): string =>
  why === 'extension-old'
    ? 'this Battuta\'s extension is older than contract 4: local connectors cannot start with it'
    : 'this Battuta\'s extension does not start processes: local connectors cannot start with it';

/** The name kept for the screen, when the person wrote one that is not the id. */
export function labelFor(id: string, label: string | undefined): { label?: string } {
  const written = label?.trim();
  if (written && /[\u0000-\u001f\u007f]/.test(written)) throw new Error('connector: bad label');
  return written && written !== id ? { label: written } : {};
}

/** A catalogue entry's command, with the person's values and its installed package in their places. */
export function buildCommand(entry: CatalogEntry, values: Record<string, string>, installed: InstalledConnector | null): string[] {
  // `{package}` is the root package's own folder, where its files are (`node_modules/<name>`), not
  // the install's folder: an entry says `{package}/dist/index.js` as the package lays it out.
  const all: Record<string, string> = { ...values, node: process.execPath, ...(installed ? { package: installed.package } : {}) };
  const fill = (s: string): string => s.replace(/\{([a-z0-9-]+)\}/gi, (_, k: string) => all[k] ?? '');
  const command = entry.start.kind === 'local' ? entry.start.command.map((c) => (c.startsWith('{package}/') ? normalize(fill(c)) : fill(c))) : [];
  if (command.some((c) => !c || /\{[^}]+\}/.test(c))) throw new Error('connector: missing a value');
  return command;
}

/**
 * What a talkative connector lists is cut to what the file may carry before it is written: a
 * description of 5,000 or 250 tools would be saved and the whole file set aside on the next load,
 * hiding every other connector.
 */
export const keptTools = (tools: readonly ConnectorToolInfo[]): FileEntry['tools'] => tools.slice(0, 200).map((t) => ({
  name: t.name.slice(0, 200), description: t.description.slice(0, 4000),
  properties: t.properties.slice(0, 48).map((p) => p.slice(0, 200)).filter(Boolean),
  schema: t.schema.slice(0, 4000), annotations: t.annotations, readOnly: t.readOnly, contract: t.contract.slice(0, 128),
})).filter((t) => t.name.length > 0);
