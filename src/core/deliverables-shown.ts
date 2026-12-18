import { resolve } from 'node:path';
import type { ShownCopy } from '../shared/api.ts';
import { copyIsThere, originalChangedOf, versionOf, type DeliverableRecord, type KeptCopy, type ShownQuery, type TrayInput } from './deliverables.ts';
import { namesOf, shownName } from './deliverables-names.ts';

/**
 * A chat card's copy (spec 6): the version Battuta kept of what the card shows, read from this
 * person's register and the disk with the same looks as the tray.
 */

/** What `shownCopy` reads: this person's register (`Deliverables.marked`, newest first) and the disk, as the tray does. */
export interface ShownDeps {
  marked: readonly DeliverableRecord[];
  copyOf: (r: DeliverableRecord) => KeptCopy | null;
  realPath: TrayInput['realPath'];
  isFile: TrayInput['isFile'];
  fileInfo: NonNullable<TrayInput['fileInfo']>;
  discarded?: TrayInput['discarded'];
  piecesChanged?: TrayInput['piecesChanged'];
}

/**
 * The copy Battuta kept of the version a chat card shows. By its id (the second line of the
 * tool's answer), only of the card's session; for an old card without it, or an id the register no
 * longer has, among that session's
 * showings of that path (also one that followed its worktree, `from`), the one whose copy has the
 * size the card said (the newest of several), else the only one. The path asked is only compared with
 * the register, never looked at. Null: no such copy, or not really there (gone, a link): the card
 * then reads the original as before.
 */
export async function shownCopy(d: ShownDeps, q: ShownQuery): Promise<ShownCopy | null> {
  const asked = resolve(q.path);
  const kept = (r: DeliverableRecord) => r.sessionId === q.sessionId && !!d.copyOf(r);
  let r: DeliverableRecord | undefined;
  if (q.id) r = d.marked.find((x) => x.id === q.id && kept(x));
  // No such id (a register rebuilt before rows kept theirs): as an old card, among that session's showings.
  if (!r) {
    const candidates = d.marked.filter((x) => kept(x) && (x.path === asked || x.from === asked));
    if (q.size !== undefined) {
      for (const c of candidates) {
        if ((await d.fileInfo(d.copyOf(c)!.abs))?.size === q.size) { r = c; break; }
      }
    }
    if (!r && candidates.length === 1) r = candidates[0];
  }
  if (!r) return null;
  const rec = r;
  const copy = d.copyOf(rec)!;
  if (!(await copyIsThere(d, copy))) return null;
  const size = (await d.fileInfo(copy.abs))?.size;
  if (size === undefined) return null;
  // This session's showings of that path and the automatic versions of the file, whoever edited it:
  // another session's own showing of the same path is never offered as this card's newer
  // version, and only this session's showings date its download name.
  const versions = d.marked.filter((x) => x.path === rec.path && (x.sessionId === rec.sessionId || x.auto));
  const firstAt = Math.min(...versions.filter((x) => x.sessionId === rec.sessionId).map((x) => x.at));
  const downloadName = shownName(namesOf(d.marked)(rec.path, rec.projectPath), firstAt);
  const open = (k: KeptCopy): ShownCopy['open'] => ({ kind: 'deliverable', id: k.folder, path: k.name });
  const originalGone = !(await d.fileInfo(rec.path))?.regular;
  let newer: ShownCopy['newer'] = null;
  let latest: ShownCopy['latest'];
  // The newest showing of its path (an automatic version too), unless it holds this same content.
  const head = versions[0];
  if (head && head !== rec && versionOf(head) !== versionOf(rec)) {
    const k = d.copyOf(head);
    if (k && (await copyIsThere(d, k))) { newer = 'copy'; latest = { id: head.id, open: open(k), downloadName }; }
    // The newest one has no copy (a secret, too big): the original is the newer one, while it is there.
    else if (!originalGone) newer = 'original';
  } else if (!originalGone && (await originalChangedOf(d, { id: rec.id, path: rec.path, copy, at: rec.at, ...(rec.checkedMtime !== undefined ? { checkedMtime: rec.checkedMtime } : {}) }))) {
    newer = 'original';
  }
  return { id: rec.id, projectPath: rec.projectPath, open: open(copy), downloadName, size, originalGone, newer, ...(latest ? { latest } : {}) };
}
