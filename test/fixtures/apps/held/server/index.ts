import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppKit, AppServer, HeldLimits } from '../../../../../src/core/apps/index.ts';

/**
 * A test app whose projects hold the limits a test sets and changes (docs/spec.md, «Los límites de un
 * proyecto»): each project's limits kept in its data folder, a change told to Battuta
 * (`kit.limitsChanged`), and its answer failing while the test says it is down (its store down, say).
 * Its routes under its own id, so a test can install it under another. Only types come from the core;
 * everything it uses arrives in the kit.
 */
export function createApp(kit: AppKit): AppServer {
  const z = kit.z;
  const { sendJson, sendEmpty } = kit.http;
  const file = join(kit.dataFolder, 'limits.json');
  const read = async (): Promise<Record<string, HeldLimits>> => JSON.parse(await readFile(file, 'utf8').catch(() => '{}')) as Record<string, HeldLimits>;
  const write = async (all: Record<string, HeldLimits>) => { await mkdir(kit.dataFolder, { recursive: true }); await writeFile(file, JSON.stringify(all)); };
  let down = false;
  const limits = z.object({ web: z.boolean(), models: z.array(z.string()).nullable(), connectors: z.array(z.string()).nullable().optional() });
  return {
    reach: {},
    limitsOf: async (projectPath) => {
      if (down) throw new Error('its limits cannot be read now');
      return (await read())[projectPath] ?? { web: true, models: null };
    },
    routes: [
      {
        method: 'POST', path: `/api/${kit.id}/projects`, handler: async (c) => {
          const b = await c.body(z.object({ title: z.string(), folder: z.string(), limits }));
          const made = await kit.projects.create(b.title, b.folder);
          await write({ ...await read(), [made.path]: b.limits as HeldLimits });
          sendJson(c.res, 201, made);
        },
      },
      {
        method: 'POST', path: `/api/${kit.id}/limits`, handler: async (c) => {
          const b = await c.body(z.object({ projectPath: z.string(), limits }));
          await write({ ...await read(), [b.projectPath]: b.limits as HeldLimits });
          kit.limitsChanged(b.projectPath);
          sendEmpty(c.res, 204);
        },
      },
      {
        method: 'POST', path: `/api/${kit.id}/down`, handler: async (c) => {
          down = (await c.body(z.object({ down: z.boolean() }))).down;
          sendEmpty(c.res, 204);
        },
      },
    ],
  };
}
