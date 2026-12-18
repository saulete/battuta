import { join, resolve } from 'node:path';
import { isFolderName } from '../shared/folder-name.ts';
import { removeForever } from '../system/trash.ts';
import { filterJsonLines, writeJsonAtomic } from '../system/store.ts';
import { readTextOrNull } from '../system/deliverable-files.ts';
import { FichaSchema, RECORDS_DIR, recordBeside } from './deliverables-records.ts';

/**
 * The disk of a project's part of Entregables, erased for good (by the app that owns it):
 * its folder of copies (with their pieces), the records of its versions, and its rows in the file of
 * rows the dead-row pass removed. Never through the trash, never another project's folder: only a
 * clean folder name becomes a path.
 */
export async function eraseDeliverablesDisk(dir: string, home: string, prunedFile: string, folder: string | null, projectPath: string, recordsDir: string): Promise<void> {
  if (folder && isFolderName(folder)) {
    await removeForever(join(dir, folder));
    await removeForever(join(dir, recordsDir, folder));
  }
  await filterJsonLines(join(home, prunedFile), (line) => prunedRow(line)?.projectPath === projectPath);
}

/** A line of the pruned rows' file: `{ at, row }`, as `writePruned` writes it. */
const prunedRow = (line: unknown): { projectPath?: unknown; path?: unknown } | undefined => (line as { row?: { projectPath?: unknown; path?: unknown } } | null)?.row;

interface Row { path: string; copy?: { file: string; sha256: string } | undefined }

/**
 * Some documents of a project erased for good (an app erasing one person's data), once their rows
 * left the register (`gone`): each copy no row left (`kept`) uses, their entries in the records of
 * versions (a record left with none goes), and their pruned rows. Never through the trash. The
 * copies' paths, so the caller erases what the trash holds of them (a version deleted before).
 */
export async function eraseDocumentsDisk(dir: string, home: string, prunedFile: string, projectPath: string, paths: readonly string[], gone: readonly Row[], kept: readonly Row[]): Promise<string[]> {
  const used = new Set(kept.flatMap((r) => (r.copy ? [r.copy.file] : [])));
  const copies: string[] = [];
  const records = new Set<string>();
  for (const r of gone) {
    const [folder, name, ...more] = r.copy?.file.split('/') ?? [];
    if (!r.copy || more.length || !folder || !name || !isFolderName(folder) || name.startsWith('.')) continue;
    copies.push(join(dir, folder, name));
    records.add(join(dir, RECORDS_DIR, folder, `${r.copy.sha256}.json`)).add(join(dir, folder, recordBeside(r.copy.sha256)));
    if (!used.has(r.copy.file)) await removeForever(join(dir, folder, name));
  }
  const going = new Set(paths.map((p) => resolve(p)));
  for (const file of records) {
    const text = await readTextOrNull(file);
    if (text === null) continue;
    let parsed: ReturnType<typeof FichaSchema.safeParse> | null = null;
    try { parsed = FichaSchema.safeParse(JSON.parse(text)); } catch { parsed = null; }
    const entries = parsed?.success ? parsed.data.entries.filter((e) => !going.has(resolve(e.path))) : [];
    // One that cannot be read may name them too: it goes, and a rebuild only misses those versions.
    if (!entries.length) await removeForever(file);
    else await writeJsonAtomic(file, { ...parsed!.data, entries });
  }
  await filterJsonLines(join(home, prunedFile), (line) => {
    const r = prunedRow(line) ?? {};
    return typeof r.path === 'string' && going.has(resolve(r.path)) && typeof r.projectPath === 'string' && resolve(r.projectPath) === resolve(projectPath);
  });
  return copies;
}

/**
 * Panels deleted whose trash entry left for good (`removed.original`): with eraseDocumentsDisk, the
 * copies no row left (`kept`) uses, their entries in the records of versions and their pruned rows go,
 * so nothing of them stays in Battuta's folder nor comes back with a rebuilt register. A path a row
 * left still has (the panel shown again since) keeps its records.
 */
export async function eraseGonePanels(dir: string, home: string, prunedFile: string, gone: readonly (Row & { projectPath: string })[], kept: readonly Row[]): Promise<void> {
  const byProject = new Map<string, Row[]>();
  for (const r of gone) byProject.set(resolve(r.projectPath), [...(byProject.get(resolve(r.projectPath)) ?? []), r]);
  const still = new Set(kept.map((r) => resolve(r.path)));
  for (const [project, rows] of byProject) {
    const paths = [...new Set(rows.map((r) => resolve(r.path)))].filter((p) => !still.has(p));
    await eraseDocumentsDisk(dir, home, prunedFile, project, paths, rows, kept);
  }
}
