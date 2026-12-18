import { access } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppKit, AppServer, BattutaTool } from '../../../../../src/core/apps/index.ts';

/**
 * A tiny app on the app contract (docs/spec.md, «Aplicaciones»), the way an app outside the core is
 * made: only types come from the core (`import type`, erased when it runs); everything it uses arrives
 * in the kit. A route, two tools for the sessions of its projects (one that stays inside, one held to
 * the project's limits), its projects held to no web and no connector, and one space of the store.
 */
const NOTES = 'app.example.notes';

export function createApp(kit: AppKit): AppServer {
  const z = kit.z;
  const ctx = { person: kit.person, actor: { kind: 'app' as const, id: kit.id } };
  const json = (res: { writeHead(s: number, h: Record<string, string>): void; end(b: string): void }, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  return {
    start: async () => {
      // Tests: a slow start, while `start-slowly` is in its data folder.
      if (await access(join(kit.dataFolder, 'start-slowly')).then(() => true, () => false)) await new Promise((done) => setTimeout(done, 1500));
      await kit.store?.open({ name: NOTES, fields: { text: { type: 'text' } } });
    },
    routes: [
      { method: 'GET', path: '/api/example/hello', handler: async ({ res }) => json(res, 200, { hello: kit.t('en', 'example.hello'), person: kit.person.id, on: kit.on() }) },
      {
        method: 'POST', path: '/api/example/projects', handler: async (c) => {
          const b = await c.body(z.object({ title: z.string().min(1).max(80), folder: z.string().min(1).max(80) }));
          json(c.res, 201, await kit.projects.create(b.title, b.folder));
        },
      },
      {
        method: 'POST', path: '/api/example/notes', handler: async (c) => {
          const b = await c.body(z.object({ text: z.string().max(200) }));
          if (!kit.store) return json(c.res, 503, { error: 'no-store' });
          const [id] = await kit.store.insert(ctx, NOTES, [{ scope: { kind: 'all' }, data: { text: b.text } }]);
          json(c.res, 201, { id });
        },
      },
      {
        method: 'GET', path: '/api/example/notes', handler: async ({ res }) => {
          json(res, 200, { notes: (await kit.store?.find(ctx, NOTES) ?? []).map((r) => r.data.text) });
        },
      },
    ],
    reach: { example_note: 'inside', example_fetch: 'held' },
    freeTools: ['example_note'],
    tools: (session): BattutaTool[] => [
      { name: 'example_note', description: 'Says which example project this session works in.', shape: {}, readOnly: true, run: async () => `example project ${session.projectPath}` },
      { name: 'example_fetch', description: 'Pretends to fetch a page for the example project.', shape: { url: z.string() }, run: async (a) => `fetched ${String(a.url)}` },
    ],
    note: () => 'This session works in a project of the example app.',
    limitsOf: async () => ({ web: false, models: null, connectors: [] }),
  };
}
