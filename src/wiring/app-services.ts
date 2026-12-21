import { resolve } from 'node:path';
import { HttpError, octetStream, sendEmpty, sendJson } from '../server/http.ts';
import type { KitServices } from '../core/apps/index.ts';
import type { Deliverables } from '../core/deliverables.ts';
import { MailReplyError, type MailService } from '../core/mail/index.ts';
import { projectEraser, type ProjectEraseWiring } from '../core/project-erase/index.ts';
import { SessionError, type SessionManager } from '../core/sessions.ts';
import type { Exporter } from '../system/export/exporter.ts';
import { readSmallPlain } from '../system/deliverable-files.ts';
import { safeNet, type SafeNet } from '../system/safe-net/index.ts';
import type { AppSession } from '../core/apps/index.ts';
import type { SessionSummary } from '../shared/api.ts';
import type { IncomingMessage } from 'node:http';
import type { Lang } from '../shared/i18n/t.ts';
import { webAddressProblem } from '../core/flows/index.ts';

/** A session as an app's tools and note see it; null when it is not known. */
export function appSessionOf(sessions: { view(id: string): { summary: SessionSummary } | null | undefined } | null, id: string): AppSession | null {
  const s = sessions?.view(id)?.summary;
  if (!s) return null;
  return { id: s.id, projectPath: s.projectPath, cwd: s.cwd, assistant: s.assistant, model: s.model ?? null, provider: s.provider ?? null, planMode: s.permissionMode === 'plan', createdAt: s.createdAt };
}

/**
 * What the rest of Battuta does for any app (docs/spec.md, «Aplicaciones»), once for all of them:
 * the kit (src/core/apps/kit.ts) gives each app only its own part. The pieces are asked for when used:
 * most are made after the apps are read.
 */
export interface AppServicesDeps {
  sessions: () => SessionManager | null;
  projects: { scan(): Promise<unknown>; invalidate(): void };
  publish: (type: string, data: unknown) => void;
  deliverables: () => Pick<Deliverables, 'keep' | 'markQueued' | 'marked' | 'copyPath' | 'eraseProject'>;
  trash: () => { eraseWhere(match: (e: { moved: { from: string }[] }) => boolean): Promise<number> };
  modules: { on(id: string): boolean };
  exporter: () => Exporter;
  mail: () => MailService;
  /** The person, for the mail accounts that are theirs. */
  personId: string;
  /** The language a request is answered in (made later). */
  langOf: (req: IncomingMessage) => Lang;
  /** The page box's document as built (made later); null when the page was never built. */
  pageFrame: (script?: (js: string) => string) => Promise<string | null>;
}

/** The pieces made after the apps are read. */
export interface LaterPieces {
  deliverables: ReturnType<AppServicesDeps['deliverables']>;
  trash: ReturnType<AppServicesDeps['trash']>;
  exporter: Exporter;
  mail: MailService;
  langOf: (req: IncomingMessage) => Lang;
  /** How the page restarts Battuta after installing an app (wiring/restart.ts, restartKindOf). */
  restartKind: () => 'relaunch' | 'server-restart' | null;
  pageFrame: (script?: (js: string) => string) => Promise<string | null>;
}

/**
 * Opens a session as «Nuevo panel» does and sends its first message; a refusal as an HTTP error.
 * `accept` says whether the project Battuta found for its folder may be: refused, it goes before it
 * starts (403).
 */
export async function startSessionFor(sessions: SessionManager, o: { cwd: string; name: string; text: string }, accept?: (projectPath: string) => Promise<boolean>): Promise<string> {
  const fail = (e: unknown): never => {
    if (e instanceof SessionError) throw new HttpError(e.code === 'stopping' ? 503 : e.code === 'forbidden' ? 400 : 409, e.code);
    throw e;
  };
  const sid = await sessions.createWaiting({ cwd: o.cwd, permissionMode: 'default', name: o.name, battutaContext: true }).catch(fail);
  const projectPath = sessions.view(sid)?.summary.projectPath;
  if (accept && !(projectPath && await accept(projectPath))) {
    if (!(await sessions.dropWaiting(sid).catch(() => false))) await sessions.erase(sid).catch(() => []);
    throw new HttpError(403, 'not-its-project');
  }
  // An assistant that fails to start: the session opens with the reason in its chat and the message in its box.
  await sessions.sendFirst(sid, o.text).catch((e: unknown) => {
    if (e instanceof SessionError) fail(e);
    console.error('apps: a session did not start:', e);
  });
  return sid;
}

/** The person's mail accounts a draft may be left in (theirs, with Correo on). */
export function draftAccounts(mail: MailService, personId: string): { id: string; address: string; name: string }[] {
  if (!mail.on()) return [];
  return mail.accounts.accounts().filter((a) => a.usedBy?.kind !== 'person' || a.usedBy.id === personId).map((a) => ({ id: a.id, address: a.address, name: a.name }));
}

/** A draft in one of them: `account` (its id or address), or the only one. Never sent. */
export async function leaveDraftIn(mail: MailService, personId: string, o: { account?: string; to: string[]; subject: string; text: string }): Promise<{ id: string; account: string }> {
  const own = draftAccounts(mail, personId);
  if (!own.length) throw new HttpError(409, 'mail', { why: 'no-accounts' });
  const account = o.account ? own.find((a) => a.id === o.account || a.address === o.account) : own.length === 1 ? own[0] : null;
  if (!account) throw new HttpError(409, 'mail', { why: 'choose-account' });
  try {
    const v = await mail.saveDraft({ account: account.id, to: o.to, subject: o.subject, text: o.text });
    return { id: v.id, account: account.id };
  } catch (e) {
    if (e instanceof MailReplyError) throw new HttpError(409, 'mail', { why: e.code });
    throw e;
  }
}

export function appServices(d: AppServicesDeps): { services: KitServices; canErase: (w: Omit<ProjectEraseWiring, 'projectsIn'>) => void } {
  let net: SafeNet | null = null;
  let eraser: ((projectsIn: () => string) => ReturnType<typeof projectEraser>) | null = null;
  const services: KitServices = {
    session: (id) => appSessionOf(d.sessions(), id),
    startSession: async (o, accept) => {
      const sessions = d.sessions();
      if (!sessions) throw new HttpError(503, 'stopping');
      return startSessionFor(sessions, o, accept);
    },
    projectsChanged: () => {
      d.projects.invalidate();
      void d.projects.scan().then((list) => d.publish('projects', list)).catch((e: unknown) => console.error('projects:', e));
    },
    // As show_file keeps a file, by no session; with Entregables off it is only marked.
    keep: async (x) => {
      const shown = { path: x.path, sessionId: x.sessionId, cwd: x.projectPath, projectPath: x.projectPath, caption: x.caption };
      if (!d.modules.on('deliverables')) { await d.deliverables().markQueued(shown); return 'off'; }
      const { kept } = await d.deliverables().keep(shown);
      return kept === 'saved' || kept === 'same' ? 'kept' : 'failed';
    },
    versions: (projectPath) => {
      const dl = d.deliverables();
      return dl.marked().filter((r) => resolve(r.projectPath) === resolve(projectPath)).map((r) => ({
        path: r.path,
        read: async (max: number) => { const copy = dl.copyPath(r); return copy ? readSmallPlain(copy, max).catch(() => null) : null; },
      }));
    },
    eraseVersions: async (projectPath, paths) => {
      try {
        const { copies } = await d.deliverables().eraseProject(projectPath, paths);
        // A version deleted before is in the trash: it goes from there too.
        const gone = new Set(copies.map((c) => resolve(c)));
        if (gone.size) await d.trash().eraseWhere((e) => e.moved.some((m) => gone.has(resolve(m.from))));
        return [];
      } catch (e) {
        console.error('apps: erasing versions in Entregables:', e);
        return ['battuta:deliverables'];
      }
    },
    eraser: () => eraser,
    documentText: async (name, bytes) => (await d.exporter().textOf(name, bytes, 2000)).text,
    convert: async (name, bytes, to) => (await d.exporter().exportBytes(name, bytes, to)).data,
    pageFrame: (script) => d.pageFrame(script),
    // Captures: an address of this computer or its network is refused as written, and the names that
    // resolve to one are refused by the network itself.
    fetch: (url, init) => {
      const bad = webAddressProblem(String(url));
      if (bad) return Promise.reject(Object.assign(new Error(bad), { code: 'address' }));
      return (net ??= safeNet({ allowPrivate: false, allowLocal: false, neverThisComputer: true })).fetch(url, init);
    },
    langOf: (req) => d.langOf(req),
    mail: {
      accounts: () => draftAccounts(d.mail(), d.personId),
      leaveDraft: (o) => leaveDraftIn(d.mail(), d.personId, o),
    },
    http: { HttpError, sendJson, sendEmpty, octetStream },
  };
  return { services, canErase: (w) => { eraser = (projectsIn) => projectEraser({ ...w, projectsIn }); } };
}
