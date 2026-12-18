import { h, type ComponentChildren } from 'preact';
import type { SessionSummary } from '../../../src/shared/api.ts';
import { projects } from '../sessions.ts';
import { pageApps, type AppComposer, type AppPage } from './list.ts';
import { appOfProject } from './shown.ts';
import { AppPart, appCall } from './guard.tsx';

/** The plug points of the page that read more than the list: a session's app, start, events, the box. */

/** The app of a session's project, when the page shows it. */
export const appOfSession = (s: Pick<SessionSummary, 'projectPath'> | undefined): AppPage | undefined =>
  s ? appOfProject(projects.value.find((p) => p.path === s.projectPath)) : undefined;

/** What each app reads, at start and when the modules change (one that is off clears its own). */
export function loadApps(): void {
  for (const a of pageApps()) {
    try { void Promise.resolve(a.load?.()).catch((e: unknown) => console.error(`app ${a.id}:`, e)); } catch (e) { console.error(`app ${a.id}:`, e); }
  }
}

/** An event of the server: `app.<id>` goes to that app. False: no app's. */
export function appEvent(type: string, data: unknown): boolean {
  if (!type.startsWith('app.')) return false;
  const app = pageApps().find((a) => `app.${a.id}` === type);
  try { app?.onEvent?.(data); } catch (e) { console.error(`app ${app?.id}:`, e); }
  return true;
}

/** An app's additions to the box as the box reads them: a text or a part that throws is not there. */
export interface ShownComposer {
  mentions?: AppComposer['mentions'];
  placeholder?: (name: string) => string | null;
  context?: (fill: (text: string) => void) => ComponentChildren;
}

function guarded(app: string, c: AppComposer): ShownComposer {
  const { placeholder, context } = c;
  return {
    ...(c.mentions ? { mentions: c.mentions } : {}),
    ...(placeholder ? { placeholder: (name: string) => appCall(app, 'placeholder', () => placeholder(name), null) } : {}),
    ...(context ? {
      context: (fill: (text: string) => void) => {
        const got = appCall(app, 'context', () => context(fill), null);
        return got ? h(AppPart, { app, what: 'context' }, got) : null;
      },
    } : {}),
  };
}

/**
 * What the apps add to a session's box: every app's hook runs on every render, so their order never
 * changes; the first that answers for this session wins. One that throws adds nothing, and the box
 * stays with its own text.
 */
export function useAppComposer(session: SessionSummary | undefined): ShownComposer | null {
  let found: ShownComposer | null = null;
  for (const a of pageApps()) {
    const got = appCall(a.id, 'useComposer', () => a.session?.useComposer?.(session) ?? null, null);
    if (!found && got) found = guarded(a.id, got);
  }
  return found;
}
