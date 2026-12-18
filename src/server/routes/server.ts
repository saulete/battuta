import { z } from 'zod';
import { HttpError, mustAdminister, sendEmpty, sendJson, type Route } from '../http.ts';
import { SystemPackagesSchema } from '../../core/prefs.ts';
import type { SystemPackagesStatus } from '../../system/system-packages.ts';
import type { SelfUpdateWait } from '../../shared/api.ts';
import type { Gate } from '../../core/gate.ts';

export interface ServerView {
  /** Battuta runs in a container (BATTUTA_CONTAINER=1): system programs and restart apply. */
  container: boolean;
  /** The public https address, when Battuta is reached from outside. */
  publicOrigin: string | null;
  /** The list in Ajustes › Servidor. */
  packages: string[];
  /** What the container setup did at the last start, if it ran. */
  status: SystemPackagesStatus | null;
  /** Something is working (a session or a script): restarting now would cut it. */
  busy: boolean;
  /** What exactly would be cut (the same lines «Actualizar Battuta» waits for). */
  waitingFor: SelfUpdateWait[];
  /** Who signs the commits on this server (git config --global), or null if not set. */
  gitAuthor: { name: string; email: string } | null;
  /** Until when nothing new starts before a deploy, in wall time; null if not held. */
  heldUntil: number | null;
  /** Stopping on SIGTERM and letting what works end. */
  draining: boolean;
}

const RestartSchema = z.object({ force: z.boolean().optional() });
/** 0 releases a hold; at most a day. */
const HoldSchema = z.object({ seconds: z.number().int().min(0).max(86_400) });

const GitAuthorSchema = z.object({
  name: z.string().trim().min(1).max(100).regex(/^[^\n\r]+$/),
  email: z.string().trim().min(3).max(200).regex(/^[^\s@]+@[^\s@]+$/),
});

/** Ajustes › Servidor (spec 6, server phase): the system programs list and «Reiniciar ahora». */
export function serverRoutes(d: {
  view: () => Promise<ServerView>;
  /** This Battuta is a server: a container, a public address, or several people. */
  server: boolean;
  savePackages: (packages: string[]) => Promise<void>;
  saveGitAuthor: (name: string, email: string) => Promise<boolean>;
  /** «Usar mi cuenta de GitHub»: the author gh proposes (user and noreply address), or null without gh signed in. */
  githubAuthor?: () => Promise<{ name: string; email: string } | null>;
  /** Stops Battuta so the container starts again (and installs what the list asks for). */
  restart: () => void;
  /** Whether new work may start. */
  gate: Gate;
  /** Whether this person administers the server (contract 7): the programs root installs and the restart are theirs. */
  administers: () => Promise<boolean>;
}): Route[] {
  const work = () => ({ waitingFor: d.gate.whatWorks(), ...d.gate.state() });
  return [
    // `battuta wait-free`, from the terminal with the master token, on any machine: what
    // a restart would cut now, and whether it is held or draining.
    { method: 'GET', path: '/api/server/work', access: 'master', handler: async ({ res }) => sendJson(res, 200, work()) },
    {
      // Nothing new starts for that long, only if it is free right now (checked and held at once).
      method: 'POST', path: '/api/server/hold', access: 'master',
      handler: async ({ res, body }) => {
        const { seconds } = await body(HoldSchema);
        if (!seconds) { d.gate.release(); return sendJson(res, 200, work()); }
        const r = d.gate.hold(seconds * 1000);
        if (!r.ok) return sendJson(res, 409, { error: 'busy', waitingFor: r.waitingFor });
        sendJson(res, 200, work());
      },
    },
    { method: 'GET', path: '/api/server', access: 'session', handler: async ({ res }) => sendJson(res, 200, await d.view()) },
    {
      method: 'POST', path: '/api/server/packages', access: 'session',
      handler: async ({ res, body }) => {
        await mustAdminister(d.administers);
        if (!(await d.view()).container) throw new HttpError(404, 'not-found');
        const { packages } = await body(SystemPackagesSchema);
        await d.savePackages([...new Set(packages)]);
        sendJson(res, 200, await d.view());
      },
    },
    {
      // «Usar mi cuenta de GitHub» (Estado, Ajustes › Servidor, «Iniciar git», the no-identity notice):
      // only a proposal for the page to show; nothing is written here.
      method: 'GET', path: '/api/git-author/github', access: 'session',
      handler: async ({ res }) => sendJson(res, 200, { author: (await d.githubAuthor?.().catch(() => null)) ?? null }),
    },
    {
      method: 'POST', path: '/api/server/git-author', access: 'session',
      handler: async ({ res, body }) => {
        if (!d.server) throw new HttpError(404, 'not-found');
        const { name, email } = await body(GitAuthorSchema);
        if (!(await d.saveGitAuthor(name, email))) throw new HttpError(500, 'git-failed');
        sendJson(res, 200, await d.view());
      },
    },
    {
      method: 'POST', path: '/api/server/restart', access: 'session',
      handler: async ({ res, body }) => {
        await mustAdminister(d.administers);
        const v = await d.view();
        if (!v.container) throw new HttpError(404, 'not-found');
        // «Reiniciar ya» (force): the page confirmed what gets cut. A /loop cron never ends by itself.
        const { force } = await body(RestartSchema);
        if (v.busy && !force) throw new HttpError(409, 'busy');
        sendEmpty(res, 202);
        setImmediate(d.restart);
      },
    },
  ];
}
