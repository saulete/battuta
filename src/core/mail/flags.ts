import { ImapError, type ImapClient, type ImapExamine } from './imap.ts';
import type { MailMarkPatch, MailStore } from './store.ts';

/**
 * Read and the star, the same in Battuta and in the account: `\Seen` and `\Flagged` written with
 * `UID STORE`, and read back in every pass, with CONDSTORE (`CHANGEDSINCE`) when the server has it
 * or by comparing the flags of the synced window when it does not.
 *
 * Every command is built here from checked integers (UIDs, ranges, a mod-sequence) and the closed
 * list of the two flags; no text from outside goes into one, and the client refuses CR, LF and NUL.
 * Reading never writes: the pass reads with `EXAMINE` and these FETCHes ask for `FLAGS` only.
 *
 * Each mark keeps what the server said last (`serverSeen`, `serverFlagged`): the base of a
 * three-way merge. A change of the person waits as pending until the account takes it; a change
 * made in another program since that base wins, so a newer change of the server is never undone.
 */
export type MailFlag = '\\Seen' | '\\Flagged';
const WRITABLE: ReadonlySet<string> = new Set(['\\Seen', '\\Flagged']);
/** UIDs per FETCH: well under the client's cap of lines in one answer. */
const CHUNK = 500;
const MAX_UID = 4_294_967_295;

export interface MailServerFlags { uid: number; seen: boolean; flagged: boolean; flags: string[] }

/** A UID as the protocol allows it (1 to 2³²−1), or an error: the only way a UID goes into a command. */
export function checkedUid(n: number): number {
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_UID) throw new ImapError('bad-response', 'uid');
  return n;
}

function checkedModSeq(s: string): string {
  if (!/^[1-9][0-9]{0,19}$/.test(s)) throw new ImapError('bad-response', 'modseq');
  return s;
}

/** A sequence set of sorted, unique UIDs: runs become `a:b`, so the command stays short and exact. */
export function uidSet(uids: number[]): string {
  const sorted = [...new Set(uids.map(checkedUid))].sort((a, b) => a - b);
  if (!sorted.length) throw new ImapError('bad-response', 'uid');
  const parts: string[] = [];
  let start = sorted[0]!;
  let prev = start;
  for (const uid of [...sorted.slice(1), 0]) {
    if (uid === prev + 1) { prev = uid; continue; }
    parts.push(start === prev ? String(start) : `${start}:${prev}`);
    start = uid;
    prev = uid;
  }
  return parts.join(',');
}

/** One of the two flags on or off for one message of the selected (read-write) mailbox. */
export async function storeFlag(client: ImapClient, uid: number, flag: MailFlag, on: boolean): Promise<void> {
  if (!WRITABLE.has(flag)) throw new ImapError('bad-response', 'flag');
  await client.command(`UID STORE ${checkedUid(uid)} ${on ? '+' : '-'}FLAGS (${flag})`);
}

/** The flags of `uids` in the selected mailbox, 500 at a time; with `changedSince`, only what changed after it. */
export async function readFlags(client: ImapClient, uids: number[], changedSince?: string): Promise<MailServerFlags[]> {
  const sorted = [...new Set(uids.map(checkedUid))].sort((a, b) => a - b);
  const wanted = new Set(sorted);
  const since = changedSince === undefined ? '' : ` (CHANGEDSINCE ${checkedModSeq(changedSince)})`;
  const out: MailServerFlags[] = [];
  for (let at = 0; at < sorted.length; at += CHUNK) {
    const lines = await client.command(`UID FETCH ${uidSet(sorted.slice(at, at + CHUNK))} (UID FLAGS)${since}`);
    for (const line of lines) {
      if (!/^\* \d+ FETCH \(/.test(line)) continue;
      const uid = Number(/\bUID (\d+)\b/.exec(line)?.[1] ?? 0);
      const flags = /\bFLAGS \(([^)]*)\)/.exec(line);
      if (!wanted.has(uid) || !flags) continue;
      const list = flags[1]!.trim().split(/\s+/).map((f) => f.toLowerCase());
      out.push({ uid, seen: list.includes('\\seen'), flagged: list.includes('\\flagged'), flags: flags[1]!.trim().split(/\s+/).filter(Boolean) });
    }
  }
  return out;
}

/** Whether a SELECT keeps this flag: `PERMANENTFLAGS` with it or `\*`; a server that does not say keeps it. */
export function keepsFlag(box: ImapExamine, flag: MailFlag): boolean {
  if (!box.permanentFlags) return true;
  return box.permanentFlags.some((f) => f === '\\*' || f.toLowerCase() === flag.toLowerCase());
}

const enabled = new WeakSet<ImapClient>();

/** CONDSTORE (or QRESYNC, which has it) on this connection: `ENABLE` once, so every EXAMINE says its HIGHESTMODSEQ. */
export async function condstore(client: ImapClient): Promise<boolean> {
  const caps = client.capabilities().map((c) => c.toUpperCase());
  if (!caps.includes('CONDSTORE') && !caps.includes('QRESYNC')) return false;
  if (!enabled.has(client) && caps.includes('ENABLE')) await client.command('ENABLE CONDSTORE');
  enabled.add(client);
  return true;
}

export interface MailFlagsRefresh {
  read: number;
  changed: number;
  full: boolean;
  /** The flags of the rows read (the whole window, or what changed with CONDSTORE): a tag's keyword goes with them. */
  rows: Array<{ id: string; flags: string[] }>;
}

/**
 * After a folder's pass, its window's flags. With CONDSTORE and the same epoch, only what changed
 * since the saved `HIGHESTMODSEQ` (nothing at all when it did not move); the whole window when the
 * epoch changed, the mod-sequence went down, the folder says `NOMODSEQ` or there is no CONDSTORE.
 */
export async function refreshFlags(client: ImapClient, store: MailStore, account: string, folder: string, box: ImapExamine, modern: boolean): Promise<MailFlagsRefresh> {
  const highest = modern && box.highestModSeq ? box.highestModSeq : null;
  const saved = await store.modSeq(account, folder);
  const [savedEpoch, savedSeq] = saved ? saved.split(':') : [];
  let since: string | undefined;
  if (highest && savedEpoch === String(box.uidValidity) && savedSeq && /^[0-9]+$/.test(savedSeq)) {
    if (BigInt(highest) === BigInt(savedSeq)) return { read: 0, changed: 0, full: false, rows: [] };
    if (BigInt(highest) > BigInt(savedSeq) && savedSeq !== '0') since = savedSeq;
  }
  const rows = await store.flagRows(account, folder, box.uidValidity);
  let read = 0;
  let changed = 0;
  const seen: Array<{ id: string; flags: string[] }> = [];
  if (rows.length) {
    const byUid = new Map(rows.map((r) => [r.uid, r.id]));
    const flags = await readFlags(client, [...byUid.keys()], since);
    read = flags.length;
    for (const flag of flags) seen.push({ id: byUid.get(flag.uid)!, flags: flag.flags });
    changed = await store.applyServerFlags(flags.map((f) => ({ id: byUid.get(f.uid)!, seen: f.seen, flagged: f.flagged })));
  }
  await store.saveModSeq(account, folder, highest ? `${box.uidValidity}:${highest}` : null);
  return { read, changed, full: since === undefined, rows: seen };
}

type Pair = readonly ['seen' | 'flagged', 'serverSeen' | 'serverFlagged', 'seenPending' | 'flaggedPending'];
const PAIRS: readonly Pair[] = [['seen', 'serverSeen', 'seenPending'], ['flagged', 'serverFlagged', 'flaggedPending']];

const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);

/**
 * What the server's flags change in one mark. Without a pending change, the server decides. With
 * one, it waits for the writer, unless the server changed since the base: then the newer change of
 * the server wins and the person's is dropped. A base still unknown with a pending change is the
 * writer's to decide. A star the server does not keep stays only in Battuta.
 */
export function mergeServer(mark: Record<string, unknown>, server: { seen: boolean; flagged: boolean }): MailMarkPatch | null {
  const patch: MailMarkPatch = {};
  const pendingAfter = { seenPending: mark.seenPending === true, flaggedPending: mark.flaggedPending === true };
  for (const [local, base, pending] of PAIRS) {
    const s = server[local];
    const b = bool(mark[base]);
    if (local === 'flagged' && mark.flaggedLocal === true) {
      if (b !== s) patch.serverFlagged = s;
      continue;
    }
    if (pendingAfter[pending] && (b === null || s === b)) continue;
    if (bool(mark[local]) !== s) patch[local] = s;
    if (b !== s) patch[base] = s;
    if (pendingAfter[pending]) { patch[pending] = false; pendingAfter[pending] = false; }
  }
  const anyPending = pendingAfter.seenPending || pendingAfter.flaggedPending;
  if ((mark.flagsPending === true) !== anyPending) patch.flagsPending = anyPending;
  return Object.keys(patch).length ? patch : null;
}

/**
 * What the person's mark sets: the value, and pending while it differs from what the server said.
 * A row not linked to the account (`linked` false) takes the value and never waits.
 */
export function localPatch(mark: Record<string, unknown>, change: { seen?: boolean; flagged?: boolean }, linked = true): MailMarkPatch | null {
  const patch: MailMarkPatch = {};
  const pendingAfter = { seenPending: mark.seenPending === true, flaggedPending: mark.flaggedPending === true };
  for (const [local, base, pending] of PAIRS) {
    const want = change[local];
    if (want === undefined) continue;
    const b = bool(mark[base]);
    if (bool(mark[local]) !== want) patch[local] = want;
    if (!linked) {
      if (pendingAfter[pending]) { patch[pending] = false; pendingAfter[pending] = false; }
      continue;
    }
    // A star the server does not keep is not sent again; taking it off ends that.
    if (local === 'flagged' && mark.flaggedLocal === true) {
      if (!want) patch.flaggedLocal = false;
      if (!want && b === true) { patch[pending] = true; pendingAfter[pending] = true; }
      continue;
    }
    const now = b === null || b !== want;
    if (pendingAfter[pending] !== now) { patch[pending] = now; pendingAfter[pending] = now; }
  }
  const anyPending = pendingAfter.seenPending || pendingAfter.flaggedPending;
  if ((mark.flagsPending === true) !== anyPending) patch.flagsPending = anyPending;
  return Object.keys(patch).length ? patch : null;
}

/** One flag the writer may send: the person's value and the base it was decided on. */
export interface MailFlagWant { local: boolean; base: boolean | null }
export interface MailFlagWrite { id: string; uid: number; seen?: MailFlagWant; flagged?: MailFlagWant }
/** One flag decided against the server's current flags: write it, take the server's, or keep it only here. */
export type MailFlagStep = { kind: 'write'; on: boolean } | { kind: 'take'; value: boolean } | { kind: 'done'; value: boolean } | { kind: 'local'; value: boolean };

/**
 * The writer's decision for one flag, with the server's flags read just before (in the same
 * SELECT): a server changed since the base wins; the same value is nothing to write; a star the
 * folder cannot keep stays local; anything else is written.
 */
export function decideFlag(flag: MailFlag, want: MailFlagWant, current: boolean, box: ImapExamine): MailFlagStep {
  if (want.base !== null && current !== want.base) return { kind: 'take', value: current };
  if (current === want.local) return { kind: 'done', value: current };
  if (flag === '\\Flagged' && want.local && !keepsFlag(box, flag)) return { kind: 'local', value: current };
  return { kind: 'write', on: want.local };
}

/** One message the writer settled: what its mark takes, or `gone` when the folder no longer has it. */
export interface MailFlagsWritten { id: string; gone?: boolean; patch: MailMarkPatch }

/**
 * The person's pending read and star of some messages of the folder just selected read-write, each
 * decided against the server's flags read right before (`decideFlag`). What is settled goes into
 * `out` as it happens, so a failure halfway keeps it; a message no longer there is `gone`.
 */
export async function writeSelected(client: ImapClient, box: ImapExamine, items: MailFlagWrite[], out: MailFlagsWritten[]): Promise<void> {
  for (const item of items) {
    let current: string[];
    try {
      current = (await client.fetchMeta(checkedUid(item.uid))).flags.map((f) => f.toLowerCase());
    } catch (e) {
      if (e instanceof ImapError && (e.code === 'bad-response' || e.code === 'no')) { out.push({ id: item.id, gone: true, patch: {} }); continue; }
      throw e;
    }
    const patch: MailMarkPatch = {};
    for (const [local, flag] of [['seen', '\\Seen'], ['flagged', '\\Flagged']] as const) {
      const want = item[local];
      if (!want) continue;
      const step = decideFlag(flag, want, current.includes(flag.toLowerCase()), box);
      if (step.kind === 'write') await storeFlag(client, item.uid, flag, step.on);
      Object.assign(patch, settledPatch(local, step));
    }
    out.push({ id: item.id, patch });
  }
}

/**
 * What a written mark keeps, against the mark as it is now: a flag the person changed again while
 * it was being written keeps its new value and stays pending (only the server's value is news), and
 * one marked pending meanwhile too. A message no longer in its folder has nothing left to write.
 */
export function settleWritten(current: Record<string, unknown>, write: MailFlagWrite, done: MailFlagsWritten): MailMarkPatch {
  const out: MailMarkPatch = done.gone ? { seenPending: false, flaggedPending: false } : { ...done.patch };
  let pending = false;
  for (const [local, pendingKey] of [['seen', 'seenPending'], ['flagged', 'flaggedPending']] as const) {
    const sent = write[local];
    if (sent && current[local] !== sent.local) {
      delete out[local];
      delete out[pendingKey];
      if (local === 'flagged') delete out.flaggedLocal;
      pending = true;
    } else if (!sent && current[pendingKey] === true) pending = true;
  }
  out.flagsPending = pending;
  return out;
}

/** What a decided (and, for `write`, written) flag leaves in the mark. */
export function settledPatch(local: 'seen' | 'flagged', step: MailFlagStep): MailMarkPatch {
  const base = local === 'seen' ? 'serverSeen' : 'serverFlagged';
  const pending = local === 'seen' ? 'seenPending' : 'flaggedPending';
  switch (step.kind) {
    case 'write': return { [base]: step.on, [pending]: false };
    case 'take': return { [local]: step.value, [base]: step.value, [pending]: false };
    case 'done': return { [base]: step.value, [pending]: false };
    case 'local': return { [base]: step.value, [pending]: false, flaggedLocal: true };
  }
}
