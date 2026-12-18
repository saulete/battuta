import { sendJson, type Route } from '../server/http.ts';
import type { OtherInstancesView } from '../shared/api.ts';

/**
 * Estado's «Otras Battuta en este equipo»: only when Estado asks, kept 30 s. Never in the container,
 * with several people or behind a public address, where the processes of the machine are not the
 * person's. The look is a dependency so the wiring can replace it in a test.
 */
export function otherInstancesRoute(d: {
  container: boolean;
  publicOrigin: string | null;
  multiUser: boolean;
  seen: { current: { until: number; view: Promise<OtherInstancesView> } | null };
  look: () => Promise<OtherInstancesView>;
}): Route {
  return {
    method: 'GET', path: '/api/other-instances', access: 'session',
    handler: async ({ res }) => {
      if (d.container || d.publicOrigin || d.multiUser) { sendJson(res, 200, { state: 'hidden' } satisfies OtherInstancesView); return; }
      const now = Date.now();
      if (!d.seen.current || d.seen.current.until <= now) {
        d.seen.current = { until: now + 30_000, view: d.look().catch((): OtherInstancesView => ({ state: 'unknown' })) };
      }
      sendJson(res, 200, await d.seen.current.view);
    },
  };
}
