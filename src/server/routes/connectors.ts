import { z } from 'zod';
import { isAbsolute } from 'node:path';
import { HttpError, sendJson, type Route } from '../http.ts';
import type { Connectors } from '../../core/connectors.ts';
import { CONNECTOR_NAME } from '../../shared/connectors.ts';
import type { EventHub } from '../events.ts';
import { makeT, type Lang } from '../../shared/i18n/t.ts';
import { previewImports, takeImports, type ImportSource } from '../../system/assistant-import.ts';

/**
 * Connectors' routes: the catalogue, adding any connector by its command or address, probing it,
 * removing it, the three modes, each tool's decision, the project's switch and a project
 * definition's approval. An account signs in through the one fixed callback (`access: 'callback'`),
 * and a key typed by hand goes to the secret store. A connector's «Permitir siempre» comes from the
 * session's card; Ajustes › Conectores and the project's switch use these routes.
 */
const Name = z.string().regex(CONNECTOR_NAME);
const Add = z.object({
  /** The id, when the page gives one (an older page, or a name typed as one). `label` alone derives it. */
  name: Name.optional(),
  /** The name in the person's words: the id is derived from it, and it is what the screen shows. */
  label: z.string().min(1).max(80).optional(),
  command: z.array(z.string().min(1).max(2000)).min(1).max(32).optional(),
  url: z.string().min(1).max(2000).optional(),
  catalog: z.string().max(80).optional(),
  values: z.record(z.string(), z.string().max(4096)).optional(),
  /** An address's way in; without it, its server is asked when it refuses. */
  auth: z.enum(['none', 'oauth', 'key']).optional(),
  key: z.object({ header: z.string().max(200).optional(), prefix: z.string().max(100).optional(), value: z.string().min(1).max(4096) }).strict().optional(),
}).strict();
const Edit = z.object({
  label: z.string().max(200).optional(),
  url: z.string().min(1).max(2000).optional(),
  command: z.array(z.string().min(1).max(2000)).min(1).max(32).optional(),
  auth: z.enum(['none', 'oauth', 'key']).optional(),
  key: z.object({ header: z.string().max(200).optional(), prefix: z.string().max(100).optional(), value: z.string().min(1).max(4096) }).strict().optional(),
  global: z.literal(true).optional(),
  /** Off in every project: the connector, its keys and its permissions stay. */
  off: z.literal(true).optional(),
  /** Where it is on, as it was: «Deshacer» of a change of where it is on. */
  scope: z.object({ all: z.boolean(), projects: z.array(z.string().max(4096)).max(500), off: z.array(z.string().max(4096)).max(500) }).strict().optional(),
}).strict();
const Mode = z.object({ mode: z.enum(['ask', 'all', 'choose']) }).strict();
const Enclosed = z.object({ enclosed: z.boolean(), network: z.boolean().optional() }).strict();
const Tool = z.object({ tool: z.string().min(1).max(200), decision: z.enum(['yes', 'ask', 'no']) }).strict();
/** The tools as the person's screen showed them: each with the print of what it was (core/connector-reads.ts). */
const Reads = z.object({ tools: z.array(z.object({ tool: z.string().min(1).max(200), print: z.string().max(128) }).strict()).min(1).max(200), on: z.boolean() }).strict();
const Project = z.object({ project: z.string().min(1).max(4096), on: z.boolean() }).strict();
const Approve = z.object({ cwd: z.string().min(1).max(4096), file: z.string().min(1).max(4096), fingerprint: z.string().min(1).max(128) }).strict();
const Keys = z.object({ values: z.record(z.string(), z.string().max(4096)) }).strict();
const Import = z.object({
  candidates: z.array(z.object({ name: z.string().min(1).max(80), fingerprint: z.string().min(1).max(128) })).min(1).max(100),
  cwd: z.string().min(1).max(4096).optional(),
}).strict();

const bad = (e: unknown): never => {
  const message = e instanceof Error ? e.message : String(e);
  throw new HttpError(/no such/.test(message) ? 404 : message === 'connector: changed' ? 409 : 400, message.replace(/^connector: /, ''));
};

const CALLBACK_PATH = '/api/connectors/callback';

/**
 * A fixed page: no value of the address is ever written in it, and the page reads nothing. «Volver a
 * Battuta» goes to Battuta's own origin, never to the one the callback came by: on a desktop that is
 * `localhost`, which only the callback answers.
 */
function callbackPage(lang: Lang, ok: boolean, home: string): string {
  const t = makeT(lang);
  const title = t(ok ? 'connectors.callback.okTitle' : 'connectors.callback.failTitle');
  const text = t(ok ? 'connectors.callback.okText' : 'connectors.callback.failText');
  const back = t('connectors.callback.back');
  const href = home.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Battuta</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#111;color:#eee}main{max-width:26rem;padding:2rem;text-align:center}h1{font-size:1.25rem}a{color:#8bd}</style></head><body><main><h1>${title}</h1><p>${text}</p><p><a href="${href}">${back}</a></p></main></body></html>`;
}

export interface ConnectorRoutesOptions {
  hub?: Pick<EventHub, 'publish'>;
  lang?: (req: import('node:http').IncomingMessage) => Lang;
  /** The other assistant's files: read only when the person asks to bring them. */
  claudeHome?: string;
  env?: Record<string, string | undefined>;
  battutaHome?: string;
  forbidden?: (real: string) => Promise<boolean> | boolean;
  /** The audit line of the account callback: before the exchange, with the person it belongs to. */
  audit?: (r: { req: import('node:http').IncomingMessage; connector?: string; sid?: string; ok: boolean }) => Promise<boolean | void> | boolean | void;
  /**
   * The other owners of sign-ins that come back through the same callback (mail's accounts): one
   * route for all of Battuta, shared out by whose state it is, so the multi-person layer that routes
   * it needs nothing new.
   */
  peers?: AccountCallbackPeer[];
  /** Battuta's own origin (`http://127.0.0.1:<port>` or the public address), for «Volver a Battuta». */
  home?: () => string;
}

/** An owner of sign-ins that come back through the one callback. */
export interface AccountCallbackPeer {
  /** Its name for the audit line (`mail`). */
  name: string;
  /** A state it is waiting for, not consumed: the callback audits first. */
  pending(state: string): { sid: string } | null | Promise<{ sid: string } | null>;
  finish(code: string, state: string): Promise<void>;
  /** The provider said no; true when the state was its own (then spent). */
  refused(state: string, error: string, description: string): Promise<boolean>;
}

export function connectorRoutes(connectors: Connectors, o: ConnectorRoutesOptions = {}): Route[] {
  const view = async (project?: string, cwd?: string) => connectors.view({ ...(project ? { project } : {}), ...(cwd ? { cwd } : {}) });
  const changed = async (): Promise<void> => { o.hub?.publish('connectors', await view(undefined, undefined)); };
  /** Probes it; a failure comes back as its problem's code (the view carries it too), never thrown. */
  const probed = async (name: string, force = false): Promise<string | undefined> => {
    try { await connectors.probe(name, force ? { force: true } : {}); return undefined; } catch (e) {
      return connectors.problemCode(name) ?? (e instanceof Error ? e.message.replace(/^connector: /, '') : 'failed');
    }
  };
  return [
    {
      method: 'GET', path: '/api/connectors', access: 'session',
      handler: async ({ res, url }) => {
        const project = url.searchParams.get('project') ?? undefined;
        const cwd = url.searchParams.get('cwd') ?? undefined;
        sendJson(res, 200, await view(project, cwd));
      },
    },
    {
      // The servers of another assistant: a preview with the values hidden, then the chosen ones.
      method: 'GET', path: '/api/connectors/import/:source', access: 'session',
      handler: async ({ res, params, url }) => {
        const source = params.source;
        if (source !== 'claude-code' && source !== 'opencode') throw new HttpError(404, 'no-such-source');
        const cwd = url.searchParams.get('cwd') ?? undefined;
        if (cwd && !isAbsolute(cwd)) throw new HttpError(400, 'bad-folder');
        sendJson(res, 200, await previewImports(source as ImportSource, {
          claudeHome: o.claudeHome ?? '', env: o.env ?? {}, ...(o.battutaHome ? { battutaHome: o.battutaHome } : {}), ...(o.forbidden ? { forbidden: o.forbidden } : {}), ...(cwd ? { cwd } : {}), allowPrivate: connectors.privateNetworksAllowed(),
        }));
      },
    },
    {
      method: 'POST', path: '/api/connectors/import/:source', access: 'session',
      handler: async ({ res, params, body }) => {
        const source = params.source;
        if (source !== 'claude-code' && source !== 'opencode') throw new HttpError(404, 'no-such-source');
        const b = await body(Import);
        if (b.cwd && !isAbsolute(b.cwd)) throw new HttpError(400, 'bad-folder');
        const taken = await takeImports(source as ImportSource, b.candidates, {
          claudeHome: o.claudeHome ?? '', env: o.env ?? {}, ...(o.battutaHome ? { battutaHome: o.battutaHome } : {}), ...(o.forbidden ? { forbidden: o.forbidden } : {}), ...(b.cwd ? { cwd: b.cwd } : {}), allowPrivate: connectors.privateNetworksAllowed(),
        });
        if (taken.changed.length) throw new HttpError(409, 'changed', { changed: taken.changed });
        let imported = 0;
        const skipped = [...taken.ignored];
        for (const c of taken.connectors) {
          try { await connectors.importConnector(c); imported++; }
          catch (e) { skipped.push({ name: c.name, reason: e instanceof Error ? e.message.replace(/^connector: /, '') : 'error' }); }
        }
        await changed();
        sendJson(res, 200, { imported, skipped, view: await view(undefined, b.cwd) });
      },
    },
    {
      method: 'POST', path: '/api/connectors', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(Add);
        if ((b.auth || b.key) && !b.url) throw new HttpError(400, 'a way in goes with an address');
        if (!b.name && !b.label && !b.catalog) throw new HttpError(400, 'give a name');
        // The person's name is what they wrote; the id (what its tools are called) follows it, with
        // the first free number when one already has it, chosen and kept in the same step. A
        // catalogue entry says its own.
        let name = b.name ?? '';
        const written = b.label?.trim();
        try {
          if (b.catalog) name = await connectors.addFromCatalog(b.catalog, b.values ?? {});
          else if (b.command) name = await connectors.addLocal(name, b.command, written ? { label: written } : {});
          else if (b.url) {
            // A key is put through the edit, after the address: its value goes to the secret store.
            // A way in chosen here is the person's: a detection never changes it.
            name = await connectors.addRemote(name, b.url, { ...(b.auth && b.auth !== 'key' ? { auth: b.auth, authChosen: true } : {}), ...(written ? { label: written } : {}) });
            if (b.auth === 'key' || b.key) {
              try { await connectors.edit(name, { auth: 'key', ...(b.key ? { key: b.key } : {}) }); }
              catch (e) { await connectors.remove(name).catch(() => {}); throw e; }
            }
          } else throw new Error('connector: give a command, an address or a catalogue entry');
        } catch (e) { bad(e); }
        const error = await probed(name);
        await changed();
        sendJson(res, 200, { name, view: await view(undefined, undefined), ...(error ? { error } : {}) });
      },
    },
    {
      // A change by the person: its name on screen, its address or command, its way in, where it is on.
      method: 'POST', path: '/api/connectors/:name/edit', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(Edit);
        let r = { changed: false };
        try { r = await connectors.edit(params.name!, b); } catch (e) { bad(e); }
        const error = r.changed ? await probed(params.name!) : undefined;
        await changed();
        sendJson(res, 200, { view: await view(undefined, undefined), ...(error ? { error } : {}) });
      },
    },
    {
      method: 'POST', path: '/api/connectors/:name/remove', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(z.object({}).passthrough());
        let undo: string | null = null;
        try { undo = await connectors.remove(params.name!); } catch (e) { bad(e); }
        await changed();
        // `undo` is the id «Deshacer» hands back: it puts its definition, permissions and projects
        // back, never its key, which was deleted now.
        sendJson(res, 200, { view: await view(undefined, undefined), ...(undo ? { undo } : {}) });
      },
    },
    {
      // «Deshacer» of a removal, for a couple of minutes and while this Battuta runs.
      method: 'POST', path: '/api/connector-undo/:id', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(z.object({}).passthrough());
        try { await connectors.restoreRemoved(params.id!); } catch (e) { bad(e); }
        await changed();
        sendJson(res, 200, await view(undefined, undefined));
      },
    },
    {
      // «Comprobar» and «Reintentar»: a failure is an answer too, kept as the connector's problem.
      method: 'POST', path: '/api/connectors/:name/probe', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(z.object({}).passthrough());
        if (!connectors.has(params.name!)) throw new HttpError(404, 'no such connector');
        // The person asks again: what an earlier detection found is not reused.
        const error = await probed(params.name!, true);
        await changed();
        sendJson(res, 200, { view: await view(undefined, undefined), ...(error ? { error } : {}) });
      },
    },
    {
      method: 'POST', path: '/api/connectors/:name/enclosed', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(Enclosed);
        try { await connectors.setEnclosed(params.name!, b.enclosed, b.network); } catch (e) { bad(e); }
        await changed();
        sendJson(res, 200, await view(undefined, undefined));
      },
    },
    {
      method: 'POST', path: '/api/connectors/:name/mode', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(Mode);
        try { await connectors.setMode(params.name!, b.mode); } catch (e) { bad(e); }
        await changed();
        sendJson(res, 200, await view(undefined, undefined));
      },
    },
    {
      method: 'POST', path: '/api/connectors/:name/tool', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(Tool);
        try { await connectors.setTool(params.name!, b.tool, b.decision); } catch (e) { bad(e); }
        await changed();
        sendJson(res, 200, await view(undefined, undefined));
      },
    },
    {
      // «Solo lectura» on tools whose connector does not say it: the person's click, and the only way in.
      method: 'POST', path: '/api/connectors/:name/reads', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(Reads);
        try { await connectors.setReadMarks(params.name!, b.tools, b.on); } catch (e) { bad(e); }
        await changed();
        sendJson(res, 200, await view(undefined, undefined));
      },
    },
    {
      method: 'POST', path: '/api/connectors/:name/project', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(Project);
        try { await connectors.setProject(params.name!, b.project, b.on); } catch (e) { bad(e); }
        await changed();
        sendJson(res, 200, await view(b.project, undefined));
      },
    },
    {
      method: 'POST', path: '/api/connectors/project/approve', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(Approve);
        const r = await connectors.approveProject(b);
        if (!r.ok) throw new HttpError(r.reason === 'changed' ? 409 : 404, r.reason);
        await changed();
        sendJson(res, 200, await view(undefined, b.cwd));
      },
    },
    {
      // The one account callback: a top-level navigation from the server, no session, one fixed
      // route. The state is one use and only this Battuta's; an unknown one gets the same page as a
      // foreign one, and nothing of the query reaches the page or the audit.
      method: 'GET', path: CALLBACK_PATH, access: 'callback',
      handler: async ({ req, res, url }) => {
        const lang = o.lang?.(req) ?? 'es';
        const code = url.searchParams.get('code') ?? '';
        const state = url.searchParams.get('state') ?? '';
        const failed = url.searchParams.get('error') !== null;
        let ok = false;
        let status = 400;
        const pending = !failed && code && code.length <= 4096 && state && state.length <= 512
          ? await connectors.pendingSignIn(state).catch(() => null)
          : null;
        // Not a connector's: maybe another owner's (mail). Its refusal is told to it, so the account
        // can say why (an administrator's approval missing); nothing of the query reaches the page.
        let peer: { owner: AccountCallbackPeer; sid: string } | null = null;
        if (!pending && state && state.length <= 512) {
          for (const owner of o.peers ?? []) {
            const mine = await Promise.resolve(owner.pending(state)).catch(() => null);
            if (mine) { peer = { owner, sid: mine.sid }; break; }
          }
        }
        if (peer) {
          const recorded = await o.audit?.({ req, connector: peer.owner.name, sid: peer.sid, ok: true });
          if (recorded === false) {
            status = 503;
          } else if (failed || !code || code.length > 4096) {
            const error = (url.searchParams.get('error') ?? '').slice(0, 200);
            const description = (url.searchParams.get('error_description') ?? '').slice(0, 2000);
            await peer.owner.refused(state, error, description).catch(() => false);
          } else {
            try {
              await peer.owner.finish(code, state);
              ok = true;
              status = 200;
            } catch (e) {
              console.error(`${peer.owner.name}: a callback did not finish: ${e instanceof Error ? e.message : 'error'}`);
            }
          }
        } else if (!pending) {
          // A foreign or expired state is told to the audit as an anonymous attempt, and nowhere else.
          await o.audit?.({ req, ok: false });
        } else {
          // The record comes before the exchange, and waits: an account is not connected without it.
          const recorded = await o.audit?.({ req, connector: pending.connector, sid: pending.sid, ok: true });
          if (recorded === false) {
            status = 503;
          } else {
            try {
              const r = await connectors.finishSignIn(code, state);
              ok = true;
              status = 200;
              // One event of its own, only when it worked: a failed or foreign GET changes nothing.
              o.hub?.publish('connector-account', { name: r.connector, by: r.sid, state: 'signed-in' });
              // Back from signing in, it is asked for its tools at once, so the screen lists them
              // without another click; a failure is kept as its problem and said too. Its own event
              // again, never the whole view: the callback has no session.
              void Promise.resolve().then(() => connectors.probe(r.connector)).then(
                () => { o.hub?.publish('connector-account', { name: r.connector, state: 'listed' }); },
                () => { o.hub?.publish('connector-account', { name: r.connector, state: 'failed' }); },
              );
            } catch (e) {
              // Never the query, never the code: just the fact in the log, without its content.
              console.error(`connectors: a callback did not finish: ${e instanceof Error ? e.message : 'error'}`);
            }
          }
        }
        res.writeHead(status, {
          'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
          'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
          'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
        });
        res.end(callbackPage(lang, ok, `${o.home?.() ?? ''}/`));
      },
    },
    {
      method: 'POST', path: '/api/connectors/:name/sign-in', access: 'session',
      handler: async ({ res, params, body, sid }) => {
        await body(z.object({}).passthrough());
        let r: { url?: string } = {};
        try { r = await connectors.signIn(params.name!, sid ?? ''); } catch (e) { bad(e); }
        await changed();
        sendJson(res, 200, { ...(r.url ? { url: r.url } : {}), view: await view(undefined, undefined) });
      },
    },
    {
      method: 'POST', path: '/api/connectors/:name/sign-out', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(z.object({}).passthrough());
        try { await connectors.signOut(params.name!); } catch (e) { bad(e); }
        await changed();
        sendJson(res, 200, await view(undefined, undefined));
      },
    },
    {
      method: 'POST', path: '/api/connectors/:name/update', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(z.object({}).passthrough());
        try { await connectors.acceptUpdate(params.name!); } catch (e) { bad(e); }
        const error = await probed(params.name!);
        await changed();
        sendJson(res, 200, { view: await view(undefined, undefined), ...(error ? { error } : {}) });
      },
    },
    {
      method: 'POST', path: '/api/connectors/:name/keys', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(Keys);
        try { await connectors.setKeys(params.name!, b.values); } catch (e) { bad(e); }
        const error = await probed(params.name!);
        await changed();
        sendJson(res, 200, { view: await view(undefined, undefined), ...(error ? { error } : {}) });
      },
    },
  ];
}
