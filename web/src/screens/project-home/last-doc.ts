/**
 * The document last read in each project, for this visit of the page and no longer: leaving its tab
 * and coming back reopens it, and a reload starts again with the first. Nothing goes to disk or to
 * the server.
 */
const last = new Map<string, string>();

/** Remembers the document chosen in a project. */
export const rememberProjectDoc = (projectId: string, docId: string): void => {
  last.set(projectId, docId);
};

/** The document last read in a project, or undefined when none was. */
export const lastProjectDoc = (projectId: string): string | undefined => last.get(projectId);

/** Forgets every project's document, for a fresh visit of the page (the tests use it). */
export const forgetProjectDocs = (): void => {
  last.clear();
};
