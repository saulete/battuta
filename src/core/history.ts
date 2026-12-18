import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { ToolCallView } from '../shared/events.ts';
import { deniedError } from './unreadable.ts';
import { isFile, presence } from '../system/fsinfo.ts';
import { History, DEFAULT_DAYS, MIN_DAYS, MAX_DAYS, excludedByName, type Skip, type Who } from '../system/history.ts';
import { pathsIn } from './generated.ts';
import type { BeforeToolResult, Engine, HistoryMiss, HistoryMissed } from '../engine/engine.ts';

/**
 * Historial (spec 6): when Battuta keeps a version, and of what. Only what changed:
 *  - after a session's turn, the files that turn changed («Ficheros que escribió», and its own edits);
 *  - right before a session's tool changes a file (the version there was): the file an edit names,
 *    and the files a command names that already exist;
 *  - after the person saves, replaces or uploads in Ficheros, and the version there was right before.
 * Nothing while the module is off. Never the whole folder.
 */

/** A command names at most this many files to keep before it runs. */
const NAMED_MAX = 20;
const EDITS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
/** Names a command may carry, looked at on disk (each one a stat). */
const NAMES_LOOKED = 100;
/** Under the hook's 3 s: what is read after it may be the changed file. */
const BEFORE_MS = 2500;
/** Usual files without an extension that pathsIn does not see. */
const BARE_NAMES = new Set(['Makefile', 'makefile', 'GNUmakefile', 'Dockerfile', 'Containerfile', 'Gemfile', 'Rakefile', 'Procfile', 'Jenkinsfile', 'Vagrantfile', 'Brewfile', 'Justfile', 'justfile', 'LICENSE', 'README', 'CODEOWNERS']);
/** Words of a command that are one of those names, alone or at the end of a path. */
export function namesWithoutExtension(command: string): string[] {
  const out = new Set<string>();
  for (const w of command.split(/[\s'"`<>|;,()[\]{}=]+/)) {
    if (w.length > 500 || out.size >= 20) continue;
    if (BARE_NAMES.has(w.split('/').pop() ?? '')) out.add(w);
  }
  return [...out];
}

export interface FileHistoryDeps {
  store: History;
  /** The module is on. */
  on: () => boolean;
  /** A session's folder, project, name and the system's temporary folder now (the name is kept with the version, as it was). */
  session: (id: string) => { cwd: string; name: string; projectPath?: string; temp?: string } | null;
  /** The setting (Ajustes › Historial), days. */
  days: () => number;
  /** A folder the system did not let it keep versions of, or did again. */
  unreadable?: { note(root: string): void; clear(root: string): void };
  /** A folder's real path (links resolved), or null. */
  realPath?: (path: string) => Promise<string | null>;
}

/**
 * Why a file had no version before a change that is worth saying in the chat: it could not be
 * kept (outside the folder, a forbidden place, too big, too late). What Historial never keeps on
 * purpose (hidden and tool folders such as .battuta-tmp or node_modules, noise, what git ignores,
 * links, past the per-snapshot limit) is not a problem, and is not said.
 */
const SAID = new Set<HistoryMiss>(['outside', 'forbidden', 'too-big', 'late', 'failed']);
/** Sessions remembered for «said once»: past it, the oldest is forgotten (it may be said again). */
const SAID_SESSIONS = 500;
/** The files of one session remembered as made by it: past it, the oldest is forgotten. */
const CREATED_MAX = 1_000;

/** Whether a reason is one the chat tells. */
const saidWhy = (why: string): why is HistoryMiss => SAID.has(why as HistoryMiss);
/** `child` is `parent`, or under it. */
const within = (child: string, parent: string) => {
  const r = relative(parent, child);
  return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r));
};

export const clampDays = (n: number) => Math.min(MAX_DAYS, Math.max(MIN_DAYS, Math.round(Number.isFinite(n) ? n : DEFAULT_DAYS)));

export class FileHistory {
  private readonly d: FileHistoryDeps;
  /** The reasons already said to each session: at most one notice per session and reason. */
  private readonly said = new Map<string, Set<string>>();
  /** Files that did not exist at a write the session made: passing ones, made by it. */
  private readonly created = new Map<string, Set<string>>();
  /** Each temporary folder and its real spelling, worked out once. */
  private readonly tempRoots = new Map<string, Promise<string[]>>();
  constructor(d: FileHistoryDeps) {
    this.d = d;
  }

  private async realOf(p: string): Promise<string> {
    return (await this.d.realPath?.(p)) ?? p;
  }

  private rootsOf(temp: string): Promise<string[]> {
    let roots = this.tempRoots.get(temp);
    if (!roots) {
      roots = Promise.all([this.realOf(temp), Promise.resolve(temp)]);
      this.tempRoots.set(temp, roots);
    }
    return roots;
  }

  /** The files this session made (a path that was not there at a write it asked to keep). */
  private createdFor(sessionId: string): Set<string> {
    let set = this.created.get(sessionId);
    if (!set) {
      if (this.created.size >= SAID_SESSIONS) this.created.delete(this.created.keys().next().value!);
      set = new Set<string>();
      this.created.set(sessionId, set);
    }
    if (set.size >= CREATED_MAX) set.delete(set.values().next().value!);
    return set;
  }

  /**
   * A file outside the session's folder and its project that the session made (it was not there at
   * its first write), or one in the system's temporary folder: there is nothing of the person's to
   * protect, so Historial does not tell about it.
   */
  private async passThrough(sessionId: string, s: { cwd: string; projectPath?: string; temp?: string }, path: string): Promise<boolean> {
    const abs = isAbsolute(path) ? resolve(path) : resolve(s.cwd, path);
    if (within(abs, s.cwd) || (s.projectPath && within(abs, s.projectPath))) return false;
    if (s.temp) {
      const roots = await this.rootsOf(s.temp);
      const real = await this.realOf(abs);
      if (roots.some((r) => within(abs, r) || within(real, r))) return true;
    }
    return this.created.get(sessionId)?.has(abs) ?? false;
  }

  private by(sessionId: string): Who {
    const s = this.d.session(sessionId);
    return { kind: 'session', id: sessionId, ...(s?.name ? { name: s.name } : {}) };
  }

  private failed = (e: unknown) => console.error('history:', e);
  /**
   * Kept the versions in `root`, or some could not be because the system refused them:
   * said either way, for Estado.
   */
  private done(root: string, p: Promise<{ skipped: { why: string }[] } | void>): Promise<void> {
    return p.then((r) => {
      if (r && r.skipped.some((s) => s.why === 'denied')) this.d.unreadable?.note(root);
      else this.d.unreadable?.clear(root);
    }, async (e: unknown) => {
      // The store works with real paths: a project reached through a link is matched by both.
      if (deniedError(e, [root, (await this.d.realPath?.(root)) ?? root])) this.d.unreadable?.note(root);
      this.failed(e);
    });
  }

  /** After a turn: what it changed in its folder (absolute paths, from «Ficheros que escribió»). */
  async afterTurn(sessionId: string, cwd: string, files: string[]): Promise<void> {
    if (!this.d.on()) return;
    // And the files kept right before its tools: listed only if they did change.
    const all = [...files, ...(await this.d.store.held(cwd))];
    if (!all.length) return;
    await this.done(cwd, this.d.store.snapshot(cwd, all, this.by(sessionId), 'turn'));
  }

  /**
   * Right before a tool runs: the file an edit names, or the existing files a command names (up to
   * NAMED_MAX), inside the session's folder. What did not change since its last version adds nothing.
   */
  async beforeTool(sessionId: string, toolName: string, input: Record<string, unknown>, toolCall?: ToolCallView, unchecked: string[] = []): Promise<BeforeToolResult | void> {
    if (!this.d.on()) return;
    const s = this.d.session(sessionId);
    if (!s) return;
    const created = this.createdFor(sessionId);
    // Left out by the engine's own checks before asking (never read here): why, by its path alone.
    const left: { path: string; why: Skip }[] = [];
    for (const path of unchecked.slice(0, NAMED_MAX)) {
      const abs = isAbsolute(path) ? resolve(path) : resolve(s.cwd, path);
      // Only a path that is not there is the session's; one the system refuses is the person's.
      if (await presence(abs) === 'missing') created.add(abs);
      left.push({ path, why: this.leftOutWhy(s.cwd, path) });
    }
    // Before the hook gives up (3 s): later, the tool may already have changed the file.
    const deadline = Date.now() + BEFORE_MS;
    let named: string[] = [];
    let base = s.cwd;
    // By the neutral view (spec 3): the files an edit names, or the command it runs. Without one
    // (a view an older engine did not give), by Claude Code's names as before.
    const ran = toolCall ? (toolCall.kind === 'execute' ? toolCall.detail?.command : undefined) : toolName === 'Bash' && typeof input.command === 'string' ? input.command : undefined;
    // A deletion or a move (ACP's kinds) keeps the file as it was, like an edit.
    if (toolCall?.kind === 'edit' || toolCall?.kind === 'delete' || toolCall?.kind === 'move') {
      named = [...new Set([...(toolCall.locations ?? []).map((l) => l.path), ...(toolCall.content ?? []).map((c) => c.path)])].filter(Boolean);
    } else if (!toolCall && EDITS.has(toolName)) {
      const f = input.file_path ?? input.notebook_path;
      if (typeof f === 'string' && f) named = [f];
    } else if (typeof ran === 'string') {
      const command = ran.slice(0, 20_000);
      // «cd sub && …»: the names that follow are from there.
      const cd = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))\s*(?:&&|;)/.exec(command);
      if (cd) base = resolve(s.cwd, cd[1] ?? cd[2] ?? cd[3]!);
      named = [...pathsIn(command), ...namesWithoutExtension(command)];
    }
    const existing: string[] = [];
    // Bounded: at most so many names looked at, and so many kept.
    for (const p of named.slice(0, NAMES_LOOKED)) {
      if (existing.length >= NAMED_MAX || Date.now() > deadline) break;
      const abs = isAbsolute(p) ? resolve(p) : resolve(base, p);
      // A new file has no version before; the store checks everything else. One that cannot be
      // looked at is the person's: Historial tries it, so it can say why it has no version.
      const state = await presence(abs);
      if (state === 'missing') created.add(abs);
      else if (state === 'error' || await isFile(abs)) existing.push(abs);
    }
    if (!existing.length) return { missed: await this.worthSaying(sessionId, s, left) };
    const snap = this.d.store.snapshot(s.cwd, existing, this.by(sessionId), 'before-tool', { deadline });
    await this.done(s.cwd, snap);
    // A file has its version when it was kept now, held until its change, or is as its last version.
    const r = await snap.catch(() => null);
    const skipped: { path: string; why: string }[] = r ? r.skipped : existing.map((path) => ({ path, why: 'failed' }));
    return { missed: await this.worthSaying(sessionId, s, [...left, ...skipped]) };
  }

  /** Why a path the engine's checks left out has no version: outside the folder, or by its name. */
  private leftOutWhy(cwd: string, path: string): Skip {
    const r = relative(cwd, isAbsolute(path) ? resolve(path) : resolve(cwd, path));
    if (!r || r === '..' || r.startsWith(`..${sep}`) || isAbsolute(r)) return 'outside';
    return excludedByName(r.split(sep).join('/')) ?? 'forbidden';
  }

  /** The files worth a notice: one per reason that matters, the first time this session meets it. */
  private async worthSaying(sessionId: string, s: { cwd: string; projectPath?: string; temp?: string }, skipped: { path: string; why: string }[]): Promise<HistoryMissed[]> {
    const seen = this.said.get(sessionId) ?? new Set<string>();
    const out: HistoryMissed[] = [];
    for (const x of skipped) {
      if (!saidWhy(x.why) || seen.has(x.why)) continue;
      if (await this.passThrough(sessionId, s, x.path)) continue;
      seen.add(x.why);
      out.push({ path: x.path, why: x.why });
    }
    if (out.length && !this.said.has(sessionId)) {
      if (this.said.size >= SAID_SESSIONS) this.said.delete(this.said.keys().next().value!);
      this.said.set(sessionId, seen);
    }
    return out;
  }

  /** Before the person's save, replace or upload in Ficheros: the version there was. */
  async beforeWrite(root: string, rel: string): Promise<void> {
    if (!this.d.on()) return;
    await this.done(root, this.d.store.snapshot(root, [rel], { kind: 'user' }, 'before-save'));
  }

  /** After it: the version the person made. */
  afterWrite(root: string, rel: string): Promise<void> {
    if (!this.d.on()) return Promise.resolve();
    return this.done(root, this.d.store.snapshot(root, [rel], { kind: 'user' }, 'save'));
  }

  /** The engine with the hook before each tool that may change files (not for service sessions). */
  engine(inner: Engine): Engine {
    return {
      ...(inner.traits ? { traits: inner.traits } : {}),
      launch: (opts, cb) => inner.launch(opts.service ? opts : { ...opts, beforeTool: (name, input, toolCall, unchecked) => this.beforeTool(opts.sessionId, name, input, toolCall, unchecked) }, cb),
      rename: (id, title) => inner.rename(id, title),
    };
  }

  sweep(): Promise<{ dropped: number; removed: number }> {
    return this.d.store.sweep(clampDays(this.d.days()));
  }
}
