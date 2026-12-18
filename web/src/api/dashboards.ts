import type { ChangeDashboardInput, DashboardsView, NewDashboardInput } from '../../../src/shared/api.ts';
import { post, request } from './http.ts';

export const dashboardsApi = {
  /** Paneles (spec 6): this person's panels, of every project. */
  async dashboards(): Promise<DashboardsView> { return (await request('/api/dashboards')).json(); },
  /** The spreadsheets of a project a panel can read. */
  async dashboardSheets(project: string): Promise<{ sheets: string[] }> { return (await request(`/api/dashboards/sheets?project=${encodeURIComponent(project)}`)).json(); },
  /** «Nuevo panel»: the session it opens. */
  newDashboard: (input: NewDashboardInput) => post<{ id: string }>('/api/dashboards/new', input),
  /** «Cambiar este panel»: the session it opens. */
  changeDashboard: (input: ChangeDashboardInput) => post<{ id: string }>('/api/dashboards/change', input),
  /** «Borrar el panel»: its trash entries, for «Deshacer». */
  removeDashboard: (id: string) => post<{ trashIds: string[] }>('/api/dashboards/remove', { id }),
  /** The routines whose `battuta page-refresh` finds this panel, by name. */
  async dashboardRoutines(id: string): Promise<{ routines: string[] }> { return (await request(`/api/dashboards/routines?id=${encodeURIComponent(id)}`)).json(); },
};
