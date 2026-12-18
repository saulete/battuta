/**
 * The mail's classification: one model pass at a time, the timer that brings the next one, «Clasificarlos
 * ahora», «Reintentar» after a failure, and the one-time offer for the mail that was already there
 * before connecting.
 */
import type { MailClassifier, MailClassifyResult } from '../classify.ts';
import { isSentFolder, normalizeAddress, ownAddresses } from '../rules.ts';
import type { MailIo } from './deps.ts';

/** What only the classification reads of the service: it changes when the store opens or stops. */
export interface MailClassificationNeeds {
  classifier(): MailClassifier | null;
}

/**
 * The one-time offer for the mail that was already in a first window before this version: only
 * rows that would go to the model as new are marked, with no category, classification, notice or
 * model call. The marker in `mail.json` keeps it from repeating.
 */
export async function backfillPreconnect(io: MailIo): Promise<number> {
  const store = io.store;
  if (!store?.isOpen()) return 0;
  if (io.accounts.classify().preconnectMigrated) return 0;
  let marked = 0;
  for (const account of io.accounts.accounts()) {
    const own = ownAddresses(account);
    const sentName = account.sentFolder?.trim().toLowerCase();
    // Only the inbox is the mail the model would be asked about: the other folders are mail to read.
    const catalogue = await store.folders(account.id).catch(() => []);
    const inboxes = catalogue.filter((f) => f.role === 'inbox').map((f) => f.name);
    const folders = inboxes.length ? inboxes : ['INBOX'];
    for (const folder of folders) {
      const state = await store.state(account.id, folder);
      if (!state?.baselineAt) continue;
      const sent = isSentFolder(folder) || (!!sentName && folder.trim().toLowerCase() === sentName);
      const items = await store.firstWindow(account.id, folder, state.baselineAt);
      const updates: Array<{
        message: string; mark: string | null;
        data: { preconnect?: boolean; sentFolder?: boolean; textLength?: number };
      }> = [];
      for (const { message, mark } of items) {
        const d = message.data;
        if (sent || d.origin === 'sent' || d.sentFolder === true) {
          updates.push({ message: message.id, mark: mark?.id ?? null, data: { preconnect: false, sentFolder: true } });
          continue;
        }
        if (!mark) continue;
        const m = mark.data;
        if (d.origin === 'import') continue;
        if (m.category !== 'normal' || m.important === true || m.classify !== 'skipped') continue;
        if (m.manual === true || (typeof m.manualLabel === 'string' && !!m.manualLabel)) continue;
        const from = normalizeAddress(String(d.from ?? ''));
        if (from && own.has(from)) continue;
        updates.push({
          message: message.id,
          mark: mark.id,
          data: {
            preconnect: true,
            sentFolder: false,
            textLength: Math.min(String(d.text ?? '').length, 4_000),
          },
        });
        marked++;
      }
      if (updates.length) await store.markFirstWindow(updates);
    }
  }
  await io.accounts.setClassify({ preconnectMigrated: true });
  return marked;
}

/** The pass in flight, its abort, its timer and the pass asked for while it ran: memory only. */
export class MailClassification {
  private readonly io: MailIo;
  private readonly needs: MailClassificationNeeds;
  private classifyController: AbortController | null = null;
  private classifyTask: Promise<MailClassifyResult | null> | null = null;
  private classifyTimer: NodeJS.Timeout | null = null;
  /** A pass arrived while one was running: it gets its own run as soon as this one ends. */
  private classifyAgain = false;

  constructor(io: MailIo, needs: MailClassificationNeeds) {
    this.io = io;
    this.needs = needs;
  }

  /** One classification pass now; with no model or criteria it only marks the pending as skipped. */
  classifyNow(): Promise<MailClassifyResult | null> {
    // Open the store first without changing the promise the caller gets when work is already running.
    if (this.io.started() && !this.io.prepared()) return this.io.ensureStore().then(() => this.classifyNow());
    const classifier = this.needs.classifier();
    if (!classifier) return Promise.resolve(null);
    if (this.classifyTask) {
      this.classifyAgain = true;
      return this.classifyTask;
    }
    this.classifyController ??= new AbortController();
    const task = classifier.run(this.classifyController.signal).then((r) => {
      if (r.retryAt && this.io.started()) this.scheduleClassify(r.retryAt);
      // A mark moved to important, review or the budget line is a row the list has to show.
      if (r.done > 0 || r.skipped > 0) this.io.d.publish?.('mail', {});
      return r;
    }).catch((e: unknown) => {
      this.io.d.log?.(`mail classify: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }).finally(() => {
      if (this.classifyTask === task) this.classifyTask = null;
      if (this.classifyAgain && this.io.started()) {
        this.classifyAgain = false;
        this.startClassification();
      }
    });
    this.classifyTask = task;
    return task;
  }

  /** «Clasificarlos ahora»: puts the old Normal mail in the queue and starts the model. */
  async classifyPrevious(): Promise<{ queued: number }> {
    await this.io.ensureStore();
    if (!this.io.store?.isOpen() || !this.io.accounts.classify().model || !this.io.accounts.criteria().trim()) return { queued: 0 };
    const queued = await this.io.store.preparePrevious();
    if (queued) {
      this.io.d.publish?.('mail', {});
      this.startClassification();
    }
    return { queued };
  }

  /** «Reintentar» after a model, key or price failure: the block's failed rows go back to the queue. */
  async retryReview(): Promise<{ queued: number }> {
    await this.io.ensureStore();
    if (!this.io.store?.isOpen() || !this.io.accounts.classify().model || !this.io.accounts.criteria().trim()) return { queued: 0 };
    const queued = await this.io.store.retryReview();
    if (queued) {
      this.io.d.publish?.('mail', {});
      this.startClassification();
    }
    return { queued };
  }

  /** A pass after new mail: it joins the one running, or starts one; never while the module is off. */
  startClassification(): void {
    if (!this.io.started()) return;
    if (this.classifyTask) {
      this.classifyAgain = true;
      return;
    }
    void this.classifyNow();
  }

  private scheduleClassify(at: number): void {
    if (!this.io.started()) return;
    if (this.classifyTimer) clearTimeout(this.classifyTimer);
    const wait = Math.max(1_000, at - (this.io.d.now ?? Date.now)());
    this.classifyTimer = setTimeout(() => {
      this.classifyTimer = null;
      this.startClassification();
    }, wait);
    this.classifyTimer.unref?.();
  }

  /** The store opened: the passes get a fresh abort. */
  open(): void {
    this.classifyController = new AbortController();
  }

  /** Stopping, first step: the pass in flight is aborted, and the caller waits for what this returns. */
  abort(): Promise<MailClassifyResult | null> | null {
    this.classifyController?.abort();
    return this.classifyTask;
  }

  /** Stopping, after the pass ended: the timer goes and nothing is left for the next start. */
  clear(): void {
    if (this.classifyTimer) clearTimeout(this.classifyTimer);
    this.classifyController = null;
    this.classifyTask = null;
    this.classifyTimer = null;
    this.classifyAgain = false;
  }
}
