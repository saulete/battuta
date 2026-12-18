import { z } from 'zod';
import { sendJson, type Route } from '../http.ts';
import { ASSISTANTS } from '../../shared/assistants.ts';
import { LEVELS, LEVEL_TYPES } from '../../shared/levels.ts';
import { EFFORTS } from '../../shared/models.ts';
import { PERMISSION_MODES } from '../../core/sessions-file.ts';
import type { AssistantId } from '../../shared/assistants.ts';
import type { Settings } from '../../core/prefs.ts';
import { Levels } from '../../core/levels/index.ts';

const Reservation = z.union([
  z.object({ model: z.string().min(1).max(300) }).strict(),
  z.object({ level: z.enum(LEVELS) }).strict(),
]);
const Variant = z.object({
  model: z.string().min(1).max(300).nullable(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable(),
  ultracode: z.boolean(),
  reservations: z.array(Reservation).max(10),
  permissionMode: z.enum(PERMISSION_MODES).nullable().optional(),
}).strict();
/** One variant, or the whole type table; both save at once and answer with the view. */
const Patch = z.union([
  z.object({ level: z.enum(LEVELS), assistant: z.enum(ASSISTANTS), variant: Variant.nullable() }).strict(),
  z.object({ level: z.enum(LEVELS), label: z.object({ name: z.string().trim().min(1).max(40).nullable().optional(), phrase: z.string().trim().min(1).max(200).nullable().optional() }).strict() }).strict(),
  z.object({ types: z.partialRecord(z.enum(LEVEL_TYPES), z.enum(LEVELS)) }).strict(),
]);

export interface LevelsRouteDeps {
  /** The person's settings, changed in place; `save` writes settings.json. */
  settings: Settings;
  save: () => Promise<void>;
  /** Whether that assistant serves that model here: the rule of the menus and the migration. */
  serves: (ref: string, assistant: AssistantId) => boolean;
  canonicalModel?: (ref: string) => string;
  /** The configured catalogues, for the suggestions; without them, the table is still shown. */
  catalogs?: () => readonly string[];
}

/** Ajustes › Niveles (spec 6, phase 2): the four levels, their variants and the type table. */
export function levelsRoutes(d: LevelsRouteDeps): Route[] {
  const levels = new Levels({ settings: d.settings, save: d.save, serves: d.serves, ...(d.canonicalModel ? { canonicalModel: d.canonicalModel } : {}), ...(d.catalogs ? { catalogs: d.catalogs } : {}) });
  return [
    { method: 'GET', path: '/api/levels', access: 'session', handler: ({ res }) => sendJson(res, 200, levels.view()) },
    {
      method: 'POST', path: '/api/levels', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(Patch);
        sendJson(res, 200, await levels.save(b as Parameters<Levels['save']>[0]));
      },
    },
  ];
}
