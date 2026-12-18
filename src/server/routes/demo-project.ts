import { z } from 'zod';
import { sendEmpty, sendJson, type Route } from '../http.ts';
import { DemoError, type DemoProject } from '../../core/demo-project.ts';
import type { EventHub } from '../events.ts';
import type { ProjectView } from '../../shared/api.ts';

/**
 * The demo project: what it is now, and «Crear», «Dejar como nuevo», «Quitarlo» and
 * their «Deshacer», the same from the first-start question, Recetas and Ajustes. All but «Crear» need
 * `confirm`: the page asks first, with how many sessions and routines are in it. The answer to the
 * question is apart. No module gates them: the demo is offered with any profile.
 */
const ActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create') }),
  z.object({ action: z.enum(['reset', 'remove']), confirm: z.literal(true).optional() }),
  z.object({ action: z.literal('undo'), of: z.enum(['reset', 'remove']), trashId: z.string().min(1).max(200), confirm: z.literal(true).optional() }),
]);

export function demoProjectRoutes(demo: DemoProject, hub: EventHub, o: { projects: () => Promise<ProjectView[]> }): Route[] {
  const changed = async () => { hub.publish('projects', await o.projects()); hub.publish('settings', { demoProject: { ask: demo.asks() } }); };
  const refuse = (res: Parameters<typeof sendJson>[0], e: unknown) => {
    if (!(e instanceof DemoError)) throw e;
    sendJson(res, e.status, { error: e.code, ...(e.trashId ? { trashId: e.trashId } : {}) });
  };
  return [
    { method: 'GET', path: '/api/demo-project', access: 'session', handler: async ({ res }) => sendJson(res, 200, await demo.view()) },
    {
      method: 'POST', path: '/api/demo-project/answer', access: 'session',
      handler: async ({ res, body }) => {
        await body(z.object({}).passthrough());
        await demo.answered();
        hub.publish('settings', { demoProject: { ask: false } });
        sendJson(res, 200, { ask: false });
      },
    },
    {
      // «Cerrar» on «Prueba esto»: this person's, until «Dejar como nuevo».
      method: 'POST', path: '/api/demo-project/tries', access: 'session',
      handler: async ({ res, body }) => {
        await body(z.object({ closed: z.literal(true) }));
        await demo.closeTries();
        sendEmpty(res, 204);
      },
    },
    {
      method: 'POST', path: '/api/demo-project', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(ActionSchema);
        try {
          if (b.action === 'create') sendJson(res, 201, { project: await demo.create() });
          else if (!b.confirm) throw new DemoError('needs-confirm', 400);
          else if (b.action === 'undo') sendJson(res, 200, { project: await demo.undo(b.of, b.trashId) });
          else if (b.action === 'reset') sendJson(res, 200, await demo.reset());
          else sendJson(res, 200, await demo.remove());
        } catch (e) {
          refuse(res, e);
        }
        await changed().catch((e: unknown) => console.error('demo project:', e));
      },
    },
  ];
}
