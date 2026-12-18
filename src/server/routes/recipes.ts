import { z } from 'zod';
import { HttpError, sendEmpty, sendJson, type Route } from '../http.ts';
import { LaunchSchema, RecipeError, type LaunchInput } from '../../core/recipes.ts';
import { MAX_VALUE, MAX_INDICATIONS, MAX_PROJECT_ATTACHMENTS } from '../../shared/recipes.ts';
import type { RecipesView, RecipeAttachmentRef } from '../../shared/api.ts';

export interface RecipeRouteDeps {
  view: () => Promise<RecipesView>;
  /** The request comes from the person whose proposals these are: another one sees none. */
  owns?: (req: import('node:http').IncomingMessage) => Promise<boolean>;
  launch: (x: LaunchInput) => Promise<{ sessionId: string }>;
  /** «Claude también puede usarla por su cuenta», on a recipe of «Tuya». */
  setModelMayUse: (name: string, on: boolean) => Promise<void>;
  /** «Convertir en mía»: a skill of a read-only layer copied into «Tuya». */
  copyToOwn: (layer: string, name: string) => Promise<void>;
  /** «Quedarme con la mía»: the changed included recipe as the copy's, without touching the copy. */
  keepMine: (name: string) => Promise<void>;
  /** The values of a routine's recipe, filled again (from Te toca, when a run could not start). */
  routineValues: (routineId: string, fill: { values?: Record<string, string>; attachments?: RecipeAttachmentRef[]; indications?: string }) => Promise<void>;
}

const Name = z.string().min(1).max(200);
const STATUS: Record<string, number> = {
  'not-found': 404, 'project-not-found': 404, 'cannot-launch': 409, 'other-project': 400, 'missing-values': 400, 'missing-files': 400, 'bad-attachment': 400,
  'recipe-unknown': 404, 'recipe-cannot-launch': 409, 'claude-only': 400, 'recipe-claude-only': 400, 'recipe-missing': 400, exists: 409, unsafe: 403, 'too-big': 413, linked: 409, 'read-only': 409, 'routine-run': 409,
};
/** A recipe's refusal as HTTP: its code (and, for what is missing, which). */
const asHttp = (e: unknown): never => {
  if (e instanceof RecipeError) throw new HttpError(STATUS[e.message] ?? 400, e.missing.length ? `${e.message}: ${e.missing.join(', ')}` : e.message);
  if (e instanceof Error && STATUS[e.message]) throw new HttpError(STATUS[e.message]!, e.message);
  throw e;
};

/**
 * Recetas: the list, a launch, the switch, «Convertir en mía». A change is asked for in a session's
 * «Automatizar» tab (`/api/library/pieces/:name/change`), and a recipe is made there too.
 */
export function recipeRoutes(d: RecipeRouteDeps): Route[] {
  return [
    { method: 'GET', path: '/api/recipes', access: 'session', handler: async ({ req, res }) => {
      const v = await d.view();
      if (!d.owns || (await d.owns(req))) { sendJson(res, 200, v); return; }
      // Another person's draft is not theirs to see: no session, no «Descartar el borrador» (as proposals).
      sendJson(res, 200, { ...v, proposals: [], recipes: v.recipes.map((r) => ({ ...r, editing: null })) });
    } },
    {
      method: 'POST', path: '/api/recipes/launch', access: 'session',
      handler: async ({ res, body }) => sendJson(res, 201, await d.launch(await body(LaunchSchema)).catch(asHttp)),
    },
    {
      method: 'POST', path: '/api/recipes/model-invocation', access: 'session',
      handler: async ({ res, body }) => { const b = await body(z.object({ name: Name, on: z.boolean() })); await d.setModelMayUse(b.name, b.on).catch(asHttp); sendEmpty(res, 204); },
    },
    {
      method: 'POST', path: '/api/recipes/copy', access: 'session',
      handler: async ({ res, body }) => { const b = await body(z.object({ layer: z.string().min(1).max(4200), name: Name })); await d.copyToOwn(b.layer, b.name).catch(asHttp); sendEmpty(res, 204); },
    },
    {
      method: 'POST', path: '/api/recipes/keep-mine', access: 'session',
      handler: async ({ res, body }) => { const b = await body(z.object({ name: Name })); await d.keepMine(b.name).catch(asHttp); sendEmpty(res, 204); },
    },
    {
      method: 'POST', path: '/api/recipes/routines/:id', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(z.object({
          values: z.record(z.string().max(100), z.string().max(MAX_VALUE)).optional(),
          attachments: z.array(z.union([z.string().min(1).max(4096), z.object({ path: z.string().min(1).max(4096), folder: z.boolean() })])).max(MAX_PROJECT_ATTACHMENTS).optional(),
          indications: z.string().max(MAX_INDICATIONS).optional(),
        }));
        await d.routineValues(params.id!, b).catch(asHttp);
        sendEmpty(res, 204);
      },
    },
  ];
}
