import { createHash } from 'node:crypto';
import { basename, dirname, join, sep } from 'node:path';
import type { ForbiddenRoots } from '../../system/changed-files.ts';
import { entryKind, readPlain } from '../../system/flow-files.ts';
import { listEntries, placeFile, presentFile, projectFolder, readLeft, removeFile } from '../../system/flow-step/index.ts';
import { realPathNow } from '../../system/fsinfo.ts';
import { listZipBytes, readZipBytes } from '../../system/zip.ts';
import { pickProblem, type InputChoice } from './input.ts';
import type { PlaceRunner } from './engine.ts';
import {
  datedName, formulaProblem, numberedName, isTextSheet, isZip, limitsInForce, NO_TOPS, oleMacroProblem, openOutputsProblem, type OutputAllow, type OutputChoice, type OutputLimits, type TrialBrakes,
} from './output-rules.ts';
import { NESTED_MAX, packageProblem } from './output-content.ts';
import { csvFormulas, neutralizeCsv, type OutputLedger } from './step-files.ts';
import type { KeptPort } from './kept.ts';
import { trimSeries, writeSame } from './open-writing.ts';
import type { LeftFile } from './state.ts';
import type { Writing } from './writing.ts';

/**
 * What a step left in salida/, taken to the folder the person chose (spec 6, «Lo que sale»): checked
 * as a whole first (output-rules.ts), each file read once and looked into (macros, a sheet's
 * formulas), and only then written, each under a new name with the run's date and time, so a file of
 * the person's is never written over. Nothing is written unless everything passes. Without a folder
 * (a trial) it checks all this and writes nothing.
 */

/** The most of one part read to look into it. */
const PART_XML_MAX = 64 * 1024 * 1024;
/** How many names with a number are tried when the run's own is taken. */
const NAME_TRIES = 100;

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** Why a file's content cannot reach the person, or null: macros, parts that reach outside, dangerous formulas; what the person allowed passes. */
async function contentProblem(bytes: Buffer, allow: OutputAllow): Promise<string | null> {
  // Both brakes off: nothing is left to look for inside.
  if (allow.anyFormula && allow.runnable) return null;
  const ole = allow.runnable ? null : oleMacroProblem(bytes);
  if (ole) return ole;
  return isZip(bytes) ? zipProblem(bytes, 0, allow) : null;
}

/** A zip (an Office or OpenDocument file, or one inside another, `depth` deep) looked into whole, in memory. */
async function zipProblem(bytes: Buffer, depth: number, allow: OutputAllow): Promise<string | null> {
  let listed;
  try { listed = await listZipBytes(bytes); } catch { return 'it looks like a zip (an Office document) that cannot be opened to check it'; }
  // More parts than are read to check them: the whole file is refused, never only its first ones.
  if (listed.total > listed.entries.length) return `it has more than ${listed.entries.length} parts, more than are read to check it`;
  const files = listed.entries.filter((e) => !e.dir);
  const byName = new Map(files.map((e) => [e.name, e.index]));
  const nested = depth + 1 < NESTED_MAX ? (inner: Buffer) => zipProblem(inner, depth + 1, allow) : undefined;
  try {
    return await packageProblem(files.map((e) => e.name), async (name) => (await readZipBytes(bytes, byName.get(name)!, PART_XML_MAX)).data, nested, allow);
  } catch {
    return 'one of its parts cannot be read to check it';
  }
}

type Entries = Exclude<Awaited<ReturnType<typeof listEntries>>, null>;

/** salida/ checked whole and each file read once with what the person allowed, or why not. A CSV keeps its formulas only when any formula is allowed. */
async function checkedFiles(work: string, entries: Entries, limits: OutputLimits, allow: OutputAllow): Promise<{ path: string; bytes: Buffer }[] | string> {
  const bad = openOutputsProblem(entries, limits, allow);
  if (bad) return bad;
  const files: { path: string; bytes: Buffer }[] = [];
  for (const e of entries) {
    if (e.kind !== 'file') continue;
    const abs = join(work, 'salida', ...e.path.split('/'));
    let bytes: Buffer;
    try { bytes = await readLeft(abs, limits.fileBytes); } catch (err) { return `«${e.path}»: ${(err as Error).message}`; }
    const inside = await contentProblem(bytes, allow) ?? (isTextSheet(e.path) && allow.anyFormula ? csvProblem(bytes, allow) : null);
    if (inside) return `«${e.path}»: ${inside}`;
    files.push({ path: e.path, bytes: isTextSheet(e.path) && !allow.anyFormula ? Buffer.from(neutralizeCsv(bytes.toString('utf8'))) : bytes });
  }
  return files;
}

/** A CSV that leaves with its formulas (any formula allowed): a call to another program in any of them stays with the brake of what runs. */
function csvProblem(bytes: Buffer, allow: OutputAllow): string | null {
  for (const f of csvFormulas(bytes.toString('utf8'))) {
    const bad = formulaProblem(f, allow);
    if (bad) return bad;
  }
  return null;
}

/**
 * When what stopped salida/ is a brake the person can turn off on the routine's card, which one:
 * said after the reason, so the session can tell the person rather than work around it. Looked for
 * only once it failed: the same check again with one brake off, then the other, then both.
 */
async function brakeHint(work: string, entries: Entries, limits: OutputLimits, allow: OutputAllow): Promise<string> {
  const passes = async (more: OutputAllow) => typeof await checkedFiles(work, entries, more.noTops ? NO_TOPS : limits, { ...allow, ...more }) !== 'string';
  const names: string[] = [];
  if (!allow.anyFormula && await passes({ anyFormula: true })) names.push('allow any formula');
  else if (!allow.runnable && await passes({ runnable: true })) names.push('allow documents with macros and files that run');
  else if (!allow.anyFormula && !allow.runnable && await passes({ anyFormula: true, runnable: true })) names.push('allow any formula', 'allow documents with macros and files that run');
  else if (!allow.noTops && await passes({ noTops: true })) names.push('raise the tops, or no tops');
  return names.length ? ` (a brake the person can turn off on the routine's card: ${names.map((n) => `«${n}»`).join(' and ')})` : '';
}

/**
 * salida/ to the person's folder. `stamp` is the run's date and time (`2026-12-10-0930`). `ledger`
 * keeps what was written, so a run cut after writing and taken up again does not leave the same
 * file twice. `writing` says how (writing.ts): by default each file under a new dated name, all
 * kept; `mismo` replaces its own file keeping the version there (`kept`), or leaves a new dated one
 * when it cannot; `nuevo` with `keep` takes the older files of each series to the trash. Null when
 * all went well, else why (nothing written).
 */
export async function leaveOpen(work: string, o: {
  dest: OutputChoice | null; stamp: string; ledger: OutputLedger | null;
  /** A trial from the card (no folder): the brakes and tops the person has there now; absent, every brake on. */
  brakes?: TrialBrakes | null;
  forbidden: string[] | ForbiddenRoots; deny: readonly string[]; system?: (real: string) => Promise<boolean>;
  /** Which run, case and step leaves these files (any text naming them): a step repeated after a cut replaces its own file instead of leaving another. */
  slot?: string;
  /** Filled with where each file is now, relative to the chosen folder (`informes/parte-2026-12-10-0930.docx`): «Dejó» on the run says these. */
  wrote?: LeftFile[];
  /** How this step's files are written; the step's id names its series across runs (`series`). */
  writing?: Writing; series?: string; run?: string | null;
  /** Where the versions of a replaced file are kept, and Battuta's trash for the older ones: without them, every file under a new name, all kept. */
  kept?: KeptPort | null; trash?: ((abs: string) => Promise<boolean>) | null;
}): Promise<string | null> {
  // A trial has no folder: the brakes its card has now, else every brake on.
  const own = o.dest ?? o.brakes ?? null;
  const limits = limitsInForce(own);
  const allow: OutputAllow = own?.allow ?? {};
  const entries = await listEntries(join(work, 'salida'), limits.files * 4).catch((e: NodeJS.ErrnoException) => e);
  if (entries instanceof Error) return `salida/ cannot be listed: ${entries.code ?? entries.message}`;
  if (entries === null) return `more than ${limits.files} files`;
  const read = await checkedFiles(work, entries, limits, allow);
  if (typeof read === 'string') return `${read}${await brakeHint(work, entries, limits, allow)}`;
  const files = read;
  if (!o.dest || !files.length) return null;
  // The folder, looked at again now: it may have been moved, become a link or a forbidden place since it was chosen.
  const where = await pickProblem(o.dest.path, 'carpeta', { forbidden: o.forbidden, deny: o.deny, output: true, ...(o.system ? { system: o.system } : {}) });
  if (where) return `the folder chosen for what the flow leaves ${where === 'missing' ? 'is no longer there' : where === 'hidden' ? 'is inside a hidden folder' : 'is in a forbidden place'}`;
  const root = await realPathNow(o.dest.path);
  if (!root) return 'the folder chosen for what the flow leaves is no longer there';
  const mode = o.writing?.mode ?? 'por_caso';
  /** Each series trimmed after the files, with the folder it writes in now. */
  const trimmed = new Map<string, string>();
  try {
    for (const f of files) {
      const parts = f.path.split('/');
      const name = parts.pop()!;
      const dir = await projectFolder(root, parts);
      const sha = sha256(f.bytes);
      const slot = o.slot ? sha256(Buffer.from(`${o.slot}\0${f.path}`)) : undefined;
      const series = o.series !== undefined ? sha256(Buffer.from(`${o.series}\0${f.path}`)) : undefined;
      if (series && mode === 'nuevo') trimmed.set(series, dir);
      let apart = false;
      if (mode === 'mismo' && o.ledger && o.kept) {
        const same = await writeSame({ dir, name, rel: f.path, bytes: f.bytes, sha256: sha, ledger: o.ledger, kept: o.kept, slot, series, run: o.run ?? null });
        if (same !== 'apart') { o.wrote?.push(same); continue; }
        apart = true;
      }
      const left = (path: string): LeftFile => ({ path, ...(apart ? { apart: true as const } : {}) });
      // Repeated after a cut: the name this same run, case and step had for it. Replaced only while
      // it is still the file this routine wrote there (or not there at all); else a new name.
      const was = slot ? await o.ledger?.slotted?.(slot) : null;
      if (was && dirname(was) === dir && !apart) {
        const there = await presentFile(was);
        const mine = there.kind === 'file' && await o.ledger!.owns(was, there.sha256);
        if (there.kind === 'file' && there.sha256 === sha && mine) { o.wrote?.push(left([...parts, basename(was)].join('/'))); continue; }
        if (there.kind === 'none' || mine) {
          await o.ledger!.claim(was, sha, slot, series, o.run ?? undefined, [...parts, basename(was)].join('/'));
          await placeFile(dir, basename(was), f.bytes, there.kind !== 'none');
          o.wrote?.push(left([...parts, basename(was)].join('/')));
          continue;
        }
      }
      for (let n = 1; ; n++) {
        if (n > NAME_TRIES) return `«${f.path}»: no free name for it in the chosen folder`;
        const candidate = datedName(name, o.stamp, n);
        const key = join(dir, candidate);
        const there = await presentFile(key);
        // Written by this same run before a cut: it is there already.
        if (there.kind === 'file' && there.sha256 === sha && await o.ledger?.owns(key, sha)) { o.wrote?.push(left([...parts, candidate].join('/'))); break; }
        if (there.kind !== 'none') continue;
        await o.ledger?.claim(key, sha, slot, series, o.run ?? undefined, [...parts, candidate].join('/'));
        try { await placeFile(dir, candidate, f.bytes, false); o.wrote?.push(left([...parts, candidate].join('/'))); break; } catch (e) {
          if (!/appeared while/.test((e as Error).message)) throw e;
        }
      }
    }
    const keep = o.writing?.keep;
    if (keep != null && o.ledger && o.trash) for (const [series, dir] of trimmed) await trimSeries({ root, dir, series, keep, run: o.run ?? null, ledger: o.ledger, trash: o.trash, ...(o.wrote ? { wrote: o.wrote } : {}) });
  } catch (e) { return (e as Error).message; }
  return null;
}

/**
 * A case's own file left in the folder the person chose (`dejar`), under `parts` and `name` (already
 * checked by placeTarget): the bytes the run took (never read again), under its own name or `-2`,
 * `-3`… when that one is taken, so nothing is written over. Moved only when the person chose it:
 * the original is removed after the copy is in place, and only while it is still those same bytes
 * and inside what the person chose; otherwise it stays and the step says so. Taken up after a cut,
 * a copy this routine already left is not made twice.
 */
export async function placeCase(o: {
  bytes: Buffer; original: string; key: string; parts: string[]; name: string; dest: OutputChoice; ledger: OutputLedger | null;
  forbidden: string[] | ForbiddenRoots; deny: readonly string[]; inside: (real: string) => boolean; system?: (real: string) => Promise<boolean>;
}): Promise<{ ok: true; output: Record<string, unknown> } | { ok: false; error: string }> {
  if (sha256(o.bytes) !== o.key) return { ok: false, error: 'changed: the file is not the one the run took' };
  const where = await pickProblem(o.dest.path, 'carpeta', { forbidden: o.forbidden, deny: o.deny, output: true, ...(o.system ? { system: o.system } : {}) });
  if (where) return { ok: false, error: `place: the folder chosen for what the flow leaves ${where === 'missing' ? 'is no longer there' : where === 'hidden' ? 'is inside a hidden folder' : 'is in a forbidden place'}` };
  const root = await realPathNow(o.dest.path);
  if (!root) return { ok: false, error: 'place: the folder chosen for what the flow leaves is no longer there' };
  let placed = '';
  try {
    const dir = await projectFolder(root, o.parts);
    for (let n = 1; !placed; n++) {
      if (n > NAME_TRIES) return { ok: false, error: `place: no free name for «${o.name}»` };
      const candidate = numberedName(o.name, n);
      const at = join(dir, candidate);
      // The case itself, already where it goes (a folder sorted into itself): nothing to do.
      if (at === o.original) { placed = candidate; break; }
      const there = await presentFile(at);
      if (there.kind === 'file' && there.sha256 === o.key && await o.ledger?.owns(at, o.key)) { placed = candidate; break; }
      if (there.kind !== 'none') continue;
      await o.ledger?.claim(at, o.key);
      try { await placeFile(dir, candidate, o.bytes, false); placed = candidate; } catch (e) {
        if (!/appeared while/.test((e as Error).message)) throw e;
      }
    }
    const destino = [...o.parts, placed].join('/');
    if (!o.dest.move || join(dir, placed) === o.original) return { ok: true, output: { destino, movido: false } };
    // Moved: the original goes only if it is still the file the run took, inside what the person chose.
    const real = await realPathNow(o.original);
    const now = real && o.inside(real) && (await entryKind(real)) === 'file' ? await readPlain(real, o.bytes.length + 1) : null;
    if (!now || !('bytes' in now) || !now.bytes || sha256(now.bytes) !== o.key) return { ok: true, output: { destino, movido: false, aviso: 'the original changed or moved since the run took it: it stays where it was' } };
    await removeFile(real!);
    return { ok: true, output: { destino, movido: true } };
  } catch (e) { return { ok: false, error: `place: ${(e as Error).message}` }; }
}

/**
 * The `dejar` port of a routine's run: the case's bytes the run holds, the folder the person chose
 * for what the flow leaves (and whether to move), what this routine wrote, and what the person chose
 * as input, the only place an original is ever removed from.
 */
export function casePlacer(o: {
  /** What the person chose: the only places an original is ever removed from (one, or each entry). */
  held: (path: string) => Buffer | undefined; from?: InputChoice | readonly InputChoice[] | null; output?: OutputChoice | null; ledger: OutputLedger | null;
  forbidden: string[] | ForbiddenRoots; deny: readonly string[]; system?: (real: string) => Promise<boolean>;
}): PlaceRunner {
  return async (req) => {
    if (!o.output) return { ok: false, error: 'place: no folder was chosen for what the flow leaves' };
    const bytes = o.held(req.caseFile.path);
    if (!bytes) return { ok: false, error: 'place: the case is not the file the run took' };
    const choices = !o.from ? [] : Array.isArray(o.from) ? o.from : [o.from];
    const roots = (await Promise.all(choices.map((c) => realPathNow(c.path)))).filter((r): r is string => !!r);
    const inside = (real: string) => roots.some((root) => real === root || real.startsWith(`${root}${sep}`));
    return placeCase({ bytes, original: req.caseFile.path, key: req.caseFile.key, parts: req.parts, name: req.name, dest: o.output, ledger: o.ledger, forbidden: o.forbidden, deny: o.deny, inside, ...(o.system ? { system: o.system } : {}) });
  };
}
