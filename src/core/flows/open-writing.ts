import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { ForbiddenRoots } from '../../system/changed-files.ts';
import { placeFile, presentBytes, presentFile, projectFolder } from '../../system/flow-step/index.ts';
import { realPathNow } from '../../system/fsinfo.ts';
import { pickProblem } from './input.ts';
import type { KeptPort } from './kept.ts';
import { OPEN_CEILINGS, type OutputChoice } from './output-rules.ts';
import type { LeftFile } from './state.ts';
import type { OutputLedger } from './step-files.ts';

/**
 * How a file is written in the folder the person chose, beyond a new name each time (writing.ts):
 * the same file replaced, keeping the version there first; the older files of a series taken to
 * Battuta's trash; and «Volver a esta versión». The one rule under all three: Battuta replaces or
 * takes away only a file this routine wrote, and only while its bytes are still the ones it wrote
 * (its sha256 in the ledger). What the person changed or renamed is theirs: never taken away, and
 * replaced only in «siempre el mismo» once their version is kept.
 */

/** The biggest file there is that is kept before replacing it: one a step could have written. Past it, nothing is replaced. */
const KEEP_READ_MAX = OPEN_CEILINGS.fileBytes;

/** `p` inside `root`, from it with «/»; null when it is not. */
function inside(root: string, p: string): string | null {
  const r = relative(root, p);
  return r && r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r) ? r.split(sep).join('/') : null;
}

/**
 * «Siempre el mismo, reemplazado» for one file: written under its own name. With nothing there, it
 * is placed. With a file there that this routine wrote at that path (as it left it, or changed by
 * the person since), that version is kept first and then replaced; if it cannot be kept, nothing is
 * replaced. A file this routine never wrote there, or something that is not a plain file, is not
 * touched: `apart` says the caller leaves it under a new name. The new bytes are kept too, so each
 * run's file can be brought back from its run.
 */
export async function writeSame(o: {
  dir: string; name: string; rel: string; bytes: Buffer; sha256: string; ledger: OutputLedger; kept: KeptPort;
  slot?: string | undefined; series?: string | undefined; run: string | null;
}): Promise<LeftFile | 'apart'> {
  const key = join(o.dir, o.name);
  const keepNew = () => o.kept.keep({ path: key, rel: o.rel, bytes: o.bytes, why: 'routine', run: o.run });
  const there = await presentBytes(key, KEEP_READ_MAX);
  if (there.kind === 'other' || there.kind === 'big') return 'apart';
  if (there.kind === 'none') {
    await o.ledger.claim(key, o.sha256, o.slot, o.series, o.run ?? undefined, o.rel);
    try { await placeFile(o.dir, o.name, o.bytes, false); } catch (e) {
      if (/appeared while/.test((e as Error).message)) return 'apart';
      throw e;
    }
    const version = await keepNew();
    return { path: o.rel, ...(version ? { version } : {}) };
  }
  const mine = await o.ledger.owns(key, there.sha256);
  if (!mine && !(await o.ledger.ever?.(key))) return 'apart';
  if (there.sha256 === o.sha256) {
    if (!mine) await o.ledger.claim(key, o.sha256, o.slot, o.series, o.run ?? undefined, o.rel);
    const version = await keepNew();
    return { path: o.rel, ...(version ? { version } : {}) };
  }
  const before = await o.kept.keep({ path: key, rel: o.rel, bytes: there.bytes, why: mine ? 'routine' : 'person', run: mine ? null : o.run });
  if (!before) return 'apart';
  await o.ledger.claim(key, o.sha256, o.slot, o.series, o.run ?? undefined, o.rel);
  await placeFile(o.dir, o.name, o.bytes, true);
  const version = await keepNew();
  return { path: o.rel, replaced: true, ...(version ? { version } : {}), ...(!mine ? { kept: before } : {}) };
}

/** How many older files one run looks at past the ones kept: the rest wait for the next run. */
const TRIM_LOOK = 50;

/**
 * «Guardar solo los últimos N» for one series (a step's file across runs): it counts runs, not
 * files, so a step that leaves a file per case keeps every case of the last N runs, and the run
 * going on (`run`) is one of them and is never touched. Past them, each file still as this routine
 * wrote it goes to Battuta's trash (recoverable there, never removed for good here). One the person
 * changed, renamed or removed is theirs: it stays where it is and is no longer counted. One not in
 * the folder the series writes in now (`dir`: an earlier folder, also one inside the folder chosen
 * now or holding it) is never touched, and is no longer counted either. A file
 * the trash refused stays and is tried again next run.
 */
export async function trimSeries(o: {
  root: string; dir: string; series: string; keep: number; run: string | null; ledger: OutputLedger; trash: (abs: string) => Promise<boolean>; wrote?: LeftFile[];
}): Promise<void> {
  if (!o.ledger.seriesClaims || !o.ledger.forget) return;
  const runs = new Set<string>(o.run ? [o.run] : []);
  const seen = new Set<string>();
  const old: { path: string; sha256: string }[] = [];
  const elsewhere: string[] = [];
  for await (const c of o.ledger.seriesClaims(o.series)) {
    if (seen.has(c.path)) continue;
    seen.add(c.path);
    if (dirname(c.path) !== o.dir || !inside(o.root, c.path)) { elsewhere.push(c.path); continue; }
    const run = c.run ?? `\0${c.path}`;
    if (runs.has(run)) continue;
    if (runs.size < o.keep) { runs.add(run); continue; }
    old.push(c);
    if (old.length >= TRIM_LOOK) break;
  }
  for (const path of elsewhere) await o.ledger.forget(path);
  for (const c of old) {
    const there = await presentFile(c.path).catch(() => ({ kind: 'other' as const }));
    if (there.kind === 'file' && there.sha256 === c.sha256 && await o.ledger.owns(c.path, there.sha256)) {
      if (!(await o.trash(c.path).catch(() => false))) continue;
      o.wrote?.push({ path: inside(o.root, c.path)!, trashed: true });
    }
    await o.ledger.forget(c.path);
  }
}

export type RestoreResult =
  | { ok: true; path: string; same?: true; kept?: string }
  | { ok: false; code: 'gone' | 'place' | 'not-kept' };

/**
 * «Volver a esta versión»: the version's bytes back at its file, inside the folder the person chose
 * now (checked again, as when writing). The file there now is kept first as a version (the person's,
 * when this routine did not write it, kept under the version's run); if it cannot be kept, nothing is written. Already those bytes:
 * nothing to do. The file is this routine's again, so the next run replaces it as its own.
 */
export async function restoreKept(o: {
  id: string; kept: KeptPort; ledger: OutputLedger; dest: OutputChoice | null;
  forbidden: string[] | ForbiddenRoots; deny: readonly string[]; system?: (real: string) => Promise<boolean>;
}): Promise<RestoreResult> {
  const got = await o.kept.read(o.id);
  if (!got) return { ok: false, code: 'gone' };
  if (!o.dest) return { ok: false, code: 'place' };
  const where = await pickProblem(o.dest.path, 'carpeta', { forbidden: o.forbidden, deny: o.deny, output: true, ...(o.system ? { system: o.system } : {}) });
  const root = where ? null : await realPathNow(o.dest.path);
  const rel = root ? inside(root, got.version.path) : null;
  if (!root || !rel) return { ok: false, code: 'place' };
  let dir: string;
  try { dir = await projectFolder(root, rel.split('/').slice(0, -1)); } catch { return { ok: false, code: 'place' }; }
  if (join(dir, basename(got.version.path)) !== got.version.path || dirname(got.version.path) !== dir) return { ok: false, code: 'place' };
  const there = await presentBytes(got.version.path, KEEP_READ_MAX);
  if (there.kind === 'other' || there.kind === 'big') return { ok: false, code: 'place' };
  if (there.kind === 'file' && there.sha256 === got.version.sha256) return { ok: true, path: rel, same: true };
  let kept: string | undefined;
  if (there.kind === 'file') {
    const mine = await o.ledger.owns(got.version.path, there.sha256);
    // The person's, under the run it is brought back from: that run's «Dejó» offers it back.
    const before = await o.kept.keep({ path: got.version.path, rel, bytes: there.bytes, why: mine ? 'routine' : 'person', run: mine ? null : got.version.run });
    if (!before) return { ok: false, code: 'not-kept' };
    if (!mine) kept = before;
  }
  await o.ledger.claim(got.version.path, got.version.sha256);
  await placeFile(dir, basename(got.version.path), got.bytes, there.kind === 'file');
  return { ok: true, path: rel, ...(kept ? { kept } : {}) };
}
