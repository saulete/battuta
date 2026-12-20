import type { CloudRunPage, CloudRunsSaved, CloudRunView, RoutineView, RoutinesView } from '../../../src/shared/api.ts';
import type { ActivityChanges, ActivityView } from '../../../src/shared/activity.ts';
import type { TokenPoint, UsageFilter, UsageRange, UsageView } from '../../../src/shared/usage.ts';
import type { TracingTest, TracingView } from '../../../src/shared/tracing.ts';
import { post, request } from './http.ts';

export interface CloudRoutineView { id: string; name: string; schedule: string | null; runOnceAt: number | null; enabled: boolean; next: number | null; ended: string | null }
export interface CloudView { routines: CloudRoutineView[]; at: number | null; busy: boolean; incomplete: boolean }

export const miscApi = {
  /** Uso, for one project, assistant or provider when given. */
  async usage(range: UsageRange, filter: UsageFilter = {}): Promise<UsageView> {
    const q = new URLSearchParams({ range });
    for (const [k, v] of Object.entries(filter)) if (v) q.set(k, v);
    return (await request(`/api/usage?${q}`)).json();
  },
  /** One session's last turns, with their four counts, for the columns. */
  async sessionUsage(id: string, limit = 30): Promise<{ turns: TokenPoint[] }> { return (await request(`/api/sessions/${id}/usage?limit=${limit}`)).json(); },
  /** The team (spec 6, phase 3): each session's switch and its brakes. */
  async team(): Promise<import('../../../src/shared/team.ts').TeamView> { return (await request('/api/team')).json(); },
  setTeam: (id: string, enabled: boolean) => post(`/api/sessions/${id}/team`, { enabled }),
  async teamSettings(): Promise<import('../../../src/shared/team.ts').TeamSettings> { return (await request('/api/settings/team')).json(); },
  saveTeamSettings: (change: import('../../../src/shared/team.ts').TeamSettingsPatch) => post<import('../../../src/shared/team.ts').TeamSettings>('/api/settings/team', change),
  stopTeam: (id: string) => post<{ stopped: number }>(`/api/team/${id}/stop`),
  async general(): Promise<{ administers?: boolean; allowPrivateNetworks?: boolean; flowsPrivateNetworks?: boolean; language: 'es' | 'en'; theme: 'system' | 'light' | 'dark'; cloneDir: string; coordinatorCap?: number; dataDir: string; autostart: boolean; autostartCommand?: string | null; autostartBlocked?: 'move-app' | 'open-from-icon' | null }> { return (await request('/api/settings/general')).json(); },
  saveGeneral: (change: { language?: string; theme?: string; cloneDir?: string; coordinatorCap?: number; allowPrivateNetworks?: boolean; flowsPrivateNetworks?: boolean }) => post('/api/settings/general', change),
  /** Ajustes › Datos › Trazas: the setting, a change (the whole list of headers; one without value keeps its saved one), a test send. */
  tracing: {
    async view(): Promise<TracingView> { return (await request('/api/settings/tracing')).json(); },
    save: (change: { on?: boolean; url?: string; text?: boolean; headers?: { name: string; value?: string }[] }) => post<TracingView>('/api/settings/tracing', change),
    test: () => post<TracingTest>('/api/settings/tracing/test'),
  },
  async catalog(): Promise<Omit<import('../../../src/shared/api.ts').Catalog, 'commands'>> { return (await request('/api/catalog')).json(); },
  async commands(id: string): Promise<import('../../../src/shared/api.ts').CommandOption[]> { return (await request(`/api/sessions/${id}/commands`)).json(); },
  async mentions(id: string, q: string, signal?: AbortSignal): Promise<string[]> { return (await request(`/api/sessions/${id}/find?q=${encodeURIComponent(q)}`, { signal })).json(); },
  async drafts(): Promise<Record<string, string>> { return (await request('/api/drafts')).json(); },
  saveDraft: (id: string, text: string) => post(`/api/drafts/${id}`, { text }),
  async attach(id: string, file: File): Promise<{ path: string }> {
    const res = await request(`/api/sessions/${id}/attachments?name=${encodeURIComponent(file.name || 'file')}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file });
    return res.json();
  },
  /** A file for the box that starts a session: saved before the session exists. */
  async attachNew(file: File): Promise<{ path: string }> {
    const res = await request(`/api/attachments?name=${encodeURIComponent(file.name || 'file')}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file });
    return res.json();
  },
  /** Files a command of the session made, newest first. */
  async context(id: string): Promise<{ context: { used: number; max: number; percent: number } | null }> { return (await request(`/api/sessions/${id}/context`)).json(); },
  /** Activity: one session and its subagents, read-only. `revision` asks for nothing new. */
  async activity(id: string): Promise<ActivityView> { return (await request(`/api/sessions/${id}/activity`)).json(); },
  /** What changed since the revision the tab holds: nothing, a delta, or the whole view. */
  async activityChanges(id: string, since: string): Promise<ActivityChanges> { return (await request(`/api/sessions/${id}/activity?since=${encodeURIComponent(since)}`)).json(); },
  remote: (id: string, on: boolean) => post<{ url: string | null }>(`/api/sessions/${id}/remote`, { on }),
  async cloud(): Promise<CloudView> { return (await request('/api/cloud-routines')).json(); },
  /** `auto`: the page's own refresh, which the server makes wait after a failure (429 `backoff`). */
  refreshCloud: (auto = false) => post<CloudView>('/api/cloud-routines/refresh', auto ? { auto: true } : {}),
  runCloud: (id: string) => post(`/api/cloud-routines/${id}/run`),
  /** Reads the routine's runs again from claude.ai: a hidden service session, so only on a click. */
  async cloudRuns(id: string): Promise<CloudRunView[]> { return (await request(`/api/cloud-routines/${id}/runs`)).json(); },
  /** The runs as last read (Battuta's file only, no service session); 404 `not-cached` if never. */
  async cloudSavedRuns(id: string): Promise<CloudRunsSaved> { return (await request(`/api/cloud-routines/${id}/saved-runs`)).json(); },
  /** One saved run (Battuta's file only); 404 `not-cached` or `not-found`. */
  async cloudRun(id: string, runId: string): Promise<CloudRunPage> { return (await request(`/api/cloud-routines/${id}/runs/${runId}`)).json(); },
  enableCloud: (id: string, enabled: boolean) => post(`/api/cloud-routines/${id}/enabled`, { enabled }),
  async routines(): Promise<RoutinesView> { return (await request('/api/routines')).json(); },
  /** «Crear» on a template of «Incluidas en Battuta»; `reused`: the own copy was already there. */
  useTemplate: (id: string, body: { projectPath: string; time: string; values?: Record<string, string>; own?: boolean }) => post<{ routine: RoutineView; reused: boolean }>(`/api/routines/templates/${id}/use`, body),
};
