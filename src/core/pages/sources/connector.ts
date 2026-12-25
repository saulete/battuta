import { fillDates, type SourceDecl } from '../../../shared/pages/sources/index.ts';
import type { SourceData } from '../../../shared/pages/types.ts';
import { answered, approvedBy, namedOf, printOf, short, CALL_TIMEOUT_MS, type Approvals, type Called, type CalledError, type Need, type Where } from './calls.ts';

/**
 * A tool of one of the person's connectors read into a page's rows (spec 6, «Páginas»): only a tool
 * that only reads may be a source, and the person's own «no» for the tool always wins. Approved once
 * per tool (calls.ts), with any arguments: a tool that only reads is the same tool whatever it is asked.
 */

export type ConnectorError = 'no-connectors' | 'no-tool' | 'not-read-only' | 'call-failed' | CalledError;

export interface ConnectorCalls {
  /**
   * The tool as this project's connectors have it; null when none has it, or the person set it to no.
   * `asks`: it reads only by the person's mark, and they set it to «Preguntar».
   */
  describe(w: Where, connector: string, tool: string): Promise<{ readOnly: boolean; asks?: boolean } | null>;
  /** Runs it, the person's yes for this source given (their own «no» for the tool still wins); its answer unmarked. */
  call(w: Where, connector: string, tool: string, input: Record<string, unknown>, signal: AbortSignal): Promise<{ ok: true; text: string } | { ok: false; error: string }>;
}

export type ConnectorRead = Called | { ok: false; error: ConnectorError; detail?: string };

/** What a connector's source needs approved: its connector and tool, whatever its arguments. */
export async function connectorNeed(d: ConnectorCalls | undefined, w: Where, s: SourceDecl, o: { now: number; zone?: string }): Promise<{ ok: true; need: Need; input: Record<string, unknown> } | { ok: false; error: ConnectorError }> {
  const call = s.call;
  if (!d) return { ok: false, error: 'no-connectors' };
  if (!call || typeof call.connector !== 'string' || typeof call.tool !== 'string') return { ok: false, error: 'no-tool' };
  const tool = await d.describe(w, call.connector, call.tool);
  if (!tool) return { ok: false, error: 'no-tool' };
  if (!tool.readOnly) return { ok: false, error: 'not-read-only' };
  const input = fillDates(call.arguments ?? {}, o.now, o.zone) as Record<string, unknown>;
  const what = { kind: 'connector' as const, id: call.connector, tool: call.tool };
  return {
    ok: true, input,
    need: {
      what, print: printOf({ kind: 'connector', connector: call.connector, tool: call.tool }),
      shown: async () => ({ ...what, source: namedOf(s), detail: input }),
      // The same tool approved for one call, under the earlier rule: today it is approved for any.
      covers: async (e) => e.tool === call.tool,
      ...(tool.asks ? { asks: true } : {}),
    },
  };
}

/** `raw`: what the connector answered, for create_page's `try_source` to show the session. */
export async function readConnector(d: ConnectorCalls | undefined, a: Approvals | undefined, w: Where, s: SourceDecl, o: { zone?: string; now: number; known?: string; signal?: AbortSignal; raw?: (text: string) => void; last?: SourceData }): Promise<ConnectorRead> {
  if (!d) return { ok: false, error: 'no-connectors' };
  const needed = await connectorNeed(d, w, s, o);
  if (!needed.ok) return needed;
  const call = s.call!;
  const { input } = needed;
  const yes = await approvedBy(a, w, needed.need);
  if (yes !== 'ok') return { ok: false, error: yes };
  const limit = AbortSignal.timeout(CALL_TIMEOUT_MS);
  const signal = o.signal ? AbortSignal.any([o.signal, limit]) : limit;
  let r: Awaited<ReturnType<ConnectorCalls['call']>>;
  try {
    r = await d.call(w, call.connector, call.tool, input, signal);
  } catch (e) {
    return limit.aborted ? { ok: false, error: 'timeout' } : { ok: false, error: 'call-failed', detail: short(e instanceof Error ? e.message : String(e)) };
  }
  if (limit.aborted) return { ok: false, error: 'timeout' };
  if (!r.ok) return { ok: false, error: 'call-failed', detail: short(r.error) };
  o.raw?.(r.text);
  return answered(r.text, s, { kind: 'connector', connector: call.connector, tool: call.tool }, o);
}
