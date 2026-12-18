import { z } from 'zod';
import type { IncomingMessage } from 'node:http';
import { HttpError, sendEmpty, sendJson, type Route } from '../http.ts';
import { IncludedFlowError } from '../../core/flows/index.ts';
import type { IncludedCode } from '../../core/flows/index.ts';
import type { IncludedFlowCardView, IncludedFlowChoice, IncludedFlowDemoView, IncludedFlowUse, IncludedFlowView } from '../../shared/api/included-flows.ts';

/**
 * «Incluidos en Battuta» in Flujos (plan of Flujos, C4): the ready flow, its card with the places the
 * person chose, «Crear» (the same publishing as any flow's card, with the fingerprints it showed), the
 * real demo and its removal. They live in the Rutinas module, as every route under /api/flows/.
 *
 * The places come from the person's pickers, as paths from the project; the demo's are Battuta's own.
 * The route only paints the core's answers: nothing here decides what is safe.
 */

export interface IncludedFlowRouteDeps {
  /**
   * The request comes from the person of this Battuta (with a multi-user extension, its sign-in says
   * who): another one gets 404 on what creates, runs or removes, and no demo in the list.
   */
  owns: (req: IncomingMessage) => Promise<boolean>;
  list(): Promise<IncludedFlowView[]>;
  card(id: string, choice: IncludedFlowChoice): Promise<IncludedFlowCardView>;
  use(id: string, body: IncludedFlowUse): Promise<{ routineId: string; projectId: string }>;
  demo(id: string, confirm: boolean): Promise<IncludedFlowDemoView>;
  removeDemo(id: string): Promise<void>;
}

/** The path of each thing that enters, by its entry's id; and the folder for what the flow leaves. */
const Places = {
  projectPath: z.string().min(1).max(4096),
  inputs: z.record(z.string().min(1).max(40), z.string().min(1).max(4096)),
  output: z.string().max(4096),
};
const Choice = z.object(Places).strict();
const Use = z.object({ ...Places, time: z.string().max(10), flowPrint: z.string().regex(/^[0-9a-f]{64}$/), confirm: z.boolean().optional() }).strict();
const Demo = z.object({ confirm: z.boolean().optional() }).strict();

const STATUS: Record<IncludedCode, number> = {
  unknown: 404, invalid: 422, changed: 409, exists: 409, 'no-project': 404, 'no-assistant': 409,
  'needs-confirmation': 400, 'not-demo': 409,
  'flow-input': 400, 'flow-output': 400, 'flow-limits': 400, 'flow-writing': 400, 'flow-allow': 400,
};

export function includedFlowRoutes(d: IncludedFlowRouteDeps): Route[] {
  const id = (x: string | undefined): string => x ?? '';
  const own = async (req: IncomingMessage): Promise<void> => {
    if (!(await d.owns(req))) throw new HttpError(404, 'not-found');
  };
  return [
    {
      method: 'GET', path: '/api/flows/included', access: 'session',
      handler: async ({ req, res }) => {
        const mine = await d.owns(req);
        const flows = await d.list();
        // The flow is Battuta's, for everyone; a demo is the demo of the person whose Battuta this is.
        sendJson(res, 200, { flows: mine ? flows : flows.map((f) => ({ ...f, demo: null })) });
      },
    },
    {
      method: 'POST', path: '/api/flows/included/:id/card', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        const b = await body(Choice);
        try { sendJson(res, 200, await d.card(id(params.id), b)); } catch (e) { throw told(e); }
      },
    },
    {
      method: 'POST', path: '/api/flows/included/:id/use', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        const b = await body(Use);
        try { sendJson(res, 201, await d.use(id(params.id), b)); } catch (e) {
          // The card changed between the one the form showed and the click: the new card goes with it.
          if (e instanceof IncludedFlowError && e.code === 'changed') {
            sendJson(res, 409, { error: 'flow-changed', card: await d.card(id(params.id), b) });
            return;
          }
          throw told(e);
        }
      },
    },
    {
      method: 'POST', path: '/api/flows/included/:id/demo', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        const b = await body(Demo);
        try { sendJson(res, 200, await d.demo(id(params.id), b.confirm === true)); } catch (e) { throw told(e); }
      },
    },
    {
      method: 'POST', path: '/api/flows/included/:id/demo/remove', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        await body(z.object({}).strict());
        try { await d.removeDemo(id(params.id)); sendEmpty(res, 204); } catch (e) { throw told(e); }
      },
    },
  ];
}

/** The included flow's refusal as the page reads it: its code and, for an invalid flow, its errors. */
function told(e: unknown): unknown {
  if (!(e instanceof IncludedFlowError)) return e;
  const body = { ...(e.errors.length ? { errors: e.errors } : {}), ...(e.detail ?? {}) };
  return new HttpError(STATUS[e.code], e.code, Object.keys(body).length ? body : undefined);
}
