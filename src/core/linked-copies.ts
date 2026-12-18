import { randomUUID } from 'node:crypto';
import { isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { writeJsonAtomic } from '../system/store.ts';
import { fileExists, fileInfo, readTextOrNull, type FileInfo } from '../system/deliverable-files.ts';
import { MAX_DAYS as MAX_HISTORY_DAYS } from '../system/history.ts';
import { linkable, linkRefsOf } from '../shared/path-refs.ts';
import { bundleKindOf } from '../shared/doc-assets.ts';
import type { EngineEvent } from '../shared/events.ts';
import type { ChatItem } from '../shared/chat.ts';
import { shownFileOf } from '../shared/show-file.ts';
import { showFile } from './show-file.ts';
import type { Deliverables } from './deliverables.ts';

/**
 * The files an assistant names in its answers (a link, a picture, a path), not shown with
 * show_file (spec 6, «Enlaces del chat»). At the end of each turn Battuta keeps a copy of each one
 * that is a document or a picture (`linkable`) of the session's folder or its project (its
 * `.battuta-tmp/` too), with show_file's checks (links resolved, never `.git`, an assistant's folder
 * or a credential store), never a secret, within `maxFile`, `perTurn` and the person's `maxBytes`.
 * The chat opens the original while it is there and this copy once it is gone.
 *
 * Kept apart from Entregables' register: no row, no record, nothing in Te toca or in Entregables'
 * lists. The copies go in the project's folder of copies (`Deliverables.keepOutside`), so the viewer
 * of Entregables opens them; a content Entregables already keeps there is that file, and Entregables
 * never throws away a file one of these uses (`alsoUses`). They go after the History's days, with
 * their session when it is deleted, unless a row of Entregables uses the same file.
 */
export const LINKED_FILE = 'linked-copies.json';
/** The most kept of one file (spec 6): 20 MB. */
export const LINKED_MAX_FILE = 20 * 1024 * 1024;
/** The most files copied for one turn: the rest are remembered without a copy, as «limit». */
export const LINKED_PER_TURN = 20;
/** The most paths of a turn looked at on disk (each one show_file's checks): the rest are not looked at. */
export const LINKED_LOOKS = 100;
/** The most entries without a copy (a secret, too big, past a limit) remembered for one turn. */
export const LINKED_NOTED = 40;
/** The most entries one person keeps: past it, the oldest go first. */
export const LINKED_MAX = 5000;
/** The most bytes of copies one person keeps (each file once): past it, no new copy, as «budget». */
export const LINKED_MAX_BYTES = 1024 * 1024 * 1024;

const EntrySchema = z.object({
  id: z.string().min(1).max(80),
  sessionId: z.string().min(1).max(120),
  /** The message that named it, as the chat knows it (its item's id before `#`). */
  msg: z.string().min(1).max(200),
  /** The path as the answer wrote it (`PathRef.path`). */
  ref: z.string().min(1).max(4096),
  /** Where it was when the answer named it, whole. */
  path: z.string().min(1).max(4096),
  projectPath: z.string().min(1).max(4096),
  at: z.number(),
  copy: z.object({ file: z.string().min(1).max(600), sha256: z.string().regex(/^[0-9a-f]{64}$/) }).optional(),
  size: z.number().int().nonnegative().optional(),
  /** The original's modification time when copied: unchanged (with its size), it is not read again. */
  mtimeMs: z.number().optional(),
  /** A Markdown or HTML copy's pieces: the index kept with it (`Deliverables.bundleOf`), and what they took. */
  bundle: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  piecesBytes: z.number().int().nonnegative().optional(),
  why: z.enum(['too-big', 'secret', 'limit', 'budget']).optional(),
  /** The file had a card in the same turn with its copy: that card's row in Entregables, no copy of its own. */
  card: z.string().min(1).max(80).optional(),
});
export type LinkedEntry = z.infer<typeof EntrySchema>;
const FileSchema = z.object({ version: z.literal(1), items: z.array(z.unknown()) });

export interface LinkedDeps {
  home: string;
  deliverables: Deliverables;
  /** The places show_file never shows. */
  forbidden: string[];
  /** A copy that goes (past its days, with its session): to Battuta's trash, as Entregables' own. */
  remove: (abs: string) => Promise<unknown>;
  now?: () => number;
  newId?: () => string;
  /** A file's size, time and kind (tests). */
  info?: (abs: string) => Promise<FileInfo | null>;
  maxFile?: number;
  perTurn?: number;
  looks?: number;
  noted?: number;
  max?: number;
  maxBytes?: number;
}

const keyOf = (e: Pick<LinkedEntry, 'sessionId' | 'msg' | 'ref'>) => `${e.sessionId}\n${e.msg}\n${e.ref}`;
/** One turn to the event loop: a long answer never holds the server while it is read. */
const yieldNow = () => new Promise<void>((r) => setImmediate(r));

export class LinkedCopies {
  private items: LinkedEntry[] = [];
  private chain: Promise<unknown> = Promise.resolve();
  private readonly d: LinkedDeps;
  constructor(d: LinkedDeps) { this.d = d; }

  private get file(): string { return join(this.d.home, LINKED_FILE); }
  private now(): number { return (this.d.now ?? Date.now)(); }

  /** One change at a time, in order: a turn's copies, an expiry, a session deleted. */
  private queued<T>(f: () => Promise<T>): Promise<T> {
    const run = this.chain.then(f, f);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Read from disk; an entry that does not read is left out, a file that does not read is none. */
  async load(): Promise<void> {
    const text = await readTextOrNull(this.file).catch(() => null);
    let raw: unknown = null;
    try { raw = text === null ? null : JSON.parse(text); } catch { /* not JSON: none */ }
    const p = FileSchema.safeParse(raw);
    this.items = p.success ? p.data.items.flatMap((x) => { const e = EntrySchema.safeParse(x); return e.success ? [e.data] : []; }) : [];
  }

  private save(): Promise<void> {
    return writeJsonAtomic(this.file, { version: 1, items: this.items });
  }

  /** What a message of a session named as `ref`: null when it was not kept (not a document, outside, gone then). */
  find(q: { sessionId: string; msg: string; ref: string }): LinkedEntry | null {
    return this.items.find((e) => e.sessionId === q.sessionId && e.msg === q.msg && e.ref === q.ref) ?? null;
  }

  /** An entry by its id (a link's copy in the viewer of Entregables, and its pieces). */
  byId(id: string): LinkedEntry | null {
    return this.items.find((e) => e.id === id) ?? null;
  }

  /** Whether an entry names this index of pieces: what the sweep of Entregables keeps. */
  usesBundle(bundle: string): boolean {
    return this.items.some((e) => e.bundle === bundle);
  }

  /** Whether an entry uses this copy (`<folder>/<name>`): what Entregables never throws away. */
  uses(file: string): boolean {
    return this.items.some((e) => e.copy?.file === file);
  }

  /** Where an entry's copy is on disk; null without one, or in a folder that is not Entregables'. */
  copyPath(e: LinkedEntry): string | null {
    return e.copy ? this.d.deliverables.pathOfCopy(e.copy.file) : null;
  }

  /** The bytes of the copies kept, each file once, and of their pieces, each index once. */
  private bytes(): number {
    const seen = new Map<string, number>();
    for (const e of this.items) {
      if (e.copy) seen.set(e.copy.file, e.size ?? 0);
      // An index once, with the most any entry said it took (one named again adds nothing new: 0).
      if (e.bundle) seen.set(`bundle:${e.bundle}`, Math.max(seen.get(`bundle:${e.bundle}`) ?? 0, e.piecesBytes ?? 0));
    }
    return [...seen.values()].reduce((a, b) => a + b, 0);
  }

  /** An entry in, in place of the one of the same session, message and path, saved at once (a stop never leaves a copy unnamed for long). */
  private async put(e: LinkedEntry): Promise<void> {
    const k = keyOf(e);
    this.items = [e, ...this.items.filter((x) => keyOf(x) !== k)];
    await this.save();
  }

  /**
   * The end of a turn: the files its answers name, resolved from the session's folder of that turn,
   * each kept as said above. How many copies it holds now (new or the same content again). Between
   * messages it lets the server do other work.
   *
   * `cards`: the copies (rows of Entregables) the turn's cards showed. A file one of them showed, of this
   * same session, is not copied again: its entry names that card's row, so the link opens what the card
   * opens, the version shown then, even if the file changed before the turn ended.
   */
  keepTurn(t: { sessionId: string; cwd: string; projectPath: string; messages: readonly { id: string; text: string }[]; cards?: readonly string[] }): Promise<number> {
    return this.queued(async () => {
      const shownRows = (t.cards ?? []).flatMap((id) => { const r = this.d.deliverables.marked().find((x) => x.id === id); return r && r.sessionId === t.sessionId && r.copy ? [r] : []; });
      // Shown more than once in the turn (v1, edited, v2): the last card, the version the turn ended with.
      const cardOf = (path: string) => shownRows.findLast((r) => r.path === path || r.from === path) ?? null;
      const maxFile = this.d.maxFile ?? LINKED_MAX_FILE;
      const perTurn = this.d.perTurn ?? LINKED_PER_TURN;
      const maxLooks = this.d.looks ?? LINKED_LOOKS;
      const maxNoted = this.d.noted ?? LINKED_NOTED;
      const maxBytes = this.d.maxBytes ?? LINKED_MAX_BYTES;
      const info = this.d.info ?? ((abs: string) => fileInfo(abs));
      let kept = 0;
      let looks = 0;
      let noted = 0;
      turn: for (const m of t.messages) {
        if (!m.id) continue;
        await yieldNow();
        const refs = linkRefsOf(m.text);
        await yieldNow();
        for (const ref of refs) {
          if (!linkable(ref)) continue;
          if (looks >= maxLooks) break turn;
          looks++;
          // Where it is now, with show_file's own checks: inside the folder or its project, a file, not forbidden.
          const shown = await showFile({ path: isAbsolute(ref) ? ref : resolve(t.cwd, ref), cwd: t.cwd, projectPath: t.projectPath, forbidden: this.d.forbidden });
          if (!shown.ok) continue;
          const path = join(shown.scope === 'session' ? t.cwd : t.projectPath, shown.path);
          const base = { id: (this.d.newId ?? randomUUID)(), sessionId: t.sessionId, msg: m.id, ref, path, projectPath: t.projectPath, at: this.now() };
          // Shown with a card in this turn: the card's copy, never one of its own (nor counted in the turn's).
          const card = cardOf(path);
          if (card) { await this.put({ ...base, card: card.id }); continue; }
          const note = async (why: NonNullable<LinkedEntry['why']>) => { if (noted < maxNoted) { noted++; await this.put({ ...base, why }); } };
          // The copies kept count, not the files refused (a secret, too big).
          if (kept >= perTurn) { await note('limit'); continue; }
          const now = await info(path);
          if (!now?.regular) continue;
          // Unchanged since a copy was made of it (its size and time): that copy, without reading it again.
          // Not for a document with pieces: a picture of it may have changed while it did not (one that
          // names none, unchanged, still names none).
          const same = this.items.find((e) => e.path === path && e.copy && e.size === now.size && e.mtimeMs === now.mtimeMs && !(bundleKindOf(path) && e.bundle));
          const samePath = same ? this.copyPath(same) : null;
          if (same?.copy && samePath && (await fileExists(samePath))) {
            await this.put({ ...base, copy: same.copy, size: now.size, mtimeMs: now.mtimeMs });
            kept++;
            continue;
          }
          if (now.size > maxFile) { await note('too-big'); continue; }
          if (this.bytes() + now.size > maxBytes) { await note('budget'); continue; }
          const out = await this.d.deliverables.keepOutside({
            path, cwd: t.cwd, projectPath: t.projectPath, maxFile, room: maxBytes - this.bytes(),
            held: (file) => this.uses(file),
            reuse: (sha, folder) => this.items.find((e) => e.copy?.sha256 === sha && e.copy.file.startsWith(`${folder}/`))?.copy?.file ?? null,
          }).catch((e: unknown) => { console.error('linked copies:', e); return null; });
          if (!out) continue;
          if ('refused' in out) { await note(out.refused); continue; }
          await this.put({ ...base, copy: { file: out.file, sha256: out.sha256 }, size: out.size, mtimeMs: now.mtimeMs, ...(out.bundle ? { bundle: out.bundle, piecesBytes: out.piecesBytes ?? 0 } : {}) });
          kept++;
        }
      }
      // Past the most kept: the oldest go, as if past their days.
      const max = this.d.max ?? LINKED_MAX;
      if (this.items.length > max) {
        const out = this.items.slice(max);
        this.items = this.items.slice(0, max);
        await this.drop(out);
        await this.save();
      }
      return kept;
    });
  }

  /** Entries older than `days` (clamped as Historial clamps them): they go, and their copies unless another entry or Entregables uses them. How many went. */
  expire(o: { days: number }): Promise<number> {
    return this.queued(async () => {
      if (!Number.isFinite(o.days)) return 0;
      const days = Math.min(MAX_HISTORY_DAYS, Math.max(1, Math.floor(o.days)));
      const limit = this.now() - days * 86_400_000;
      return this.without((e) => e.at < limit);
    });
  }

  /** A session deleted (also with its project): its entries go, and their copies unless another entry or Entregables uses them. */
  forget(sessionId: string): Promise<number> {
    return this.queued(() => this.without((e) => e.sessionId === sessionId));
  }

  private async without(goes: (e: LinkedEntry) => boolean): Promise<number> {
    const out = this.items.filter(goes);
    if (!out.length) return 0;
    this.items = this.items.filter((e) => !goes(e));
    await this.save();
    await this.drop(out);
    return out.length;
  }

  /** The copies of entries that went, when nobody else uses them: to the trash. A failure leaves the file. */
  private async drop(out: readonly LinkedEntry[]): Promise<void> {
    for (const file of new Set(out.flatMap((e) => (e.copy ? [e.copy.file] : [])))) {
      if (this.uses(file) || this.d.deliverables.holdsFile(file)) continue;
      const abs = this.d.deliverables.pathOfCopy(file);
      if (!abs || !(await fileExists(abs))) continue;
      await this.d.remove(abs).catch((e: unknown) => console.error('linked copies: could not remove a copy:', e));
    }
  }
}

/**
 * What the answers of each session's turn say, by message, read at its end (`take` on `result`):
 * the main conversation only, never a message an agent tells again on resuming (`replay`), never one
 * without an id. A turn that ends without a result (the process closed) leaves nothing behind.
 */
export class TurnTexts {
  private readonly by = new Map<string, { id: string; text: string }[]>();
  /** The tool calls of the turn going on, as the chat reads them (`shownFileOf`): its cards. */
  private readonly calls = new Map<string, Map<string, Extract<ChatItem, { kind: 'tool' }>>>();
  /** The copies (rows of Entregables) the turn's cards showed, by the `copy:` line of their answer. */
  private readonly cards = new Map<string, string[]>();
  /** The messages of a turn that just ended, with the copies its cards showed; or null. */
  observe(sessionId: string, e: EngineEvent): { messages: { id: string; text: string }[]; cards: string[] } | null {
    if (e.type === 'assistant') {
      if (e.replay) return null;
      const calls = this.calls.get(sessionId) ?? new Map<string, Extract<ChatItem, { kind: 'tool' }>>();
      for (const b of e.blocks) if (b.kind === 'tool_use' && calls.size < 500) calls.set(b.id, { kind: 'tool', id: b.id, name: b.name, input: b.input, running: true });
      this.calls.set(sessionId, calls);
      if (e.parentToolUseId || !e.messageId) return null;
      const text = e.blocks.flatMap((b) => (b.kind === 'text' && b.text.trim() ? [b.text] : [])).join('\n');
      const said = this.by.get(sessionId) ?? [];
      if (text && said.length < 200) this.by.set(sessionId, [...said, { id: e.messageId, text: text.slice(0, 200_000) }]);
      return null;
    }
    if (e.type === 'tool-update') {
      // A call another assistant's translator names as Battuta's (OpenCode), as the chat renames it.
      const c = this.calls.get(sessionId)?.get(e.toolUseId);
      if (c) this.calls.get(sessionId)!.set(e.toolUseId, { ...c, ...(e.name ? { name: e.name } : {}), ...(e.input !== undefined ? { input: e.input } : {}) });
      return null;
    }
    if (e.type === 'tool-result') {
      const c = this.calls.get(sessionId)?.get(e.toolUseId);
      if (!c) return null;
      this.calls.get(sessionId)!.delete(e.toolUseId);
      const copyId = shownFileOf({ ...c, running: false, result: { text: e.text, isError: e.isError } })?.copyId;
      const cards = this.cards.get(sessionId) ?? [];
      if (copyId && cards.length < 200) this.cards.set(sessionId, [...cards, copyId]);
      return null;
    }
    if (e.type === 'result') {
      const said = this.by.get(sessionId) ?? null;
      const cards = this.cards.get(sessionId) ?? [];
      this.forget(sessionId);
      return said?.length ? { messages: said, cards } : null;
    }
    if (e.type === 'closed') this.forget(sessionId);
    return null;
  }

  private forget(sessionId: string): void {
    this.by.delete(sessionId);
    this.calls.delete(sessionId);
    this.cards.delete(sessionId);
  }
}
