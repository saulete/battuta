import { fileURLToPath } from 'node:url';
import { startCore } from '../app-kit/index.ts';
import type { HeldLimits } from '../../src/shared/session-limits.ts';

/** The test app whose projects hold the limits a test sets (test/fixtures/apps/held). */
export const HELD = fileURLToPath(new URL('../fixtures/apps/held', import.meta.url));

/**
 * Battuta with the held app installed and on, a fake engine, signed in (test/app-kit/): what an HTTP
 * test of a project with limits needs. `project` makes one of its projects with those limits,
 * `limits` changes them (Battuta is told), `down` makes its answer fail or work again.
 */
export async function heldCore(dir: string) {
  const c = await startCore(dir, { apps: [HELD], modulesOn: ['held'] });
  const project = async (folder: string, limits: HeldLimits) => {
    const r = await c.post('/api/held/projects', { title: folder, folder, limits });
    if (r.status !== 201) throw new Error(`the held app did not make its project: ${r.status} ${await r.text()}`);
    return (await r.json()) as { path: string; id: string };
  };
  const limits = async (projectPath: string, l: HeldLimits) => { if ((await c.post('/api/held/limits', { projectPath, limits: l })).status !== 204) throw new Error('the limits did not change'); };
  const down = async (d: boolean) => { if ((await c.post('/api/held/down', { down: d })).status !== 204) throw new Error('the held app did not answer'); };
  return { ...c, project, limits, down };
}
