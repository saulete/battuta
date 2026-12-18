import { h } from 'preact';
import { appState } from '../store.ts';
import { AppPart, appCall } from './guard.tsx';
import { isOn } from '../modules.ts';
import { pageApp, pageApps, type AppPage, type AppTurnRow } from './list.ts';
import type { ProjectView } from '../../../src/shared/api.ts';

/**
 * Which apps the page shows: on the page, with their module on, and not failed on the server (Estado
 * says why). With its module off, an app's projects are plain folders here, as before apps.
 */
export function appShown(id: string): AppPage | undefined {
  const app = pageApp(id);
  if (!app || !isOn(id)) return undefined;
  return appState.value?.apps?.installed.find((a) => a.id === id)?.state === 'failed' ? undefined : app;
}

export const shownApps = (): AppPage[] => pageApps().filter((a) => appShown(a.id));

/** The rows the apps keep in Te toca, of the projects `inside` takes; each sheet drawn apart. */
export const appTurnRows = (inside: (projectPath: string) => boolean): AppTurnRow[] =>
  shownApps().flatMap((a) => appCall(a.id, 'turnRows', () => [...(a.turnRows?.() ?? [])], [])
    .filter((r) => inside(r.projectPath))
    .map((r) => ({ ...r, sheet: (done: () => void) => h(AppPart, { app: a.id, what: 'sheet' }, appCall(a.id, 'sheet', () => r.sheet(done), null)) })));

/** The app a project is one of, when the page shows it. */
export const appOfProject = (p: Pick<ProjectView, 'app'> | undefined): AppPage | undefined => (p?.app ? appShown(p.app) : undefined);

/** An app's name as the navigations say it; its id while it cannot say it. */
export const appName = (a: AppPage): string => appCall(a.id, 'name', () => a.name(), a.id);
