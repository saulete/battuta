import { z } from 'zod';
import { HttpError, sendEmpty, sendJson, type Route } from '../http.ts';
import type { TeamLimits, TeamSettings, TeamView } from '../../shared/team.ts';
import type { TeamSettingsPatch } from '../../core/team/index.ts';

export interface TeamRouteDeps {
  view: () => TeamView;
  has: (id: string) => boolean;
  setEnabled: (id: string, enabled: boolean) => Promise<void>;
  stop: (id: string) => Promise<number>;
  settings: () => TeamSettings;
  saveSettings: (patch: TeamSettingsPatch) => Promise<TeamSettings>;
  /** The page follows the switch of every session and the brakes. */
  changed?: () => void;
}

const Switch = z.object({ enabled: z.boolean() }).strict();
const SettingsPatch = z.object({
  defaultOn: z.boolean().optional(),
  childrenPerSession: z.number().int().min(1).max(20).optional(),
  openChildren: z.number().int().min(1).max(20).optional(),
  depth: z.number().int().min(2).max(3).optional(),
}).strict().refine((v) => Object.keys(v).length > 0, { message: 'nothing to save' });

/** The team (spec 6, phase 3): its switch by session, and the brakes and default of Ajustes. */
export function teamRoutes(d: TeamRouteDeps): Route[] {
  return [
    { method: 'GET', path: '/api/team', access: 'session', handler: ({ res }) => sendJson(res, 200, d.view()) },
    {
      method: 'POST', path: '/api/sessions/:id/team', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(Switch);
        if (!d.has(params.id!)) throw new HttpError(404, 'not-found');
        await d.setEnabled(params.id!, b.enabled);
        d.changed?.();
        sendEmpty(res, 204);
      },
    },
    {
      method: 'POST', path: '/api/team/:id/stop', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(z.object({}).strict());
        if (!d.has(params.id!)) throw new HttpError(404, 'not-found');
        const stopped = await d.stop(params.id!);
        d.changed?.();
        sendJson(res, 200, { stopped });
      },
    },
    { method: 'GET', path: '/api/settings/team', access: 'session', handler: ({ res }) => sendJson(res, 200, d.settings()) },
    {
      method: 'POST', path: '/api/settings/team', access: 'session',
      handler: async ({ res, body }) => {
        const saved = await d.saveSettings(await body(SettingsPatch));
        d.changed?.();
        sendJson(res, 200, saved);
      },
    },
  ];
}

export type { TeamLimits };
