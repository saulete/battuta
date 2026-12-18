/**
 * What the page and the server share about erasing a project for good (src/core/project-erase/):
 * who looks after the store, and the backup copies that still hold what was erased.
 */

/** Who looks after the store's base: this Battuta (SQLite, overwritten and its log emptied) or whoever administers it (Postgres). */
export type StoreKeeper = 'core' | 'admin';

/**
 * The backup copies that still hold an erased project: until when the last of them is kept (its
 * rotation simulated forward), or that they never expire on their own (the daily copy off), or none.
 */
export type BackupsView =
  | { kind: 'none' }
  | { kind: 'until'; until: number; copies: number }
  | { kind: 'kept'; since: number; copies: number }
  | { kind: 'admin' };
