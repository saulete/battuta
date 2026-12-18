import type { MailNoticeBatch, MailNoticeLevel } from '../../shared/mail.ts';

/**
 * The notices of new mail: never a session notification and never another system of its own. The
 * classifier hands each new message here; this piece decides, per account, whether it announces
 * anything, and gathers a burst into one notice. It only words what the page cannot: the notice
 * that goes to the system when no tab listens.
 *
 * Nothing here reads a body: the sender, the subject and the count are all a notice carries.
 */
export interface MailNoticeItem {
  account: string;
  /** The message whose thread a click opens. */
  message: string;
  from: string;
  subject: string;
  important: boolean;
  at: number;
}

/** Quiet time after the last one, and the longest a burst waits from its first. */
const GAP_MS = 8_000;
const MAX_MS = 60_000;

export interface MailNoticesDeps {
  /** What one account announces now; `important` when it has no opinion. */
  level: (account: string) => MailNoticeLevel;
  /** The event the tabs show (one per burst). */
  publish: (type: 'mail-notices', data: MailNoticeBatch) => void;
  /** The system's own notification, for when no tab listens. */
  notify?: (title: string, body: string) => void;
  /** Whether a tab listens now: then the page words and shows its own. */
  hasTabs?: () => boolean;
  /** A text in the person's language, for a notice with no page to word it. */
  text?: (key: 'mail.noticeManyImportant' | 'mail.noticeManyNew', vars: { n: string }) => string;
  now?: () => number;
  /** A timer that can be cancelled; tests bring their own. */
  schedule?: (fn: () => void, ms: number) => () => void;
  /** Tests: the two windows, in milliseconds. */
  gapMs?: number;
  maxMs?: number;
  log?: (line: string) => void;
}

interface Burst {
  items: MailNoticeItem[];
  first: number;
  /** The quiet timer now running, and the time it was set for. */
  cancel: (() => void) | null;
  due: number;
}

export class MailNotices {
  private readonly d: MailNoticesDeps;
  private readonly bursts = new Map<string, Burst>();

  constructor(d: MailNoticesDeps) { this.d = d; }

  /** One new message: the level says whether it is announced, and its account's burst gathers it. */
  add(item: MailNoticeItem): void {
    const level = this.d.level(item.account);
    if (level === 'none') return;
    if (level === 'important' && !item.important) return;
    const now = this.now();
    let burst = this.bursts.get(item.account);
    if (!burst) {
      burst = { items: [], first: now, cancel: null, due: 0 };
      this.bursts.set(item.account, burst);
    }
    burst.items.push(item);
    // The next flush follows the last message, but a stream that never stops is cut at the window.
    const at = Math.min(now + this.gap(), burst.first + this.max());
    if (burst.cancel) burst.cancel();
    burst.due = Math.max(now, at);
    burst.cancel = this.timer(() => this.flush(item.account), Math.max(0, burst.due - now));
  }

  /** Sends what an account has waiting now (the window ended, or the service stops). */
  flush(account?: string): void {
    const accounts = account === undefined ? [...this.bursts.keys()] : [account];
    for (const id of accounts) {
      const burst = this.bursts.get(id);
      if (!burst) continue;
      burst.cancel?.();
      this.bursts.delete(id);
      if (!burst.items.length) continue;
      try {
        this.deliver(id, burst.items);
      } catch (e) {
        this.d.log?.(`mail notices: the notice could not be delivered (${e instanceof Error ? e.message : String(e)})`);
      }
    }
  }

  /** Every burst goes out before a stop: a restart does not repeat it, and it is not lost either. */
  stop(): void { this.flush(); }

  private deliver(account: string, items: MailNoticeItem[]): void {
    const newest = items[items.length - 1]!;
    const kind: MailNoticeBatch['kind'] = this.d.level(account) === 'all' ? 'new' : 'important';
    const batch: MailNoticeBatch = {
      account, kind, count: items.length,
      from: newest.from, subject: newest.subject, message: newest.message, at: this.now(),
    };
    if (this.d.hasTabs?.() === true || !this.d.notify) {
      this.d.publish('mail-notices', batch);
      return;
    }
    const text = this.d.text;
    const title = items.length === 1
      ? newest.from || newest.subject || text?.('mail.noticeManyNew', { n: '1' }) || ''
      : text?.(kind === 'important' ? 'mail.noticeManyImportant' : 'mail.noticeManyNew', { n: String(items.length) }) ?? String(items.length);
    const body = items.length === 1 ? (newest.from ? newest.subject : '') : [newest.from, newest.subject].filter(Boolean).join(' — ');
    this.d.notify(title, body);
  }

  private now(): number { return (this.d.now ?? Date.now)(); }
  private gap(): number { return this.d.gapMs ?? GAP_MS; }
  private max(): number { return Math.max(this.gap(), this.d.maxMs ?? MAX_MS); }
  private timer(fn: () => void, ms: number): () => void {
    if (this.d.schedule) return this.d.schedule(fn, ms);
    const t = setTimeout(fn, ms);
    t.unref?.();
    return () => clearTimeout(t);
  }
}
