import { createHash } from 'node:crypto';
import { basename, extname, isAbsolute, join, sep } from 'node:path';
import type { Entrada } from './definition.ts';
import { forbiddenPlace, type ForbiddenRoots } from '../../system/changed-files.ts';
import { entryKind, pickedFiles, readPlain, realOrNearest, statNow } from '../../system/flow-files.ts';
import { realPathNow } from '../../system/fsinfo.ts';
import { INPUT_FOLDER } from './step-files.ts';

/**
 * What the person points a flow at (spec 6, «Lo que entra»): one or more things, each a folder, a
 * file or nothing, chosen with the picker inside or outside the project, never a path a session
 * writes. Checked when they are chosen and again when a run reads them: there, by their real path,
 * not a forbidden place nor one of Battuta's own folders, of the kind the flow asks for and, for a
 * file, with one of the extensions it takes. A run reads them once: each file's bytes give its key,
 * and a step gets a copy of them under fixed names (`entrada/f0001.pdf`, or `entrada/<id>/f0001.pdf`
 * when several enter), the original names only as data, as with a case's file.
 */

/** The tops of what a run reads of the person's choice, all its entries together. */
export const INPUT_LIMITS = { files: 2_000, fileBytes: 50 * 1024 * 1024, totalBytes: 500 * 1024 * 1024, depth: 4 };

export type InputKind = 'carpeta' | 'fichero' | 'nada';

/** One file of the choice: its path there (data), its fixed name in a step's work folder, where it is, its key and size. */
export interface InputFile { name: string; fixed: string; path: string; key: string; size: number }

/** One thing the person chose, read once: its id, its kind, its name (data), its real path and its files. */
export interface EntryInput { id: string; kind: InputKind; name: string; root: string | null; files: InputFile[] }

/**
 * What the person chose, read once. `kind`, `name`, `root` and `files` are the first entry (or
 * nothing), as a flow with one entry reads them; `entries` has them all, each with its id.
 */
export interface FlowInput { kind: InputKind; name: string; root: string | null; files: InputFile[]; entries: EntryInput[] }

/** The person's choices as a routine keeps them: the path of each entry, by its id. */
export type InputChoices = Record<string, InputChoice>;
export interface InputChoice { path: string }

export type PickCode = 'not-absolute' | 'missing' | 'not-folder' | 'not-file' | 'forbidden' | 'hidden' | 'not-accepted';

const sha256 = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const within = (real: string, dir: string) => real === dir || real.startsWith(`${dir}${sep}`);

/** Whether the name's extension is one of `accept` (lowercase, like `.csv`); true when it takes any. */
const accepted = (name: string, accept: readonly string[] | undefined): boolean => !accept?.length || accept.includes(extname(name).toLowerCase());

/**
 * Why `path` is not a place the person may choose, or null: a full path that is there, of the kind
 * asked, by its real path not a forbidden place, not one of Battuta's own folders (`deny`) nor a
 * server's system folder (`system`). A file may say the extensions it takes (`accept`). Where files
 * are left (`output`), nothing hidden on the way either: `.git`, `.battuta-project` or a program's
 * settings folder are never written into.
 */
export async function pickProblem(path: string, want: 'carpeta' | 'fichero', o: { forbidden: string[] | ForbiddenRoots; deny: readonly string[]; output?: boolean; accept?: readonly string[]; system?: (real: string) => Promise<boolean> }): Promise<PickCode | null> {
  if (!isAbsolute(path) || path.includes('\0')) return 'not-absolute';
  const real = await realPathNow(path);
  if (!real) return 'missing';
  // The real path has no link left on the way: what is there is what is read.
  const kind = await entryKind(real).catch(() => 'missing' as const);
  if (kind === 'missing') return 'missing';
  if (want === 'carpeta' && kind !== 'folder') return 'not-folder';
  if (want === 'fichero' && kind !== 'file') return 'not-file';
  if (want === 'fichero' && !accepted(basename(real), o.accept)) return 'not-accepted';
  if (await forbiddenPlace(real, o.forbidden) || await forbiddenPlace(path, o.forbidden)) return 'forbidden';
  for (const d of o.deny) {
    const denied = (await realOrNearest(d)) ?? d;
    if (within(real, denied) || within(denied, real)) return 'forbidden';
  }
  if (await o.system?.(real)) return 'forbidden';
  if (o.output && real.split(sep).some((p) => p.startsWith('.'))) return 'hidden';
  return null;
}

/** The fixed name of the `n`-th file of the choice in a step's work folder: `entrada/f0001` and its extension in lowercase. */
export function fixedInputName(n: number, original: string): string {
  const ext = extname(original).toLowerCase();
  return `${INPUT_FOLDER}/f${String(n).padStart(4, '0')}${/^\.[a-z0-9]{1,10}$/.test(ext) ? ext : ''}`;
}

/** The same under the entry's own folder, when several things enter: `entrada/<id>/f0001.csv`. */
export function fixedEntryName(id: string, n: number, original: string): string {
  const ext = extname(original).toLowerCase();
  return `${INPUT_FOLDER}/${id}/f${String(n).padStart(4, '0')}${/^\.[a-z0-9]{1,10}$/.test(ext) ? ext : ''}`;
}

/**
 * One thing the person chose, read once: each plain file under it (a folder `depth` down at most,
 * no links, nothing hidden) read without following a link, its bytes giving its key. A file touched
 * in the last minute (`fresh`), or while it was read, waits for the next run (a cloud folder half
 * synced): it is counted in `recent` and left out. Past the tops the run does not start, and says
 * why: a part of the folder is never quietly left out.
 */
export async function readInput(kind: InputKind, choice: InputChoice | null | undefined, o: { fresh: number; forbidden: string[] | ForbiddenRoots; deny: readonly string[]; limits?: typeof INPUT_LIMITS; accept?: readonly string[]; fixed?: (n: number, name: string) => string; system?: (real: string) => Promise<boolean> }): Promise<{ ok: true; input: EntryInput; recent: number } | { ok: false; error: string }> {
  if (kind === 'nada') return { ok: true, input: { id: '', kind, name: '', root: null, files: [] }, recent: 0 };
  if (!choice) return { ok: false, error: `no-input: the person has not chosen the ${kind === 'carpeta' ? 'folder' : 'file'} this flow works on` };
  const limits = o.limits ?? INPUT_LIMITS;
  const bad = await pickProblem(choice.path, kind, { ...o, ...(o.accept ? { accept: o.accept } : {}) });
  if (bad) return { ok: false, error: `input: what the person chose ${bad === 'forbidden' ? 'is in a forbidden place' : bad === 'missing' ? 'is no longer there' : bad === 'not-accepted' ? `is not a ${(o.accept ?? []).join(' or ')} file` : `is not a ${kind === 'carpeta' ? 'folder' : 'file'}`}` };
  const root = (await realPathNow(choice.path))!;
  const listed = kind === 'fichero'
    ? { ok: true as const, files: [{ rel: basename(root).normalize('NFC'), path: root, size: 0, changedAt: (await statNow(root))?.changedAt ?? 0 }] }
    : await pickedFiles(root, { max: limits.files, depth: limits.depth });
  if (!listed.ok) return { ok: false, error: `input: more than ${limits.files} files in what the person chose` };
  const files: InputFile[] = [];
  let recent = 0;
  let total = 0;
  for (const f of listed.files) {
    if (Math.floor(f.changedAt) > o.fresh) { recent++; continue; }
    const got = await readPlain(f.path, limits.fileBytes);
    if (!('bytes' in got)) continue;
    if (!got.bytes) return { ok: false, error: `input: «${f.rel}» is bigger than ${limits.fileBytes / 1024 / 1024} MB` };
    const after = await statNow(f.path);
    if (!after || after.changedAt !== f.changedAt) { recent++; continue; }
    total += got.bytes.length;
    if (total > limits.totalBytes) return { ok: false, error: `input: more than ${limits.totalBytes / 1024 / 1024} MB in what the person chose` };
    files.push({ name: f.rel, fixed: (o.fixed ?? fixedInputName)(files.length + 1, f.rel), path: f.path, key: sha256(got.bytes), size: got.bytes.length });
  }
  return { ok: true, input: { id: '', kind, name: basename(root).normalize('NFC'), root, files }, recent };
}

/**
 * Every entry the flow asks for, read once for a run; or which one cannot be read and why. The tops
 * count them all together. With one entry its files keep the flat names of a flow with one thing
 * (`entrada/f0001.pdf`); with several, each goes under its own folder.
 */
export async function readInputs(entradas: readonly Entrada[], choices: InputChoices | null | undefined, o: { fresh: number; forbidden: string[] | ForbiddenRoots; deny: readonly string[]; limits?: typeof INPUT_LIMITS; system?: (real: string) => Promise<boolean> }): Promise<{ ok: true; input: FlowInput; recent: number } | { ok: false; error: string }> {
  if (!entradas.length) return { ok: true, input: { kind: 'nada', name: '', root: null, files: [], entries: [] }, recent: 0 };
  const many = entradas.length > 1;
  const entries: EntryInput[] = [];
  let recent = 0;
  const tops = o.limits ?? INPUT_LIMITS;
  let left = { files: tops.files, totalBytes: tops.totalBytes, fileBytes: tops.fileBytes, depth: tops.depth };
  for (const e of entradas) {
    const got = await readInput(e.tipo, choices?.[e.id], {
      ...o, limits: left, ...(e.acepta ? { accept: e.acepta } : {}),
      fixed: many ? (n, name) => fixedEntryName(e.id, n, name) : fixedInputName,
    });
    if (!got.ok) return got;
    const { input: entry, recent: waiting } = got;
    entries.push({ ...entry, id: e.id });
    recent += waiting;
    // The tops count them all: what one entry took is not there for the next.
    left = { ...left, files: Math.max(0, left.files - entry.files.length), totalBytes: Math.max(0, left.totalBytes - entry.files.reduce((n, f) => n + f.size, 0)) };
  }
  const first = entries[0]!;
  return { ok: true, input: { kind: first.kind, name: first.name, root: first.root, files: first.files, entries }, recent };
}

/** The examples' own choice (`ejemplos/entrada/`), its bytes already read: what a trial splits, never the person's real folder. */
export function exampleInput(entradas: readonly Entrada[], dir: string, files: ReadonlyMap<string, Buffer>): FlowInput {
  if (!entradas.length) return { kind: 'nada', name: '', root: null, files: [], entries: [] };
  const many = entradas.length > 1;
  const entries = entradas.map((e): EntryInput => {
    const root = many ? join(dir, INPUT_FOLDER, e.id) : join(dir, INPUT_FOLDER);
    const prefix = many ? `${INPUT_FOLDER}/${e.id}/` : `${INPUT_FOLDER}/`;
    const names = [...files.keys()].filter((k) => k.startsWith(prefix) && k.length > prefix.length).sort();
    const out: InputFile[] = names.map((k, i) => {
      const name = k.slice(prefix.length);
      return { name, fixed: (many ? fixedEntryName(e.id, i + 1, name) : fixedInputName(i + 1, name)), path: join(root, ...name.split('/')), key: sha256(files.get(k)!), size: files.get(k)!.length };
    });
    return { id: e.id, kind: e.tipo, name: many ? e.id : INPUT_FOLDER, root, files: e.tipo === 'fichero' ? out.slice(0, 1) : out };
  });
  const first = entries[0]!;
  return { kind: first.kind, name: first.name, root: first.root, files: first.files, entries };
}

/** One entry as a step's entrada.json says it: its kind, its name, and each file by its fixed name with its original one as data. */
const entryBlock = (e: { kind: InputKind; name: string; files: InputFile[] }) => ({
  tipo: e.kind, nombre: e.name,
  ficheros: e.files.map((f) => ({ nombre: f.name, fichero: f.fixed, clave: f.key, tamano: f.size })),
});

/** What a step's entrada.json says of the choice: each entry by its id, and the first one also at the top (`tipo`, `nombre`, `ficheros`). */
export const inputBlock = (input: FlowInput) => ({
  ...entryBlock(input),
  entradas: input.entries.map((e) => ({ id: e.id, ...entryBlock(e) })),
});

/** Whether `real` is inside any of the things the person chose (a folder, or the file itself). */
export const inInput = (input: FlowInput | null | undefined, real: string): boolean => {
  if (!input) return false;
  const entries = input.entries.length ? input.entries : [{ kind: input.kind, root: input.root }];
  return entries.some((e) => !!e.root && (e.kind === 'fichero' ? real === e.root : within(real, e.root)));
};
