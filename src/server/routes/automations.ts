import { z } from 'zod';
import { HttpError, sendJson, type Route } from '../http.ts';
import { ModuleDisabled } from './modules.ts';
import { PageChoiceSchema } from '../../core/routines.ts';
import { AutomationKindSchema, AutomationMessageForm, BuilderRoutineForm, PieceForm, BUILDER_MAX_OFFERED, type AutomationKind } from '../../core/builders.ts';
import type { AutomationElement, AutomationView } from '../../shared/api.ts';
import { LaunchSchema } from '../../core/recipes.ts';
import { ASSISTANTS } from '../../shared/assistants.ts';

/**
 * The «Automatizar» tab's routes (spec 6, phase 1): one session's draft, saving it, trying it and
 * cancelling one of its trials. They are per session and per person; the old builder's own
 * `/api/routines/builder/:key` routes are gone (piece 3).
 */
/** «Crear la rutina» / «Guardar» from the tab's form: the form, the run's choice and, for a script, its proposal. */
const SaveDraft = BuilderRoutineForm.extend({ name: z.string().trim().min(1).max(200), replaces: z.string().max(80).optional() }).strict();
export const SaveSchema = z.object({
  draft: SaveDraft,
  choice: PageChoiceSchema,
  proposalId: z.string().max(200).optional(),
}).strict();
/**
 * «Descartar el borrador» from the page of an element: which one it is, so a draft that changed to
 * another element meanwhile is never discarded (409 `changed`).
 */
const DiscardSchema = z.object({
  expected: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('routine'), id: z.string().min(1).max(200) }).strict(),
    z.object({ kind: z.literal('piece'), name: z.string().min(1).max(200) }).strict(),
  ]).optional(),
}).passthrough();
export type BuilderSaveInput = z.infer<typeof SaveSchema>;
/**
 * «Guardar» of a recipe or skill draft: its form, the proposal applied and, to replace a piece of
 * «Tuya», its name. The name is only checked against what the server keeps for this draft (its
 * change, or the pieces its proposals offered): the page never chooses what is written over.
 */
export const PieceSaveSchema = z.object({
  form: PieceForm.extend({ name: z.string().trim().min(1).max(200) }),
  proposalId: z.string().max(200).optional(),
  replaces: z.string().max(200).optional(),
  /** The person confirmed turning the piece into the other kind: without it, such a save is refused. */
  convert: z.literal(true).optional(),
}).strict();
export type PieceSaveInput = z.infer<typeof PieceSaveSchema>;
const AnySaveSchema = z.union([SaveSchema, PieceSaveSchema]);

/** «Probar»: a clean run of the draft as it is, with or without the project's settings. */
export const TrySchema = z.object({
  form: BuilderRoutineForm,
  choice: PageChoiceSchema,
  folderTrust: z.literal('without').optional(),
  /**
   * A script's trial: the proposal the form shows applied, as «Guardar» names it. Without it, only a
   * change's saved routine is tried; never the server's last proposal.
   */
  proposalId: z.string().max(200).optional(),
}).strict();
export type BuilderTryInput = z.infer<typeof TrySchema>;
/**
 * «Probar» a recipe or skill without saving it: the draft's form, and what its trial launches with.
 * A skill gets the one-line task the person wrote; a recipe, its example values, files and
 * indications, as «Lanzar» takes them. It runs with the permissions the person chose: Manual unless
 * said, and «Saltarse los permisos» only when Ajustes allows it.
 */
export const PieceTrySchema = z.object({
  form: PieceForm.extend({ name: z.string().trim().min(1).max(200) }),
  task: z.string().trim().min(1).max(2000).optional(),
  values: LaunchSchema.shape.values,
  attachments: LaunchSchema.shape.attachments,
  indications: LaunchSchema.shape.indications,
  choice: z.object({
    assistant: z.enum(ASSISTANTS).nullable().optional(),
    model: z.string().max(300).nullable().optional(),
    effort: LaunchSchema.shape.effort.nullable(),
    permissionMode: z.enum(['default', 'acceptEdits', 'auto', 'bypassPermissions']).optional(),
  }).strict(),
  folderTrust: z.literal('without').optional(),
}).strict();
export type PieceTryInput = z.infer<typeof PieceTrySchema>;
const AnyTrySchema = z.union([TrySchema, PieceTrySchema]);

/**
 * The tab's own state of its draft. Strict: the page may not write anything else, least of all the
 * routines this draft may replace (the server keeps that list from the proposals).
 */
export const AutomationFormSchema = z.object({
  /** The draft the page was editing: its id and when its routine was loaded (null for a new one). */
  draft: z.object({ id: z.string().max(80), savedAt: z.number().nullable() }).strict(),
  /**
   * The saved form this one starts from (its `page.at`, null when none was saved): another tab or
   * device saved since, and the server answers 409 `page-moved` without writing.
   */
  pageAt: z.number().nullable(),
  form: AutomationMessageForm,
  /** Checked against the routines (or pieces) this draft may replace; never adds one. */
  replaces: z.string().max(200).optional(),
  appliedFrom: z.string().max(200).optional(),
  handled: z.string().max(200).optional(),
  touched: z.array(z.string().max(40)).max(20).optional(),
  declined: z.array(z.string().max(200)).max(BUILDER_MAX_OFFERED).optional(),
  /**
   * The person turned this recipe's or skill's draft into a routine's (a routine proposal applied in
   * its panel): without it, a routine form on such a draft is refused (409 `kind-fixed`).
   */
  switchKind: z.literal(true).optional(),
}).strict();
export type AutomationFormInput = z.infer<typeof AutomationFormSchema>;

/** «Pedir un cambio» of a recipe or skill: the page's «sí» to replace another draft, «Recargar», the trust gate, and where a new session opens. */
export const PieceChangeSchema = z.object({
  replace: z.boolean().optional(),
  reload: z.boolean().optional(),
  folderTrust: z.literal('without').optional(),
  projectPath: z.string().min(1).max(4096).optional(),
}).strict();
export type PieceChangeInput = z.infer<typeof PieceChangeSchema>;

/** One order a trial was allowed once, saved as a rule: which one, and how. */
export const TrialRuleSchema = z.object({
  ruleId: z.string().min(1).max(200),
  kind: z.enum(['exact', 'args']),
}).strict();
export type TrialRuleInput = z.infer<typeof TrialRuleSchema>;

export interface AutomationRouteDeps {
  /** The request comes from the person whose sessions these are (a multi-user extension says who). */
  own?: (req: import('node:http').IncomingMessage) => Promise<boolean>;
  /**
   * Whether each kind's module is on (Rutinas, Recetas, Biblioteca): the tab is there while any is,
   * and each kind's own routes answer module_disabled while its module is off.
   */
  kindOn?: (kind: AutomationKind) => boolean;
  /** Read only: the draft and what the session made. */
  view: (sessionId: string) => Promise<AutomationView | null>;
  /** «Rutina nueva», «Receta nueva», «Skill nueva»: an empty draft for this session, without spending a turn. */
  draft: (sessionId: string, kind: AutomationKind) => Promise<AutomationView>;
  /** Keeps the tab's form as the person is editing it (E2); never which routine a save replaces. */
  keepForm: (sessionId: string, input: AutomationFormInput) => Promise<{ at: number | null }>;
  /** «Descartar»: the draft and its trials go; the session stays. `expected`: only if it names that element. */
  discard: (sessionId: string, expected?: AutomationElement) => Promise<void>;
  save: (sessionId: string, input: BuilderSaveInput) => Promise<{ id: string; name: string }>;
  /** «Guardar» of a recipe or skill: through the Library's own save, over the piece the server keeps. */
  savePiece: (sessionId: string, input: PieceSaveInput) => Promise<{ kind: 'recipe' | 'skill'; id: string; name: string; etag?: string }>;
  /** «Editar» of a piece of «Tuya»: its session, or a new one that waits for the first message; nothing spent. */
  pieceChange: (name: string, input: PieceChangeInput) => Promise<{ sessionId: string; continued?: true }>;
  try: (sessionId: string, input: BuilderTryInput) => Promise<{ trialId: string; sessionId: string }>;
  /** «Probar» a recipe or skill: a hidden trial with the draft's piece, which only its session sees. */
  tryPiece: (sessionId: string, input: PieceTryInput) => Promise<{ trialId: string; sessionId: string }>;
  /** Stops one of the draft's trials (the person's own): closes its session, never another one. */
  cancelTrial: (sessionId: string, trialId: string) => Promise<void>;
  /** A script trial's log (its end, capped), for «Ver el registro». */
  trialLog: (sessionId: string, trialId: string) => Promise<{ text: string; truncated: boolean }>;
  /** Saves one order a trial was allowed once as a rule: the server knows its text, the page says which. */
  saveTrialRule: (sessionId: string, trialId: string, ruleId: string, kind: 'exact' | 'args') => Promise<{ ruleId: string }>;
  /** «Quitar de la lista»: a creation whose routine (or piece) was removed is forgotten by its session. */
  forgetCreation: (sessionId: string, id: string, kind: 'routine' | 'piece') => Promise<void>;
}

export function automationRoutes(d: AutomationRouteDeps): Route[] {
  const on = (kind: AutomationKind) => (d.kindOn ? d.kindOn(kind) : true);
  const moduleOf = (kind: AutomationKind) => (kind === 'routine' ? 'routines' : kind === 'recipe' ? 'recipes' : 'library');
  const own = async (req: import('node:http').IncomingMessage, kind?: AutomationKind) => {
    if (d.own && !(await d.own(req))) throw new HttpError(404, 'not-found');
    if (!AutomationKindSchema.options.some(on)) throw new ModuleDisabled('routines');
    if (kind && !on(kind)) throw new ModuleDisabled(moduleOf(kind));
  };
  const id = (params: Record<string, string | undefined>): string => String(params.id ?? '');
  return [
    {
      method: 'GET', path: '/api/sessions/:id/automation', access: 'session',
      handler: async ({ req, res, params }) => {
        await own(req);
        const v = await d.view(id(params));
        if (!v) throw new HttpError(404, 'not-found');
        sendJson(res, 200, v);
      },
    },
    {
      method: 'POST', path: '/api/sessions/:id/automation/draft', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        const b = await body(z.object({ kind: AutomationKindSchema.optional() }).passthrough());
        const kind = b.kind ?? 'routine';
        await own(req, kind);
        sendJson(res, 200, await d.draft(id(params), kind));
      },
    },
    {
      method: 'POST', path: '/api/sessions/:id/automation/discard', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        const b = await body(DiscardSchema);
        await d.discard(id(params), b.expected as AutomationElement | undefined);
        sendJson(res, 200, { ok: true });
      },
    },
    {
      method: 'POST', path: '/api/sessions/:id/automation/form', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        const input = await body(AutomationFormSchema);
        await own(req, 'piece' in input.form ? input.form.piece : 'routine');
        // The new version of the saved form: the page starts its next save from it.
        sendJson(res, 200, { ok: true, ...(await d.keepForm(id(params), input)) });
      },
    },
    {
      method: 'POST', path: '/api/sessions/:id/automation/save', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        const input = await body(AnySaveSchema);
        if ('form' in input) {
          await own(req, input.form.piece);
          sendJson(res, 200, await d.savePiece(id(params), input));
          return;
        }
        await own(req, 'routine');
        sendJson(res, 200, await d.save(id(params), input));
      },
    },
    {
      method: 'POST', path: '/api/sessions/:id/automation/try', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        const input = await body(AnyTrySchema);
        if ('piece' in input.form) {
          await own(req, input.form.piece);
          sendJson(res, 200, await d.tryPiece(id(params), input as PieceTryInput));
          return;
        }
        await own(req, 'routine');
        sendJson(res, 200, await d.try(id(params), input as BuilderTryInput));
      },
    },
    {
      method: 'POST', path: '/api/sessions/:id/automation/trials/:trialId/cancel', access: 'session',
      handler: async ({ req, res, params }) => {
        await own(req);
        await d.cancelTrial(id(params), String(params.trialId));
        sendJson(res, 200, { ok: true });
      },
    },
    {
      // A script trial's log, as «Ver el registro» reads it: only a trial of this session's draft.
      method: 'GET', path: '/api/sessions/:id/automation/trials/:trialId/log', access: 'session',
      handler: async ({ req, res, params }) => {
        await own(req);
        sendJson(res, 200, await d.trialLog(id(params), String(params.trialId)));
      },
    },
    {
      // One order a trial was allowed once, saved as a rule. The page says which one and how; the
      // rule's text is the server's own (the ask's), never the page's.
      method: 'POST', path: '/api/sessions/:id/automation/trials/:trialId/rules', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        const b = await body(TrialRuleSchema);
        sendJson(res, 200, await d.saveTrialRule(id(params), String(params.trialId), b.ruleId, b.kind));
      },
    },
    {
      method: 'POST', path: '/api/sessions/:id/automation/creations/:routineId/remove', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        // `kind: 'piece'`: a recipe or skill, by its name; without it, a routine (as before).
        const b = await body(z.object({ kind: z.enum(['routine', 'piece']).optional() }).strict());
        await d.forgetCreation(id(params), String(params.routineId), b.kind ?? 'routine');
        sendJson(res, 200, { ok: true });
      },
    },
    {
      method: 'POST', path: '/api/library/pieces/:name/change', access: 'session',
      handler: async ({ req, res, params, body }) => {
        if (d.own && !(await d.own(req))) throw new HttpError(404, 'not-found');
        const b = await body(PieceChangeSchema);
        sendJson(res, 200, await d.pieceChange(String(params.name ?? ''), b));
      },
    },
  ];
}
