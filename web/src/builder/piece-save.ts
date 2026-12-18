import type { PageEditView, PageSaveBody, PieceFormView } from '../../../src/shared/api.ts';
import { api, ApiError } from '../api.ts';

/**
 * Saves a recipe or a skill of «Tuya» by hand, over the piece as it was opened (spec 4B): the
 * `change` save with its fingerprint (`GET /api/library/edit` + `POST /api/library/save`). The one
 * the canvas's Editar and the session's tab use. A save over a piece that changed meanwhile is
 * refused (409 `changed`); the piece as it is now comes back, so the caller can say what changed
 * and never writes over it.
 */
export async function savePieceChange(
  name: string,
  form: PieceFormView,
  etag: string,
): Promise<{ etag: string } | { changed: PageEditView }> {
  try {
    const saved = await api.library.save({
      mode: 'change',
      kind: form.piece,
      name,
      description: form.description,
      instructions: form.instructions,
      etag,
      ...(form.piece === 'recipe'
        ? {
          ...(form.title ? { title: form.title } : {}),
          fields: form.fields ?? [],
          needsFiles: form.needsFiles === true,
          modelMayUse: form.modelMayUse === true,
        }
        : {}),
    });
    if (saved.etag) return { etag: saved.etag };
    // The server always answers with the new fingerprint; one from before this field is read again.
    const now = await api.library.edit(name);
    return { etag: now.etag };
  } catch (e) {
    if (e instanceof ApiError && e.status === 409 && e.message === 'changed') {
      // The server says it changed; the piece as it is now, to say what and never write over it.
      return { changed: await api.library.edit(name) };
    }
    throw e;
  }
}

/** What a piece of «Tuya» looks like in a save, from the editor's view of it. */
export const bodyOf = (v: PageEditView, etag: string): PageSaveBody => ({
  mode: 'change', kind: v.kind, name: v.name, description: v.description, instructions: v.instructions, etag,
  ...(v.recipe ? { ...(v.recipe.title ? { title: v.recipe.title } : {}), fields: v.recipe.fields, needsFiles: v.recipe.needsFiles, modelMayUse: v.recipe.modelMayUse } : {}),
});

/**
 * The piece as it is now, kept before a conversion: «Deshacer» saves it back, as it was and as its
 * kind, through the Library's save, only over exactly what the conversion wrote (`after`, the
 * fingerprint its save answered). A save since (another tab, the editor) is never written over: the
 * Library answers `changed` and nothing goes back.
 */
export async function keepForUndo(name: string): Promise<(after: string) => Promise<void>> {
  const before = await api.library.edit(name);
  return async (after) => { await api.library.save(bodyOf(before, after)); };
}
