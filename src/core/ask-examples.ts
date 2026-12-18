import { z } from 'zod';
import { basename, normalize } from 'node:path';
import { MAX_PROJECT_ATTACHMENTS, MAX_UPLOADED_ATTACHMENTS } from '../shared/recipes.ts';
import { secretName } from '../system/history.ts';
import { RecipeError, type Recipes } from './recipes.ts';

/**
 * «Un ejemplo para imitar» in the Library's ask box (spec 6): files uploaded as in
 * the chat, or picked from the project, that the session writing a skill or a recipe is told to
 * imitate. Only their paths go into its first message.
 */
export const ExamplesSchema = z.object({
  uploaded: z.array(z.string().min(1).max(4096)).max(MAX_UPLOADED_ATTACHMENTS).optional(),
  project: z.array(z.string().min(1).max(4096)).max(MAX_PROJECT_ATTACHMENTS).optional(),
}).strict();
export type Examples = z.infer<typeof ExamplesSchema>;

export class ExampleError extends Error {
  readonly path: string;
  constructor(path: string) { super('bad-example'); this.path = path; }
}

/**
 * The examples, each checked as a recipe's attachments are (an upload only from the uploads folder; a
 * project's file only inside the project, never .git nor a forbidden place) and, on top: files only
 * (a folder could hold anything), and never one whose name says it holds keys or passwords (the list
 * of Historial and the document search). As named for a session that works in the project's folder.
 */
export async function checkExamples(recipes: Pick<Recipes, 'attachmentsOf'>, examples: Examples | undefined, projectPath: string, originalName: (stored: string) => string | undefined): Promise<string[]> {
  if (!examples) return [];
  const all = await recipes.attachmentsOf(examples, projectPath, false).catch((e: unknown) => {
    if (e instanceof RecipeError) throw new ExampleError(e.missing[0] ?? '');
    throw e;
  });
  const uploads = new Set(examples.uploaded ?? []);
  for (const a of all) {
    // A control character would add a line of its own to the request (a Linux file name can hold one).
    if (a.folder || /[\u0000-\u001f\u007f]/.test(a.path)) throw new ExampleError(a.path);
    if (!uploads.has(a.path)) {
      if (secretLike(a.path)) throw new ExampleError(a.path);
      continue;
    }
    // An upload is checked by the name it had when it was uploaded, remembered then (saving it
    // renames it: no leading dot, a suffix, 120 characters at most). One Battuta does not remember
    // (from before a restart, or put there by hand) is refused: the page uploads it again.
    const original = originalName(normalize(a.path));
    if (original === undefined) throw new ExampleError(a.path);
    if (secretLike(original) || secretLike(basename(a.path))) throw new ExampleError(original);
  }
  // An upload as Battuta stored it, spelt plainly (`./` and `a/..` are the same file).
  return all.map((a) => (uploads.has(a.path) ? normalize(a.path) : a.path));
}

/** A few more that hold credentials in a project's root, beyond the shared list. */
const MORE = [/(^|\/)\.git-credentials$/i, /(^|\/)\.pypirc$/i, /(^|\/)\.docker\/config\.json$/i];
/**
 * Holds keys or passwords by its name: the shared list of Historial and the document search
 * (`secretName`, a `.key` too, since only its bytes would tell a Keynote from a key), also with any
 * case, plus a few more.
 */
const secretLike = (name: string): boolean => {
  // A name sent with backslashes («dir\\.env») is checked by its last part too.
  const last = name.split(/[\\/]/).pop() ?? name;
  return [name, last].some((n) => secretName(n) !== null || secretName(n.toLowerCase()) !== null || MORE.some((r) => r.test(n)));
};
