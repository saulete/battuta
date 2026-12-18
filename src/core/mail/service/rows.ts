/** The rows and the messages the screens show, built from stored records: pure functions. */
import type { MailAddress, MailAttachment, MailMessageView, MailThreadRow } from '../../../shared/mail.ts';
import type { StoreRecord } from '../../data-store.ts';
import type { MailAccountView } from '../settings.ts';
import { sentThreadKeyOf, type MailSentMessage } from '../sent.ts';
import { appliedFilterOf } from '../store.ts';
import { shownOf } from './labels.ts';

/** A thread's star: one of its messages has it; and whether that star stays only in Battuta. */
export function flagsOf(marks: Array<{ data: Record<string, unknown> }>): { flagged?: true; flaggedLocal?: true } {
  const starred = marks.filter((m) => m.data.flagged === true);
  if (!starred.length) return {};
  return { flagged: true, ...(starred.some((m) => m.data.flaggedLocal === true) ? { flaggedLocal: true } : {}) };
}

/** Whether the stored body is HTML, and whether it carries an https image. */
function htmlView(html: unknown): { hasHtml: boolean; hasRemote: boolean } {
  if (typeof html !== 'string' || !html.trim()) return { hasHtml: false, hasRemote: false };
  return { hasHtml: true, hasRemote: /<img\b[^>]*\bsrc\s*=\s*(?:["']\s*)?https:/i.test(html) };
}

/** One row of the «Por revisar» block; it is not one of the regular labels. */
export function reviewRow(
  latest: { id: string; data: Record<string, unknown> },
  items: Array<{ data: Record<string, unknown> }>,
  account: MailAccountView | undefined,
  review: 'doubtful' | 'budget' | 'unpriced' | 'failed' | 'key',
): MailThreadRow {
  const d = latest.data;
  return {
    id: String(d.message ?? latest.id),
    account: String(d.account ?? ''),
    accountName: account?.name ?? String(d.account ?? ''),
    accountAddress: account?.address ?? '',
    subject: String(d.subject ?? ''),
    fromName: String(d.fromName ?? '') || String(d.from ?? ''),
    from: String(d.from ?? ''),
    snippet: String(d.snippet ?? ''),
    receivedAt: Number(d.receivedAt ?? 0),
    messages: items.length,
    unread: items.some((mark) => mark.data.seen !== true),
    ...flagsOf(items),
    important: false,
    label: 'normal',
    reason: null,
    review,
    archived: false,
    discarded: false,
    hasAttachments: d.hasAttachments === true,
  };
}

/** A sent row as the thread's shape: no mark, never a received message. */
export function sentItems(rows: { id: string; data: MailSentMessage }[]): Array<{ message: { id: string; data: Record<string, unknown> }; mark: StoreRecord | null }> {
  return rows.map((row) => {
    const d = row.data;
    return {
      message: {
        id: row.id,
        data: {
          account: d.account,
          folder: d.folder,
          uid: d.uid,
          uidValidity: String(d.uidValidity),
          messageId: d.messageId,
          threadKey: sentThreadKeyOf(d) ?? '',
          inReplyTo: d.inReplyTo,
          references: d.references,
          date: d.date,
          receivedAt: d.receivedAt,
          from: d.from.address,
          fromName: d.from.name,
          to: JSON.stringify(d.to),
          cc: JSON.stringify(d.cc),
          subject: d.subject,
          snippet: d.snippet,
          text: d.text,
          html: null,
          attachments: '[]',
          hasAttachments: false,
          remoteImages: 0,
          rules: null,
          origin: 'sent',
          size: d.size,
          notified: true,
          ...(d.sentBy ? { sentBy: d.sentBy } : {}),
          ...(d.sentByName ? { sentByName: d.sentByName } : {}),
        },
      },
      mark: null,
    };
  });
}

export function threadRows(
  items: Array<{ message: { id: string; data: Record<string, unknown> }; mark: StoreRecord | null }>,
  accountOf: (id: string) => MailAccountView | null,
  corrections: Set<string>,
): { thread: MailThreadRow; messages: MailMessageView[] } {
  // One Message-ID is one message: a received copy that also came back (in a copy, from a list, in
  // two folders) is not shown twice, and the sent copy of a send wins over the received one.
  const chosen = new Map<string, (typeof items)[number]>();
  const kept: typeof items = [];
  for (const item of items) {
    const messageId = String(item.message.data.messageId ?? '').trim().toLowerCase();
    if (!messageId) { kept.push(item); continue; }
    const found = chosen.get(messageId);
    if (!found) { chosen.set(messageId, item); kept.push(item); continue; }
    if (found.message.data.origin !== 'sent' && item.message.data.origin === 'sent') {
      kept[kept.indexOf(found)] = item;
      chosen.set(messageId, item);
    }
  }
  items = kept;
  items.sort((a, b) => Number(a.message.data.receivedAt) - Number(b.message.data.receivedAt));
  // A sent copy never becomes the thread's face: the row and its reader still show the latest
  // received message; the sent ones only appear inside, in their place.
  const received = items.filter((x) => x.message.data.origin !== 'sent');
  const latest = (received.at(-1) ?? items.at(-1))!;
  const marks = received.map((x) => x.mark).filter((m): m is NonNullable<typeof m> => !!m);
  const account = accountOf(String(latest.message.data.account ?? ''));
  const d = latest.message.data;
  // The category lives in the mark, never in the rebuildable message row; a sent-only thread
  // has no mark and is just Normal. A manual label in the thread wins over later messages.
  const shown = shownOf(latest.mark, marks, corrections);
  const important = shown.important;
  const latestManual = typeof latest.mark?.data.manualLabel === 'string'
    && (latest.mark.data.manualLabel === 'important' || latest.mark.data.manualLabel === 'normal' || latest.mark.data.manualLabel === 'bulletin' || latest.mark.data.manualLabel === 'spam');
  const review = latest.mark?.data.category === 'review' && !latestManual
    ? (latest.mark.data.reason === 'budget' ? 'budget' as const : 'doubtful' as const)
    : null;
  const filter = appliedFilterOf(latest.mark);
  const thread: MailThreadRow = {
    id: latest.message.id,
    account: String(d.account ?? ''),
    accountName: account?.name ?? String(d.account ?? ''),
    accountAddress: account?.address ?? '',
    subject: String(d.subject ?? ''),
    fromName: String(d.fromName ?? '') || String(d.from ?? ''),
    from: String(d.from ?? ''),
    snippet: String(d.snippet ?? ''),
    receivedAt: Number(d.receivedAt ?? 0),
    messages: items.length,
    unread: marks.some((m) => m.data.seen !== true),
    important,
    label: shown.label,
    reason: shown.reason,
    archived: marks.some((m) => m.data.archived === true),
    discarded: marks.some((m) => m.data.discarded === true),
    hasAttachments: d.hasAttachments === true,
    ...flagsOf(marks),
    ...(review ? { review } : {}),
    ...(d.origin === 'sent' ? { sent: true, to: parseMailAddresses(d.to) } : {}),
    ...(filter ? { filter } : {}),
  };
  const messages = items.slice(-50).map((item): MailMessageView => {
    const m = item.message.data;
    const sent = m.origin === 'sent';
    const messageFilter = sent ? null : appliedFilterOf(item.mark);
    return {
      id: item.message.id,
      fromName: String(m.fromName ?? '') || String(m.from ?? ''),
      from: String(m.from ?? ''),
      to: parseMailAddresses(m.to),
      subject: String(m.subject ?? ''),
      receivedAt: Number(m.receivedAt ?? 0),
      text: String(m.text ?? ''),
      ...htmlView(m.html),
      snippet: String(m.snippet ?? ''),
      attachments: parseMailAttachments(m.attachments),
      important: !sent && item.mark?.data.important === true,
      unread: !sent && item.mark?.data.seen !== true,
      ...(!sent && item.mark ? flagsOf([item.mark]) : {}),
      ...(!sent && m.bodyMissing === true ? { bodyMissing: true } : {}),
      ...(sent ? {
        sent: true,
        ...(typeof m.sentBy === 'string' ? { sentBy: m.sentBy } : {}),
        ...(typeof m.sentByName === 'string' ? { sentByName: m.sentByName } : {}),
      } : {}),
      ...(messageFilter ? { filter: messageFilter } : {}),
    };
  });
  return { thread, messages };
}

function parseMailAddresses(value: unknown): MailAddress[] {
  if (typeof value !== 'string') return [];
  try {
    const raw = JSON.parse(value) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((a): a is { name?: string | null; address: string } => !!a && typeof a === 'object' && typeof (a as { address?: unknown }).address === 'string')
      .map((a) => ({ name: a.name ?? null, address: a.address }));
  } catch { return []; }
}

export function parseMailAttachments(value: unknown): MailAttachment[] {
  if (typeof value !== 'string') return [];
  try {
    const raw = JSON.parse(value) as unknown;
    return Array.isArray(raw) ? raw as MailAttachment[] : [];
  } catch { return []; }
}
