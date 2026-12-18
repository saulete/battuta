import { z } from 'zod';
import { isAbsolute } from 'node:path';
import { HttpError, sendJson, type Route } from '../http.ts';
import { remotePath, type ConnectedFolders } from '../../core/connected-folders.ts';
import { BringError, projectFileReal, type RcloneStatus, type RemoteEntry } from '../../system/rclone.ts';
import { forbiddenPlace } from '../../system/changed-files.ts';

export interface FolderRouteDeps {
  store: ConnectedFolders;
  /** What no connection may read or write: Battuta's data, credentials, assistant settings. */
  forbidden: string[];
  /** Whether rclone is there, without running a copy. */
  rclone: () => Promise<RcloneStatus>;
  /** One level of a remote, as rclone lsjson gives it. */
  list: (o: { rclone: string; path: string }) => Promise<{ code: number | null; entries: RemoteEntry[] }>;
  /** The project a path belongs to, if it is one of the user's; null otherwise. */
  project: (path: string) => Promise<{ path: string } | null>;
  /** Copies one remote file into the project, without overwriting anything. */
  bring: (o: { rclone: string; from: string; project: string; dest: string; name: string }) => Promise<string>;
  /** Copies one project file to the remote; the page confirms before calling it. */
  upload: (o: { rclone: string; from: string; to: string }) => Promise<{ code: number | null }>;
  /** Copies a whole remote folder into a new folder of the project. */
  bringFolder: (o: { rclone: string; from: string; project: string; dest: string; name: string }) => Promise<string>;
}

const Add = z.object({
  name: z.string().trim().min(1).max(80),
  remote: z.string().trim().min(1).max(4096),
});
const Fetch = z.object({
  path: z.string().min(1).max(4096),
  project: z.string().min(1).max(4096),
  dest: z.string().max(4096).default(''),
});
const Upload = z.object({
  file: z.string().min(1).max(4096),
  project: z.string().min(1).max(4096),
  dest: z.string().max(4096).default(''),
});

/** A local folder (`/…`, `C:\…`), never an rclone remote (`drive:folder`). */
const isLocal = (remote: string) => isAbsolute(remote);

/**
 * A local path of a connection, as it really is (links followed): never one of the forbidden places,
 * Battuta's own data or credentials. Checked at every operation, since a folder can be swapped for a
 * link after the connection was added.
 */
async function checkLocal(path: string, forbidden: string[]): Promise<void> {
  if (await forbiddenPlace(path, forbidden)) throw new HttpError(400, 'forbidden');
}

/**
 * Carpetas conectadas: the connections and a read-only look at their remote. No copy yet;
 * «Traer al proyecto» and «Llevar» come in the next slices. Gated by its module, like the rest.
 */
export function folderRoutes(d: FolderRouteDeps): Route[] {
  return [
    {
      method: 'GET', path: '/api/folders', access: 'session',
      handler: async ({ res }) => {
        const r = await d.rclone();
        sendJson(res, 200, { rclone: { ok: r.ok, version: r.version }, connections: d.store.all() });
      },
    },
    {
      method: 'POST', path: '/api/folders', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(Add);
        if (isLocal(b.remote)) await checkLocal(b.remote, d.forbidden);
        sendJson(res, 201, await d.store.add(b));
      },
    },
    {
      method: 'POST', path: '/api/folders/:id/remove', access: 'session',
      handler: async ({ res, params }) => {
        if (!(await d.store.remove(params.id!))) throw new HttpError(404, 'not-found');
        sendJson(res, 200, { ok: true });
      },
    },
    {
      method: 'GET', path: '/api/folders/:id/list', access: 'session',
      handler: async ({ res, params, url }) => {
        const connection = d.store.get(params.id!);
        if (!connection) throw new HttpError(404, 'not-found');
        if (isLocal(connection.remote)) await checkLocal(connection.remote, d.forbidden);
        const r = await d.rclone();
        if (!r.ok || !r.path) throw new HttpError(409, 'rclone-missing');
        const rel = url.searchParams.get('path') ?? '';
        if (rel.length > 4096) throw new HttpError(400, 'bad-path');
        let path: string;
        try {
          path = remotePath(connection.remote, rel);
        } catch {
          throw new HttpError(400, 'bad-path');
        }
        if (isLocal(connection.remote)) await checkLocal(path, d.forbidden);
        const got = await d.list({ rclone: r.path, path });
        if (got.code !== 0) throw new HttpError(502, 'rclone-failed');
        sendJson(res, 200, { entries: got.entries });
      },
    },
    {
      method: 'POST', path: '/api/folders/:id/fetch', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(Fetch);
        const connection = d.store.get(params.id!);
        if (!connection) throw new HttpError(404, 'not-found');
        if (isLocal(connection.remote)) await checkLocal(connection.remote, d.forbidden);
        const project = await d.project(b.project);
        if (!project) throw new HttpError(404, 'project-not-found');
        const r = await d.rclone();
        if (!r.ok || !r.path) throw new HttpError(409, 'rclone-missing');
        let from: string;
        try {
          from = remotePath(connection.remote, b.path);
        } catch {
          throw new HttpError(400, 'bad-path');
        }
        if (isLocal(connection.remote)) await checkLocal(from, d.forbidden);
        // Remote paths use "/" also on Windows; the last segment is the file's name.
        const name = b.path.split('/').pop() ?? '';
        try {
          const target = await d.bring({ rclone: r.path, from, project: project.path, dest: b.dest, name });
          sendJson(res, 201, { path: target });
        } catch (e) {
          if (e instanceof BringError) {
            if (e.code === 'exists') throw new HttpError(409, 'exists');
            if (e.code === 'bad-path') throw new HttpError(400, 'bad-path');
          }
          throw new HttpError(502, 'rclone-failed');
        }
      },
    },
    {
      method: 'POST', path: '/api/folders/:id/fetch-folder', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(Fetch);
        const connection = d.store.get(params.id!);
        if (!connection) throw new HttpError(404, 'not-found');
        if (isLocal(connection.remote)) await checkLocal(connection.remote, d.forbidden);
        const project = await d.project(b.project);
        if (!project) throw new HttpError(404, 'project-not-found');
        const r = await d.rclone();
        if (!r.ok || !r.path) throw new HttpError(409, 'rclone-missing');
        let from: string;
        try {
          from = remotePath(connection.remote, b.path);
        } catch {
          throw new HttpError(400, 'bad-path');
        }
        if (isLocal(connection.remote)) await checkLocal(from, d.forbidden);
        const name = b.path.replace(/\/+$/, '').split('/').pop() ?? '';
        try {
          const target = await d.bringFolder({ rclone: r.path, from, project: project.path, dest: b.dest, name });
          sendJson(res, 201, { path: target });
        } catch (e) {
          if (e instanceof BringError) {
            if (e.code === 'exists') throw new HttpError(409, 'exists');
            if (e.code === 'bad-path') throw new HttpError(400, 'bad-path');
          }
          throw new HttpError(502, 'rclone-failed');
        }
      },
    },
    {
      method: 'POST', path: '/api/folders/:id/upload', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(Upload);
        const connection = d.store.get(params.id!);
        if (!connection) throw new HttpError(404, 'not-found');
        if (isLocal(connection.remote)) await checkLocal(connection.remote, d.forbidden);
        const project = await d.project(b.project);
        if (!project) throw new HttpError(404, 'project-not-found');
        const r = await d.rclone();
        if (!r.ok || !r.path) throw new HttpError(409, 'rclone-missing');
        let from: string;
        try {
          // By its real path: a link inside the project that ends outside it is never read (SEC-28).
          from = await projectFileReal(project.path, b.file);
        } catch {
          throw new HttpError(400, 'bad-path');
        }
        const name = from.split(/[\\/]/).pop() ?? '';
        if (!name) throw new HttpError(400, 'bad-path');
        let to: string;
        try {
          const rel = [b.dest.replace(/^[\\/]+/, ''), name].filter(Boolean).join('/');
          to = remotePath(connection.remote, rel);
        } catch {
          throw new HttpError(400, 'bad-path');
        }
        if (isLocal(connection.remote)) await checkLocal(to, d.forbidden);
        const got = await d.upload({ rclone: r.path, from, to });
        if (got.code !== 0) throw new HttpError(502, 'rclone-failed');
        sendJson(res, 200, { path: to });
      },
    },
  ];
}
