import type { ConnectorCalls, ScriptCalls, WebCalls } from '../pages/index.ts';
import type { HeldLimits } from '../../shared/session-limits.ts';
import type { HeldNow } from './gate.ts';

/**
 * A page made by a held session (create_page): a web address or a program reaches the network, so
 * neither is read without the web; a connector only when the project allows it. Said before anything
 * is asked or read, from the recipe; the calls themselves refuse it too, whatever path reaches them.
 */

/** Deep enough for a recipe and the page of another template it may hold in a tab. */
const DEPTH = 12;

const allowsConnector = (limits: HeldLimits, connector: unknown): boolean =>
  !limits.connectors || (typeof connector === 'string' && limits.connectors.includes(connector));

/** Why a recipe would read beyond the limits, or null. */
export function recipeBeyond(recipe: unknown, limits: HeldLimits): string | null {
  const seen: string[] = [];
  const walk = (x: unknown, depth: number) => {
    if (!x || typeof x !== 'object' || depth > DEPTH) return;
    if (Array.isArray(x)) { for (const y of x) walk(y, depth + 1); return; }
    const o = x as Record<string, unknown>;
    if ((o.kind === 'http' || o.kind === 'script') && !limits.web) seen.push(`«${String(o.id ?? o.kind)}» (${o.kind === 'http' ? 'a web address' : 'a program'})`);
    if (o.kind === 'connector' && !allowsConnector(limits, (o.call as { connector?: unknown } | undefined)?.connector)) seen.push(`«${String(o.id ?? 'connector')}» (a connector this project does not allow)`);
    for (const v of Object.values(o)) walk(v, depth + 1);
  };
  walk(recipe, 0);
  if (!seen.length) return null;
  return `This session works in a project with limits on what leaves it: the sources ${seen.join(', ')} would reach outside them, so nothing was written. Make the page from the project's own files, or tell the user.`;
}

const NO_WEB = 'this project does not allow the web';

/** The calls a page's sources make, refused beyond the limits when they are asked (a backstop of recipeBeyond). */
export function heldPageCalls(limits: () => Promise<HeldNow>, c: { web: WebCalls; scripts: ScriptCalls; connectors: ConnectorCalls }): { web: WebCalls; scripts: ScriptCalls; connectors: ConnectorCalls } {
  const webOff = async () => { const l = await limits(); return l === 'unknown' || (l !== null && !l.web); };
  const connectorOff = async (connector: string) => { const l = await limits(); return l === 'unknown' || (l !== null && !allowsConnector(l, connector)); };
  return {
    web: {
      ...c.web,
      fetch: async (url, init) => { if (await webOff()) throw new Error(NO_WEB); return c.web.fetch(url, init); },
    },
    scripts: {
      ...c.scripts,
      run: async (w, command, env, o) => (await webOff() ? { ok: false, error: 'failed', detail: NO_WEB } : c.scripts.run(w, command, env, o)),
    },
    connectors: {
      describe: async (w, connector, tool) => (await connectorOff(connector) ? null : c.connectors.describe(w, connector, tool)),
      call: async (w, connector, tool, input, signal) => (await connectorOff(connector) ? { ok: false, error: 'this project does not allow that connector' } : c.connectors.call(w, connector, tool, input, signal)),
    },
  };
}
