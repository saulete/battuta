import { createHash } from 'node:crypto';
import { sameActor, type Access, type Actor, type Grant } from '../core/access.ts';
import type { Connectors } from '../core/connectors.ts';
import type { Approvals, Approved, Asked, ConnectorCalls, Earlier, ScriptCalls, WebCalls, Where } from '../core/pages/index.ts';
import type { PageSourceGroup } from '../shared/chat.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { Secrets } from '../system/secrets.ts';
import { safeNet, type SafeNet } from '../system/safe-net/index.ts';
import { runForOutput } from '../system/run-script.ts';
import { flowTools } from './flow-tools.ts';

/**
 * A page's sources that call out, on this server (core/pages/sources/): the person's connectors on in
 * the page's project, called through the same door as a flow's step (their own «no» for a tool wins,
 * the answer is outside content); web addresses through the checked network of the remote
 * connectors, with the keys the person keeps for each origin; programs with a routine script's
 * environment and the keys the person keeps for programs; and the person's approvals in
 * `access.json`: subject `page-source` (a connector and its tool), `page-source-web` (an origin and
 * `GET`, or `POST /path`) or `page-source-script` (a program and what runs of it), the page's project,
 * bound to the print of what it reads, with the keys it names. An approval kept under the earlier rule
 * (bound to one whole call) that today's covers becomes one of today's in its place, with its keys.
 * Ajustes › Permisos lists them and takes them away, and a key no approval names any more goes with
 * the last one.
 */

export const PAGE_SOURCE = 'page-source';
export const PAGE_SOURCE_WEB = 'page-source-web';
export const PAGE_SOURCE_SCRIPT = 'page-source-script';
/** Where the keys of programs are kept: one place for every program the person approves, apart from every web origin. */
export const SCRIPT_KEYS = 'script';

/** The person's connectors for a page, called as `caller` in their audit. */
export function pageConnectors(d: { connectors: () => Connectors | null; caller: string }): ConnectorCalls {
  const tools = (w: Where) => flowTools({ connectors: d.connectors, project: w.projectPath, cwd: w.cwd, caller: d.caller, onlyReads: true });
  return {
    describe: async (w, connector, tool) => {
      const t = await tools(w).describe(connector, tool);
      if (!t) return null;
      if (!t.readOnly || t.decision !== 'ask') return { readOnly: t.readOnly };
      const seen = (await d.connectors()?.view({ project: w.projectPath, cwd: w.cwd }))?.connectors.find((c) => c.name === connector)?.tools.find((x) => x.name === tool);
      return { readOnly: true, ...(seen?.mark?.state === 'on' ? { asks: true } : {}) };
    },
    // The person approved this source: their yes is the one a tool they ask about needs.
    call: async (w, connector, tool, input, signal) => {
      const r = await tools(w).call({ connector, tool, input, confirmed: true, signal });
      return r.ok ? { ok: true, text: r.text } : { ok: false, error: r.error };
    },
  };
}

const subject = (what: Approved) => ({ kind: what.kind === 'http' ? PAGE_SOURCE_WEB : what.kind === 'script' ? PAGE_SOURCE_SCRIPT : PAGE_SOURCE, id: what.id, tool: what.tool });
/** The names in the secret store of the keys an approved source names. */
const keysOf = (what: Approved): string[] => (what.keys ?? []).map((n) => pageSecretName(n, what.kind === 'script' ? SCRIPT_KEYS : what.id));

/**
 * The person's approvals in `access.json`, the session's card where one can answer, the session
 * making the page when it could run a program itself (`session`), and the person's trust for `who`
 * reads (that session, or the person when a page is opened or brought up to date).
 */
export function pageApprovals(d: { access: Access; card?: Approvals['card']; session?: Approvals['session']; who?: Actor }): Approvals {
  const mine = (g: Grant) => sameActor(g.actor, d.access.actor());
  return {
    approval: (w, what, print) => d.access.decide({
      actor: d.access.actor(), subject: subject(what), action: 'see', project: w.projectPath, fingerprints: { tool: print }, base: 'ask',
    }).decision,
    approve: async (w, what, print, replaces = []) => {
      const gone = new Set(replaces);
      // The keys an approval it takes the place of named stay named: they go with this one, never orphaned.
      const carried = d.access.list().filter((g) => gone.has(g.id) && mine(g)).flatMap((g) => g.keys ?? []);
      const keys = [...new Set([...keysOf(what), ...carried])];
      await d.access.grant({ subject: subject(what), actions: ['see'], decision: 'yes', project: w.projectPath, fingerprint: print, ...(keys.length ? { keys } : {}) });
      if (gone.size) await d.access.clear((g) => gone.has(g.id) && mine(g));
    },
    earlier: (w, what): Earlier[] => {
      const { kind, id } = subject(what);
      return d.access.list()
        .filter((g) => mine(g) && g.decision === 'yes' && g.subject.kind === kind && g.subject.id === id && g.project === w.projectPath && g.subject.tool !== undefined)
        .map((g) => ({ id: g.id, tool: g.subject.tool!, ...(g.fingerprint ? { print: g.fingerprint } : {}), keys: g.keys ?? [] }));
    },
    trusted: (what) => d.access.trusted(d.who ?? d.access.actor(), what),
    ...(d.card ? { card: d.card } : {}),
    ...(d.session ? { session: d.session } : {}),
  };
}

/** Where a key the person keeps for a page's web source lives: by its name and its origin (or `script`, for programs), so another address finds none. */
export function pageSecretName(name: string, origin: string): string {
  const safe = name.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 40);
  return `page-source.${safe}.${createHash('sha256').update(origin).digest('hex').slice(0, 12)}`;
}

/** A key typed on a source's card, kept for that origin only. */
export async function keepPageSecret(secrets: Secrets, name: string, origin: string, value: string): Promise<void> {
  const at = pageSecretName(name, origin);
  await (secrets.setLong ? secrets.setLong(at, value) : secrets.set(at, value));
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
let open: SafeNet | null = null;
let closed: SafeNet | null = null;

/**
 * Web addresses for a page: the checked network every remote connector uses, reaching the person's
 * private network and this computer only when they allow it in Ajustes. `fetch`: tests' own.
 */
export function pageWeb(d: { secrets: Secrets | null; allowPrivate: () => boolean; fetch?: Fetch }): WebCalls {
  return {
    fetch: (url, init) => (d.fetch ? d.fetch(url, init)
      : d.allowPrivate() ? (open ??= safeNet({ allowPrivate: true, allowLocal: true })).fetch(url, init)
        : (closed ??= safeNet({ allowPrivate: false, allowLocal: false, neverThisComputer: true })).fetch(url, init)),
    allowPrivate: d.allowPrivate,
    keyName: pageSecretName,
    secret: async (name, origin) => {
      if (!d.secrets) return null;
      const at = pageSecretName(name, origin);
      return (d.secrets.getLong ? d.secrets.getLong(at) : d.secrets.get(at)).catch(() => null);
    },
  };
}

/**
 * The one card a session shows for a page's new sources: each approval once (a program, a web
 * origin, a connector's tool), with what each source reads first, in the words the recipe gives the
 * person (`label`, `says`, `system`); the first one's call with its dates filled is its technical
 * detail, folded; a key it names and the person does not keep yet is typed there.
 */
export async function askSources(sessions: Pick<SessionManager, 'battutaToolAsk'> | null, sessionId: string, asked: Asked[]): Promise<'allow' | 'deny' | 'cancelled'> {
  if (!sessions || !asked.length) return 'cancelled';
  const groups: PageSourceGroup[] = asked.map((x) => ({
    kind: x.kind, id: x.id, tool: x.tool, sources: x.sources, detail: x.detail, ...(x.anyArgs ? { anyArgs: true } : {}), ...(x.secrets?.length ? { secrets: x.secrets } : {}),
  }));
  const a = await sessions.battutaToolAsk(sessionId, {
    tool: 'create_page',
    input: { sources: asked.map((x) => ({ [x.kind === 'http' ? 'origin' : x.kind === 'script' ? 'program' : 'connector']: x.id, [x.kind === 'http' ? 'request' : x.kind === 'script' ? 'runs' : 'tool']: x.tool, reads: x.sources.map((n) => n.label) })) },
    toolCall: { kind: 'other', title: asked.map((x) => `${x.id} · ${x.tool}`).join(', ').slice(0, 200) },
    sources: groups,
  });
  return a === 'allow' || a === 'always' ? 'allow' : a === 'deny' ? 'deny' : 'cancelled';
}

/**
 * A page's programs: run as a routine's script is (its environment, no shell, its own process group
 * stopped whole), in the page's folder, with the keys it names in its variables. `env`: the routine
 * scripts' environment, read at each run.
 */
export function pageScripts(d: { secrets: Secrets | null; env: () => Promise<Record<string, string | undefined>> }): ScriptCalls {
  return {
    run: async (w, command, keys, o) => runForOutput(command, w.cwd, { ...(await d.env()), ...keys }, o),
    secret: async (name) => {
      if (!d.secrets) return null;
      const at = pageSecretName(name, SCRIPT_KEYS);
      return (d.secrets.getLong ? d.secrets.getLong(at) : d.secrets.get(at)).catch(() => null);
    },
  };
}

/**
 * A key goes with the last approval that names it (Ajustes › Permisos): an orphan key is never left
 * in the store. Deshacer brings the approval back with its key, kept in memory until then.
 */
export function pageKeys(d: { access: Access; secrets: Secrets | null }) {
  const held = new Map<string, { at: string; value: string }[]>();
  return {
    removed: async (g: Grant): Promise<void> => {
      if (!d.secrets || !g.keys?.length) return;
      const still = new Set(d.access.list().flatMap((x) => x.keys ?? []));
      const gone: { at: string; value: string }[] = [];
      for (const at of g.keys) {
        if (still.has(at)) continue;
        const value = await (d.secrets.getLong ? d.secrets.getLong(at) : d.secrets.get(at)).catch(() => null);
        await (d.secrets.deleteLong ? d.secrets.deleteLong(at) : d.secrets.delete(at)).catch((e: unknown) => console.error('page key:', e));
        if (value !== null) gone.push({ at, value });
      }
      if (gone.length) held.set(g.id, gone);
    },
    restored: async (id: string): Promise<void> => {
      const back = held.get(id);
      held.delete(id);
      if (!d.secrets || !back) return;
      for (const k of back) await (d.secrets.setLong ? d.secrets.setLong(k.at, k.value) : d.secrets.set(k.at, k.value));
    },
  };
}
