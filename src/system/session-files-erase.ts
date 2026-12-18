import { rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

/**
 * What Battuta keeps of a session in its data folder, erased for good (spec 6, «Borrar el caso»): its
 * attachments and what it uploaded at launch, the files it wrote, its start note for OpenCode and its
 * recipe files. What could not be erased, as codes (`battuta:<what>`).
 */
const under = (p: string, folder: string) => { const a = resolve(p); const b = resolve(folder); return a === b || a.startsWith(b + sep); };

export async function eraseSessionFiles(
  home: string,
  s: { id: string; readable?: readonly { path: string; folder?: boolean }[] | undefined },
  recipeFilesDir: string,
): Promise<string[]> {
  const left: string[] = [];
  const gone = async (what: string, path: string, recursive = false) => {
    try { await rm(path, { recursive, force: true }); } catch { left.push(`battuta:${what}`); }
  };
  const uploads = join(home, 'attachments', 'new');
  for (const f of s.readable ?? []) if (!f.folder && under(f.path, uploads)) await gone('attachments', f.path);
  await gone('attachments', join(home, 'attachments', s.id), true);
  await gone('generated', join(home, 'generated', `${s.id}.json`));
  await gone('context', join(home, 'run', 'opencode-context', `${s.id}.md`));
  await gone('recipe-files', recipeFilesDir, true);
  return left;
}
