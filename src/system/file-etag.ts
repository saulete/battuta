import { createHash } from 'node:crypto';

/**
 * The tag of a file's bytes that Ficheros opens, saves and replaces against (spec 6): their
 * SHA-256. Its own module so the search's worker thread (project-search-worker.ts) computes the very
 * same tag without loading the rest of files.ts; files.ts exports it too.
 */
export const etagOf = (buf: Buffer) => createHash('sha256').update(buf).digest('base64url');
