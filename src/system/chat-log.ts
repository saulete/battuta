import { constants } from 'node:fs';
import { open, lstat, mkdir, readFile, readdir, rm, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { writeTextAtomic } from './store.ts';
import type { ChatInput } from '../shared/chat.ts';

/**
 * Battuta's own record of the chat of a session whose assistant keeps no files Battuta can read (an
 * ACP agent): one line per chat entry, `{ v: 1, at, e }`, with `e` the chat input as the
 * page draws it. A sleeping session shows its chat from here, without starting anything.
 *
 * In each person's data folder (`chats/<session id>.jsonl`), the owner's alone (file 0600, folder
 * 0700), never through a link. Writes go one after another per session, and the cut of a file over
 * its limit goes behind them in the same queue, written aside and renamed. A write that fails is told
 * and never stops nor slows the chat.
 */
export interface ChatLogEntry { at: number; e: ChatInput; cut?: true }
export interface ChatLogRead { entries: ChatLogEntry[]; /** Its oldest part was cut away (a very long conversation). */ cut: boolean; lastAt: number | null }

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Where a link is never followed (none on Windows, where Battuta's folder is the user's alone). */
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
/** The longest text kept whole in a line over its limit. */
const TEXT_KEEP = 2_000;

export class ChatLog {
  private readonly dir: string;
  private readonly maxLine: number;
  private readonly maxFile: number;
  private readonly keep: number;
  private readonly onError: (e: unknown) => void;
  private readonly queues = new Map<string, Promise<void>>();
  private readonly sizes = new Map<string, number>();

  constructor(o: { dir: string; maxLine?: number; maxFile?: number; keep?: number; onError?: (e: unknown) => void }) {
    this.dir = o.dir;
    this.maxLine = o.maxLine ?? 256 * 1024;
    this.maxFile = o.maxFile ?? 20 * 1024 * 1024;
    this.keep = o.keep ?? 10 * 1024 * 1024;
    this.onError = o.onError ?? ((e) => console.error('chat log:', e instanceof Error ? e.message : e));
  }

  private file(id: string): string | null {
    return SESSION_ID.test(id) ? join(this.dir, `${id}.jsonl`) : null;
  }

  /** Runs `job` after everything queued for that session; a failure is told and the queue goes on. */
  private queue(id: string, job: () => Promise<void>): Promise<void> {
    const next = (this.queues.get(id) ?? Promise.resolve()).then(job).catch((e: unknown) => this.onError(e));
    this.queues.set(id, next);
    void next.finally(() => { if (this.queues.get(id) === next) this.queues.delete(id); });
    return next;
  }

  /** Adds an entry at the end, in its turn; returns at once. */
  append(id: string, at: number, e: ChatInput): void {
    const file = this.file(id);
    if (!file) { this.onError(new Error(`chat log: not a session id: ${id.slice(0, 60)}`)); return; }
    void this.queue(id, async () => {
      const line = this.line(at, e);
      if (line === null) throw new Error(`chat log: an entry of ${id} too big to keep, even cut`);
      await this.ownFolder();
      // Looked at before it is opened too (Windows has no «do not follow»): a link is never written through.
      const before = await lstat(file).catch((err: NodeJS.ErrnoException) => { if (err.code === 'ENOENT') return null; throw err; });
      if (before && (before.isSymbolicLink() || !before.isFile())) throw new Error(`chat log: ${id} is not a plain file`);
      const fh = await open(file, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | NOFOLLOW, 0o600);
      try {
        const st = await fh.stat();
        if (!st.isFile() || st.nlink > 1) throw new Error(`chat log: ${id} is not a plain file`);
        // A line left half written (a power cut) is closed first, so this one is not lost with it.
        let lead = '';
        if (st.size > 0) {
          const last = Buffer.alloc(1);
          await fh.read(last, 0, 1, st.size - 1);
          if (last[0] !== 0x0a) lead = '\n';
        }
        await fh.write(lead + line);
        this.sizes.set(id, st.size + Buffer.byteLength(lead + line));
      } finally { await fh.close(); }
      if ((this.sizes.get(id) ?? 0) > this.maxFile) await this.cut(id, file);
    });
  }

  /** One line, under its limit: long texts cut to their start when it is over, null when still too big. */
  private line(at: number, e: ChatInput): string | null {
    const whole = `${JSON.stringify({ v: 1, at, e })}\n`;
    if (Buffer.byteLength(whole) <= this.maxLine) return whole;
    const shrunk = `${JSON.stringify({ v: 1, at, cut: true, e: shorten(e) })}\n`;
    return Buffer.byteLength(shrunk) <= this.maxLine ? shrunk : null;
  }

  /** The file over its limit: its last whole lines, written aside and renamed over it. */
  private async cut(id: string, file: string): Promise<void> {
    const text = await readFile(file, 'utf8');
    const lines = text.split('\n').filter(Boolean);
    const kept: string[] = [];
    let size = 0;
    for (let i = lines.length - 1; i >= 0; i--) {
      const n = Buffer.byteLength(lines[i]!) + 1;
      if (size + n > this.keep) break;
      kept.unshift(lines[i]!);
      size += n;
    }
    const body = `${JSON.stringify({ v: 1, cut: true })}\n${kept.map((l) => `${l}\n`).join('')}`;
    await writeTextAtomic(file, body, { mode: 0o600 });
    this.sizes.set(id, Buffer.byteLength(body));
  }

  private async ownFolder(): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const st = await lstat(this.dir);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('chat log: its folder is not a plain folder');
    if (process.platform !== 'win32' && (st.mode & 0o777) !== 0o700) await chmod(this.dir, 0o700);
  }

  /** Waits for what is queued (one session, or all). */
  async flush(id?: string): Promise<void> {
    if (id !== undefined) { await this.queues.get(id); return; }
    await Promise.all([...this.queues.values()]);
  }

  /** The session's record after what is queued, or null when it has none (or it is not a plain file). */
  async read(id: string): Promise<ChatLogRead | null> {
    const file = this.file(id);
    if (!file) return null;
    await this.flush(id);
    const st = await lstat(file).catch(() => null);
    if (!st || !st.isFile() || st.isSymbolicLink() || st.nlink > 1) return null;
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text === null) return null;
    const entries: ChatLogEntry[] = [];
    let cut = false;
    for (const l of text.split('\n')) {
      if (!l) continue;
      // A line cut short (a power cut while appending) is skipped.
      let x: { v?: unknown; at?: unknown; e?: unknown; cut?: unknown };
      try { x = JSON.parse(l) as typeof x; } catch { continue; }
      if (x.v !== 1) continue;
      if (x.e === undefined) { if (x.cut === true) cut = true; continue; }
      if (typeof x.at !== 'number' || !x.e || typeof x.e !== 'object' || typeof (x.e as { type?: unknown }).type !== 'string') continue;
      entries.push({ at: x.at, e: x.e as ChatInput, ...(x.cut === true ? { cut: true as const } : {}) });
    }
    let lastAt: number | null = null;
    for (const x of entries) if (lastAt === null || x.at > lastAt) lastAt = x.at;
    return { entries, cut, lastAt };
  }

  /** Removes the session's record after what is queued for it. */
  remove(id: string): Promise<void> {
    const file = this.file(id);
    if (!file) return Promise.resolve();
    return this.queue(id, async () => { await rm(file, { force: true }); this.sizes.delete(id); });
  }

  /**
   * At start: the records of sessions that are no longer there go, and what a cut cut short left aside
   * for them. Returns how many records went.
   */
  async prune(keep: (id: string) => boolean): Promise<number> {
    const names = await readdir(this.dir).catch(() => [] as string[]);
    let n = 0;
    for (const name of names) {
      const aside = /^\.([0-9a-f-]{36})\.jsonl\.[0-9a-f]+\.tmp$/i.exec(name);
      if (aside) {
        if (SESSION_ID.test(aside[1]!) && !keep(aside[1]!)) await rm(join(this.dir, name), { force: true }).catch((e: unknown) => this.onError(e));
        continue;
      }
      const id = name.endsWith('.jsonl') ? name.slice(0, -'.jsonl'.length) : '';
      if (!SESSION_ID.test(id) || keep(id)) continue;
      const file = join(this.dir, name);
      await this.queue(id, async () => { await rm(file, { force: true }); this.sizes.delete(id); });
      if (!(await lstat(file).catch(() => null))) n++;
    }
    return n;
  }
}

/** Every long text cut to its start: the entry keeps its shape and what a card needs to draw. */
function shorten(v: unknown): unknown {
  if (typeof v === 'string') return v.length > TEXT_KEEP ? v.slice(0, TEXT_KEEP) : v;
  if (Array.isArray(v)) return v.map(shorten);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shorten(x)]));
  return v;
}
