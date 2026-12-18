import { registerApp } from '../../app-kit/list.ts';
import { go, t } from '../../store.ts';
import { DashboardsScreen } from './DashboardsScreen.tsx';
import { ProjectDashboards } from './ProjectDashboards.tsx';

/**
 * Paneles on the page: the same plug points as any app (docs/spec.md, «Aplicaciones»). Its screen is
 * `#/dashboards`, its part sits on each project's summary, and a panel seen in Entregables offers to
 * open here.
 */
registerApp({
  id: 'dashboards',
  icon: 'dashboards',
  name: () => t.value('rail.dashboards'),
  screen: DashboardsScreen,
  flush: true,
  projectPart: ProjectDashboards,
  pages: { open: (id) => go('dashboards', id) },
});
