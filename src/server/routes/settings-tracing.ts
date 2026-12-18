import { HttpError, mustAdminister, sendJson, type Route } from '../http.ts';
import { TracingChangeSchema, type Settings } from '../../core/prefs.ts';
import { TracingError, type Tracing } from '../../core/tracing/index.ts';
import { writeSettings } from '../../core/settings-file.ts';

export interface SettingsTracingDeps {
  tracing: Pick<Tracing, 'view' | 'change' | 'test'>;
  /** The server's settings, changed in place, and the file they are written to. */
  settings: Settings;
  settingsFile: string;
  /** Whether the person of this request administers this Battuta (as Red: contract 7). */
  administers: () => Promise<boolean>;
}

/**
 * Ajustes › Datos › Trazas (spec 6): the server's own setting, so only whoever administers changes
 * it or sends a test; anyone sees it as it is. The headers' values never come back: only their
 * last characters.
 */
export function settingsTracingRoutes(d: SettingsTracingDeps): Route[] {
  const adminOnly = () => mustAdminister(d.administers);
  const view = async () => ({ administers: await d.administers(), ...(await d.tracing.view()) });
  return [
    {
      method: 'GET', path: '/api/settings/tracing', access: 'session',
      handler: async ({ res }) => { sendJson(res, 200, await view()); },
    },
    {
      method: 'POST', path: '/api/settings/tracing', access: 'session',
      handler: async ({ res, body }) => {
        const change = await body(TracingChangeSchema);
        await adminOnly();
        try { d.settings.tracing = await d.tracing.change(change); } catch (e) { throw e instanceof TracingError ? new HttpError(400, e.code) : e; }
        await writeSettings(d.settingsFile, d.settings);
        sendJson(res, 200, await view());
      },
    },
    {
      method: 'POST', path: '/api/settings/tracing/test', access: 'session',
      handler: async ({ res }) => { await adminOnly(); sendJson(res, 200, await d.tracing.test()); },
    },
  ];
}
