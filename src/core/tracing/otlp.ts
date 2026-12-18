/**
 * OTLP/HTTP in JSON, Battuta's own (no `@opentelemetry/*` package): the traces wait a few seconds and
 * leave together, one send at a time. What waits is capped; a trace beyond the cap is dropped. A send
 * has a time limit; a batch the destination does not take is dropped, never sent again, and nothing is
 * kept on disk: they are traces, not data, and a restart loses what waits. A redirect is not followed,
 * so the headers never reach another address.
 */
import type { TracingFailure } from '../../shared/tracing.ts';
import type { Attr, Attributes, Trace } from './spans.ts';

/** The network, as the app gives it (global fetch, or a test's). */
export type TracingFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal; redirect: 'manual' }) => Promise<{ ok: boolean; status: number }>;

export interface OtlpTarget { url: string; headers: Record<string, string> }
export type SendResult = { ok: true } | { ok: false; reason: TracingFailure };

export interface ExporterDeps {
  fetch: TracingFetch;
  /** Where to, read on each send (Ajustes changes it in place); null: off, what waits goes. */
  target: () => Promise<OtlpTarget | null>;
  intervalMs?: number;
  maxSpans?: number;
  timeoutMs?: number;
  /** Each batch's result, for Ajustes («Último envío»). */
  onSent?: (r: SendResult & { at: number }) => void;
  now?: () => number;
}

function failure(e: unknown): TracingFailure {
  const err = e as { name?: string; cause?: { code?: string } } | null;
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'timeout';
  const code = err?.cause?.code ?? '';
  if (code === 'ECONNREFUSED') return 'refused';
  if (code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT') return 'timeout';
  return 'network';
}

const value = (v: Attr): Record<string, unknown> =>
  typeof v === 'boolean' ? { boolValue: v } : typeof v === 'number' ? (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v }) : { stringValue: v };
const attributes = (a: Attributes) => Object.entries(a).map(([key, v]) => ({ key, value: value(v) }));
const nanos = (ms: number): string => (BigInt(Math.round(ms)) * 1_000_000n).toString();

/** The body of an export request: each trace its own resource, so what describes it stays with it. */
export function encode(traces: readonly Trace[]): unknown {
  return {
    resourceSpans: traces.map((t) => ({
      resource: { attributes: attributes(t.resource) },
      scopeSpans: [{
        scope: { name: 'battuta' },
        spans: t.spans.map((s) => ({
          traceId: s.traceId, spanId: s.spanId, ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
          name: s.name, kind: s.kind === 'client' ? 3 : 1,
          startTimeUnixNano: nanos(s.start), endTimeUnixNano: nanos(Math.max(s.end, s.start)),
          attributes: attributes(s.attributes),
          ...(s.links?.length ? { links: s.links.map((l) => ({ traceId: l.traceId, spanId: l.spanId, ...(l.attributes ? { attributes: attributes(l.attributes) } : {}) })) } : {}),
          status: { code: s.error ? 2 : 1 },
        })),
      }],
    })),
  };
}

export class OtlpExporter {
  private queue: Trace[] = [];
  private spans = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private sending = false;
  private stopped = false;
  /** Traces dropped at the cap since the start. */
  dropped = 0;
  private readonly d: Required<Omit<ExporterDeps, 'onSent'>> & Pick<ExporterDeps, 'onSent'>;

  constructor(d: ExporterDeps) {
    this.d = { intervalMs: 5_000, maxSpans: 5_000, timeoutMs: 10_000, now: Date.now, ...d };
  }

  /** The spans waiting now. */
  get queued(): number { return this.spans; }

  add(trace: Trace): void {
    if (this.stopped) return;
    if (this.spans + trace.spans.length > this.d.maxSpans) { this.dropped++; return; }
    this.queue.push(trace);
    this.spans += trace.spans.length;
    this.schedule();
  }

  private schedule(): void {
    if (this.timer || this.sending || this.stopped || !this.queue.length) return;
    this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, this.d.intervalMs);
    this.timer.unref?.();
  }

  /** Sends what waits, in one request; what comes meanwhile goes in the next. */
  async flush(): Promise<void> {
    if (this.sending || !this.queue.length) return;
    const batch = this.queue;
    this.queue = [];
    this.spans = 0;
    this.sending = true;
    try {
      const target = await this.d.target().catch(() => 'secrets' as const);
      if (target === 'secrets') this.d.onSent?.({ ok: false, reason: 'secrets', at: this.d.now() });
      else if (target) this.d.onSent?.({ ...(await this.post(target, batch)), at: this.d.now() });
    } finally {
      this.sending = false;
      this.schedule();
    }
  }

  /** One send now, outside the batch («Probar»). */
  send(traces: readonly Trace[], target: OtlpTarget): Promise<SendResult> {
    return this.post(target, traces);
  }

  private async post(target: OtlpTarget, traces: readonly Trace[]): Promise<SendResult> {
    try {
      const r = await this.d.fetch(target.url, {
        method: 'POST', headers: { ...target.headers, 'content-type': 'application/json' }, body: JSON.stringify(encode(traces)),
        signal: AbortSignal.timeout(this.d.timeoutMs), redirect: 'manual',
      });
      return r.status >= 200 && r.status < 300 ? { ok: true } : { ok: false, reason: `http-${r.status}` };
    } catch (e) {
      return { ok: false, reason: failure(e) };
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.queue = [];
    this.spans = 0;
  }
}
