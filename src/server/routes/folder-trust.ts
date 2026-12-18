import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { HttpError, sendEmpty, sendJson, type Route } from '../http.ts';
import { isFolder, type FolderTrust, type Finding } from '../../system/folder-trust/index.ts';
import type { FolderTrustView } from '../../shared/api.ts';

export interface FolderTrustRouteDeps {
  trust: FolderTrust;
  /** What the project brings that would not load without trust (commands, skills, agents). */
  notLoaded: (cwd: string) => Promise<string[]>;
  /** A forbidden place (spec 6): never looked at. */
  forbidden: (path: string) => Promise<boolean>;
  /** The list or the one-time review changed: every tab hears it. */
  changed: () => void;
}

const Path = z.string().min(1).max(4096);
const DecideSchema = z.object({ cwd: Path, trust: z.boolean(), hashes: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(200) }).strict();
const RemoveSchema = z.object({ folder: Path }).strict();
const RemoveRepoSchema = z.object({ repo: Path }).strict();
const ReviewSchema = z.object({ action: z.enum(['all', 'one-by-one']) }).strict();

/** A finding as the page shows it: never its modification time. */
const shown = (f: Finding) => ({ file: f.file, kind: f.kind, hash: f.hash, groups: f.groups, ...(f.unreadable ? { unreadable: f.unreadable } : {}) });

/** A folder the person may ask about: absolute, there, a folder, and not a forbidden place. */
export async function checkedFolder(cwd: string, forbidden: (p: string) => Promise<boolean>): Promise<string> {
  if (!isAbsolute(cwd)) throw new HttpError(400, 'bad-folder');
  if (!(await isFolder(cwd))) throw new HttpError(400, 'bad-folder');
  if (await forbidden(cwd)) throw new HttpError(400, 'forbidden');
  return cwd;
}

/** What a folder brings and whether it is trusted, for the dialog and the 409 of a new session. */
export async function folderTrustView(d: Pick<FolderTrustRouteDeps, 'trust' | 'notLoaded'>, cwd: string): Promise<FolderTrustView> {
  const c = await d.trust.check(cwd);
  return { folder: c.folder, trusted: c.trusted, ...(c.decided ? { decided: c.decided } : {}), files: c.files.map(shown), notLoaded: await d.notLoaded(cwd).catch(() => []) };
}

/** Folder trust: what a folder brings, the person's answer, Ajustes' list and the update's one-time review. */
export function folderTrustRoutes(d: FolderTrustRouteDeps): Route[] {
  return [
    {
      method: 'GET', path: '/api/folder-trust', access: 'session',
      handler: async ({ res, url }) => {
        const cwd = await checkedFolder(url.searchParams.get('cwd') ?? '', d.forbidden);
        sendJson(res, 200, await folderTrustView(d, cwd));
      },
    },
    {
      // The answer, with the fingerprints the person was shown: a change since is never trusted on it.
      method: 'POST', path: '/api/folder-trust', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(DecideSchema);
        const cwd = await checkedFolder(b.cwd, d.forbidden);
        if (await d.trust.decide(cwd, b.trust, b.hashes) === 'changed') throw new HttpError(409, 'folder-changed', { trust: await folderTrustView(d, cwd) });
        d.changed();
        sendJson(res, 200, await folderTrustView(d, cwd));
      },
    },
    {
      method: 'GET', path: '/api/folder-trust/list', access: 'session',
      // The folders (Claude Code's settings) and, apart, the repositories (what git runs).
      handler: ({ res }) => sendJson(res, 200, { folders: d.trust.list(), repos: d.trust.repoList(), review: d.trust.review().map((r) => r.folder) }),
    },
    {
      // «Volver a preguntar» for a repository: its answers go, the folder's stay.
      method: 'POST', path: '/api/folder-trust/remove-repo', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(RemoveRepoSchema);
        await d.trust.forgetRepo(b.repo);
        d.changed();
        sendEmpty(res, 204);
      },
    },
    {
      method: 'POST', path: '/api/folder-trust/remove', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(RemoveSchema);
        await d.trust.remove(b.folder);
        d.changed();
        sendEmpty(res, 204);
      },
    },
    {
      // The update's one-time list: «Sí, confío en todos» or «Preguntarme en cada uno».
      method: 'POST', path: '/api/folder-trust/review', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(ReviewSchema);
        const out = b.action === 'all' ? await d.trust.reviewAll() : (await d.trust.reviewOneByOne(), { trusted: [], changed: [] });
        d.changed();
        sendJson(res, 200, out);
      },
    },
  ];
}
