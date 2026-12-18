/**
 * Sessions and the world outside Battuta (spec 5 and 6): what a session open outside too brings to
 * its chat, the sessions Battuta let go (their custody, kept in sessions.json) and the outside ones
 * archived, adopting a conversation from the IDE or the terminal, and letting one go to them.
 */
import type { EngineEvent, PermissionMode } from '../../shared/events.ts';
import { hasBlock } from '../../shared/chat.ts';
import { nameFrom } from '../../shared/session-name.ts';
import { CLAUDE, parseRef } from '../../shared/models.ts';
import { HandedOutSchema, type SessionRecord, type HandedOut } from '../sessions-file.ts';
import { mapLimit } from '../passes.ts';
import { blank, working, type SessionIo } from './core.ts';
import { SessionError } from './deps.ts';
import type { Live } from './live.ts';
import { keepParentIfValid } from './parent.ts';
import type { SessionStore } from './persist.ts';

/**
 * Whether an event read from the transcript of a session also open outside Battuta is something its
 * chat does not have yet (spec 5). `l.outside` is set while it is open outside.
 */
export function newFromOutside(l: Live, e: EngineEvent): boolean {
  const o = l.outside!;
  switch (e.type) {
    case 'assistant': return e.blocks.some((b) => !hasBlock(l.items, e.messageId, b));
    case 'tool-result': return l.items.some((x) => x.kind === 'tool' && x.id === e.toolUseId && !x.result);
    case 'user': {
      if (e.messageId && l.items.some((x) => x.id === e.messageId)) return false;
      // One of ours from the turn in progress: Battuta shows it already, under its own id.
      const ours = l.items.slice(o.ownFrom).filter((x) => x.kind === 'user' && x.id.startsWith('local-') && x.text === e.text).length;
      const met = o.ownMet.get(e.text) ?? 0;
      if (met < ours) { o.ownMet.set(e.text, met + 1); return false; }
      return true;
    }
    // A compaction while our process works is its own (the stream brings it): only the other's.
    case 'compact': return !(l.state === 'running' || l.state === 'requires_action' || l.state === 'starting');
    default: return true;
  }
}

/** What adopting, letting go and the custody entries use of the session manager. */
export type OutsideIo = Pick<SessionIo, 'd' | 'now' | 'live' | 'get' | 'save' | 'apply' | 'touch' | 'checkOrphans' | 'detach'>;

/**
 * The sessions Battuta let go and the outside ones archived. Both live in the store, which loads
 * and writes them with sessions.json; read and changed here, never copied.
 */
export class OutsideCustody {
  private readonly io: OutsideIo;
  private readonly store: Pick<SessionStore, 'handedOut' | 'outsideArchived'>;

  constructor(io: OutsideIo, store: Pick<SessionStore, 'handedOut' | 'outsideArchived'>) {
    this.io = io;
    this.store = store;
  }

  /** Whether any session was handed out: Uso then needs each turn's time to tell which were Battuta's. */
  hasHandedOut(): boolean {
    return this.store.handedOut.size > 0;
  }

  /**
   * A session Battuta let go: the name and folder it had here, for the outside list; the
   * provider it ran with when not Claude (a terminal goes on with Claude); and from when to when it
   * was Battuta's (Uso counts those turns as Battuta's, not again as outside ones).
   */
  handedOutOf(id: string): { name: string; cwd: string; provider: string | null; custody: { from: number; to: number }[] } | undefined {
    const h = this.store.handedOut.get(id);
    if (!h) return undefined;
    const provider = parseRef(h.settings.model ?? '').provider;
    const custody = h.custody.length ? h.custody : [{ from: h.settings.createdAt ?? h.at, to: h.at }];
    return { name: h.name, cwd: h.cwd, provider: provider === CLAUDE ? null : provider, custody: custody.map((c) => ({ ...c })) };
  }

  /**
   * Uso (spec 6): a turn of this conversation at that time is an outside one. Not while Battuta
   * owns it, nor in any period it was Battuta's before it was let go (those are in Battuta's own count).
   */
  outsideTurn(id: string, at: number): boolean {
    if (this.io.live.has(id)) return false;
    return !this.handedOutOf(id)?.custody.some((c) => at >= c.from && at <= c.to);
  }

  /** What Battuta keeps of one it let go, as it is (for the trash to keep it with the session). */
  handedOutEntry(id: string): HandedOut | undefined {
    const h = this.store.handedOut.get(id);
    return h ? structuredClone(h) : undefined;
  }

  /** «Borrar…» on one it let go: no longer remembered while it is in the trash. */
  async forgetHandedOut(id: string): Promise<void> {
    if (this.store.handedOut.delete(id)) await this.io.save();
  }

  /** Back from the trash: remembered again as one Battuta let go, unless it is Battuta's now. */
  async rememberHandedOut(id: string, raw: unknown): Promise<void> {
    const ok = HandedOutSchema.safeParse(raw);
    if (!ok.success || this.io.live.has(id) || this.store.handedOut.has(id)) return;
    this.store.handedOut.set(id, ok.data);
    await this.io.save();
  }

  /**
   * «Archivar» on an outside one (spec 5 and 6.5): Battuta does not own its process, so
   * it cannot close it; archiving only hides the session, and new activity brings it back. Returns
   * when, for the answer and for Deshacer.
   */
  async archiveOutside(id: string, projectPath?: string): Promise<number> {
    const at = this.io.now();
    this.store.outsideArchived.set(id, { at, ...(projectPath ? { projectPath } : {}) });
    await this.io.save();
    return at;
  }

  /** Deshacer of «Archivar»: back in the outside lists, at once. */
  async unarchiveOutside(id: string): Promise<void> {
    if (this.store.outsideArchived.delete(id)) await this.io.save();
  }

  /** When an outside session was archived, or undefined: the outside lists leave it out. */
  outsideArchivedAt(id: string): number | undefined {
    return this.store.outsideArchived.get(id)?.at;
  }

  /**
   * «Vuelve sola con actividad nueva» (spec 6) for an outside one: its transcript is
   * its only sign of life (a message from the IDE, a `SendMessage`), and one that moved after it was
   * archived takes it out of «Archivadas».
   */
  async wakeOutsideArchived(mtimeOf: (id: string) => Promise<number | null>): Promise<string[]> {
    const woke: string[] = [];
    const archived = [...this.store.outsideArchived];
    const seen = await mapLimit(archived, 8, async ([id, e]) => ({ id, at: e.at, m: await mtimeOf(id).catch(() => null) }));
    for (const { id, at, m } of seen) {
      // The same few seconds of slack as Battuta's own (wakeArchived): a line written by a process
      // still there the moment it was archived is not new activity.
      if (m !== null && m > at + 5_000) { this.store.outsideArchived.delete(id); woke.push(id); }
    }
    if (woke.length) await this.io.save();
    return woke;
  }

  /** The ids of the sessions it let go and still remembers (Entregables keeps their files, spec 6). */
  handedOutIds(): string[] {
    return [...this.store.handedOut.keys()];
  }

  /** The folders of the sessions it let go: the daily sweep leaves their worktrees alone (spec 6). */
  handedOutFolders(): string[] {
    return [...this.store.handedOut.values()].map((h) => h.cwd);
  }

  /**
   * «Seguir en Battuta» (spec 5): a conversation from the IDE or the terminal, with no process left,
   * becomes Battuta's with the same id. Its process starts when it is written to.
   */
  async adopt(v: { id: string; cwd: string; name: string; permissionMode?: PermissionMode; entrypoint?: string | null }): Promise<void> {
    if (this.io.live.has(v.id)) return;
    const at = this.io.now();
    // One Battuta let go comes back as it was here: its model, permissions, origin, coordinator.
    const back = this.store.handedOut.get(v.id);
    const was = back?.settings ?? {};
    const entrypoint = back ? was.entrypoint : v.entrypoint ?? undefined;
    // «Saltarse los permisos» turned off in Ajustes meanwhile: it comes back asking, as any other.
    const bypassOff = !v.permissionMode && was.permissionMode === 'bypassPermissions' && !this.io.d.allowBypass?.();
    const mode = v.permissionMode ?? (bypassOff ? 'default' : was.permissionMode) ?? 'default';
    // Taken before any await: a second adoption at the same time finds it already here.
    const record: SessionRecord = {
      id: v.id, projectPath: v.cwd, cwd: v.cwd, name: nameFrom(v.name) || v.id.slice(0, 8), nameSource: was.nameSource ?? 'claude',
      // One let go keeps its assistant; one born outside is read from Claude Code's files, so it is Claude Code's.
      assistant: was.assistant ?? 'claude-code',
      permissionMode: mode, status: 'open',
      origin: was.origin && was.origin !== 'routine' ? was.origin : 'adopted',
      totalCostUsd: was.totalCostUsd ?? 0, createdAt: was.createdAt ?? at, updatedAt: at,
      ...(was.model ? { model: was.model } : {}), ...(was.effort ? { effort: was.effort } : {}), ...(was.ultracode ? { ultracode: true } : {}),
      ...(was.worktree ? { worktree: was.worktree } : {}), ...(was.parentId ? { parentId: was.parentId } : {}),
      ...(entrypoint ? { entrypoint } : {}),
      custodySince: at, ...(back?.custody.length ? { custodyBefore: back.custody } : {}),
    };
    const l = blank(record, 'dormant', at);
    if (bypassOff) this.io.apply(l, { type: 'notice', text: this.io.d.t('engine.bypassOffOnReturn') });
    this.io.live.set(v.id, l);
    // Battuta's again: no longer one it let go. What was in its box and its queue goes back to the box.
    this.store.handedOut.delete(v.id);
    // And no longer archived as an outside one: it is Battuta's now.
    this.store.outsideArchived.delete(v.id);
    if (back?.draft) this.io.d.onDraft?.(v.id, back.draft);
    if (this.io.d.projectOf) l.record.projectPath = await this.io.d.projectOf(v.cwd);
    keepParentIfValid(this.io, l.record);
    await this.io.checkOrphans();
    await this.io.touch(l);
  }

  /**
   * «Llevar a la terminal» and «Devolver al IDE» (spec 5): closes Battuta's process and
   * lets the conversation go (it stays in the transcript, for `claude --resume <id>`). Only when
   * nothing of it would be cut: no turn, nothing waiting for the user, no background task. Its own
   * scheduled tasks and Remote Control go with the process; the page says so before asking. What
   * is in its box and its queue is kept, and goes back to the box if it comes back.
   * Only an open session that is not a routine's run (those have their own page).
   */
  async release(id: string): Promise<void> {
    const l = this.io.get(id);
    if (l.record.status !== 'open' || l.record.origin === 'routine') throw new SessionError('closed');
    if (working(l)) throw new SessionError('busy');
    // Marked before any wait: nothing may launch it again while it is being let go.
    l.releasing = true;
    l.launchAbort?.abort();
    await l.launching?.catch(() => {});
    // A message that got in meanwhile started a turn: that one is not cut either.
    if (working(l)) { l.releasing = false; throw new SessionError('busy'); }
    const draft = [this.io.d.draftOf?.(id) ?? '', ...l.queue.map((q) => q.text)].filter((x) => x.trim()).join('\n\n');
    const r = l.record;
    await this.io.detach(l);
    this.io.live.delete(id);
    const at = this.io.now();
    this.store.handedOut.set(id, {
      name: r.name, cwd: r.cwd, at, ...(draft ? { draft } : {}),
      custody: [...(r.custodyBefore ?? []), { from: r.custodySince ?? r.createdAt, to: at }],
      settings: {
        nameSource: r.nameSource, assistant: r.assistant, permissionMode: r.permissionMode, origin: r.origin, createdAt: r.createdAt, totalCostUsd: r.totalCostUsd,
        ...(r.model ? { model: r.model } : {}), ...(r.effort ? { effort: r.effort } : {}), ...(r.ultracode ? { ultracode: true } : {}),
        ...(r.worktree ? { worktree: r.worktree } : {}), ...(r.parentId ? { parentId: r.parentId } : {}), ...(r.entrypoint ? { entrypoint: r.entrypoint } : {}),
      },
    });
    await this.io.save();
    this.io.d.publish('session-removed', { id });
  }
}
