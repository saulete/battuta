import type { AppActivity, AppKit, AppServer } from '../../../../../src/core/apps/index.ts';

/**
 * A test app that uses each part of the kit the rest of Battuta gives (docs/spec.md, «Aplicaciones»)
 * through routes a test calls: sessions, Entregables, erasing for good, the network, the mail, and
 * what its sessions do. Only types come from the core; everything it uses arrives in the kit.
 */
export function createApp(kit: AppKit): AppServer {
  const z = kit.z;
  const { sendJson } = kit.http;
  const heard: { session: string; a: AppActivity }[] = [];
  const path = z.object({ path: z.string() });
  return {
    reach: {},
    // Its projects allow one model only: a session it opens never goes past it.
    limitsOf: async () => ({ web: true, models: ['claude/opus'] }),
    activity: (session, a) => { heard.push({ session: session.id, a }); },
    routes: [
      {
        method: 'POST', path: '/api/probe/projects', handler: async (c) => {
          const b = await c.body(z.object({ title: z.string(), folder: z.string() }));
          sendJson(c.res, 201, await kit.projects.create(b.title, b.folder));
        },
      },
      {
        method: 'POST', path: '/api/probe/erase', handler: async (c) => {
          const { path: p } = await c.body(path);
          const e = kit.erase();
          if (!e) return sendJson(c.res, 503, { error: 'cannot-erase' });
          sendJson(c.res, 200, { checked: await e.checkFolder(p), left: await e.eraseFolder([p], [], 'probe-12345678'), removed: await e.removeFolder(p), sessions: e.sessions(p).length });
        },
      },
      {
        method: 'POST', path: '/api/probe/sessions', handler: async (c) => {
          const b = await c.body(z.object({ cwd: z.string(), text: z.string() }));
          sendJson(c.res, 201, { id: await kit.sessions.start({ cwd: b.cwd, name: 'Sonda', text: b.text }) });
        },
      },
      {
        method: 'POST', path: '/api/probe/session', handler: async (c) => {
          const { id } = await c.body(z.object({ id: z.string() }));
          sendJson(c.res, 200, { session: kit.sessions.view(id) });
        },
      },
      {
        method: 'POST', path: '/api/probe/keep', handler: async (c) => {
          const b = await c.body(z.object({ projectPath: z.string(), path: z.string() }));
          const kept = await kit.deliverables.keep({ projectPath: b.projectPath, path: b.path, caption: 'Sonda', author: 'informe-1' });
          sendJson(c.res, 200, { kept, versions: kit.deliverables.versions(b.projectPath).map((v) => v.path) });
        },
      },
      {
        method: 'POST', path: '/api/probe/fetch', handler: async (c) => {
          const { url } = await c.body(z.object({ url: z.string() }));
          try { sendJson(c.res, 200, { status: (await kit.fetch(url)).status }); } catch (e) { sendJson(c.res, 200, { refused: e instanceof Error ? e.message : String(e) }); }
        },
      },
      {
        method: 'POST', path: '/api/probe/draft', handler: async (c) => {
          sendJson(c.res, 200, await kit.mail.leaveDraft({ to: ['ana@example.org'], subject: 'Sonda', text: 'Hola' }));
        },
      },
      { method: 'GET', path: '/api/probe/activity', handler: async ({ res }) => sendJson(res, 200, { heard }) },
    ],
  };
}
