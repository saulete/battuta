import { createHmac, randomBytes } from 'node:crypto';
import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { looksLikeKeyArgument, looksLikeKeyName, looksLikeKeyUrl } from '../shared/key-args.ts';
import { safeRemoteAddress } from '../shared/address.ts';
import type {
  ConnectorImportCandidate as ImportCandidate, ConnectorImportPreview as ImportPreview, ConnectorImportSource as ImportSource,
} from '../shared/connectors.ts';

/**
 * Bringing the MCP servers that already exist in another assistant's file. Battuta opens those files
 * only when the person asks to bring them: `~/.claude.json` (or the one in `CLAUDE_CONFIG_DIR`), with
 * only its `mcpServers` and `projects[*].mcpServers`, and OpenCode's global and project `opencode.json`
 * (or `.jsonc`), with only the `mcp` key. It never opens `.credentials.json`. The file is read, never
 * written: the chosen definitions are copied, their environment and headers go to the secret store,
 * and nothing else of the file (history, account) is kept.
 *
 * A preview never carries a value: it says only the names of the environment variables and headers,
 * and hides a key-shaped argument, an assignment, an Authorization-style header or credentials in a
 * URL. A fingerprint binds the preview to the import; the file may change in between and the import
 * says so instead of copying a different command.
 */
export type { ImportCandidate, ImportPreview, ImportSource };

interface FullCandidate extends Omit<ImportCandidate, 'env' | 'headers'> {
  envValues: Record<string, string>;
  headerValues: Record<string, string>;
}

interface ReadOptions {
  /** `Paths.claudeHome`: `~/.claude` or the extension's. */
  claudeHome: string;
  env: Record<string, string | undefined>;
  /** The project whose `opencode.json` is read, and whose Claude project entries are marked. */
  cwd?: string;
  /** The person allows a connector on their own network. */
  allowPrivate?: boolean;
  /** Nothing is read from Battuta's own data folder or a forbidden place. */
  battutaHome?: string;
  forbidden?: (real: string) => Promise<boolean> | boolean;
}

const MAX_FILE = 10 * 1024 * 1024;
const NAME = /^[a-z][a-z0-9-]{0,40}$/;
const HEADER_SECRET = /^(authorization|proxy-authorization|x-api-key|api-key|x-auth-token|token|secret|.*[-_]token|.*[-_]key)$/i;
const ENV_REF = /\$\{[A-Za-z_][A-Za-z0-9_]*\}|\{env:[^}]+\}|\{file:[^}]+\}/;
const TOKEN_PREFIX = /(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|Bearer\s+\S+)/;
const AUTH_IN_STRING = /\b(authorization|proxy-authorization|x-api-key|api-key)\s*:\s*\S+/i;
const URL_CREDENTIALS = /[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s@/]+@/i;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const stringMap = (v: unknown): Record<string, string> => {
  if (!isObject(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) if (typeof x === 'string' && k.length <= 100) out[k.slice(0, 100)] = x;
  return out;
};
const headerMap = (v: unknown): Record<string, string> => {
  if (Array.isArray(v)) {
    const out: Record<string, string> = {};
    for (const x of v) if (isObject(x) && typeof x.name === 'string' && typeof x.value === 'string') out[x.name.slice(0, 200)] = x.value;
    return out;
  }
  return stringMap(v);
};

/** `~/.claude.json`, or the one in `CLAUDE_CONFIG_DIR`; never `.credentials.json`. */
export const claudeConfigFile = (o: Pick<ReadOptions, 'claudeHome' | 'env'>): string => {
  const dir = o.env.CLAUDE_CONFIG_DIR?.trim();
  return dir ? join(dir, '.claude.json') : join(dirname(o.claudeHome), '.claude.json');
};

/** A project's `opencode.json` or `opencode.jsonc`; the global ones come from `opencodeGlobalFiles`. */
export const opencodeConfigFile = (cwd: string): string => join(cwd, 'opencode.json');

export function opencodeGlobalFiles(o: Pick<ReadOptions, 'env'>): string[] {
  const explicit = o.env.OPENCODE_CONFIG?.trim();
  if (explicit) return [resolve(explicit)];
  const base = o.env.XDG_CONFIG_HOME && isAbsolute(o.env.XDG_CONFIG_HOME) ? o.env.XDG_CONFIG_HOME : join(o.env.HOME ?? homedir(), '.config');
  return [join(base, 'opencode', 'opencode.json'), join(base, 'opencode', 'opencode.jsonc')];
}

function normalize(name: string): string {
  const base = name.toLowerCase().trim().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (NAME.test(base)) return base;
  const withLetter = `c-${base}`.replace(/-+/g, '-').replace(/-$/, '').slice(0, 40);
  return NAME.test(withLetter) ? withLetter : 'connector';
}

function unique(base: string, used: Set<string>): string | null {
  if (!used.has(base)) { used.add(base); return base; }
  for (let i = 2; i < 100; i++) {
    const suffix = `-${i}`;
    const name = `${base.slice(0, 40 - suffix.length)}${suffix}`;
    if (!used.has(name)) { used.add(name); return name; }
  }
  return null;
}

function commandOf(v: Record<string, unknown>): string[] | null {
  const command = v.command;
  if (typeof command === 'string' && command) {
    const args = Array.isArray(v.args) ? v.args.filter((x): x is string => typeof x === 'string') : [];
    return [command, ...args];
  }
  if (Array.isArray(command) && command.length && command.every((x) => typeof x === 'string' && x)) return command as string[];
  return null;
}

const headerName = (s: string): string => {
  const at = s.indexOf(':');
  return at > 0 ? s.slice(0, at).trim() : '';
};
const hasKeyAssignment = (s: string): boolean => {
  for (const m of s.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)=/g)) if (looksLikeKeyName(m[1]!)) return true;
  return false;
};
const headerSecret = (s: string): boolean => HEADER_SECRET.test(headerName(s));
const flagHeaderValue = (s: string): string | null => {
  const at = s.indexOf('=');
  return at > 0 && /^(--header|-H)$/.test(s.slice(0, at)) ? s.slice(at + 1) : null;
};

/** Whether an argument carries a key in a shape the preview must hide and the import must refuse. */
const embeddedUrl = (arg: string): string | null => arg.match(/[a-z][a-z0-9+.-]*:\/\/\S+/i)?.[0] ?? null;
const looksLikeSecretUrl = (url: string): boolean => {
  try {
    const u = new URL(url);
    if (u.username || u.password || looksLikeKeyUrl(url)) return true;
    return u.pathname.split('/').some((s) => s.length >= 32 && /^[A-Za-z0-9_-]+$/.test(s));
  } catch { return false; }
};

function secretArgument(arg: string): boolean {
  if (looksLikeKeyArgument(arg)) return true;
  if (hasKeyAssignment(arg)) return true;
  const inFlag = flagHeaderValue(arg);
  if (inFlag !== null && headerSecret(inFlag)) return true;
  if (headerSecret(arg)) return true;
  const url = embeddedUrl(arg);
  return TOKEN_PREFIX.test(arg) || URL_CREDENTIALS.test(arg) || AUTH_IN_STRING.test(arg) || (url !== null && looksLikeSecretUrl(url));
}

function commandHasSecret(command: string[]): boolean {
  for (let i = 0; i < command.length; i++) {
    const arg = command[i]!;
    if (secretArgument(arg)) return true;
    // Any header option with a value is refused: a custom header may be an account even when its name is not on the known list.
    if ((arg === '--header' || arg === '-H') && i + 1 < command.length) return true;
    if (flagHeaderValue(arg) !== null) return true;
  }
  return false;
}

const FINGERPRINT_KEY = randomBytes(32);

function fingerprintOf(c: FullCandidate): string {
  return createHmac('sha256', FINGERPRINT_KEY).update(JSON.stringify({
    sourceName: c.sourceName, kind: c.kind, command: c.command ?? null, url: c.url ?? null,
    env: c.envValues, headers: c.headerValues, scope: c.scope,
  })).digest('hex');
}

function candidateOf(
  sourceName: string,
  raw: unknown,
  scope: 'global' | { project: string },
  used: Set<string>,
  o: ReadOptions,
): FullCandidate | null {
  if (!isObject(raw)) return null;
  const url = typeof raw.url === 'string' && raw.url ? raw.url : undefined;
  const command = commandOf(raw);
  if (!command && !url) return null;
  const name = unique(normalize(sourceName), used);
  if (!name) return null;
  const envValues = command ? stringMap(raw.env ?? raw.environment) : {};
  const headerValues = url ? headerMap(raw.headers) : {};
  const candidate: FullCandidate = {
    name, sourceName, kind: command ? 'local' : 'remote',
    ...(command ? { command } : {}), ...(url ? { url } : {}),
    envValues, headerValues, scope, fingerprint: '',
    ...(raw.enabled === false ? { problem: 'disabled' as const } : {}),
  };
  if (command && url) candidate.problem = 'both';
  else if (command && commandHasSecret(command)) candidate.problem = 'key-argument';
  else if ([...(command ?? []), ...Object.values(envValues), ...Object.values(headerValues)].some((x) => ENV_REF.test(x))) candidate.problem = 'env-reference';
  else if (url) {
    let credentials = false;
    try { const u = new URL(url); credentials = !!u.username || !!u.password; } catch { /* handled below */ }
    if (credentials || looksLikeKeyUrl(url) || looksLikeSecretUrl(url)) candidate.problem = 'key-url';
    else {
      try { safeRemoteAddress(url, { sensitive: Object.keys(headerValues).length > 0, allowPrivate: o.allowPrivate }); }
      catch { candidate.problem = 'unsafe-url'; }
    }
  }
  candidate.fingerprint = fingerprintOf(candidate);
  return candidate;
}

/** A small JSONC reader: comments and trailing commas outside strings, as OpenCode's file allows. */
function parseJsonc(text: string): unknown {
  let out = '';
  for (let i = 0; i < text.length;) {
    const c = text[i]!;
    const next = text[i + 1];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length) { if (text[j] === '\\') j += 2; else if (text[j] === '"') { j++; break; } else j++; }
      out += text.slice(i, j); i = j; continue;
    }
    if (c === '/' && next === '/') { const end = text.indexOf('\n', i); i = end < 0 ? text.length : end; continue; }
    if (c === '/' && next === '*') { const end = text.indexOf('*/', i + 2); i = end < 0 ? text.length : end + 2; continue; }
    // A trailing comma is removed only outside a string, so a comma inside a value is kept.
    if (c === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j]!)) j++;
      if (text[j] === '}' || text[j] === ']') { i++; continue; }
    }
    out += c; i++;
  }
  return JSON.parse(out);
}

async function readJson(file: string, o: { jsonc?: boolean } = {}): Promise<{ json: unknown } | { reason: string }> {
  const st = await stat(file).catch(() => null);
  if (!st || !st.isFile()) return { reason: 'not-found' };
  if (st.size > MAX_FILE) return { reason: 'too-large' };
  const text = await readFile(file, 'utf8').catch(() => null);
  if (text === null) return { reason: 'unreadable' };
  try { return { json: JSON.parse(text) }; } catch {
    if (!o.jsonc && !file.endsWith('.jsonc')) return { reason: 'unreadable' };
    try { return { json: parseJsonc(text) }; } catch { return { reason: 'unreadable' }; }
  }
}

const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/**
 * A project's file with the same defences as `.battuta-project/connectors.json`: the real path, inside
 * the project, not inside Battuta's data folder, not a forbidden place, a plain file under the cap.
 * The folder may be a link; the read follows its real path and never leaves it.
 */
async function readProjectFile(cwd: string, names: readonly string[], o: ReadOptions): Promise<{ folder: string; file: string; json: unknown } | { reason: string }> {
  const folder = await realpath(cwd).catch(() => null);
  if (!folder) return { reason: 'denied' };
  for (const name of names) {
    const candidate = join(folder, name);
    if (!(await lstat(candidate).catch(() => null))) continue;
    const real = await realpath(candidate).catch(() => null);
    if (!real || !inside(real, folder)) return { reason: 'link' };
    if (o.battutaHome) {
      const data = await realpath(o.battutaHome).catch(() => o.battutaHome);
      if (inside(real, data!)) return { reason: 'denied' };
    }
    if (o.forbidden && await Promise.resolve(o.forbidden(real)).catch(() => true)) return { reason: 'denied' };
    const r = await readJson(real, { jsonc: true });
    if ('reason' in r) return r;
    return { folder, file: real, json: r.json };
  }
  return { reason: 'not-found' };
}

async function read(source: ImportSource, o: ReadOptions): Promise<{ file: string | null; candidates: FullCandidate[]; ignored: { name: string; reason: string }[] }> {
  const ignored: { name: string; reason: string }[] = [];
  const candidates: FullCandidate[] = [];
  const used = new Set<string>();
  const add = (json: unknown, scope: 'global' | { project: string }): void => {
    if (!isObject(json) || !isObject(json.mcp)) return;
    for (const [name, raw] of Object.entries(json.mcp)) {
      const c = candidateOf(name, raw, scope, used, o);
      if (c) candidates.push(c); else ignored.push({ name, reason: 'duplicate-name-or-not-a-connector' });
    }
  };

  if (source === 'claude-code') {
    const file = claudeConfigFile(o);
    const r = await readJson(file);
    if ('reason' in r) return { file: null, candidates: [], ignored: [{ name: '', reason: r.reason }] };
    if (!isObject(r.json)) return { file, candidates: [], ignored: [{ name: '', reason: 'unreadable' }] };
    for (const [name, raw] of Object.entries(isObject(r.json.mcpServers) ? r.json.mcpServers : {})) {
      const c = candidateOf(name, raw, 'global', used, o);
      if (c) candidates.push(c); else ignored.push({ name, reason: 'duplicate-name-or-not-a-connector' });
    }
    const projects = isObject(r.json.projects) ? r.json.projects : {};
    for (const [project, p] of Object.entries(projects)) {
      if (!isObject(p) || !isObject(p.mcpServers)) continue;
      for (const [name, raw] of Object.entries(p.mcpServers)) {
        const c = candidateOf(name, raw, { project }, used, o);
        if (c) candidates.push(c); else ignored.push({ name, reason: 'duplicate-name-or-not-a-connector' });
      }
    }
    return { file, candidates, ignored };
  }

  // OpenCode: the global file (or OPENCODE_CONFIG) and the project's, both json or jsonc, with the
  // same shape as Claude Code's global and project entries.
  let firstFile: string | null = null;
  for (const file of opencodeGlobalFiles(o)) {
    const r = await readJson(file, { jsonc: true });
    if ('reason' in r) { if (r.reason !== 'not-found') ignored.push({ name: '', reason: `${file}: ${r.reason}` }); continue; }
    if (!firstFile) firstFile = file;
    add(r.json, 'global');
  }
  if (o.cwd) {
    const r = await readProjectFile(o.cwd, ['opencode.json', 'opencode.jsonc'], o);
    if ('reason' in r) { if (r.reason !== 'not-found') ignored.push({ name: '', reason: `project: ${r.reason}` }); }
    else { if (!firstFile) firstFile = r.file; add(r.json, { project: r.folder }); }
  }
  return { file: firstFile, candidates, ignored };
}

/** A command with a key-shaped argument, an assignment or a secret header is shown with its value hidden. */
function redactCommand(command: string[]): string[] {
  const out: string[] = [];
  let hideNext = false;
  for (const arg of command) {
    if (hideNext) { out.push('…'); hideNext = false; continue; }
    if (arg === '--header' || arg === '-H') { out.push(arg); hideNext = true; continue; }
    const value = flagHeaderValue(arg);
    if (value !== null) {
      out.push(`${arg.slice(0, arg.indexOf('=') + 1)}${headerSecret(value) ? `${headerName(value)}: …` : value}`);
      continue;
    }
    // A header as its own argument cuts at the colon, never at a `=` inside its base64 value.
    if (headerSecret(arg)) { out.push(`${headerName(arg)}: …`); continue; }
    if (looksLikeKeyArgument(arg) || hasKeyAssignment(arg) || TOKEN_PREFIX.test(arg) || AUTH_IN_STRING.test(arg)) {
      const at = arg.indexOf('=');
      out.push(at > 0 ? `${arg.slice(0, at + 1)}…` : arg.replace(TOKEN_PREFIX, (m) => (m.startsWith('Bearer ') ? 'Bearer …' : '…')).replace(/((?:authorization|proxy-authorization|x-api-key|api-key)\s*:\s*)\S+/gi, '$1…').replace(/Bearer\s+\S+/gi, 'Bearer …'));
      if (!arg.includes('=') && !arg.includes(':')) hideNext = true;
      continue;
    }
    const url = embeddedUrl(arg);
    if (url !== null) {
      out.push(arg.replace(url, redactUrl(url)));
      continue;
    }
    out.push(arg);
  }
  return out;
}

/** A URL with credentials or a key-shaped query name is shown without the secret. */
function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    u.username = '';
    u.password = '';
    u.pathname = u.pathname.split('/').map((s) => (s.length >= 32 && /^[A-Za-z0-9_-]+$/.test(s) ? '…' : s)).join('/');
    for (const [k] of [...u.searchParams]) if (looksLikeKeyUrl(`http://x/?${k}=1`)) u.searchParams.set(k, '…');
    return u.toString();
  } catch { return url; }
}

const previewOf = (c: FullCandidate): ImportCandidate => ({
  name: c.name, sourceName: c.sourceName, kind: c.kind,
  ...(c.command ? { command: redactCommand(c.command) } : {}), ...(c.url ? { url: redactUrl(c.url) } : {}),
  env: Object.keys(c.envValues), headers: Object.keys(c.headerValues),
  scope: c.scope, fingerprint: c.fingerprint, ...(c.problem ? { problem: c.problem } : {}),
});

export async function previewImports(source: ImportSource, o: ReadOptions): Promise<ImportPreview> {
  const r = await read(source, o);
  return { source, file: r.file, connectors: r.candidates.map(previewOf), ignored: r.ignored };
}

/** The chosen ones, with their values, ready for `Connectors.importConnector`. */
export interface TakenConnector {
  name: string; kind: 'local' | 'remote'; command?: string[]; url?: string;
  env: Record<string, string>; headers: Record<string, string>; global: boolean; projects?: string[];
}

export async function takeImports(source: ImportSource, wanted: readonly { name: string; fingerprint: string }[], o: ReadOptions): Promise<{ file: string | null; connectors: TakenConnector[]; ignored: { name: string; reason: string }[]; changed: string[] }> {
  const r = await read(source, o);
  const byName = new Map(wanted.map((x) => [x.name, x.fingerprint]));
  const out: TakenConnector[] = [];
  const ignored = [...r.ignored];
  const changed: string[] = [];
  for (const c of r.candidates) {
    const print = byName.get(c.name);
    if (print === undefined) continue;
    if (print !== c.fingerprint) { changed.push(c.sourceName); continue; }
    if (c.problem) { ignored.push({ name: c.sourceName, reason: c.problem }); continue; }
    out.push({
      name: c.name, kind: c.kind, ...(c.command ? { command: c.command } : {}), ...(c.url ? { url: c.url } : {}),
      env: c.envValues, headers: c.headerValues,
      global: c.scope === 'global', ...(c.scope === 'global' ? {} : { projects: [c.scope.project] }),
    });
  }
  return { file: r.file, connectors: out, ignored, changed };
}
