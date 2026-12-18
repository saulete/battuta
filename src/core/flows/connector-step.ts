import type { ConnectorRunner } from './engine.ts';

/**
 * The tools a flow reaches beyond the computer (spec 6, «Pasos que salen a internet»): a connector's
 * tool and a web page. Battuta runs them itself, the same way whichever assistant or provider answers
 * the AI steps, with the connector's own keys; no step ever sees those.
 */

/** Battuta's own tool for an AI step: it reads a web page (its text) by its address. */
export const READ_WEB = 'leer_web';

export type ToolAnswer = { ok: true; text: string } | { ok: false; error: string };

/** One tool of a connector on in the flow's project, as the person's permissions see it now. */
export interface ToolInfo {
  readOnly: boolean;
  /** `yes`: it runs; `ask`: only after the person's click on the case's card; `no`: never. */
  decision: 'yes' | 'ask' | 'no';
  description: string;
  /** Its arguments, as a JSON schema's text (capped). */
  schema: string;
}

export interface FlowTools {
  /** The tool, or null when no connector on in the project has it (or the person set it to no). */
  describe(connector: string, tool: string): Promise<ToolInfo | null>;
  /**
   * Runs the tool under the person's permissions: one they ask about runs only `confirmed` (after
   * the click), never with a card of its own. The answer's text is the tool's, unmarked.
   */
  call(o: { connector: string; tool: string; input: Record<string, unknown>; confirmed: boolean; signal?: AbortSignal }): Promise<ToolAnswer>;
  /** A web page's text by its address, never one of this computer's network (web-read.ts). */
  readWeb(url: string, signal?: AbortSignal): Promise<ToolAnswer>;
}

/** The connector tools a step may use: a `conector` step's one, or those of an AI step (not `leer_web`). */
export function connectorTools(step: { tipo: string; herramienta?: string; herramientas?: readonly string[] }): string[] {
  if (step.tipo === 'conector' && step.herramienta) return [step.herramienta];
  return step.tipo === 'ia' ? (step.herramientas ?? []).filter((h) => h !== READ_WEB) : [];
}

/** `odoo__search_read` → `odoo`, `search_read`. The format already checked the shape. */
export function splitTool(name: string): { connector: string; tool: string } {
  const at = name.indexOf('__');
  return { connector: name.slice(0, at), tool: name.slice(at + 2) };
}

/** What a step keeps of a tool's answer: its text, and its JSON too when the text is one. */
export function answerOutput(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try { return { texto: text, datos: JSON.parse(trimmed) as unknown }; } catch { /* a text that only looks like JSON */ }
  }
  return { texto: text };
}

/** A network that refused the call before anything went: another try is safe, even for a tool that changes. */
const REFUSED = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|fetch failed|cannot be reached|unreachable/i;
/** A call cut after it may have been sent: with a tool that changes something, never repeated. */
const CUT = /timed? ?out|timeout|ECONNRESET|socket hang up|connection (?:closed|lost)|closed/i;

/**
 * The `conector` step. In a trial nothing changes anywhere: a tool that only reads and that the
 * person allows runs for real; any other is not called and leaves `{ ensayo: true }`.
 *
 * A failure says whether it can be tried again: a tool that only reads always can (a network or a
 * sleeping service); one that changes something only when the call never went out. One cut after
 * sending is `unsure`: it may have changed the connector.
 */
export function connectorStep(tools: FlowTools, o: { trial?: boolean; signal?: AbortSignal } = {}): ConnectorRunner {
  return async ({ step, input, confirmed }) => {
    const { connector, tool } = splitTool(step.herramienta);
    if (o.trial) {
      const info = await tools.describe(connector, tool);
      if (!info || !info.readOnly || info.decision !== 'yes') return { ok: true, output: { ensayo: true } };
    }
    const r = await tools.call({ connector, tool, input, confirmed, ...(o.signal ? { signal: o.signal } : {}) });
    if (r.ok) return { ok: true, output: answerOutput(r.text) };
    const info = await tools.describe(connector, tool).catch(() => null);
    if (!info) return { ok: false, error: r.error };
    if (!info.readOnly) {
      if (CUT.test(r.error)) return { ok: false, error: r.error, retry: 'unsure' };
      return { ok: false, error: r.error, ...(REFUSED.test(r.error) ? { retry: 'safe' as const } : {}) };
    }
    return { ok: false, error: r.error, ...(REFUSED.test(r.error) || CUT.test(r.error) ? { retry: 'safe' as const } : {}) };
  };
}
