import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { HttpError, sendJson, type Route } from '../http.ts';
import { CONNECTOR_NAME } from '../../shared/connectors.ts';
import { DASHBOARD_SERVICE_MAX, DASHBOARD_WANT_MAX, type ChangeDashboardInput, type DashboardItem, type NewDashboardInput } from '../../shared/api.ts';

/**
 * «Paneles» (spec 6): this person's panels, the spreadsheets of one of their projects, «Nuevo
 * panel», which opens a session whose first message Battuta writes, and «Borrar el panel».
 */
export interface DashboardRouteDeps {
  list: () => Promise<DashboardItem[]>;
  /** The spreadsheets of a project of this person; null when it is not one of theirs (404). */
  sheets: (project: string) => Promise<string[] | null>;
  /** The new session's id; throws an HttpError for a project or a file it cannot take. */
  create: (input: NewDashboardInput, req: IncomingMessage) => Promise<string>;
  /** «Cambiar este panel»: the new session's id; 404 for a panel that is not this person's. */
  change: (input: ChangeDashboardInput, req: IncomingMessage) => Promise<string>;
  /**
   * «Borrar el panel»: its file to Battuta's trash, the panel out of Paneles and Entregables; the
   * trash entries, for «Deshacer». 404 for a panel that is not this person's.
   */
  remove: (id: string) => Promise<{ trashIds: string[] }>;
  /** The routines whose `battuta page-refresh` finds this panel; null for a panel that is not this person's (404). */
  routines: (id: string) => Promise<string[] | null>;
  /** This core's person (defence in depth behind the HTTP door): another gets 404. */
  owns?: (req: IncomingMessage) => Promise<boolean>;
}

const NewSchema = z.object({
  project: z.string().min(1).max(4096),
  /** A file of the project (its file when chosen), a connected service (one of the person's connectors), or a web or API (its service when named). */
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('sheet'), file: z.string().min(1).max(4096).optional() }).strict(),
    z.object({ kind: z.literal('connector'), connector: z.string().regex(CONNECTOR_NAME).optional(), name: z.string().min(1).max(DASHBOARD_SERVICE_MAX).optional() }).strict(),
    z.object({ kind: z.literal('web'), service: z.string().min(1).max(DASHBOARD_SERVICE_MAX).optional() }).strict(),
  ]).optional(),
  want: z.string().max(DASHBOARD_WANT_MAX).optional(),
  folderTrust: z.literal('without').optional(),
}).strict();
const ChangeSchema = z.object({
  id: z.string().min(1).max(100),
  want: z.string().max(DASHBOARD_WANT_MAX).optional(),
  folderTrust: z.literal('without').optional(),
}).strict();
const ProjectSchema = z.string().min(1).max(4096);
const IdSchema = z.object({ id: z.string().min(1).max(100) }).strict();

export function dashboardRoutes(d: DashboardRouteDeps): Route[] {
  const mine = async (req: IncomingMessage) => { if (d.owns && !(await d.owns(req))) throw new HttpError(404, 'not-found'); };
  return [
    {
      method: 'GET', path: '/api/dashboards', access: 'session',
      handler: async ({ req, res }) => {
        await mine(req);
        sendJson(res, 200, { dashboards: await d.list() });
      },
    },
    {
      method: 'GET', path: '/api/dashboards/sheets', access: 'session',
      handler: async ({ req, res, url }) => {
        await mine(req);
        const project = ProjectSchema.safeParse(url.searchParams.get('project'));
        if (!project.success) throw new HttpError(400, 'invalid');
        const sheets = await d.sheets(project.data);
        if (!sheets) throw new HttpError(404, 'not-found');
        sendJson(res, 200, { sheets });
      },
    },
    {
      method: 'GET', path: '/api/dashboards/routines', access: 'session',
      handler: async ({ req, res, url }) => {
        await mine(req);
        const id = IdSchema.shape.id.safeParse(url.searchParams.get('id'));
        if (!id.success) throw new HttpError(400, 'invalid');
        const routines = await d.routines(id.data);
        if (!routines) throw new HttpError(404, 'not-found');
        sendJson(res, 200, { routines });
      },
    },
    {
      method: 'POST', path: '/api/dashboards/remove', access: 'session',
      handler: async ({ req, res, body }) => {
        await mine(req);
        const b = await body(IdSchema);
        sendJson(res, 200, await d.remove(b.id));
      },
    },
    {
      method: 'POST', path: '/api/dashboards/new', access: 'session',
      handler: async ({ req, res, body }) => {
        await mine(req);
        const b = await body(NewSchema);
        sendJson(res, 201, { id: await d.create(b, req) });
      },
    },
    {
      method: 'POST', path: '/api/dashboards/change', access: 'session',
      handler: async ({ req, res, body }) => {
        await mine(req);
        const b = await body(ChangeSchema);
        sendJson(res, 201, { id: await d.change(b, req) });
      },
    },
  ];
}
