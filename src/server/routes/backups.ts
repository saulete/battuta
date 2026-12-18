import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { HttpError, sendJson, type Route } from '../http.ts';
import { COPY_NAME } from '../../shared/backup-rules.ts';
import { FolderSchema, PasswordSchema, ScheduleSchema, type Backups } from '../../core/backups.ts';
import { RestoreCheckSchema, type Restore } from '../../core/restore.ts';
import type { CloudFolder } from '../../system/backup-folders.ts';

export interface BackupRouteDeps {
  backups: Backups;
  /** The cloud folders found here (desktop): only looked at, nothing written in them. */
  cloudFolders(): Promise<CloudFolder[]>;
  /** One of our copies in the folder, opened once without following a link; null when it is not one. */
  openCopy(name: string): Promise<{ size: number; stream: NodeJS.ReadableStream & { destroy(): void } } | null>;
  /** «Revisar entregables»: the register's missing rows, brought back from the records. */
  rebuildDeliverables(): Promise<{ added: number; missing: number; skipped: number }>;
  /** Restoring. */
  restore: Restore;
  /** Desktop: the copies in another folder, chosen with the folder picker; null when it may not be looked at. */
  folderCopies(folder: string): Promise<{ name: string; size: number; at: number }[] | null>;
  /** How Battuta restarts here to apply a restore (the prepared restart), or null where the person restarts it. */
  restartKind(): 'relaunch' | 'server-restart' | null;
  seenRestore(): Promise<void>;
}

const Name = z.object({ name: z.string().regex(COPY_NAME) });

/**
 * Ajustes › Copia de seguridad: the state, the folder, the time and how many are kept, the
 * password, «Hacer copia ahora», and «Descargar copia», always with the person's own session (the
 * page sends it as a header): there is no address of a copy anyone could open without it.
 */
export function backupRoutes(d: BackupRouteDeps): Route[] {
  return [
    {
      method: 'GET', path: '/api/backup', access: 'session',
      handler: async ({ res }) => {
        sendJson(res, 200, { ...d.backups.status(), copies: await d.backups.copies() });
      },
    },
    {
      // The cloud folders proposed the first time, only found (a folder of the person's is never written
      // to before it is chosen); never on a server, where the folder is fixed.
      method: 'GET', path: '/api/backup/cloud-folders', access: 'session',
      handler: async ({ res }) => {
        if (d.backups.status().onServer) throw new HttpError(404, 'not-found');
        sendJson(res, 200, { folders: await d.cloudFolders() });
      },
    },
    {
      method: 'POST', path: '/api/backup/folder', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(FolderSchema.strict());
        const r = await d.backups.setFolder(b.folder);
        if (!r.ok) throw new HttpError(r.reason === 'server' ? 404 : r.reason === 'running' ? 409 : 400, `folder-${r.reason}`);
        sendJson(res, 200, d.backups.status());
      },
    },
    {
      method: 'POST', path: '/api/backup/schedule', access: 'session',
      handler: async ({ res, body }) => {
        const r = await d.backups.setSchedule(await body(ScheduleSchema.strict()));
        if (!r.ok) throw new HttpError(409, r.reason);
        sendJson(res, 200, d.backups.status());
      },
    },
    {
      // The password goes to the secrets store and never comes back to the page.
      method: 'POST', path: '/api/backup/password', access: 'session',
      handler: async ({ res, body }) => {
        const r = await d.backups.setPassword((await body(PasswordSchema.strict())).password);
        if (!r.ok) throw new HttpError(r.reason === 'read-only' ? 409 : 500, r.reason);
        sendJson(res, 200, d.backups.status());
      },
    },
    {
      method: 'POST', path: '/api/backup/run', access: 'session',
      handler: async ({ res }) => {
        const r = await d.backups.runNow();
        if (!r.ok) throw new HttpError(409, r.reason);
        sendJson(res, 202, d.backups.status());
      },
    },
    {
      method: 'POST', path: '/api/backup/rebuild-deliverables', access: 'session',
      handler: async ({ res }) => { sendJson(res, 200, await d.rebuildDeliverables()); },
    },
    {
      method: 'GET', path: '/api/backup/restore', access: 'session',
      handler: async ({ res }) => { sendJson(res, 200, d.restore.state()); },
    },
    {
      // Desktop: a copy kept in another folder. Only our copies are listed, never anything else there.
      method: 'GET', path: '/api/backup/folder-copies', access: 'session',
      handler: async ({ res, url }) => {
        if (d.backups.status().onServer) throw new HttpError(404, 'not-found');
        const folder = url.searchParams.get('folder') ?? '';
        const copies = await d.folderCopies(folder);
        if (!copies) throw new HttpError(400, 'folder-forbidden');
        sendJson(res, 200, { copies });
      },
    },
    {
      // The copy checked whole before anything changes; the password is used for that and never kept.
      method: 'POST', path: '/api/backup/restore/check', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(RestoreCheckSchema);
        if (b.folder !== undefined && d.backups.status().onServer) throw new HttpError(404, 'not-found');
        const r = await d.restore.check(b);
        if (!r.ok) throw new HttpError(r.reason === 'busy' ? 409 : 404, r.reason);
        sendJson(res, 202, d.restore.state());
      },
    },
    {
      method: 'POST', path: '/api/backup/restore/cancel', access: 'session',
      handler: async ({ res }) => { await d.restore.cancel(); sendJson(res, 200, d.restore.state()); },
    },
    {
      // Applied at the next start: the answer says how the page restarts Battuta (or that the person does).
      method: 'POST', path: '/api/backup/restore/confirm', access: 'session',
      handler: async ({ res }) => {
        const r = await d.restore.confirm();
        if (!r.ok) throw new HttpError(409, r.reason);
        sendJson(res, 200, { ...d.restore.state(), restart: d.restartKind() });
      },
    },
    {
      method: 'POST', path: '/api/backup/restore/seen', access: 'session',
      handler: async ({ res }) => { await d.seenRestore(); sendJson(res, 200, d.restore.state()); },
    },
    {
      // A copy's name has dots (`battuta-20261117-0300.battuta-copia`): the route says so, and the
      // schema above is still what decides whether it is one of ours.
      method: 'GET', path: '/api/backup/copies/:name', access: 'session',
      param: /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/,
      handler: async ({ req, res, params }) => {
        const p = Name.safeParse({ name: params.name });
        if (!p.success) throw new HttpError(404, 'not-found');
        const f = await d.openCopy(p.data.name);
        if (!f) throw new HttpError(404, 'not-found');
        try {
          res.writeHead(200, {
            'content-type': 'application/octet-stream', 'content-length': String(f.size), 'cache-control': 'no-store',
            'content-disposition': `attachment; filename="${p.data.name}"`, 'x-content-type-options': 'nosniff',
          });
        } catch (e) { f.stream.destroy(); throw e; }
        if (req.method === 'HEAD') { f.stream.destroy(); res.end(); return; }
        await pipeline(f.stream, res).catch(() => res.destroy());
      },
    },
  ];
}

