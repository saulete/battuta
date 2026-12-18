import { z } from 'zod';
import type { IncomingMessage } from 'node:http';
import { HttpError, sendEmpty, sendJson, type Route } from '../http.ts';
import type { FlowDraftView, FlowMemoryView, FlowProposalView, FlowRoutineView } from '../../shared/api/flow-proposal.ts';
import { AcceptChoiceSchema } from '../../core/routine-schema.ts';

/**
 * A flow routine's card and sheet (plan of Flujos, P8a): what the card shows, built by the server
 * (the page only paints it), «Probar» on the card, «Qué hace» of a routine, and the box again when
 * this computer encloses less than when it was accepted, and «Cambiar» what the person chose for it. «Crear» is the proposals' own route, with
 * the fingerprints the card showed (`flowPrint`, and `examplesPrint` when it showed examples) and the
 * box (`confirm`). They live in the Rutinas module, as every route under /api/routines/.
 */
export interface FlowRoutineRouteDeps {
  /** The request comes from the person whose proposals and routines these are (404 otherwise). */
  owns: (req: IncomingMessage) => Promise<boolean>;
  card: (proposalId: string) => Promise<FlowProposalView>;
  /** «Probar»: with the brakes and tops the card has now (the person's, as «Crear» would send them). */
  tryProposal: (proposalId: string, brakes: z.infer<typeof Try>) => void;
  routineView: (routineId: string) => Promise<FlowRoutineView>;
  confirm: (routineId: string, print: string) => Promise<void>;
  /** «Cambiar» in «Qué hace»: what the person chose again with the picker, checked as «Crear» checks it; «Qué hace» with it. */
  choose: (routineId: string, choice: z.infer<typeof Chosen>) => Promise<FlowRoutineView>;
  /** The model of one AI step, chosen on its card: `modelo` on that step, or null («Por defecto»); «Qué hace» with the new version. */
  stepModel: (routineId: string, stepId: string, model: string | null) => Promise<FlowRoutineView>;
  /** A session about the routine and its steps (wiring/flow-sessions.ts): «Pasarla a pasos», «Arreglarla», «Editar con IA», «Buscar mejoras». */
  session: (routineId: string, o: { purpose: 'steps' | 'fix' | 'edit' | 'improve'; run?: string; step?: string; text?: string; folderTrust?: 'without' }) => Promise<{ sessionId: string }>;
  /** The failure the latest runs of a routine with steps show repeated, or null. */
  hint: (routineId: string) => Promise<unknown>;
  /** «Volver a esta versión»: a file the routine replaced, back as one of its runs (or the person) left it. */
  restoreVersion: (routineId: string, versionId: string) => Promise<{ path: string; same?: true; kept?: string }>;
  /** «Nuevo flujo»: the flow a session of the person's is writing, read from its folder; null for a session that is not Battuta's. */
  sessionDraft: (sessionId: string) => Promise<FlowDraftView | null>;
  /** «Memoria del flujo» in Ajustes: what it keeps now, «Empezar de cero» and «Volver a la anterior». */
  memory: (routineId: string) => Promise<FlowMemoryView>;
  memoryReset: (routineId: string) => Promise<FlowMemoryView>;
  memoryBack: (routineId: string) => Promise<FlowMemoryView>;
}

const Empty = z.object({}).strict();
const Session = z.object({
  purpose: z.enum(['steps', 'fix', 'edit', 'improve']), run: z.string().min(1).max(80).optional(),
  /** «Cambiar este paso»: the step the session works on, and no other. */
  step: z.string().min(1).max(80).optional(),
  text: z.string().max(4000).optional(), folderTrust: z.literal('without').optional(),
}).strict();
/** What «Cambiar» sends: the same fields «Crear» takes for what the person chose (src/core/routine-schema.ts). */
const Chosen = AcceptChoiceSchema.pick({ flowInputs: true, flowInput: true, flowOutput: true, flowLimits: true, flowMove: true, flowWriting: true, flowAllow: true }).strict();
/** «Probar» on the card: the brakes and tops it has now; an older page sends nothing, and every brake stays on. */
const Try = AcceptChoiceSchema.pick({ flowLimits: true, flowAllow: true }).strict();
const Confirm = z.object({ print: z.string().regex(/^[0-9a-f]{64}$/), confirm: z.literal(true) }).strict();
/** «Por defecto» is null: no `modelo` on the step, so it takes the routine's or none. */
const StepModel = z.object({ model: z.string().min(1).max(160).nullable() }).strict();

export function flowRoutineRoutes(d: FlowRoutineRouteDeps): Route[] {
  const own = async (req: IncomingMessage) => { if (!(await d.owns(req))) throw new HttpError(404, 'not-found'); };
  return [
    {
      // Only read: the drawing beside the chat of a session that writes a flow. Another person's session, or none, is not found.
      method: 'GET', path: '/api/routines/session-flow/:sid', access: 'session',
      handler: async ({ req, res, params }) => {
        await own(req);
        const view = await d.sessionDraft(params.sid!);
        if (!view) throw new HttpError(404, 'not-found');
        sendJson(res, 200, view);
      },
    },
    { method: 'GET', path: '/api/routines/proposals/:pid/flow', access: 'session', handler: async ({ req, res, params }) => { await own(req); sendJson(res, 200, await d.card(params.pid!)); } },
    {
      // Answered at once: the trial goes on, recorded with both fingerprints, and the card reads it (`trying`, then `examples.trial`).
      method: 'POST', path: '/api/routines/proposals/:pid/flow/try', access: 'session',
      handler: async ({ req, res, params, body }) => { const b = await body(Try); await own(req); d.tryProposal(params.pid!, b); sendEmpty(res, 202); },
    },
    { method: 'GET', path: '/api/routines/:id/flow', access: 'session', handler: async ({ req, res, params }) => { await own(req); sendJson(res, 200, await d.routineView(params.id!)); } },
    {
      method: 'POST', path: '/api/routines/:id/flow/confirm', access: 'session',
      handler: async ({ req, res, params, body }) => { const b = await body(Confirm); await own(req); await d.confirm(params.id!, b.print); sendEmpty(res, 204); },
    },
    {
      // «Cambiar» in «Qué hace»: nothing is kept unless every place passes; a run going on keeps what it already read.
      method: 'POST', path: '/api/routines/:id/flow/chosen', access: 'session',
      handler: async ({ req, res, params, body }) => { const b = await body(Chosen); await own(req); sendJson(res, 200, await d.choose(params.id!, b)); },
    },
    {
      // The card of a step: the model of an AI step, written as another version of the same flow (nothing else changes).
      method: 'POST', path: '/api/routines/:id/flow/steps/:sid/model', access: 'session',
      handler: async ({ req, res, params, body }) => { const b = await body(StepModel); await own(req); sendJson(res, 200, await d.stepModel(params.id!, params.sid!, b.model)); },
    },
    {
      // A new session in the routine's project with its context as the first message; nothing of the routine changes.
      method: 'POST', path: '/api/routines/:id/session', access: 'session',
      handler: async ({ req, res, params, body }) => { const b = await body(Session); await own(req); sendJson(res, 200, await d.session(params.id!, b)); },
    },
    {
      // The file there now is kept first as a version; nothing is written if it cannot be (409).
      method: 'POST', path: '/api/routines/:id/flow/versions/:vid/restore', access: 'session',
      handler: async ({ req, res, params, body }) => { await body(Empty); await own(req); sendJson(res, 200, await d.restoreVersion(params.id!, params.vid!)); },
    },
    { method: 'GET', path: '/api/routines/:id/flow/hint', access: 'session', handler: async ({ req, res, params }) => { await own(req); sendJson(res, 200, { hint: await d.hint(params.id!) }); } },
    {
      // «Memoria del flujo»: one object per routine, empty until an end step writes it (memory.ts).
      method: 'GET', path: '/api/routines/:id/flow/memory', access: 'session',
      handler: async ({ req, res, params }) => { await own(req); sendJson(res, 200, await d.memory(params.id!)); },
    },
    {
      // «Empezar de cero»: the empty object as a new version, so «Volver a la anterior» brings the old one back.
      method: 'POST', path: '/api/routines/:id/flow/memory/reset', access: 'session',
      handler: async ({ req, res, params, body }) => { await body(Empty); await own(req); sendJson(res, 200, await d.memoryReset(params.id!)); },
    },
    {
      // «Volver a la anterior»: drops the version in force; 409 when there is none before it.
      method: 'POST', path: '/api/routines/:id/flow/memory/back', access: 'session',
      handler: async ({ req, res, params, body }) => { await body(Empty); await own(req); sendJson(res, 200, await d.memoryBack(params.id!)); },
    },
  ];
}
