import type { Actor } from '../../access.ts';
import type { ParsedMail } from '../../../shared/mail.ts';
import type { MailActions } from '../actions.ts';
import type { MailDraftRecord, MailDrafts } from '../drafts.ts';
import { adopt, appendDraft, draftsFolder, removeOwnDraft, type DraftPlace } from './box.ts';
import { readDrafts } from './read.ts';

/**
 * Every draft lives in the account's Drafts folder; this keeps Battuta's copy and the folder the same.
 * One queue per account runs everything on it, one job after another: a save never crosses a removal
 * or a read of the same folder. A job reads the draft as it is when it runs, so many saves in a row
 * are one upload of the newest text.
 *
 * - A pending draft with a change goes up as a new version (`APPEND`, `\Seen \Draft`); then the version
 *   before is taken out, only if it is exactly the one Battuta saved (box.ts says how).
 * - A draft sent, dropped or left behind by its thread is taken out of the folder; until that works it
 *   stays `cleanup` and is tried again at the next start or read. Two stay (`keptInAccount`): one
 *   written elsewhere with attachments, never uploaded nor replaced, until the person discards it; and
 *   an edited one left behind by its thread, stale only in Battuta.
 * - `sending` and `unknown` are never touched: what may have gone out stays as it is.
 * - A server with no Drafts folder gets «Drafts» (said once on the drafts list); one that refuses
 *   leaves the draft `local`, only in Battuta, tried again at each save and start.
 *
 * Nothing here sends: the person's «Enviar» is in `reply.ts` and goes through the send gate.
 */
export interface MailAccountDraftsDeps {
  drafts: MailDrafts;
  actions: Pick<MailActions, 'withDrafts'>;
  /** The account ids, for the work a start resumes. */
  accounts: () => string[];
  /** The draft as a whole message for the folder, with a new Message-ID for this version. */
  compose: (draft: MailDraftRecord) => Promise<{ raw: string; messageId: string }>;
  parse: (raw: Buffer) => Promise<ParsedMail>;
  source?: (account: string, messageId: string) => Promise<{ id: string; thread: string } | null>;
  /** The person whose drafts these are: the mailbox's permission is asked for them. */
  personId: string;
  /** Whether a draft's own files are the ones a copy of it in the account shows (name and size). */
  sameFiles?: (account: string, files: string[], attachments: import('../../../shared/mail.ts').MailAttachment[]) => Promise<boolean>;
  /** A draft changed in Battuta's copy: its id (the screens read the list again). */
  changed?: (id: string) => void;
  log?: (line: string) => void;
  now?: () => number;
  /** The least time between two reads of one account's folder (30 s). */
  readGapMs?: number;
  /** A draft read from the account over this size is not read in (10 MB). */
  maxBytes?: number;
}

/** Closed states: the draft is taken out of the folder. */
const CLOSED = new Set(['sent', 'taken', 'ignored', 'discarded', 'stale']);
/** Uploads of one draft in one job: a save that keeps arriving does not hold the queue. */
const ROUNDS = 3;

export class MailAccountDrafts {
  private readonly d: MailAccountDraftsDeps;
  private readonly now: () => number;
  private readonly chains = new Map<string, Promise<void>>();
  /** Drafts queued and not started, per account: a second push of one waits for the same job. */
  private readonly queued = new Map<string, Set<string>>();
  private readonly lastRead = new Map<string, number>();
  private created: Array<{ account: string; folder: string }> = [];
  private stopped = false;

  constructor(d: MailAccountDraftsDeps) {
    this.d = d;
    this.now = d.now ?? Date.now;
  }

  /**
   * After a start: the migration of the drafts from before (the automatic ones still pending go
   * up), and what an earlier run left: drafts on their way, kept only here, or still to be taken out.
   */
  async start(): Promise<void> {
    this.stopped = false;
    const migrated = await this.d.drafts.migrate();
    if (migrated) this.d.log?.(`mail drafts: ${migrated} from before now follow the account`);
    for (const account of this.d.accounts()) {
      for (const row of await this.d.drafts.followedOf(account)) {
        if (row.state === 'sending' || row.state === 'unknown') continue;
        if (row.state === 'pending' && row.sync === 'saved' && row.savedAt <= row.uploadedAt && !row.intentId) continue;
        void this.push(row.id);
      }
    }
  }

  /** The draft changed (written, edited, sent or dropped): the account follows, in its queue. */
  async push(id: string): Promise<void> {
    if (this.stopped) return;
    const row = await this.d.drafts.get(id).catch(() => null);
    if (!row) return;
    const waiting = this.queued.get(row.account) ?? new Set<string>();
    this.queued.set(row.account, waiting);
    if (waiting.has(id)) return await this.chains.get(row.account);
    waiting.add(id);
    return await this.queue(row.account, async () => {
      waiting.delete(id);
      await this.follow(id);
    });
  }

  /** Reads the account's folder (at most every 30 s unless `force`); resolves when it is read. */
  async read(account: string, force = false): Promise<void> {
    if (this.stopped) return;
    const last = this.lastRead.get(account) ?? 0;
    if (!force && this.now() - last < (this.d.readGapMs ?? 30_000)) return;
    this.lastRead.set(account, this.now());
    await this.queue(account, async () => {
      const changed = await this.d.actions.withDrafts(account, this.person(), 'see', (client) => readDrafts(client, account, {
        drafts: this.d.drafts, parse: this.d.parse, now: this.now, maxBytes: this.d.maxBytes ?? 10 * 1024 * 1024,
        ...(this.d.source ? { source: this.d.source } : {}),
        ...(this.d.sameFiles ? { sameFiles: this.d.sameFiles } : {}),
      }));
      for (const id of changed) this.d.changed?.(id);
      // A version taken out elsewhere while a newer text waited here goes up now, and what a failed
      // removal left is tried again.
      const again = new Set([...changed, ...(await this.d.drafts.toClean(account)).map((r) => r.id)]);
      for (const id of again) void this.push(id);
    });
  }

  /** The accounts where Battuta made the Drafts folder since the last call, once. */
  takeCreated(): Array<{ account: string; folder: string }> {
    const out = this.created;
    this.created = [];
    return out;
  }

  /** Waits for every queue; nothing new starts. */
  async stop(): Promise<void> {
    this.stopped = true;
    while (this.chains.size) await Promise.allSettled([...this.chains.values()]);
  }

  /** Waits for the queue of one account (tests and the account's removal). */
  async settled(account?: string): Promise<void> {
    const runs = account ? [this.chains.get(account)] : [...this.chains.values()];
    await Promise.allSettled(runs.filter(Boolean));
  }

  private queue(account: string, job: () => Promise<void>): Promise<void> {
    const prev = this.chains.get(account) ?? Promise.resolve();
    const run = prev.then(async () => { if (!this.stopped) await job(); })
      .catch((e: unknown) => this.d.log?.(`mail drafts ${account}: ${e instanceof Error ? e.message : String(e)}`));
    this.chains.set(account, run);
    void run.finally(() => { if (this.chains.get(account) === run) this.chains.delete(account); });
    return run;
  }

  /** What one draft needs now, read as it is: go up, be taken out, or nothing. */
  private async follow(id: string): Promise<void> {
    for (let round = 0; round < ROUNDS; round++) {
      const row = await this.d.drafts.get(id);
      if (!row || row.state === 'sending' || row.state === 'unknown') return;
      if (CLOSED.has(row.state) || row.state === 'gone') {
        if (keptInAccount(row)) return;
        if (row.uid > 0 || row.intentId) await this.clean(row);
        else if (row.sync !== null) await this.d.drafts.update(id, { sync: null });
        return;
      }
      // Written elsewhere with attachments: never uploaded nor replaced, it would lose them.
      if (row.attachments) return;
      const dirty = row.sync === 'pending' || row.sync === 'local' || row.savedAt > row.uploadedAt || !!row.intentId;
      if (row.state !== 'pending' || !dirty) return;
      if (!(await this.upload(row))) return;
    }
  }

  /** One new version of a pending draft in the folder, and the one before it out. */
  private async upload(row: MailDraftRecord): Promise<boolean> {
    return await this.d.actions.withDrafts(row.account, this.person(), row.uid > 0 ? 'change' : 'add', async (client, trash) => {
      const box = await draftsFolder(client, true);
      if (!box) {
        if (row.sync !== 'local') this.d.log?.(`mail drafts ${row.account}: no Drafts folder, and the server would not make one`);
        await this.d.drafts.update(row.id, { sync: 'local' });
        this.d.changed?.(row.id);
        return false;
      }
      if (box.created) {
        this.created.push({ account: row.account, folder: box.folder });
        this.d.log?.(`mail drafts ${row.account}: made the folder ${box.folder}`);
      }
      // A restart between an APPEND and writing its UID: that copy is adopted, not appended again.
      let place: DraftPlace | null = row.intentId ? await adopt(client, box.folder, row.intentId, row.intentAt) : null;
      let messageId = row.intentId;
      let version = row.intentSaved;
      if (!place) {
        const composed = await this.d.compose(row);
        const at = this.now();
        messageId = composed.messageId;
        version = row.savedAt;
        await this.d.drafts.update(row.id, { intentId: messageId, intentAt: at, intentSaved: version });
        place = await appendDraft(client, box.folder, composed.raw, messageId, at);
        // The server took it and did not say where: the next job adopts it by its Message-ID.
        if (!place) throw new Error('the saved draft could not be found again');
      }
      // The version before: only the exact one Battuta saved. Gone or changed elsewhere, it stays.
      if (row.uid > 0 && row.folder && row.remoteId) {
        await removeOwnDraft(client, { folder: row.folder, uidValidity: row.uidValidity, uid: row.uid }, row.remoteId, trash);
      }
      // Read again: the person may have typed, sent or dropped it while this version went up.
      const now = await this.d.drafts.get(row.id);
      const state = now?.state ?? 'discarded';
      await this.d.drafts.update(row.id, {
        folder: place.folder, uidValidity: place.uidValidity, uid: place.uid, remoteId: messageId,
        intentId: null, intentAt: 0, intentSaved: 0, uploadedAt: version,
        sync: state === 'pending' ? (now!.savedAt > version ? 'pending' : 'saved') : CLOSED.has(state) || state === 'gone' ? 'cleanup' : 'saved',
      });
      this.d.changed?.(row.id);
      return true;
    });
  }

  /** Takes a sent or dropped draft out of the folder; a failure leaves it `cleanup` for later. */
  private async clean(row: MailDraftRecord): Promise<void> {
    if (row.sync !== 'cleanup') await this.d.drafts.update(row.id, { sync: 'cleanup' });
    // A draft written in another program that the person discards goes to the Trash, not to UID EXPUNGE.
    const toTrash = row.state === 'discarded' && row.by === 'account';
    await this.d.actions.withDrafts(row.account, this.person(), 'change', async (client, trash) => {
      if (row.uid > 0 && row.folder && row.remoteId) {
        await removeOwnDraft(client, { folder: row.folder, uidValidity: row.uidValidity, uid: row.uid }, row.remoteId, trash, toTrash);
      }
      if (row.intentId) {
        const box = await draftsFolder(client, false);
        const place = box ? await adopt(client, box.folder, row.intentId, row.intentAt) : null;
        if (place) await removeOwnDraft(client, place, row.intentId, trash, toTrash);
      }
    });
    await this.d.drafts.update(row.id, { sync: null, uid: 0, intentId: null, intentAt: 0, intentSaved: 0 });
    this.d.changed?.(row.id);
  }

  private person(): Actor { return { kind: 'person', id: this.d.personId }; }
}

/**
 * A closed draft whose copy stays in the account, because only the person may drop what they wrote:
 * one with attachments, unless they discarded it; and an edited one (here or in another program) left
 * behind by its thread, which is stale only in Battuta. «Lo contesto yo» and «Ignorar» are theirs, so
 * those still take it out. The row keeps its place, so reading the folder does not import it again.
 */
function keptInAccount(row: MailDraftRecord): boolean {
  if (row.attachments) return row.state !== 'discarded';
  return row.state === 'stale' && row.edited === true;
}
