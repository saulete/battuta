import type { ParsedMail } from '../../shared/mail.ts';
import { MailMimeError } from '../../shared/mail.ts';
import { DataStoreError } from '../../shared/data-store.ts';
import { ImapClient, ImapError, type ImapExamine } from './imap.ts';
import { MAX_MAIL_BYTES } from './mime.ts';
import { applyMailRules, classifiesWithModel, type MailCorrection, type MailRuleKnown, type MailRuleSettings } from './rules.ts';
import type { MailAccountView } from './settings.ts';
import { storedMessageOf, threadKeyOf, type MailFolderState, type MailStoredMessage, type MailStore } from './store.ts';
import { insideBodyWindow } from './folders.ts';
import { refreshFlags } from './flags.ts';
import type { MailSyncPass } from './sync.ts';

const BATCH_MESSAGES = 20;

/**
 * One folder's read in a pass: the newest UIDs from a first window or the new ones, a few messages
 * at a time and newest first, so a stop or a crash keeps what was already stored. It is the loop
 * `sync.ts` runs for each of the account's folders; the state of the folder is what makes a
 * repeated pass, a restart or a `UIDVALIDITY` change update the row instead of adding another.
 */
export interface FolderSyncOptions {
  account: MailAccountView;
  client: ImapClient;
  folder: string;
  store: MailStore;
  out: MailSyncPass;
  /** This folder is the account's inbox: only its mail is classified, notified and in «Recibidos». */
  inbox: boolean;
  /** The row lives in an `\All` folder or in spam/trash: «Todos los correos» reads those fields. */
  allMail?: boolean;
  allHidden?: boolean;
  /** Messages kept per folder, the newest: the person's cap. */
  keep: number;
  /** Days of arrival whose body is kept; older rows wait for the reader to open them. */
  bodyDays: number;
  signal?: AbortSignal;
  /** The free rules' facts, read once per pass and only when a new message needs them. */
  knownNow: () => Promise<MailRuleKnown>;
  /** CONDSTORE was enabled on the connection: the folder says its HIGHESTMODSEQ. */
  modern: boolean;
  /** The hard-rule switches and list, and the person's sender corrections. */
  rulesOf: () => MailRuleSettings;
  correctionsOf: () => MailCorrection[];
  /** The person's `no` arrived: nothing else is opened or stored in this pass. */
  denied: () => boolean;
  parse: (raw: Buffer) => Promise<ParsedMail>;
  now: () => number;
  maxMessageBytes?: number;
  maxMessageRetries?: number;
  /** Per-UID transient failures of the pass, shared by its folders. */
  failures: Map<string, number>;
  /** The keywords of the rows the flags pass read, for the tags that live in the account. */
  syncKeywords?: (rows: Array<{ id: string; flags: string[] }>, readAt: number) => Promise<number>;
  /** A Gmail folder's labels, read after its flags: only the inbox and «Todos» are asked. */
  syncGmail?: (client: ImapClient, folder: string, uidValidity: number, readAt: number) => Promise<number>;
  log?: (line: string) => void;
}

/** Whether an error is the message's own, so retrying it would fail the same way. */
export function permanentFailure(e: unknown): boolean {
  if (e instanceof MailMimeError) return e.code === 'too-big' || e.code === 'too-complex' || e.code === 'bad-mime';
  if (e instanceof ImapError) return e.code === 'literal-too-big';
  // The message's own content the store does not take: retrying would fail the same way.
  if (e instanceof DataStoreError) return e.code === 'bad-value';
  return false;
}

/**
 * One folder, read-only (`EXAMINE`, `BODY.PEEK` and `FETCH … FLAGS`, never `STORE`, `MOVE` or
 * `EXPUNGE`). A folder the server no longer has is not a reason to stop the account: it says so in
 * the log and the pass goes on.
 */
export async function syncFolder(o: FolderSyncOptions): Promise<boolean> {
  let box: ImapExamine;
  try { box = await o.client.examine(o.folder); }
  catch (e) {
    if (e instanceof ImapError && (e.code === 'no' || e.code === 'bad')) {
      o.log?.(`mail ${o.account.id}: folder ${o.folder} is not there`);
      return false;
    }
    throw e;
  }
  const old = await o.store.state(o.account.id, o.folder);
  const reset = !old || old.uidValidity !== box.uidValidity;
  const backfill = !reset && (old?.backfillBelow ?? 0) > 0;
  const firstWindow = reset || backfill;
  const keep = o.keep;
  const uids = firstWindow
    ? await o.client.uids(undefined, keep)
    : await o.client.uids((old?.lastUid ?? 0) + 1, keep);
  const unique = [...new Set(uids)];
  // The first window goes newest first so a stop keeps the recent mail; an incremental pass goes
  // old to new so lastUid never jumps over a message that failed.
  const ordered = firstWindow ? unique.sort((a, b) => b - a) : unique.sort((a, b) => a - b);
  const windowLow = firstWindow && ordered.length ? ordered[ordered.length - 1]! : 0;
  const baselineAt = reset ? o.now() : old?.baselineAt;
  return await readMessages(o, box, old, reset, firstWindow, ordered, windowLow, baselineAt, keep);
}

/** The loop over the chosen UIDs of one folder (the second half of the pass). */
async function readMessages(
  o: FolderSyncOptions,
  box: ImapExamine,
  old: MailFolderState | null,
  reset: boolean,
  firstWindow: boolean,
  ordered: number[],
  windowLow: number,
  baselineAt: number | undefined,
  keep: number,
): Promise<boolean> {
  const account = o.account;
  const folder = o.folder;
  const rules = o.rulesOf();
  const corrections = o.correctionsOf();
  // Only the inbox's new mail asks for the free rules' facts, and only when the switch is on.
  const known = o.inbox && rules.written && ordered.length ? await o.knownNow() : {};
  let lastUid = old && !reset ? old.lastUid : 0;
  if (firstWindow && ordered.length) lastUid = Math.max(lastUid, ordered[0]!);
  let pending = firstWindow ? windowLow : 0;
  let batch: MailStoredMessage[] = [];
  const advance = (uid: number): void => {
    lastUid = Math.max(lastUid, uid);
    if (firstWindow) pending = uid - 1 >= windowLow ? uid - 1 : 0;
  };
  const flush = async (): Promise<void> => {
    const result = await o.store.writeBatch(account.id, folder, batch, {
      uidValidity: box.uidValidity,
      lastUid,
      ...(pending > 0 ? { backfillBelow: pending } : {}),
      ...(baselineAt ? { baselineAt } : {}),
      lastSyncAt: o.now(),
    });
    o.out.stored += result.saved;
    o.out.updated += result.updated;
    batch = [];
  };
  for (const uid of ordered) {
    const key = `${account.id}\0${folder}\0${uid}`;
    // The person's `no` can arrive between two messages: what was read is kept, and nothing else
    // is opened or stored in this pass.
    if (o.denied()) {
      o.out.denied = true;
      if (firstWindow) pending = uid;
      await flush();
      return false;
    }
    if (o.signal?.aborted) {
      if (firstWindow) pending = uid;
      await flush();
      throw new ImapError('cancelled');
    }
    try {
      const meta = await o.client.fetchMeta(uid);
      const cap = o.maxMessageBytes ?? MAX_MAIL_BYTES;
      if (meta.size > cap) {
        o.out.skipped++;
        o.failures.delete(key);
        advance(uid);
        continue;
      }
      // A message older than the person's days keeps its headers only: its body is fetched when it
      // is opened (bodies.ts). Without INTERNALDATE its date is only known after the body.
      let receivedAt = meta.internalDate;
      let mail: ParsedMail;
      let bodyMissing = false;
      if (receivedAt !== null && !insideBodyWindow(receivedAt, o.bodyDays, o.now())) {
        const header = await o.client.fetchHeader(uid);
        mail = { ...(await o.parse(Buffer.from(header))), text: '', html: null, snippet: '', attachments: [], hasAttachments: false };
        bodyMissing = true;
      } else {
        const raw = await o.client.fetchRaw(uid);
        mail = await o.parse(raw.raw);
        receivedAt = raw.internalDate ?? mail.date;
      }
      const stored = storedMessageOf(account.id, folder, uid, box.uidValidity, mail, receivedAt ?? mail.date ?? o.now());
      stored.flags = meta.flags;
      stored.inbox = o.inbox;
      stored.allMail = o.allMail === true;
      stored.allHidden = o.allHidden === true;
      stored.bodyMissing = bodyMissing;
      if (!o.inbox) {
        // The rest of the folders are mail to read, not new mail: no rules, no model, no notice.
        // `notified` also lets the per-folder cap trim them.
        stored.category = 'normal';
        stored.important = false;
        stored.reason = null;
        stored.classify = 'skipped';
        stored.rules = null;
        stored.notified = true;
        stored.preconnect = false;
        stored.sentFolder = false;
      } else {
        const verdict = applyMailRules({
          from: mail.from, headers: mail.headers, subject: mail.subject, folder, flags: meta.flags,
          fromGroup: mail.fromGroup, fromCount: mail.fromCount,
          threadKey: threadKeyOf({ references: mail.references, inReplyTo: mail.inReplyTo, messageId: mail.messageId }),
          account: {
            address: account.address, aliases: account.aliases,
            ...(account.authservId ? { authservId: account.authservId } : {}),
          },
          settings: rules, corrections, known,
        });
        const oldWindow = reset ? true : firstWindow ? uid <= (old?.lastUid ?? 0) : false;
        const category = verdict.category;
        const model = classifiesWithModel(category);
        const filtered = !model && category !== 'important';
        const waiting = model && !oldWindow && !filtered && !bodyMissing;
        stored.category = category;
        stored.important = category === 'important';
        stored.reason = verdict.reason ?? null;
        // The first window and what never notifies are treated at once; only a new normal or
        // service notice waits for the model, and a new important waits for its notice. Without a
        // body there is nothing to read: it is treated, not queued.
        stored.classify = oldWindow || bodyMissing ? 'skipped' : waiting ? 'pending' : category === 'important' ? 'done' : 'skipped';
        stored.rules = verdict.rules.length ? JSON.stringify(verdict.rules) : null;
        stored.notified = filtered || oldWindow || bodyMissing;
        // Only what would wait for the model as new mail is offered as old mail.
        stored.preconnect = oldWindow && model && !filtered && category === 'normal';
        stored.sentFolder = false;
      }
      // A row the store would refuse is refused here, alone, before it joins the batch.
      o.store.check(stored);
      batch.push(stored);
      o.out.fetched++;
      o.failures.delete(key);
      advance(uid);
    } catch (e) {
      if (permanentFailure(e)) {
        if (e instanceof DataStoreError) o.log?.(`mail ${account.id}: message ${uid} in ${folder} skipped: ${e.message}`);
        o.out.skipped++;
        o.failures.delete(key);
        advance(uid);
        continue;
      }
      const count = (o.failures.get(key) ?? 0) + 1;
      if (count >= (o.maxMessageRetries ?? 3)) {
        o.failures.delete(key);
        o.out.skipped++;
        advance(uid);
        continue;
      }
      o.failures.set(key, count);
      // An unfinished first window retries this UID (and the older ones) next time.
      if (firstWindow) pending = uid;
      await flush();
      throw e;
    }
    if (batch.length >= BATCH_MESSAGES) await flush();
  }
  if (!firstWindow || pending === 0) {
    // If the incremental search was filled with `keep` newer messages, it did not cover the
    // older new ones: stop at the highest UID it returned, not at uidNext - 1.
    const capped = !firstWindow && ordered.length >= keep;
    lastUid = Math.max(lastUid, capped ? (ordered.at(-1) ?? lastUid) : box.uidNext - 1);
  }
  await flush();
  // Read and the star changed in another program, in the same read-only EXAMINE.
  try {
    // What settles after this moment may not be in the flags this read brings; the tags keep it.
    const flagsReadAt = o.now();
    const flags = await refreshFlags(o.client, o.store, account.id, folder, box, o.modern);
    // A non-Gmail keyword comes with FLAGS: no second read of the account is made for it.
    if (o.syncKeywords && flags.rows.length) await o.syncKeywords(flags.rows, flagsReadAt);
    // Gmail keeps a label apart from the flags: its two folders of record are asked for it.
    if (o.syncGmail && (o.inbox || o.allMail)) await o.syncGmail(o.client, folder, box.uidValidity, flagsReadAt);
  } catch (e) {
    // A server that refuses the flags read does not stop the new mail; a broken connection does.
    if (!(e instanceof ImapError && (e.code === 'no' || e.code === 'bad'))) throw e;
    o.log?.(`mail ${account.id}: flags of ${folder} not read: ${e.message}`);
  }
  return true;
}
