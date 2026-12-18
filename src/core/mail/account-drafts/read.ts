import type { MailAddress, MailAttachment, ParsedMail } from '../../../shared/mail.ts';
import { cleanMailText, cleanOptional } from '../clean.ts';
import type { ImapClient } from '../imap.ts';
import type { MailDraftNew, MailDraftPatch, MailDraftRecord, MailDrafts } from '../drafts.ts';
import { draftsFolder, messageIdIn, readFolder } from './box.ts';
import { sanitizeOutgoingHtml } from '../outgoing-html/index.ts';

/**
 * Reading the account's Drafts folder (read-only: `EXAMINE`, headers and `BODY.PEEK`) and bringing
 * Battuta's copy in line with it:
 *
 * - a draft another program wrote is read in as a draft `by: 'account'`;
 * - a version of a draft of Battuta's that another program edited (its UID gone, another UID with
 *   the same Message-ID) becomes that draft's text, unless Battuta has a newer text not yet saved:
 *   then both are kept, the other one as a draft of its own;
 * - a draft no longer there, with nothing newer here, was sent or deleted elsewhere (`gone`).
 *
 * A version on its way (a Message-ID an attempt wrote before its APPEND) is left to the uploader,
 * and a message marked `\Deleted` is not a draft any more.
 */
export interface DraftReadDeps {
  drafts: MailDrafts;
  parse: (raw: Buffer) => Promise<ParsedMail>;
  /** The read row and thread of the message a draft answers, by its Message-ID, when it is here. */
  source?: (account: string, messageId: string) => Promise<{ id: string; thread: string } | null>;
  now: () => number;
  /** A message over this size is not read in. */
  maxBytes: number;
  /** Whether a draft's own files are the ones a copy of it in the account shows (name and size). */
  sameFiles?: (account: string, files: string[], attachments: MailAttachment[]) => Promise<boolean>;
}

/** Drafts of another program read in one pass at most. */
const MAX_IMPORT = 50;

const same = (a: string | null, b: string | null): boolean => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** Reads the folder and brings the account's rows in line; the ids of the drafts that changed. */
export async function readDrafts(client: ImapClient, account: string, d: DraftReadDeps): Promise<string[]> {
  const changed: string[] = [];
  const place = await draftsFolder(client, false);
  if (!place) return changed;
  const { box, uids } = await readFolder(client, place.folder);
  const present = new Set(uids);
  // The window may not cover a long folder: a UID below it is not known to be gone.
  const complete = box.exists <= uids.length;
  const oldest = uids[0] ?? 0;
  const rows = await d.drafts.followedOf(account);
  const linked = rows.filter((r) => r.uid > 0 && r.folder === place.folder && r.uidValidity === box.uidValidity);
  const known = new Set(linked.map((r) => r.uid));
  const unknown = new Map<number, string | null>();
  const claimed = new Set<number>();
  for (const uid of uids) {
    if (known.has(uid)) continue;
    const meta = await client.fetchMeta(uid);
    if (meta.flags.some((f) => f.toLowerCase() === '\\deleted')) continue;
    unknown.set(uid, messageIdIn(await client.fetchHeader(uid)));
  }
  const withId = (id: string | null): number[] =>
    [...unknown].filter(([uid, mid]) => !claimed.has(uid) && same(mid, id)).map(([uid]) => uid).sort((a, b) => b - a);

  // A version an attempt was appending when Battuta stopped: the uploader adopts it.
  for (const r of rows) if (r.intentId) for (const uid of withId(r.intentId)) claimed.add(uid);
  // A row of another epoch or folder, found again by its Message-ID.
  for (const r of rows) {
    if (!(r.uid > 0) || linked.includes(r) || !r.remoteId) continue;
    const [uid] = withId(r.remoteId);
    if (uid === undefined) continue;
    claimed.add(uid);
    await d.drafts.update(r.id, { folder: place.folder, uidValidity: box.uidValidity, uid });
  }
  for (const r of linked) {
    if (present.has(r.uid) || (!complete && r.uid < oldest)) continue;
    const [edited] = withId(r.remoteId);
    const settled = r.state === 'pending' && r.sync === 'saved' && r.savedAt <= r.uploadedAt;
    if (edited !== undefined && settled) {
      const mail = await fetchDraft(client, edited, d);
      // The files of our own draft must be the ones in the account; if someone added or removed one
      // there, this is no longer that draft and both stay (the account's, read below, and ours).
      const same = mail
        ? (r.files.length
          ? (d.sameFiles ? await d.sameFiles(account, r.files, mail.parsed.attachments) : false)
          : !mail.parsed.hasAttachments)
        : false;
      if (mail && same) {
        claimed.add(edited);
        // Edited by the person: a newer message in the thread no longer takes it out of the account.
        await d.drafts.update(r.id, {
          ...contentOf(mail.parsed), attachments: false, edited: true, uid: edited,
          remoteId: mail.parsed.messageId ?? r.remoteId, savedAt: mail.at, uploadedAt: mail.at, sync: 'saved',
        });
        changed.push(r.id);
        continue;
      }
      if (mail) {
        // Edited elsewhere with another file: both drafts stay. Ours keeps its text and its files;
        // the account's copy is read below as a draft of its own, frozen.
        await d.drafts.update(r.id, { uid: 0 });
        changed.push(r.id);
        continue;
      }
    }
    // Not there any more. Nothing newer here: sent or deleted elsewhere. A newer text here: it goes
    // up as a new version, deleting nothing (an edit made elsewhere is read below as its own
    // draft). Sent or dropped here: nothing is left to take out.
    const patch: MailDraftPatch = settled ? { state: 'gone', sync: null, uid: 0 }
      : r.state === 'pending' ? { uid: 0 }
        : r.sync === 'cleanup' ? { sync: null, uid: 0 } : { uid: 0 };
    await d.drafts.update(r.id, patch);
    changed.push(r.id);
  }
  let imported = 0;
  for (const [uid] of [...unknown].sort((a, b) => b[0] - a[0])) {
    if (claimed.has(uid) || imported >= MAX_IMPORT) continue;
    const mail = await fetchDraft(client, uid, d);
    if (!mail) continue;
    const row = await d.drafts.insert(await importOf(account, { folder: place.folder, uidValidity: box.uidValidity, uid }, mail, d));
    imported++;
    changed.push(row.id);
  }
  return changed;
}

interface FetchedDraft { parsed: ParsedMail; at: number }

async function fetchDraft(client: ImapClient, uid: number, d: DraftReadDeps): Promise<FetchedDraft | null> {
  const meta = await client.fetchMeta(uid);
  if (meta.size > d.maxBytes) return null;
  const raw = await client.fetchRaw(uid);
  try {
    return { parsed: await d.parse(raw.raw), at: raw.internalDate ?? meta.internalDate ?? d.now() };
  } catch {
    // One unreadable draft does not stop the folder.
    return null;
  }
}

const addresses = (list: MailAddress[]): MailAddress[] =>
  list.map((a) => ({ name: cleanOptional(a.name), address: cleanMailText(a.address) })).filter((a) => a.address);

/** What a draft read from the account says: its recipients, subject, text and threading. */
function contentOf(m: ParsedMail): MailDraftPatch {
  const toAll = addresses(m.to);
  return {
    kind: m.inReplyTo ? 'reply' : 'new',
    to: toAll[0]?.address ?? '',
    toName: toAll[0]?.name ?? null,
    toAll,
    cc: addresses(m.cc),
    bcc: addresses(m.bcc),
    subject: cleanMailText(m.subject),
    // `trimEnd`, like the text a send takes: a draft read and saved again does not grow a line.
    text: cleanMailText(m.text, { lines: true }).trimEnd(),
    // A draft written elsewhere may bring any HTML: it is cleaned before it enters Battuta.
    html: m.html ? sanitizeOutgoingHtml(m.html) : '',
    inReplyTo: cleanOptional(m.inReplyTo),
    references: cleanOptional(m.references),
    attachments: m.hasAttachments,
  };
}

async function importOf(account: string, at: { folder: string; uidValidity: number; uid: number }, mail: FetchedDraft, d: DraftReadDeps): Promise<MailDraftNew> {
  const m = mail.parsed;
  const source = m.inReplyTo ? await d.source?.(account, m.inReplyTo) ?? null : null;
  const content = contentOf(m) as Required<Pick<MailDraftRecord, 'to' | 'toName' | 'subject' | 'text'>> & MailDraftPatch;
  return {
    ...content,
    account,
    message: source?.id ?? '',
    thread: source?.thread ?? (m.references?.trim().split(/\s+/)[0] || m.inReplyTo || m.messageId || ''),
    from: '', fromName: null, replyToDiffers: false,
    state: 'pending',
    createdAt: mail.at,
    by: 'account',
    sync: 'saved',
    ...at,
    remoteId: m.messageId,
    savedAt: mail.at,
    uploadedAt: mail.at,
  };
}
