import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, open, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { COMMON_INSTRUCTIONS, OWN_INSTRUCTIONS, importsCommon, instructionsFilesOf, type InstructionsName } from '../../shared/instructions.ts';
import { looksLikeKeyArgument } from '../../shared/key-args.ts';

/**
 * Folder trust. Claude Code, started through the SDK with the project's setting sources,
 * runs a folder's hooks, starts its MCP servers and takes its permissions and environment without
 * the question it asks in a terminal. So Battuta asks: a folder that brings settings that run
 * something is started without the project's settings (`settingSources: ['user']`) until its person
 * trusts that content. Trust is per file (its real path) and per fingerprint of what in it runs: a
 * pull that changes a hook asks again, a new model does not.
 *
 * What is looked at (checked live): `.claude/settings.json` and `.claude/settings.local.json`
 * from the session's folder up to the repository's root (Claude Code reads them in the folder
 * itself; the parents are looked at too, to be safe), and `.mcp.json` from the folder up to the
 * person's home (exclusive) or the filesystem's root: Claude Code reads it above the repository's
 * root too. A link that stays inside the repository (or the folder, without one) is followed and its
 * content judged; one that leaves it or leads nowhere, and a broken, huge or unreadable file, needs
 * trust: none of them ever counts as «nothing here».
 */

export type FileKind = 'settings' | 'settings-local' | 'mcp' | 'extra';
/** Why a file could not be read as a plain JSON object. */
export type Unreadable = 'link' | 'broken' | 'not-object' | 'too-big' | 'denied' | 'not-a-file';
export interface Groups {
  /** Commands that run on their own: hooks, the status line, the helpers. */
  commands: string[];
  mcp: string[];
  permissions: string[];
  /** Names of the variables set (never their values). */
  env: string[];
  plugins: string[];
  /** Keys not known to be harmless. */
  other: string[];
}
export interface Finding {
  /** The file's path (not resolved: a link is reported where it is). */
  file: string;
  kind: FileKind;
  /** Fingerprint of what in it runs (or of the raw bytes, when it cannot be read as settings). */
  hash: string;
  /**
   * The fingerprint the rule before scripts gave it (the settings or .mcp.json text only). The
   * one-time inheritance compares a saved answer with this; absent when the file cannot be read.
   */
  legacyHash?: string;
  /** Each file a command runs: its time and whether it could be read; the inheritance compares them with the trust's date. */
  scripts?: { mtimeMs: number; readable: boolean }[];
  groups: Groups;
  unreadable?: Unreadable;
  /**
   * When the file last changed: the later of its modification and status-change times (an archive or
   * `cp -p` keeps an old modification time, never an old ctime). The update's one-time trust compares it.
   */
  mtimeMs: number;
}

/** Settings that run nothing: they never need trust. Anything else does, unknown keys included. */
const HARMLESS = new Set(['$schema', 'model', 'outputStyle', 'language', 'includeCoAuthoredBy', 'includeGitInstructions', 'spinnerTipsEnabled', 'alwaysThinkingEnabled', 'respectGitignore', 'companyAnnouncements']);
/** Permission keys that only restrict or ask. */
const HARMLESS_PERMISSIONS = new Set(['deny', 'ask']);
/** A settings file past this is not read: it needs trust as it is. */
export const MAX_SETTINGS_BYTES = 256 * 1024;
/** The instructions read without trust, at most this much in all. */
export const MAX_INSTRUCTIONS_CHARS = 60_000;
const CUT = 200;

/** The project's own connector definitions: a hidden folder of Battuta's, never the data folder's. */
export const PROJECT_CONNECTORS = join('.battuta-project', 'connectors.json');
const CONNECTOR_NAME = /^[a-z][a-z0-9-]{0,40}$/;

/** A connector a project brings: a local command and nothing else (no key, no remote address). */
export interface ProjectConnector { name: string; command: string[] }
export interface ProjectConnectors {
  /** The session's folder, resolved. */
  cwd: string;
  /** The file as it is (or would be), for saying where it is. */
  file: string;
  /** Its real path, for the approval; null when it is a link that leaves the folder. */
  real: string | null;
  /** Fingerprint of what it brings; an approval is bound to it. */
  hash: string;
  /** What can run, once approved. */
  connectors: ProjectConnector[];
  /** What was left out, and why (the page says it; never runs). */
  ignored: { name: string; reason: 'secrets' | 'remote' | 'bad-name' | 'bad-command' | 'name-taken' | Unreadable }[];
  /** It cannot be read as a plain file: nothing runs. */
  unreadable?: Unreadable;
}

/** The later of a file's modification and status-change times. */
const changed = (st: Stats) => Math.max(st.mtimeMs, st.ctimeMs);
export const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const cut = (s: string) => (s.length > CUT ? `${s.slice(0, CUT)}…` : s);
const emptyGroups = (): Groups => ({ commands: [], mcp: [], permissions: [], env: [], plugins: [], other: [] });

/** The same JSON whatever the order of its keys. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

/** A server of an MCP list, as the dialog shows it. */
function serverLine(name: string, s: unknown): string {
  if (!isObj(s)) return cut(`${name}: ${str(s)}`);
  const what = typeof s.command === 'string' ? [s.command, ...(Array.isArray(s.args) ? s.args.map(String) : [])].join(' ') : typeof s.url === 'string' ? s.url : str(s);
  return cut(`${name}: ${what}`);
}

/** What in a settings object runs something; empty when nothing does. */
function settingsRuns(o: Record<string, unknown>): { part: Record<string, unknown>; groups: Groups } {
  const part: Record<string, unknown> = {};
  const g = emptyGroups();
  for (const [k, v] of Object.entries(o)) {
    if (HARMLESS.has(k)) continue;
    if (k === 'permissions' && isObj(v)) {
      const risky = Object.fromEntries(Object.entries(v).filter(([pk]) => !HARMLESS_PERMISSIONS.has(pk)));
      if (!Object.keys(risky).length) continue;
      part[k] = risky;
      for (const [pk, pv] of Object.entries(risky)) {
        if (pk === 'allow' && Array.isArray(pv)) g.permissions.push(...pv.map((r) => cut(String(r))));
        else g.permissions.push(cut(`${pk}: ${str(pv)}`));
      }
      continue;
    }
    part[k] = v;
    if (k === 'hooks' && isObj(v)) {
      for (const [event, groups] of Object.entries(v)) {
        const list = Array.isArray(groups) ? groups : [groups];
        for (const m of list) {
          const hooks = isObj(m) && Array.isArray(m.hooks) ? m.hooks : [m];
          for (const h of hooks) g.commands.push(cut(`${event}: ${isObj(h) && typeof h.command === 'string' ? h.command : isObj(h) && typeof h.prompt === 'string' ? `(prompt) ${h.prompt}` : str(h)}`));
        }
      }
    } else if (k === 'statusLine' || /Helper$/.test(k) || /^aws/.test(k)) {
      g.commands.push(cut(`${k}: ${isObj(v) && typeof v.command === 'string' ? v.command : str(v)}`));
    } else if (k === 'mcpServers' && isObj(v)) {
      for (const [name, s] of Object.entries(v)) g.mcp.push(serverLine(name, s));
    } else if (k === 'enableAllProjectMcpServers' || k === 'enabledMcpjsonServers' || k === 'disabledMcpjsonServers') {
      g.mcp.push(cut(`${k}: ${str(v)}`));
    } else if (k === 'env' && isObj(v)) {
      g.env.push(...Object.keys(v).map(cut));
    } else if (k === 'enabledPlugins' || k === 'extraKnownMarketplaces') {
      g.plugins.push(...(isObj(v) ? Object.keys(v) : [str(v)]).map(cut));
    } else {
      g.other.push(cut(k));
    }
  }
  return { part, groups: g };
}

/** What in an .mcp.json runs something. */
function mcpRuns(o: Record<string, unknown>): { part: Record<string, unknown>; groups: Groups } {
  const g = emptyGroups();
  const part: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    if (k === '$schema') continue;
    if (k === 'mcpServers' && isObj(v)) {
      if (!Object.keys(v).length) continue;
      part[k] = v;
      for (const [name, s] of Object.entries(v)) g.mcp.push(serverLine(name, s));
    } else {
      part[k] = v;
      g.other.push(cut(k));
    }
  }
  return { part, groups: g };
}

const groupsOf = (why: Unreadable): Groups => ({ ...emptyGroups(), other: [`(${why})`] });

/**
 * One candidate file. Null when it is not there or runs nothing; a finding otherwise. A link whose
 * real target is inside `root` (the repository, or the folder itself without one) is followed and its
 * content judged, with where it points in the fingerprint; one that leaves `root` or leads nowhere is
 * a finding whatever it points to, its fingerprint covering where it points and what is there.
 */
async function readOne(file: string, kind: FileKind, root: string, beforeOpen?: (file: string) => Promise<void>): Promise<Finding | null> {
  let st;
  try { st = await lstat(file); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' || (e as NodeJS.ErrnoException).code === 'ENOTDIR') return null;
    return { file, kind, hash: sha(`denied:${file}`), groups: groupsOf('denied'), unreadable: 'denied', mtimeMs: 0 };
  }
  if (st.isSymbolicLink()) {
    const to = await readlink(file).catch(() => '');
    const real = await realpath(file).catch(() => null);
    if (real && isInside(real, root)) {
      const inner = await readPlain(real, kind, file, root, undefined, beforeOpen);
      return inner && { ...inner, hash: sha(`link:${relative(root, real)}:${inner.hash}`), ...(inner.legacyHash ? { legacyHash: sha(`link:${relative(root, real)}:${inner.legacyHash}`) } : {}), mtimeMs: Math.max(inner.mtimeMs, changed(st)) };
    }
    return { file, kind, hash: sha(`link:${to}:${real ?? ''}:${real ? await sigOf(real) : 'none'}`), groups: groupsOf('link'), unreadable: 'link', mtimeMs: changed(st) };
  }
  return readPlain(file, kind, file, root, st, beforeOpen);
}

/** A file that is not a link (or a link's real target), read as settings, reported as `shownAs`. */
async function readPlain(path: string, kind: FileKind, shownAs: string, root: string, known?: Stats, beforeOpen?: (file: string) => Promise<void>): Promise<Finding | null> {
  const file = shownAs;
  let st = known;
  if (!st) {
    try { st = await lstat(path); } catch { return { file, kind, hash: sha(`denied:${path}`), groups: groupsOf('denied'), unreadable: 'denied', mtimeMs: 0 }; }
  }
  const { size } = st;
  const fileMtime = changed(st);
  const bad = (why: Unreadable, bytes?: Buffer): Finding => ({ file, kind, hash: sha(`${why}:${bytes ? sha(bytes) : size}`), groups: groupsOf(why), unreadable: why, mtimeMs: fileMtime });
  if (!st.isFile()) return bad('not-a-file');
  if (size > MAX_SETTINGS_BYTES) return bad('too-big');
  let raw: Buffer;
  try { raw = await readCapped(path, st, beforeOpen); } catch (e) { return (e as { tooBig?: true }).tooBig ? bad('too-big') : bad('denied'); }
  let json: unknown;
  try { json = JSON.parse(raw.toString('utf8')); } catch { return bad('broken', raw); }
  if (!isObj(json)) return bad('not-object', raw);
  const { part, groups } = kind === 'mcp' ? mcpRuns(json) : settingsRuns(json);
  if (!Object.keys(part).length) return null;
  const scripts = await scriptUses(part, kind, shownAs, root);
  if (scripts.length) groups.commands.push(...scripts.map((s) => `script: ${s.shown}${s.note ? ` (${s.note})` : ''}`));
  const scriptPart = scripts.length ? `\n${scripts.map((s) => `script:${s.shown}:${s.hash}`).join('\n')}` : '';
  const mtimeMs = Math.max(fileMtime, ...scripts.map((s) => s.mtimeMs));
  // The rule before scripts, for the one-time inheritance: absent when a script could not be read.
  // The current rule's hash starts its input with `2:`, so a record written with it can never pass
  // for the old rule's hash, even if a later version drops the record's mark.
  const legacyHash = scripts.some((s) => s.note) ? undefined : sha(`${kind}:${canonical(part)}`);
  return { file, kind, hash: sha(`2:${kind}:${canonical(part)}${scriptPart}`), ...(legacyHash ? { legacyHash } : {}), scripts: scripts.map((s) => ({ mtimeMs: s.mtimeMs, readable: !s.note })), groups, mtimeMs };
}

/**
 * The file's bytes, refusing one that grew past the cap while it was read and one that is not the
 * file checked before opening. `expected` is the identity the caller already looked at; without it,
 * it is looked at here. On Windows there is no `O_NOFOLLOW`: the identity is what refuses a link
 * swapped in between the look and the open.
 */
async function readCapped(file: string, expected?: Stats, beforeOpen?: (file: string) => Promise<void>): Promise<Buffer> {
  const before = expected ?? await lstat(file).catch(() => null);
  if (!before?.isFile()) throw new Error('not a plain file');
  const identity = await lstat(file, { bigint: true }).catch(() => null);
  if (!identity?.isFile()) throw new Error('not a plain file');
  if (beforeOpen) await beforeOpen(file);
  const h = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const st = await h.stat({ bigint: true });
    if (!st.isFile() || st.dev !== identity.dev || st.ino !== identity.ino) throw new Error('changed while opening');
    if (st.size > BigInt(MAX_SETTINGS_BYTES)) throw Object.assign(new Error('too big'), { tooBig: true });
    const buf = Buffer.alloc(MAX_SETTINGS_BYTES + 1);
    let n = 0;
    for (;;) {
      const { bytesRead } = await h.read(buf, n, buf.length - n, n);
      if (!bytesRead) break;
      n += bytesRead;
      if (n > MAX_SETTINGS_BYTES) throw Object.assign(new Error('too big'), { tooBig: true });
    }
    return buf.subarray(0, n);
  } finally { await h.close(); }
}

export const isInside = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/** One file a command points to: its content is part of the settings file's fingerprint. */
interface ScriptUse { real: string; shown: string; hash: string; mtimeMs: number; note?: 'too-big' | 'denied' }
const SHELL_META = /[$`;|&<>(){}\[\]*?\n\r]/;

/**
 * The words of a shell command, or null when it uses variables, subshells or other shell syntax
 * that cannot be followed with certainty: those commands stay outside the fingerprint (spec 6).
 */
function shellWords(command: string): string[] | null {
  const out: string[] = [];
  let word = '';
  let quoted: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (escaped) { word += c; escaped = false; continue; }
    if (quoted === "'") { if (c === "'") quoted = null; else word += c; continue; }
    if (quoted === '"') {
      if (c === '"') { quoted = null; continue; }
      if (c === '\\') { const n = command[i + 1]; if (n === '"' || n === '\\' || n === '$' || n === '`') { word += n; i++; continue; } }
      if (c === '$' || c === '`') return null;
      word += c; continue;
    }
    if (c === '"' || c === "'") { quoted = c; continue; }
    if (c === '\\') { escaped = true; continue; }
    if (/\s/.test(c)) { if (word) { out.push(word); word = ''; } continue; }
    if (SHELL_META.test(c)) return null;
    word += c;
  }
  if (quoted || escaped) return null;
  if (word) out.push(word);
  return out;
}

/** The commands of a settings object or an .mcp.json that may name files: hooks, status line, helpers and MCP. */
function commandLists(part: Record<string, unknown>, kind: FileKind): string[][] {
  const out: string[][] = [];
  const servers = (v: unknown) => {
    if (!isObj(v)) return;
    for (const s of Object.values(v)) if (isObj(s) && typeof s.command === 'string') out.push([s.command, ...(Array.isArray(s.args) ? s.args.filter((a): a is string => typeof a === 'string') : [])]);
  };
  if (kind === 'mcp') { servers(part.mcpServers); return out; }
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    if (!isObj(v)) return;
    if (typeof v.command === 'string') out.push([v.command]);
    for (const x of Object.values(v)) walk(x);
  };
  for (const [k, v] of Object.entries(part)) {
    if (k === 'hooks' || k === 'statusLine' || /Helper$/.test(k) || /^aws/.test(k)) {
      if (typeof v === 'string') out.push([v]); else walk(v);
    } else if (k === 'mcpServers') servers(v);
  }
  return out;
}

/** One token as a file inside `root`, read with the settings' cap; null when it is not a path we can follow. */
async function scriptAt(token: string, base: string, root: string): Promise<ScriptUse | null> {
  if (!token || token.startsWith('-') || token.startsWith('~') || token.includes('\0')) return null;
  const real = await realpath(isAbsolute(token) ? token : resolve(base, token)).catch(() => null);
  if (!real || !isInside(real, root)) return null;
  const st = await stat(real).catch(() => null);
  if (!st?.isFile()) return null;
  // From the settings' folder with «/» on every system: as the dialog shows it and the fingerprint keeps it.
  const shown = isInside(real, base) ? relative(base, real).split(sep).join('/') : real;
  // Its modification time, not its status-change time: a script copied with `cp -p` or from an
  // archive keeps an old one, and the one-time inheritance after scripts entered the fingerprint
  // takes it (spec 6). Only there.
  const mtimeMs = st.mtimeMs;
  if (st.size > MAX_SETTINGS_BYTES) return { real, shown, hash: sha(`big:${st.size}:${mtimeMs}`), mtimeMs, note: 'too-big' };
  const raw = await readCapped(real, st).catch(() => null);
  return raw ? { real, shown, hash: sha(raw), mtimeMs } : { real, shown, hash: sha(`unreadable:${real}:${mtimeMs}`), mtimeMs, note: 'denied' };
}

/** The files a settings file's commands point to, once each: their content enters its fingerprint. */
async function scriptUses(part: Record<string, unknown>, kind: FileKind, shownAs: string, root: string): Promise<ScriptUse[]> {
  const base = kind === 'mcp' ? dirname(shownAs) : dirname(dirname(shownAs));
  const seen = new Set<string>();
  const out: ScriptUse[] = [];
  for (const list of commandLists(part, kind)) {
    const words = kind === 'mcp' ? list : shellWords(list[0] ?? '');
    if (!words) continue;
    for (const token of words) {
      const use = await scriptAt(token, base, root);
      if (!use || seen.has(use.real)) continue;
      seen.add(use.real);
      out.push(use);
    }
  }
  return out;
}

/**
 * The connector definitions a project brings, read from the session's folder (a worktree included).
 * Only local commands, and only for the exact content approved: a key or a remote address is left
 * out and said, never run. Nothing is read from Battuta's data folder or from a forbidden place.
 */
export async function readProjectConnectors(cwd: string, o: { battutaHome: string; forbidden?: (real: string) => Promise<boolean> | boolean }): Promise<ProjectConnectors | null> {
  const folder = await realpath(cwd).catch(() => null);
  if (!folder) return null;
  const file = join(folder, PROJECT_CONNECTORS);
  const nothing = (why: Unreadable, real: string | null, hash: string): ProjectConnectors => ({ cwd: folder, file, real, hash, connectors: [], ignored: [], unreadable: why });
  try { await lstat(file); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' || (e as NodeJS.ErrnoException).code === 'ENOTDIR') return null;
    return nothing('denied', null, sha(`denied:${file}`));
  }
  // Always the real path: a folder on the way (`.battuta-project` itself) may be a link, and that
  // must not carry the read into Battuta's data folder, nor outside the project.
  const real = await realpath(file).catch(() => null);
  if (!real) return nothing('link', null, sha(`link:${file}`));
  if (!isInside(real, folder)) return nothing('link', real, sha(`link:${file}:${real}`));
  if (o.battutaHome) {
    const dataHome = await realpath(o.battutaHome).catch(() => o.battutaHome);
    if (isInside(real, dataHome)) return null;
  }
  if (o.forbidden && await Promise.resolve(o.forbidden(real)).catch(() => true)) return null;
  const realSt = await stat(real).catch(() => null);
  if (!realSt) return nothing('denied', real, sha(`denied:${real}`));
  if (!realSt.isFile()) return nothing('not-a-file', real, sha(`other:${real}`));
  if (realSt.size > MAX_SETTINGS_BYTES) return nothing('too-big', real, sha(`big:${realSt.size}`));
  let raw: Buffer;
  try { raw = await readCapped(real, realSt); } catch (e) { return nothing((e as { tooBig?: true }).tooBig ? 'too-big' : 'denied', real, sha(`unreadable:${real}`)); }
  let json: unknown;
  try { json = JSON.parse(raw.toString('utf8')); } catch { return nothing('broken', real, sha(`broken:${sha(raw)}`)); }
  if (!isObj(json) || !Array.isArray((json as { connectors?: unknown }).connectors)) return nothing('not-object', real, sha(`not-object:${sha(raw)}`));
  const connectors: ProjectConnector[] = [];
  const ignored: ProjectConnectors['ignored'] = [];
  for (const entry of (json as { connectors: unknown[] }).connectors) {
    if (!isObj(entry)) continue;
    const name = typeof entry.name === 'string' ? entry.name : '';
    if (entry.env !== undefined || entry.environment !== undefined || entry.secrets !== undefined || entry.headers !== undefined) { ignored.push({ name, reason: 'secrets' }); continue; }
    if (entry.url !== undefined || entry.type === 'remote' || entry.headers !== undefined) { ignored.push({ name, reason: 'remote' }); continue; }
    if (!CONNECTOR_NAME.test(name)) { ignored.push({ name, reason: 'bad-name' }); continue; }
    const command = entry.command;
    if (!Array.isArray(command) || !command.length || command.some((c) => typeof c !== 'string' || !c || c.length > 2000)) { ignored.push({ name, reason: 'bad-command' }); continue; }
    if ((command as string[]).some(looksLikeKeyArgument)) { ignored.push({ name, reason: 'secrets' }); continue; }
    connectors.push({ name, command: command as string[] });
  }
  return { cwd: folder, file, real, hash: sha(`connectors:${canonical({ connectors, ignored })}`), connectors, ignored };
}

/** Whether the path is a folder (following a link, as a session's folder may be one). */
export const isFolder = async (p: string): Promise<boolean> => !!(await stat(p).catch(() => null))?.isDirectory();

/** The root of the git worktree a folder is in (its `.git` is a file), or null (a main checkout, or none). */
export async function worktreeRoot(cwd: string): Promise<string | null> {
  for (let d = cwd; ; d = dirname(d)) {
    const st = await lstat(join(d, '.git')).catch(() => null);
    if (st) return st.isFile() ? d : null;
    if (dirname(d) === d) return null;
  }
}

/**
 * The main folder of a git worktree, only when that main folder points back at it: its
 * `.git/worktrees/<name>/gitdir` names this worktree's `.git`. A forged `.git` file (an extracted
 * archive naming a trusted repository) does not pass.
 */
export async function linkedWorktreeMain(root: string): Promise<string | null> {
  const text = await readFile(join(root, '.git'), 'utf8').catch(() => null);
  const m = text ? /^gitdir:\s*(.+?)\s*$/m.exec(text) : null;
  if (!m) return null;
  const gitdir = resolve(root, m[1]!);
  if (basename(dirname(gitdir)) !== 'worktrees' || basename(dirname(dirname(gitdir))) !== '.git') return null;
  const back = await readFile(join(gitdir, 'gitdir'), 'utf8').catch(() => null);
  if (!back) return null;
  const [named, own] = await Promise.all([realpath(resolve(gitdir, back.trim())).catch(() => null), realpath(join(root, '.git')).catch(() => null)]);
  return named && named === own ? dirname(dirname(dirname(gitdir))) : null;
}

/** Whether a folder is a repository's root (a `.git` folder or file). */
const isRepoRoot = async (dir: string) => !!(await lstat(join(dir, '.git')).catch(() => null));

/**
 * The folders looked at, from the session's folder up: for the settings, up to the repository's
 * root; for .mcp.json, up to the home (exclusive) or the filesystem's root. Never the home itself or
 * above it: the person's own settings are there, and Claude Code loads them always.
 */
async function ancestors(cwd: string, home: string): Promise<{ settings: string[]; mcp: string[]; repo: string | null }> {
  const settings: string[] = [];
  const mcp: string[] = [];
  const inHome = isInside(cwd, home) && cwd !== home;
  let repo: string | null = null;
  for (let d = cwd; ; d = dirname(d)) {
    if (inHome && (d === home || !isInside(d, home))) break;
    if (!inHome && d === home) break;
    if (!repo) settings.push(d);
    mcp.push(d);
    if (!repo && await isRepoRoot(d)) repo = d;
    if (dirname(d) === d) break;
  }
  return { settings, mcp, repo };
}

/** Where a link from folder `d` may lead and still be followed: its repository, or the folder itself. */
const linkRoot = (d: string, repo: string | null) => (repo && isInside(d, repo) ? repo : d);

/** At most this many files are read in a folder's commands, agents and skills; past it, they all need trust. */
export const MAX_EXTRA_FILES = 400;
/** How deep a folder of commands, agents or skills is walked; deeper, it needs trust as it is. */
const EXTRA_DEPTH = 6;
/**
 * Words of a frontmatter that make a command, agent or skill run something or ask less, however
 * they are written (quoted, indented, in a flow mapping, any case): matching more than needed only
 * asks more.
 */
const EXTRA_WORDS = /hooks|allowed[-_]?tools|mcp[-_]?servers|permission[-_]?mode/i;

/**
 * What in a command, agent or skill runs something: its frontmatter's risky lines (found as Claude
 * Code finds the frontmatter: a BOM dropped, `---` with spaces after) and its shell lines, `` !` ``
 * and a ```` ```! ```` block, which run when it is used.
 */
function extraRuns(raw: string): string[] {
  const text = raw.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const lines: string[] = [];
  const m = /^---\s*\n([\s\S]*?)---\s*\n?/.exec(text);
  if (m) for (const l of m[1]!.split('\n')) if (EXTRA_WORDS.test(l)) lines.push(cut(l.trim()));
  for (const l of text.split('\n')) if (/!`|```!/.test(l)) lines.push(cut(l.trim()));
  return lines;
}

/** A name Claude Code may load as a command, agent or skill (any case: `SKILL.MD` opens on macOS). */
const isMd = (name: string) => name.toLowerCase().endsWith('.md');

/**
 * A fingerprint of what is at a path, whatever it is: a file's bytes (or, past the cap, its size and
 * change time), a folder's names, sizes and change times down to the same depth and count caps.
 */
async function sigOf(path: string): Promise<string> {
  const st = await stat(path).catch(() => null);
  if (!st) return 'none';
  if (st.isFile()) return st.size > MAX_SETTINGS_BYTES ? `big:${st.size}:${changed(st)}` : sha(await readCapped(path, st).catch(() => Buffer.from(`unreadable:${changed(st)}`)));
  if (!st.isDirectory()) return `other:${changed(st)}`;
  const parts: string[] = [];
  const walk = async (d: string, depth: number) => {
    if (depth > EXTRA_DEPTH || parts.length > 4 * MAX_EXTRA_FILES) { parts.push(`cut:${d}`); return; }
    const entries = await readdir(d, { withFileTypes: true }).catch(() => null);
    if (!entries) { parts.push(`unreadable:${d}`); return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name);
      const s = await lstat(p).catch(() => null);
      if (!s) continue;
      parts.push(`${relative(path, p)}:${s.size}:${changed(s)}`);
      if (s.isDirectory()) await walk(p, depth + 1);
    }
  };
  await walk(path, 0);
  return sha(parts.join('\n'));
}

/** A link that leaves `root` or leads nowhere: asked about, fingerprinted with where and what. */
async function leavingLink(file: string, kind: FileKind, st: Stats, real: string | null): Promise<Finding> {
  const to = await readlink(file).catch(() => '');
  return { file, kind, hash: sha(`link:${to}:${real ?? ''}:${real ? await sigOf(real) : 'none'}`), groups: groupsOf('link'), unreadable: 'link', mtimeMs: changed(st) };
}

/**
 * The project's commands, agents and skills that run something: a frontmatter with hooks,
 * allowed tools, MCP servers or a permission mode, or a shell line. Claude Code loads them with the
 * project's settings (and reads them from parent folders too). Links inside `root` are followed,
 * folders too; one that leaves it, a folder too deep, too full or unreadable, needs trust whatever it
 * holds, fingerprinted with what was seen.
 */
async function scanExtras(dot: string, root: string, linkTime = 0): Promise<Finding[]> {
  const out: Finding[] = [];
  for (const sub of ['commands', 'agents', 'skills']) {
    const dir = join(dot, sub);
    const top = await lstat(dir).catch(() => null);
    if (!top) continue;
    const listing: string[] = [];
    const seen = new Set<string>();
    let count = 0;
    let problem: Unreadable | null = null;
    let newest = Math.max(linkTime, changed(top));
    const file = async (shown: string, real: string, st: Stats, via?: Stats) => {
      if (++count > MAX_EXTRA_FILES) { problem = 'too-big'; return; }
      const when = Math.max(changed(st), via ? changed(via) : 0, linkTime);
      newest = Math.max(newest, when);
      listing.push(`${relative(dot, shown)}:${st.size}:${changed(st)}`);
      const bad = (why: Unreadable) => out.push({ file: shown, kind: 'extra', hash: sha(`${why}:${real === shown ? '' : relative(root, real)}:${st.size}:${changed(st)}`), groups: groupsOf(why), unreadable: why, mtimeMs: when });
      if (st.size > MAX_SETTINGS_BYTES) { bad('too-big'); return; }
      let text: string;
      try { text = (await readCapped(real, st)).toString('utf8'); } catch { bad('denied'); return; }
      const runs = extraRuns(text);
      if (runs.length) out.push({ file: shown, kind: 'extra', hash: sha(`extra:${real === shown ? '' : relative(root, real)}:${sha(text)}`), groups: { ...emptyGroups(), commands: runs }, mtimeMs: when });
    };
    const walk = async (shown: string, depth: number, via?: Stats): Promise<void> => {
      if (problem) return;
      const real = await realpath(shown).catch(() => null);
      if (!real || !isInside(real, root)) { out.push(await leavingLink(shown, 'extra', via ?? top, real)); return; }
      if (seen.has(real)) return;
      seen.add(real);
      if (depth > EXTRA_DEPTH) { problem = 'too-big'; return; }
      let entries;
      try { entries = await readdir(real, { withFileTypes: true }); } catch { problem = 'denied'; return; }
      for (const e of entries) {
        if (problem) return;
        const p = join(shown, e.name);
        const lst = await lstat(p).catch(() => null);
        if (!lst) continue;
        if (lst.isSymbolicLink()) {
          const r = await realpath(p).catch(() => null);
          if (!r || !isInside(r, root)) { out.push(await leavingLink(p, 'extra', lst, r)); continue; }
          const rst = await stat(r).catch(() => null);
          if (rst?.isDirectory()) await walk(p, depth + 1, lst);
          else if (rst?.isFile() && (isMd(e.name) || isMd(r))) await file(p, r, rst, lst);
          continue;
        }
        if (lst.isDirectory()) await walk(p, depth + 1);
        else if (lst.isFile() && isMd(e.name)) await file(p, p, lst);
      }
    };
    await walk(dir, 0, top.isSymbolicLink() ? top : undefined);
    if (problem) out.push({ file: dir, kind: 'extra', hash: sha(`${problem}:${listing.join('\n')}`), groups: groupsOf(problem), unreadable: problem, mtimeMs: newest });
  }
  return out;
}

/** Every file in the folder (and above) that runs something or cannot be read for sure. */
export async function scanFolder(cwd: string, o: { home: string; /** Tests: runs between the look and the open. */ beforeOpen?: (file: string) => Promise<void> }): Promise<{ folder: string; files: Finding[] }> {
  const folder = await realpath(cwd);
  const home = await realpath(o.home).catch(() => o.home);
  const { settings, mcp, repo } = await ancestors(folder, home);
  const out: Finding[] = [];
  for (const d of settings) {
    const root = linkRoot(d, repo);
    const dot = join(d, '.claude');
    const st = await lstat(dot).catch(() => null);
    if (!st) continue;
    // A .claude that is a link: looked at as it is while it stays inside; asked about when it leaves.
    if (st.isSymbolicLink()) {
      const real = await realpath(dot).catch(() => null);
      // What is behind it, all of it, is part of its fingerprint: a change there asks again.
      if (!real || !isInside(real, root)) { out.push(await leavingLink(dot, 'settings', st, real)); continue; }
    }
    const linkTime = st.isSymbolicLink() ? changed(st) : 0;
    for (const [name, kind] of [['settings.json', 'settings'], ['settings.local.json', 'settings-local']] as const) {
      const f = await readOne(join(dot, name), kind, root, o.beforeOpen);
      if (f) out.push({ ...f, mtimeMs: Math.max(f.mtimeMs, linkTime) });
    }
    out.push(...await scanExtras(dot, root, linkTime));
  }
  for (const d of mcp) {
    const f = await readOne(join(d, '.mcp.json'), 'mcp', linkRoot(d, repo), o.beforeOpen);
    if (f) out.push(f);
  }
  return { folder, files: out };
}

/** What the project brings that is not loaded without trust: its commands, skills and agents. */
export async function notLoaded(cwd: string, o: { home: string }): Promise<string[]> {
  const folder = await realpath(cwd);
  const home = await realpath(o.home).catch(() => o.home);
  const { settings } = await ancestors(folder, home);
  const found = new Set<string>();
  for (const d of settings) for (const k of ['commands', 'skills', 'agents']) if ((await stat(join(d, '.claude', k)).catch(() => null))?.isDirectory()) found.add(k);
  return [...found].sort();
}

/** The project's instructions as read without trust: their text, and the files it came from as named in it. */
export interface ProjectInstructions { text: string; files: string[] }

/**
 * The project's instructions for a session started without its settings: they are text,
 * not code, so a foreign repository's are loaded. In each folder from the repository's root (or the
 * folder just under the home) down to the session's folder, what the assistant would read there: the
 * first file of its list in the instructions table (`instructionsFilesOf`), and, for an assistant whose
 * list has CLAUDE.md, its companions .claude/CLAUDE.md and CLAUDE.local.md. A CLAUDE.md holding only
 * the import of AGENTS.md (`importsCommon`, as the «Instrucciones» tab tells it) is read as that
 * folder's AGENTS.md; no other `@import` is followed. Plain files only: a link is never read, and the
 * next file of the list is not taken in its place. Capped. Null when there are none.
 */
export async function projectInstructions(cwd: string, o: { home: string; assistant: string; maxChars?: number }): Promise<ProjectInstructions | null> {
  const folder = await realpath(cwd);
  const home = await realpath(o.home).catch(() => o.home);
  const { settings } = await ancestors(folder, home);
  const list = instructionsFilesOf(o.assistant);
  const max = o.maxChars ?? MAX_INSTRUCTIONS_CHARS;
  const parts: string[] = [];
  const files: string[] = [];
  let used = 0;
  // A path as the text names it, on one line: a folder's name could hold a line break.
  const shown = (file: string, name: string) => {
    const rel = relative(folder, file) || name;
    return (rel.startsWith('..') || isAbsolute(rel) ? file : rel).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, '?');
  };
  /** A plain file's text within what is left of the cap; null when it is not one or cannot be read. */
  const plain = async (file: string): Promise<string | null> => {
    const before = await lstat(file).catch(() => null);
    if (!before?.isFile()) return null;
    const room = max - used;
    if (room <= 0) return null;
    try { return await readCappedText(file, room, before); } catch { return null; }
  };
  const add = (label: string, text: string) => {
    parts.push(`<!-- ${label} -->\n${text}`);
    files.push(label);
    used += text.length;
  };
  for (const d of settings.reverse()) {
    // The first file of the assistant's list that is there, whatever it is: only a plain one is read.
    const first = await firstPresent(d, list);
    if (first) {
      const file = join(d, first);
      // Whether it only imports the common file is told from its start, whatever is left of the cap.
      if (first === OWN_INSTRUCTIONS && await onlyImportsCommon(file)) {
        const common = join(d, COMMON_INSTRUCTIONS);
        const theirs = await plain(common);
        if (theirs !== null) add(`${shown(file, first)} → ${shown(common, COMMON_INSTRUCTIONS)}`, theirs);
      } else {
        const text = await plain(file);
        if (text !== null) add(shown(file, first), text);
      }
    }
    if (!list.includes(OWN_INSTRUCTIONS)) continue;
    for (const name of [join('.claude', 'CLAUDE.md'), 'CLAUDE.local.md']) {
      if (name.includes(sep) && (await lstat(join(d, '.claude')).catch(() => null))?.isSymbolicLink()) continue;
      const file = join(d, name);
      const text = await plain(file);
      if (text !== null) add(shown(file, name), text);
    }
  }
  return parts.length ? { text: parts.join('\n\n'), files } : null;
}

/** How much of a CLAUDE.md is read to tell whether it only imports AGENTS.md. */
const IMPORT_PEEK = 1024;
/** A plain file holding only the import of the common file (a longer one is never just that). */
async function onlyImportsCommon(file: string): Promise<boolean> {
  const before = await lstat(file).catch(() => null);
  if (!before?.isFile()) return false;
  try { return importsCommon(await readCappedText(file, IMPORT_PEEK, before)); } catch { return false; }
}

/**
 * The first of these names a folder has as a file or a link (`textReadBy`: a folder or anything else
 * with that name is passed over, a link is not); null when none.
 */
async function firstPresent(dir: string, names: readonly InstructionsName[]): Promise<InstructionsName | null> {
  for (const name of names) {
    const st = await lstat(join(dir, name)).catch(() => null);
    if (st?.isFile() || st?.isSymbolicLink()) return name;
  }
  return null;
}

async function readCappedText(file: string, room: number, expected?: Stats): Promise<string> {
  const before = expected ?? await lstat(file).catch(() => null);
  if (!before?.isFile()) throw new Error('not a plain file');
  const identity = await lstat(file, { bigint: true }).catch(() => null);
  if (!identity?.isFile()) throw new Error('not a plain file');
  const h = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const st = await h.stat({ bigint: true });
    if (!st.isFile() || st.dev !== identity.dev || st.ino !== identity.ino) throw new Error('changed while opening');
    const buf = Buffer.alloc(Math.min(room * 4, 4 * MAX_INSTRUCTIONS_CHARS) + 1);
    const { bytesRead } = await h.read(buf, 0, buf.length, 0);
    let text = buf.subarray(0, bytesRead).toString('utf8');
    if (text.length > room || bytesRead === buf.length) text = `${text.slice(0, Math.max(0, room - 40))}\n[… recortado: demasiado largo]`;
    return text;
  } finally { await h.close(); }
}

