import type { AppEntry, AppRecord } from './record.ts';

/**
 * The apps that came with Battuta before the app contract (docs/spec.md, «Aplicaciones»): a data
 * folder that used one has its data (`<data>/<id>/`) and its projects, but no entry in apps.json, so
 * nothing would say those projects are the app's and hold them to its limits. At every start (a
 * restore is applied at a start too), before the apps are mounted, while its data folder is there,
 * apps.json gets its entry if it has none and a claim on each project its data names that nobody
 * claimed: one write of apps.json when something is missing, none otherwise, and nothing else. So a
 * case brought back by an old copy over a used folder, or one left out by a start that could not read
 * it, is claimed at the next start that can.
 *
 * Never written with apps.json unreadable: it is not written until it is repaired, and meanwhile every
 * project in a subfolder of the projects folder, and every project the data names, fails closed.
 * Never anything without its data folder (nothing was ever made). An entry there is never changed.
 */
export const FORMER_BUILT_IN: readonly { id: string; projectsFolder: string }[] = [
  // Each case's folder keeps its project's path in `project` (`<data>/inteligencia/<case>/project`).
  { id: 'inteligencia', projectsFolder: 'Inteligencia' },
];

/**
 * `projectsOf(id)`: the projects its data folder names and whether some case could not be read, or
 * null when it has no data folder; it throws when the folder itself cannot be read
 * (src/system/app-folders.ts, formerAppProjects).
 */
export async function seedFormerApps(record: AppRecord, projectsOf: (id: string) => Promise<{ projects: string[]; failure: Error | null } | null>): Promise<void> {
  for (const app of FORMER_BUILT_IN) {
    const entry: AppEntry = { projectsFolder: app.projectsFolder, limits: true };
    let read: { projects: string[]; failure: Error | null } | null;
    try { read = await projectsOf(app.id); } catch (e) { read = { projects: [], failure: e instanceof Error ? e : new Error(String(e)) }; }
    if (read === null) continue;
    if (record.problem()) { record.closeWhileUnreadable(read.projects); continue; }
    if (read.failure) {
      // Its data cannot be read whole now: what was read is its own for this start (with its projects
      // folder when there is no entry yet), nothing is written, and the next start reads it again.
      console.error(`apps: the data of ${app.id} could not be read whole for its projects:`, read.failure.message);
      await record.seed(app.id, entry, read.projects, false);
      continue;
    }
    await record.seed(app.id, entry, read.projects);
  }
}
