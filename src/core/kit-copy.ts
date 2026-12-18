import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { readTree, copyPlainTree, folderExists } from '../system/library-files.ts';
import { readJson, writeJsonAtomic } from '../system/store.ts';
import { KIT_LAYER } from '../shared/recipes.ts';

/**
 * «Hacer mi copia» of a recipe of the kit: the copy remembers which included one it came from and
 * its fingerprint, so Recetas can say «La incluida ha cambiado» when a new version of Battuta
 * changes it. Kept beside «Tuya» (`kit-copies.json`), never in the copy, which is the person's:
 * «Quedarme con la mía» moves the mark and leaves every byte of the copy as it was.
 *
 * The fingerprint is the folder whole (its files by name and their bytes), not only `SKILL.md`:
 * a recipe may bring a script or a reference, and a change to any of them is a change. Each language
 * has its own fingerprint: the included recipes have the same name in `es` and `en`, and their text
 * changes, so a copy made in one language is not said to have changed by a switch of the interface.
 * «Quedarme con la mía» moves only the language being looked at.
 */
const Copy = z.object({
  layer: z.string().max(4200),
  /** The fingerprint before languages were told apart: read, never written (it cannot say which one). */
  sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  /** One fingerprint per language (`es`, `en`): the included one of that language. */
  langs: z.record(z.string().max(10), z.string().regex(/^[0-9a-f]{64}$/)).optional(),
});
const FileSchema = z.object({ version: z.literal(1), copies: z.record(z.string().max(200), Copy) });
type CopyFile = z.infer<typeof FileSchema>;

/** Bigger than any recipe of the kit; one over it is not fingerprinted, and its copy is not marked. */
const LIMITS = { files: 2000, bytes: 50 * 1024 * 1024 };
/** The kit's languages, as its folders name them. */
const LANGS = ['es', 'en'] as const;

const fileOf = (userDir: string) => join(userDir, 'kit-copies.json');
const langOf = (kitDir: string) => basename(kitDir);

/** One write at a time: a listing that marks a copy and a copy that marks itself never interleave. */
let writing: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = writing.catch(() => {}).then(fn);
  writing = next;
  return next;
};

/** The folder's fingerprint: every file's name and bytes, in name order; null when it cannot be read whole. */
export async function fingerprint(dir: string): Promise<string | null> {
  try {
    if (!(await folderExists(dir))) return null;
    const files = (await readTree(dir, LIMITS)).sort((a, b) => a.rel.localeCompare(b.rel));
    const h = createHash('sha256');
    for (const f of files) { h.update(f.rel); h.update('\0'); h.update(f.data); h.update('\0'); }
    return h.digest('hex');
  } catch { return null; }
}

async function read(userDir: string): Promise<CopyFile> {
  return readJson(fileOf(userDir), FileSchema, () => ({ version: 1 as const, copies: {} }));
}

/** Keeps the fingerprints of an included recipe for its copy, by language, merging with what was there. */
export async function rememberKitCopy(userDir: string, name: string, langs: Record<string, string>): Promise<void> {
  await serial(async () => {
    const f = await read(userDir);
    const before = f.copies[name];
    await writeJsonAtomic(fileOf(userDir), { version: 1 as const, copies: { ...f.copies, [name]: { layer: KIT_LAYER, langs: { ...before?.langs, ...langs } } } });
  });
}

/** The fingerprints of a kit recipe in every language the kit has, from the folder of the one copied. */
async function fingerprintsOf(from: string, name: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const root = dirname(dirname(from));
  for (const lang of LANGS) {
    const sha = await fingerprint(join(root, lang, name));
    if (sha) out[lang] = sha;
  }
  // A kit with another shape (a test's folder): at least the one it was copied from.
  if (!Object.keys(out).length) {
    const sha = await fingerprint(from);
    if (sha) out[langOf(dirname(from))] = sha;
  }
  return out;
}

/**
 * Copies a piece of another layer into «Tuya», as «Hacer mi copia», and — for a recipe of the kit —
 * keeps the included one's fingerprints for the warning. The copy itself is written first: a mark
 * that cannot be kept never holds a copy back.
 */
export async function copyIntoOwn(from: string, to: string, userDir: string, layer: string, name: string): Promise<void> {
  await copyPlainTree(from, to);
  if (layer !== KIT_LAYER) return;
  const langs = await fingerprintsOf(from, name);
  if (!Object.keys(langs).length) return;
  await rememberKitCopy(userDir, name, langs).catch((e: unknown) => console.error('kit-copies.json:', e));
}

/**
 * The copies whose included recipe changed in the language being looked at. A copy from an older
 * Battuta, or one made before this language was marked, takes that language's included one as it is
 * now: nothing is said of a change nobody can know.
 */
export async function kitCopyChanges(userDir: string, kitDir: string | null, names: readonly string[]): Promise<Set<string>> {
  const changed = new Set<string>();
  if (!kitDir || !names.length) return changed;
  const f = await read(userDir);
  const lang = langOf(kitDir);
  for (const name of names) {
    if (changed.has(name)) continue;
    const now = await fingerprint(join(kitDir, name));
    if (!now) continue;
    const before = f.copies[name]?.langs?.[lang];
    if (!before) { await rememberKitCopy(userDir, name, { [lang]: now }).catch((e: unknown) => console.error('kit-copies.json:', e)); continue; }
    if (before !== now) changed.add(name);
  }
  return changed;
}

/** «Quedarme con la mía»: the included one of this language, as it is now, is what its copy is compared with. */
export async function kitKeepMine(userDir: string, kitDir: string | null, name: string): Promise<boolean> {
  if (!kitDir) return false;
  const now = await fingerprint(join(kitDir, name));
  if (!now) return false;
  await rememberKitCopy(userDir, name, { [langOf(kitDir)]: now });
  return true;
}
