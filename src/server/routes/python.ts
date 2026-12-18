import { z } from 'zod';
import { sendJson, type Route } from '../http.ts';
import type { PythonRuntime, PythonState } from '../../system/python/index.ts';
import type { PythonRuntimeView, StepEnclosureView } from '../../shared/api.ts';

/** The state as Estado shows it: never the path on disk. */
export function pythonView(s: PythonState, version: string): PythonRuntimeView {
  if (s.state === 'failed') return { state: 'failed', version, reason: s.reason };
  if (s.state === 'downloading') return { state: 'downloading', version, ...(s.received !== undefined ? { received: s.received } : {}), ...(s.total !== undefined ? { total: s.total } : {}) };
  return { state: s.state, version };
}

/**
 * The Python of the routines' steps of code in Estado (plan of Flujos, §3): its state, and «Descargar
 * ahora» instead of waiting for the first routine that needs it. Under /api/routines/: with Rutinas off
 * neither answers, so it is never downloaded then.
 */
export function pythonRoutes(d: { python: Pick<PythonRuntime, 'status' | 'ensure' | 'peek'>; version: string; steps: () => Promise<StepEnclosureView> }): Route[] {
  return [
    {
      method: 'GET', path: '/api/routines/python', access: 'session',
      handler: async ({ res }) => {
        // After a restart: «ready» if the tree is already there and whole, without downloading.
        await d.python.peek();
        sendJson(res, 200, { ...pythonView(d.python.status(), d.version), steps: await d.steps() });
      },
    },
    {
      method: 'POST', path: '/api/routines/python/download', access: 'session',
      handler: async ({ res, body }) => {
        await body(z.object({}).strict());
        void d.python.ensure().catch(() => {});
        sendJson(res, 202, pythonView(d.python.status(), d.version));
      },
    },
  ];
}
