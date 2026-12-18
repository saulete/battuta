import { basename, dirname, join } from 'node:path';
import type { Engine, EngineCallbacks, LaunchOptions, SessionHandle, PluginReload, SendWhen } from '../engine/engine.ts';
import type { LibraryBridgeView } from '../shared/api.ts';
import { PERMISSION_MODES } from './sessions-file.ts';
import { makeFolder, writeFileAtomic, copyFile, readTextWhole, removeFolder, swapLink, childNames, folderFits, safeSkillFolder, copyPlainTree, isPlainFile, withRealPaths, plainFolderOrGone } from '../system/library-files.ts';
import { forClaudeCode } from './skill-format.ts';
import type { Merged } from './library.ts';
import { olderThan } from '../shared/version.ts';

/**
 * The Library's bridge to Claude Code:
 * at launch each session gets one generated plugin package with the merged winners, through the
 * SDK's `plugins` option. Battuta writes no setting of Claude Code (rule 2.1, «lo de Battuta es de
 * Battuta»). It wraps the engine, so the session manager does not know it is there.
 *
 *   <runDir>/<session>/            0700, removed when the session's process ends
 *     library -> library-v<n>      the package the CLI reads (a junction on Windows)
 *     library-v<n>/.claude-plugin/plugin.json · skills/ · agents/ · commands/
 *
 * - The prefix is always `battuta`: `/battuta:<skill>`.
 * - Loaded or not is read from `reloadPlugins()` (its list and `error_count`), never from
 *   `plugins_applied`, which says true even when the package did not load.
 * - A change in the Library: `library-v<n+1>`, the link swapped, `reloadPlugins()`, and only when
 *   it has answered is `library-v<n>` removed.
 * - Managed settings with `disableSideloadFlags` refuse the package at start: the session is started
 *   again without it, the package is offered once more by reload, and only if that fails too is it
 *   «blocked»: the chat says why, and launches go without it for 30 min or until the Library changes.
 * - A `claude` older than the bridge needs is replaced by the SDK's own copy.
 */

export const PACKAGE_NAME = 'battuta';
/** The oldest Claude Code the bridge was checked with. */
export const BRIDGE_MIN_CLAUDE = '2.1.309';
const RELOAD_TIMEOUT_MS = 20_000;
/** A SKILL.md the bridge has to change (a recipe) is read whole up to this size; a bigger one is copied as it is. */
const MAX_TRANSFORM_BYTES = 4 * 1024 * 1024;
/** At most this much of one skill's folder goes into a package (a linked folder could be anything). */
const SKILL_LIMITS = { files: 2000, bytes: 50 * 1024 * 1024 };
/** After a confirmed block, launches go without the package for this long, or until the Library changes. */
const BLOCK_REARM_MS = 30 * 60_000;
/** A session id that can name a folder (it always is a UUID; anything else gets no package). */
const SAFE_ID = /^[\w.-]+$/;

/**
 * What the CLI says when managed settings forbid the package. Its exact words were not seen (it
 * needs managed settings on a real machine), so: the setting's name, or the flag with a refusal.
 */
export function looksSideloadBlocked(message: string): boolean {
  return /disableSideloadFlags/i.test(message) || (/--plugin-dir/.test(message) && /not allowed|managed|disabled|refused|blocked/i.test(message));
}

export { olderThan, versionParts } from '../shared/version.ts';

/** The package's manifest: its name gives the prefix; the version tells one generation from the next. */
export const pluginManifest = (version: string) => ({ name: PACKAGE_NAME, version, description: 'The skills kept in Battuta (generated for this session; do not edit)' });

/** Whether a reload's answer shows this package, in this version, loaded. */
export function loaded(r: PluginReload, version: string): 'ok' | 'missing' | 'old' {
  const p = r.plugins.find((x) => x.name === PACKAGE_NAME && x.source !== 'builtin');
  if (!p) return 'missing';
  return p.version === version ? 'ok' : 'old';
}

/**
 * The Library's pieces OpenCode gets in its skills folder: everything but recipes. OpenCode has
 * no way to keep a skill for the person alone, and a recipe only runs when the person launches it:
 * then Battuta pastes its body in the message (sessions.ts).
 */
export function forOpencode(pieces: Merged['winners']): Merged['winners'] {
  return pieces.filter((p) => !(p.kind === 'skill' && p.recipe));
}

/**
 * Writes one generation of the package (0700: only this user reads it). Each skill's
 * folder is checked again right here (the list is kept in memory, and a link may have been swapped
 * since it was read) and copied from the real path that check found, plain files
 * only; its SKILL.md is written again only when Claude Code's form differs (a recipe), whole and with
 * its own mode. `guard`: the forbidden roots and the allowed skills folders, as real paths too.
 */
export async function writePackage(dir: string, version: string, pieces: Merged['winners'], guard: { forbidden: string[]; allowed: string[] }): Promise<void> {
  await makeFolder(dir, 0o700);
  await writeFileAtomic(join(dir, '.claude-plugin', 'plugin.json'), `${JSON.stringify(pluginManifest(version), null, 2)}\n`);
  for (const p of pieces) {
    if (p.kind === 'skill') {
      const real = await safeSkillFolder(dirname(p.from), basename(p.from), guard.forbidden, guard.allowed);
      if (real === null || real === 'unsafe') { console.error(`library: ${p.name} is no longer safe to read (changed since it was listed): left out`); continue; }
      if (!(await folderFits(real, SKILL_LIMITS))) { console.error(`library: ${p.name} is too big for a package (over ${SKILL_LIMITS.files} files or 50 MB): left out`); continue; }
      const to = join(dir, 'skills', p.name);
      await copyPlainTree(real, to);
      const whole = await readTextWhole(join(to, 'SKILL.md'), MAX_TRANSFORM_BYTES);
      // A recipe the bridge cannot mark (too big to read whole) is left out rather than handed over model-invocable.
      if (!whole && p.recipe) { console.error(`library: recipe ${p.name} is over 4 MB: left out`); await removeFolder(to); continue; }
      // What is Claude Code's own (a recipe's disable-model-invocation, E2) is added here, never stored.
      const out = whole ? forClaudeCode(whole.text) : null;
      if (whole && out !== null && out !== whole.text) await writeFileAtomic(join(to, 'SKILL.md'), out, whole.mode);
    } else if (await isPlainFile(p.from)) await copyFile(p.from, join(dir, p.kind === 'agent' ? 'agents' : 'commands', `${p.name}.md`));
  }
}

export interface BridgeDeps {
  inner: Engine;
  /** `<BATTUTA_HOME>/run`: one folder per session. */
  runDir: string;
  /** The merged winners of the Library, read at each launch and each change. */
  source: () => Promise<Merged['winners']>;
  /**
   * The Library as one session sees it (a recipe's or skill's trial gets its draft's piece); absent,
   * every session gets `source` as it is.
   */
  overlay?: (sessionId: string, winners: Merged['winners']) => Merged['winners'];
  /** Folders of the run folder the start leaves to their owner (who looks at them before removing them). */
  keep?: string[];
  /** The installed claude's version (Estado's check), for D11. */
  claudeVersion: string | null;
  /** The claude was chosen by BATTUTA_CLAUDE_PATH: it is kept, only warned about. */
  claudeForced?: boolean;
  onStatus?: (v: LibraryBridgeView) => void;
  reloadTimeoutMs?: number;
  /** Settings, credentials and keys (`forbiddenPaths`), and the skills folders a link may point into (~/.claude/skills). */
  forbidden?: string[];
  allowed?: string[];
  now?: () => number;
  /**
   * «Saltarse los permisos» is allowed in Ajustes now (spec 6): a start again keeps
   * it only then, as every launch of the session manager does. Absent: not allowed.
   */
  allowBypass?: () => boolean;
}

interface Live {
  id: string;
  dir: string;
  link: string | null;
  n: number;
  current: SessionHandle | null;
  chain: Promise<void>;
}

type Seen = 'ok' | 'missing' | 'old' | 'failed' | 'none';

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> => new Promise<T>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout')), ms);
  timer.unref?.();
  p.then((v) => { clearTimeout(timer); resolve(v); }, (e: unknown) => { clearTimeout(timer); reject(e); });
});

export class ClaudeLibraryBridge implements Engine {
  private readonly d: BridgeDeps;
  private readonly live = new Map<string, Live>();
  private readonly cleaning = new Map<string, Promise<void>>();
  /** Until when launches go without the package (a confirmed block); 0: not blocked. */
  private blockedUntil = 0;
  private state: LibraryBridgeView['state'] = 'unknown';
  readonly tooOld: boolean;
  readonly usingBundled: boolean;

  constructor(d: BridgeDeps) {
    this.d = d;
    this.tooOld = olderThan(d.claudeVersion, BRIDGE_MIN_CLAUDE);
    this.usingBundled = this.tooOld && !d.claudeForced;
  }

  private get now(): number { return (this.d.now ?? Date.now)(); }
  private get blocked(): boolean { return this.now < this.blockedUntil; }

  view(): LibraryBridgeView {
    return { state: this.state, claude: { version: this.d.claudeVersion, min: BRIDGE_MIN_CLAUDE, tooOld: this.tooOld, usingBundled: this.usingBundled } };
  }
  private setState(s: LibraryBridgeView['state']): void {
    if (this.state === s) return;
    this.state = s;
    this.d.onStatus?.(this.view());
  }

  /** The forbidden roots as given and as real paths, worked out at start. */
  private guard: { forbidden: string[]; allowed: string[] } = { forbidden: [], allowed: [] };

  /** At start, before any session: what a crash left in the run folder goes. */
  async start(): Promise<void> {
    this.guard = { forbidden: await withRealPaths(this.d.forbidden ?? []), allowed: this.d.allowed ?? [] };
    await makeFolder(this.d.runDir, 0o700);
    for (const name of await childNames(this.d.runDir)) {
      // A folder left to its owner only when it is a real one: a link there is removed itself, never followed.
      if (this.d.keep?.includes(name) && (await plainFolderOrGone(join(this.d.runDir, name)))) continue;
      await removeFolder(join(this.d.runDir, name)).catch(() => {});
    }
  }

  /** The Library as this session sees it. */
  private seen(sessionId: string, winners: Merged['winners']): Merged['winners'] {
    return this.d.overlay ? this.d.overlay(sessionId, winners) : winners;
  }

  rename(sessionId: string, title: string): Promise<void> { return this.d.inner.rename(sessionId, title); }

  /** The sessions with a live package (tests, and how many a change reloads). */
  sessions(): string[] { return [...this.live.keys()]; }

  /** One more generation in the session's folder, and the link pointed at it. */
  private async generate(l: Live, pieces: Merged['winners']): Promise<string> {
    const n = l.n + 1;
    await makeFolder(l.dir, 0o700);
    await writePackage(join(l.dir, `library-v${n}`), `1.0.${n}`, pieces, this.guard);
    const link = join(l.dir, 'library');
    await swapLink(link, join(l.dir, `library-v${n}`));
    l.n = n;
    l.link = link;
    return link;
  }

  /** Back to no package (an add that failed): the next change tries again from the start. */
  private async unpack(l: Live): Promise<void> {
    l.link = null;
    l.n = 0;
    await removeFolder(l.dir).catch(() => {});
  }

  /**
   * Reads what the CLI loaded, adding `add` first if given; the old generation `drop` goes only once
   * it has answered. A timeout or a refusal is `failed` (the old generation stays).
   */
  private async check(l: Live, h: SessionHandle, o: { drop?: number; add?: string[] } ): Promise<Seen> {
    if (!h.reloadPlugins) return 'none';
    let r: PluginReload;
    try { r = await withTimeout(h.reloadPlugins(o.add), this.d.reloadTimeoutMs ?? RELOAD_TIMEOUT_MS); } catch (e) {
      console.error(`library: no answer from the reload in session ${l.id}:`, e instanceof Error ? e.message : e);
      return 'failed';
    }
    if (o.drop) await removeFolder(join(l.dir, `library-v${o.drop}`)).catch(() => {});
    const seen = loaded(r, `1.0.${l.n}`);
    if (seen === 'ok') { this.setState('ok'); return seen; }
    this.setState('broken');
    // Estado and Recetas say it, once; the session's chat does not.
    console.error(`library: the package did not load in session ${l.id} (${seen}, ${r.errorCount} plugin errors)`);
    return seen;
  }

  async launch(opts: LaunchOptions, cb: EngineCallbacks): Promise<SessionHandle> {
    // Hidden service sessions (cloud routines) get nothing of the Library.
    if (opts.service) return this.d.inner.launch(opts, cb);
    const claudePath = this.usingBundled ? undefined : opts.claudePath;
    const safeId = SAFE_ID.test(opts.sessionId) && opts.sessionId !== '.' && opts.sessionId !== '..';
    await this.cleaning.get(opts.sessionId);
    const l: Live = { id: opts.sessionId, dir: join(this.d.runDir, safeId ? opts.sessionId : '_'), link: null, n: 0, current: null, chain: Promise.resolve() };
    const pieces = safeId ? this.seen(opts.sessionId, await this.d.source().catch((e: unknown) => { console.error('library:', e); return []; })) : [];
    // An empty Library launches as before, without a package (and without touching the disk).
    if (!this.blocked && pieces.length) {
      try { await this.generate(l, pieces); } catch (e) { console.error('library: package not written:', e); await this.unpack(l); }
    }
    let initSeen = false;
    let relaunching = false;
    /**
     * From the refused start until what was written has gone to the new process:
     * meanwhile what is written waits in `early`, and the new process's init does not clear it.
     */
    let replayDue = false;
    /** One restart without the package at most: it can never loop. */
    let relaunched = false;
    let restartPending = false;
    let ended = false;
    let closing = false;
    /** What was written before the process said it started: sent again if it has to start again. */
    const early: { t: string; uuid?: string; when?: SendWhen }[] = [];
    const plainOpts = { ...this.plain(opts), ...(claudePath ? { claudePath } : {}) };
    /**
     * The mode, model and effort asked for last, through this handle or reported by the process:
     * a start again uses them, not the first launch's. While it starts again they are
     * only noted here; the new process gets them at launch, or right after if they change meanwhile.
     */
    const latest = { permissionMode: opts.permissionMode, model: opts.model, effort: opts.effort, ultracode: opts.ultracode };
    /** «Saltarse los permisos» with its setting off now: Manual, as the session manager's launch does. */
    const allowedMode = (m: LaunchOptions['permissionMode']) => (m === 'bypassPermissions' && !this.d.allowBypass?.() ? 'default' : m);
    const relaunchOpts = (): LaunchOptions => {
      const { model: _m, effort: _e, ultracode: _u, ...rest } = plainOpts;
      return {
        ...rest, permissionMode: allowedMode(latest.permissionMode),
        ...(latest.model ? { model: latest.model } : {}), ...(latest.effort ? { effort: latest.effort } : {}), ...(latest.ultracode ? { ultracode: true } : {}),
      };
    };
    const forget = () => {
      if (ended) return;
      ended = true;
      if (this.live.get(l.id) === l) this.live.delete(l.id);
      if (!safeId) return;
      const gone = l.chain.catch(() => {}).then(() => removeFolder(l.dir)).catch(() => {});
      this.cleaning.set(l.id, gone);
      void gone.then(() => { if (this.cleaning.get(l.id) === gone) this.cleaning.delete(l.id); });
    };
    const relaunch = async () => {
      // The user closed it meanwhile: nothing starts again.
      if (closing) { relaunching = false; replayDue = false; cb.onEvent({ type: 'closed', reason: 'closed' }); forget(); return; }
      // The start was refused naming the package (disableSideloadFlags): the same session
      // without it, and then the package offered once more by reload, which says whether it is really blocked.
      const link = l.link;
      try {
        const sent = relaunchOpts();
        // Bypass turned off since it was asked: the session's record follows the mode it really starts in.
        if (sent.permissionMode !== latest.permissionMode) { latest.permissionMode = sent.permissionMode; cb.onEvent({ type: 'mode', permissionMode: sent.permissionMode }); }
        const h = await this.d.inner.launch(sent, wrapped);
        l.current = h;
        relaunching = false;
        // Closed by the user while it was starting again: the new process goes too, with nothing sent.
        if (closing) { replayDue = false; early.length = 0; await h.close().catch(() => {}); return; }
        // Changed while it was starting: in the new process before anything written reaches it.
        await this.catchUp(h, sent, latest, allowedMode, cb);
        if (closing) { replayDue = false; early.length = 0; return; }
        // Everything written so far reached the refused process only: it goes again, in order.
        for (const m of early.splice(0)) h.send(m.t, m.uuid, m.when);
        replayDue = false;
        if (closing) return;
        const seen = link ? await this.check(l, h, { add: [link] }) : 'failed';
        if (seen === 'ok') { this.live.set(l.id, l); return; }
        this.blockedUntil = this.now + BLOCK_REARM_MS;
        this.setState('blocked');
        if (this.live.get(l.id) === l) this.live.delete(l.id);
        await this.unpack(l);
      } catch (e) {
        relaunching = false;
        replayDue = false;
        cb.onEvent({ type: 'error', message: e instanceof Error ? e.message : String(e) });
        cb.onEvent({ type: 'closed', reason: 'error' });
        forget();
      }
    };
    const wrapped: EngineCallbacks = {
      onEvent: (e) => {
        // Started: nothing has to be sent again (unless it is the new process, before it got them).
        if (e.type === 'init') { initSeen = true; if (!relaunching && !replayDue) early.length = 0; }
        if (e.type === 'mode' && (PERMISSION_MODES as readonly string[]).includes(e.permissionMode)) latest.permissionMode = e.permissionMode as LaunchOptions['permissionMode'];
        if (!initSeen && l.link && !relaunching && !relaunched && e.type === 'error' && looksSideloadBlocked(e.message)) {
          relaunching = true;
          replayDue = true;
          relaunched = true;
          restartPending = true;
          return;
        }
        // The refused process ending starts the one restart; the restarted one's own end is shown as any other.
        if (restartPending && e.type === 'closed') { restartPending = false; void relaunch(); return; }
        if (e.type === 'closed') forget();
        cb.onEvent(e);
      },
      onPermission: (r, s) => cb.onPermission(r, s),
      onQuestion: (r, s) => cb.onQuestion(r, s),
    };
    const withPackage = !!l.link;
    const first = await this.d.inner.launch({ ...plainOpts, ...(l.link ? { plugins: [l.link] } : {}) }, wrapped).catch((e: unknown) => { forget(); throw e; });
    // A refused start may already be starting again (its events come before this line).
    l.current ??= first;
    if (withPackage && !relaunching && !ended) {
      this.live.set(l.id, l);
      l.chain = l.chain.then(async () => { await this.check(l, first, {}); });
    } else if (!withPackage && !ended) {
      // Without a package yet (an empty Library): the first skill saved reaches it by adding one.
      if (safeId && !this.blocked) this.live.set(l.id, l); else forget();
    }
    const cur = () => l.current ?? first;
    /** Each change of a setting, counted: one that answers after a newer one was asked leaves it to that one. */
    const seq = { mode: 0, effort: 0 };
    const through = async (which: keyof typeof seq, call: (h: SessionHandle) => Promise<void>, note: () => void, again = call): Promise<void> => {
      const n = ++seq[which];
      if (relaunching) { note(); return; }
      const h = cur();
      await call(h);
      if (seq[which] !== n) return;
      note();
      if (!relaunching && cur() !== h) await again(cur());
    };
    const handle: SessionHandle = {
      // While it starts again, what is written waits and goes to the new process.
      send: (t, uuid, when) => {
        const m = { t, ...(uuid ? { uuid } : {}), ...(when ? { when } : {}) };
        if (relaunching || replayDue) { early.push(m); return; }
        if (!initSeen) early.push(m);
        cur().send(t, uuid, when);
      },
      // Waiting here for the new process: taken back here; otherwise the process withdraws it.
      cancel: async (uuid) => {
        const i = early.findIndex((m) => m.uuid === uuid);
        if (i >= 0 && (relaunching || replayDue)) { early.splice(i, 1); return true; }
        const ok = !relaunching && !!cur().cancel && await cur().cancel!(uuid);
        // A restart that began meanwhile sends what waits in `early` to the new process.
        const j = early.findIndex((m) => m.uuid === uuid);
        if (relaunching || replayDue) { if (j < 0) return false; early.splice(j, 1); return true; }
        // It waited in `early` and is gone now: a restart sent it to the new process.
        if (i >= 0 && j < 0) return false;
        if (ok && j >= 0) early.splice(j, 1);
        return ok;
      },
      interrupt: () => cur().interrupt(),
      // Noted for a start again; while it starts again, the refused process does not get them.
      setModel: async (m) => { latest.model = m; if (!relaunching) await cur().setModel(m); },
      // Noted only once the process took it, as the session's record: one the dying
      // process refused does not come back in the next. Taken by a process a restart replaced meanwhile: sent on.
      setPermissionMode: (m) => through('mode', (h) => h.setPermissionMode(m), () => { latest.permissionMode = m; }, (h) => h.setPermissionMode(allowedMode(m))),
      setEffort: (e, u) => through('effort', (h) => h.setEffort(e, u), () => { latest.effort = e ?? undefined; latest.ultracode = u; }),
      stopTask: (id) => cur().stopTask(id),
      close: async (g) => { closing = true; await cur().close(g); },
      ...(first.remoteControl ? { remoteControl: (on: boolean, name: string) => cur().remoteControl!(on, name) } : {}),
      ...(first.contextUsage ? { contextUsage: () => cur().contextUsage!() } : {}),
      ...(first.catalog ? { catalog: () => cur().catalog!() } : {}),
      ...(first.reloadPlugins ? { reloadPlugins: (add?: string[]) => cur().reloadPlugins!(add) } : {}),
      get alive() { return relaunching || cur().alive; },
    };
    return handle;
  }

  /**
   * What changed while the new process was starting goes to it now. A mode it cannot
   * take is left as reported: the session manager hears of it from the process's own stream.
   */
  private async catchUp(h: SessionHandle, sent: LaunchOptions, latest: Pick<LaunchOptions, 'permissionMode' | 'model' | 'effort' | 'ultracode'>, allowedMode: (m: LaunchOptions['permissionMode']) => LaunchOptions['permissionMode'], cb: EngineCallbacks): Promise<void> {
    const failed = (what: string) => (e: unknown) => console.error(`library: ${what} not set in the restarted process:`, e instanceof Error ? e.message : e);
    if (latest.model !== sent.model) await h.setModel(latest.model).catch(failed('model'));
    if (latest.effort !== sent.effort || !!latest.ultracode !== !!sent.ultracode) await h.setEffort(latest.effort ?? null, !!latest.ultracode).catch(failed('effort'));
    const mode = allowedMode(latest.permissionMode);
    if (mode !== latest.permissionMode) { latest.permissionMode = mode; cb.onEvent({ type: 'mode', permissionMode: mode }); }
    if (mode !== sent.permissionMode) await h.setPermissionMode(mode).catch(failed('permission mode'));
  }

  private plain(opts: LaunchOptions): LaunchOptions {
    const { plugins: _p, claudePath: _c, ...rest } = opts;
    return rest;
  }

  /**
   * The Library changed: each live session gets the next generation, the link swapped, a reload,
   * and the old generation removed once the reload has answered (the proof's order). A block seen
   * before is tried again from now on (it may have been lifted).
   */
  async refresh(): Promise<void> {
    this.blockedUntil = 0;
    const all = await this.d.source().catch((e: unknown) => { console.error('library:', e); return null; });
    if (!all) return;
    await Promise.all([...this.live.values()].map((l) => {
      // Each session as it sees it: a trial's keeps its draft's piece through a change of the Library.
      const pieces = this.seen(l.id, all);
      l.chain = l.chain.catch(() => {}).then(async () => {
        const h = l.current;
        if (!h?.alive || !this.live.has(l.id)) return;
        // A session started with an empty Library gets the package added, as one more --plugin-dir.
        const adding = !l.link;
        if (adding && !pieces.length) return;
        const before = l.n;
        const link = await this.generate(l, pieces);
        const seen = await this.check(l, h, { ...(before ? { drop: before } : {}), ...(adding ? { add: [link] } : {}) });
        // An add that did not take: as if it had never been tried, so the next change tries again.
        if (adding && seen !== 'ok' && seen !== 'none') await this.unpack(l);
      }).catch((e: unknown) => console.error('library: reload failed:', e));
      return l.chain;
    }));
  }
}
