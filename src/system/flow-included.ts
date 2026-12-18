import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { realPathNow } from './fsinfo.ts';
import { entryKind, realOrNearest } from './flow-files.ts';

/**
 * What the included flows (plan of Flujos, C4) write on the disk: the flow as the project's draft,
 * the demo's invented files at the places its entries name, and the marker of the demo project. The
 * rules are the core's (core/flows/included.ts); this only touches the disk, as the rest of src/system/.
 *
 * A draft is never written over: an existing folder is the person's, or a draft of earlier the same
 * form, and the caller says so. What goes into the demo project is Battuta's own copy of the kit.
 */

/** The file that says a project is the demo's: inside its folder, written when Battuta makes it. */
export const FLOW_DEMO_MARK = '.battuta-flow-demo';

/** The flow written as the project's draft, `.battuta-project/flujos/<name>/`; `exists` when it is there. */
export async function writeFlowFolder(root: string, name: string, files: ReadonlyMap<string, string>, examplesFrom: string | null = null): Promise<'written' | 'exists'> {
  const dir = join(root, '.battuta-project', 'flujos', name);
  if ((await entryKind(dir)) !== 'missing') return 'exists';
  for (const [path, body] of files) {
    const target = join(dir, ...path.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, body, { mode: 0o600 });
  }
  if (examplesFrom) await cp(examplesFrom, join(dir, 'ejemplos'), { recursive: true });
  return 'written';
}

/** The draft's folder away (a form that could not create its routine leaves nothing of its own). */
export async function removeFlowFolder(root: string, name: string): Promise<void> {
  await rm(join(root, '.battuta-project', 'flujos', name), { recursive: true, force: true });
}

/** What the demo's run is given: the chosen path of each entry, and where it leaves its files. */
export interface DemoPlaces { inputs: Record<string, string>; output: string }

/**
 * The demo's invented files, at a place of the demo project for each entry: a folder entry's files
 * under `<root>/<id>/`, a file entry's one file at `<root>/<id>/<name>`. The examples name each
 * entry's folder under `ejemplos/entrada/<id>/` (or, with one entry, directly under `entrada/`).
 * The folder for what the flow leaves is `<root>/salida`, made empty.
 */
export async function writeDemoCases(kitDir: string, root: string, entradas: readonly { id: string; tipo: 'carpeta' | 'fichero' }[]): Promise<DemoPlaces> {
  const base = join(kitDir, 'ejemplos', 'entrada');
  const many = entradas.length > 1;
  // The demo project's own folder, by its real path: a link put where its files go is not followed.
  const realRoot = await realPathNow(root);
  if (!realRoot) throw new Error('the demo project is not there');
  const inside = async (target: string): Promise<void> => {
    const real = await realOrNearest(target);
    if (!real || (real !== realRoot && !real.startsWith(`${realRoot}${sep}`))) {
      throw new Error('the demo project has a link where its own files go');
    }
  };
  const inputs: Record<string, string> = {};
  for (const e of entradas) {
    const from = many ? join(base, e.id) : base;
    if ((await entryKind(from)) !== 'folder') throw new Error(`the included flow has no example for «${e.id}»`);
    const to = join(root, e.id);
    await inside(to);
    // What an earlier demo left, and any link inside it, goes before the copy: nothing is written through it.
    await rm(to, { recursive: true, force: true });
    await mkdir(to, { recursive: true });
    const names = (await readdir(from)).filter((n) => !n.startsWith('.')).sort();
    if (!names.length) throw new Error(`the included flow has no example for «${e.id}»`);
    if (e.tipo === 'carpeta') {
      await cp(from, to, { recursive: true });
      inputs[e.id] = to;
    } else {
      const name = names[0]!;
      await writeFile(join(to, name), await readFile(join(from, name)));
      inputs[e.id] = join(to, name);
    }
  }
  const output = join(root, 'salida');
  await inside(output);
  await mkdir(output, { recursive: true });
  return { inputs, output };
}

/** The demo project's marker: only a folder with it is ever deleted with the example. */
export async function markFlowDemo(root: string): Promise<void> {
  await writeFile(join(root, FLOW_DEMO_MARK), '{"version":1}\n', { mode: 0o600 });
}

export async function isFlowDemo(root: string): Promise<boolean> {
  try { return (await readFile(join(root, FLOW_DEMO_MARK), 'utf8')).includes('"version"'); } catch { return false; }
}

/**
 * Whether `path` is the included flows' demo project: the fixed folder `demoRoot` by its real path,
 * and with the mark. A project of the person's that happens to carry the mark is not the demo, so
 * its runs still wait the last minute.
 */
export async function isDemoProject(path: string, demoRoot: string): Promise<boolean> {
  const [real, root] = await Promise.all([realPathNow(path), realPathNow(demoRoot)]);
  return !!real && !!root && real === root && await isFlowDemo(real);
}
