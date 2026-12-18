import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { DEMO_ROLES, DEMO_TRIES, type DemoTryFound } from '../shared/demo-tries.ts';
import { convert } from './export/convert.ts';

/**
 * The demo project's files. Its sources live next to the code, one folder per language
 * (`src/kit/demo/<language>/`, with that language's file names): Markdown and CSV, made into Word and Excel here with the same
 * converter as `export_file`, and the invoices as PDFs already made (scripts/make-demo-pdfs.ts).
 * Nothing binary but those, and nothing fetched: the project is made the same way on any system.
 */

/** Its folder's name, the same in every language; on screen it is «Proyecto demo» or «Demo project». */
export const DEMO_FOLDER = 'demo-project';
/** Inside the folder, written when it is made: what tells Battuta's demo from any other folder with that name. */
export const DEMO_MARK = '.battuta-demo';
export const DEMO_SOURCES = fileURLToPath(new URL('../kit/demo/', import.meta.url));

/**
 * `owner`: the id of the person whose demo it is (their `demo-project.json` keeps the same one). With
 * several people sharing one home, the same folder is everyone's place for it: the id tells theirs.
 */
const MarkSchema = z.object({ createdAt: z.number(), lang: z.string().max(10), owner: z.string().max(100).optional() });
export type DemoMark = z.infer<typeof MarkSchema>;

/** The mark inside a folder: a plain file (never through a link) that reads as one; null otherwise. */
export async function readDemoMark(folder: string): Promise<DemoMark | null> {
  const file = join(folder, DEMO_MARK);
  const st = await lstat(file).catch(() => null);
  if (!st?.isFile() || st.size > 4096) return null;
  try { return MarkSchema.parse(JSON.parse(await readFile(file, 'utf8'))); } catch { return null; }
}

/** What is at a path: nothing, a real folder, or something else (a file, a link). Never follows a link. */
export async function pathKind(path: string): Promise<'none' | 'folder' | 'other'> {
  const st = await lstat(path).catch(() => null);
  return !st ? 'none' : st.isDirectory() ? 'folder' : 'other';
}

/** `{{date:+3}}`: today plus (or minus) that many days, as YYYY-MM-DD; so the dates in it are always near. */
export function withDates(text: string, now: number): string {
  return text.replace(/\{\{date:([+-]\d{1,3})\}\}/g, (_, d: string) => new Date(now + Number(d) * 86_400_000).toISOString().slice(0, 10));
}

/**
 * The demo's guide at its root, `LEEME.md` or `README.md`: kept as Markdown, so Ficheros
 * shows it and any assistant reads it as it is.
 */
const kindOf = (rel: string): 'docx' | 'xlsx' | null => (/^(LEEME|README)\.md$/.test(rel) ? null : /\.md$/i.test(rel) ? 'docx' : /\.csv$/i.test(rel) ? 'xlsx' : null);

async function sources(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await sources(dir, r)));
    else if (e.isFile()) out.push(r);
  }
  return out.sort();
}

/**
 * Fills an empty folder Battuta just made with the demo of a language: the mark first, so a folder
 * left half made is still known as the demo; then each file, Markdown as Word and CSV as Excel.
 * Writes only inside `folder`, never over a file (`wx`).
 */
export async function writeDemoContent(folder: string, lang: 'es' | 'en', now: number, owner?: string, root = DEMO_SOURCES): Promise<void> {
  await writeFile(join(folder, DEMO_MARK), `${JSON.stringify({ createdAt: now, lang, ...(owner ? { owner } : {}) } satisfies DemoMark)}\n`, { flag: 'wx' });
  const src = join(root, lang);
  for (const rel of await sources(src)) {
    const from = join(src, ...rel.split('/'));
    const kind = kindOf(rel);
    const to = join(folder, ...(kind ? rel.replace(/\.(md|csv)$/i, `.${kind}`) : rel).split('/'));
    await mkdir(dirname(to), { recursive: true });
    if (!kind) { await copyFile(from, to, constants.COPYFILE_EXCL); continue; }
    const text = withDates(await readFile(from, 'utf8'), now);
    const out = await convert({ name: rel.split('/').pop()!, bytes: new TextEncoder().encode(text), to: kind, when: now });
    await writeFile(to, out.data, { flag: 'wx' });
  }
}

/** What a language's demo holds, by path inside the project (the files `writeDemoContent` writes). */
export async function demoFiles(lang: 'es' | 'en', root = DEMO_SOURCES): Promise<string[]> {
  return (await sources(join(root, lang))).map((r) => { const k = kindOf(r); return k ? r.replace(/\.(md|csv)$/i, `.${k}`) : r; }).sort();
}

/**
 * «Prueba esto»: the tries whose files are all in the demo, each file found by its role:
 * a plain file or folder (never through a link) with one of the role's names. One with a file missing
 * is left out.
 */
export async function findDemoTries(folder: string): Promise<DemoTryFound[]> {
  // Every step a real folder, never a link: a linked `bandeja/` is not the demo's.
  const is = async (rel: string, dir: boolean) => {
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i++) {
      const up = await lstat(join(folder, ...parts.slice(0, i))).catch(() => null);
      if (!up?.isDirectory()) return false;
    }
    const st = await lstat(join(folder, ...parts)).catch(() => null);
    return !!st && (dir ? st.isDirectory() : st.isFile());
  };
  const out: DemoTryFound[] = [];
  for (const x of DEMO_TRIES) {
    const files: string[] = [];
    for (const role of x.roles) {
      const r = DEMO_ROLES[role];
      let found: string | null = null;
      for (const n of r.names) if (await is(n, !!r.folder)) { found = n; break; }
      if (!found) break;
      files.push(found);
    }
    if (files.length === x.roles.length) out.push({ id: x.id, files });
  }
  return out;
}
