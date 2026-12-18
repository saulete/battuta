/**
 * The only door of erasing a project for good (docs/spec.md, «Borrar un proyecto para siempre»):
 * outside this folder only this file is imported. Whoever erases (an app, with its own journal and
 * order) asks the rest of Battuta through `ProjectErase`; a session erased for good goes through
 * `sessionKeptEraser` too.
 */
export { projectEraser, type ProjectEraseWiring } from './service.ts';
export { sessionKeptEraser, type SessionKeptWiring, type TrashEntryLike } from './session.ts';
export { backupsHolding } from './backups.ts';
export type { JournalSession, ProjectErase, ProjectSessionRef } from './types.ts';
