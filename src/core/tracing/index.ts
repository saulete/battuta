/**
 * Traces (spec 5, «Trazas»): each turn of each Battuta session leaves as an OpenTelemetry trace in the
 * GenAI names, to the address set in Ajustes › Datos › Trazas, the same for every assistant. Off by
 * default; it is never telemetry to anyone but that address. The one door of the folder: the
 * translation is `spans.ts`, the sending `otlp.ts`.
 *
 * The setting is read on each event (Ajustes changes it in place, no restart). The headers' values
 * live in the secret store (`tracing.headers`), read once and kept in memory; the page only ever
 * sees their last characters.
 */
import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import type { EngineEvent } from '../../shared/events.ts';
import { safeAddress } from '../../shared/address.ts';
import type { TracingTest, TracingView } from '../../shared/tracing.ts';
import { SecretError, type Secrets } from '../../system/secrets.ts';
import type { TracingChange, TracingSettings } from '../prefs.ts';
import type { SessionRecord } from '../sessions-file.ts';
import { FlowTraceBuilder, type FlowTrace, type FlowTraceOptions } from './flows.ts';
import { OtlpExporter, type ExporterDeps, type OtlpTarget, type TracingFetch } from './otlp.ts';
import { questionSpan, questionTrace, type QuestionSpan, type QuestionStart } from './questions.ts';
import { TurnRecorder, testTrace, type GatewayCall } from './spans.ts';

export type { TracingFetch } from './otlp.ts';
export type { FlowCaseSpan, FlowRunEnd, FlowStepSpan, FlowTrace, FlowTraceOptions, FlowTraceStart } from './flows.ts';
export type { QuestionEnd, QuestionSpan, QuestionStart, QuestionTracer, SpanParent } from './questions.ts';

/** The secret the headers' values are kept in, as base64url of their JSON (a secret has no spaces or quotes). */
export const HEADERS_SECRET = 'tracing.headers';

/** Headers the request sets itself, or that would change where or how it goes. */
const RESERVED = new Set(['host', 'content-length', 'content-type', 'connection', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'keep-alive', 'expect']);

export type TracingErrorCode = 'bad-address' | 'no-address' | 'header-name' | 'header-repeated' | 'header-value' | 'secrets-read-only' | 'secrets-failed';
export class TracingError extends Error {
  readonly code: TracingErrorCode;
  constructor(code: TracingErrorCode) { super(code); this.code = code; }
}

/** What a session's record gives a trace. */
export type TracedRecord = Pick<SessionRecord, 'id' | 'name' | 'projectPath' | 'assistant' | 'model' | 'origin' | 'parentId' | 'routineId' | 'routineRunId' | 'spawnedIn' | 'lastTurnAt'>;

export interface TracingDeps {
  /** The saved setting, read on each use. */
  settings: () => TracingSettings | undefined;
  secrets: Pick<Secrets, 'kind' | 'get' | 'set' | 'delete'> & Partial<Pick<Secrets, 'getLong' | 'setLong' | 'deleteLong'>>;
  fetch: TracingFetch;
  version: string;
  now?: () => number;
  /** The coordinator at the top of a session's team (its own id when alone), read when its turn ends. */
  teamRoot?: (sessionId: string) => string | null;
  /** Tests: a shorter batch, cap or time limit. */
  exporter?: Pick<ExporterDeps, 'intervalMs' | 'maxSpans' | 'timeoutMs'>;
}

export interface Tracing {
  /** One event of a session; nothing happens while Trazas is off. */
  observe(record: TracedRecord, e: EngineEvent): void;
  /** A session removed: nothing of it is kept. */
  forget(sessionId: string): void;
  /** The turn of a session open now: the link a daughter's first trace takes to the turn that made it. */
  currentTurn(sessionId: string): { traceId: string; spanId: string } | null;
  /** A card waits for the person, or stops waiting: the wait's span, the same for every assistant. */
  waiting(sessionId: string, waiting: boolean): void;
  /** A flow's run: its tree, or null while Trazas is off (nothing is measured then). */
  flow(o: FlowTraceOptions): FlowTrace | null;
  /** One call of a short question: its own trace, or a span under its parent; null while off. */
  question(o: QuestionStart): QuestionSpan | null;
  /** One call through the connector gateway, measured there; nothing happens while Trazas is off. */
  gateway(call: GatewayCall): void;
  view(): Promise<Omit<TracingView, 'administers'>>;
  /** Checks and applies a change: the headers go to the secret store; the caller saves what it returns. */
  change(c: TracingChange): Promise<TracingSettings>;
  /** Sends one test trace now to the saved address, on or off. */
  test(): Promise<TracingTest>;
  stop(): void;
}

/**
 * An address traces may go to: https, or http only to this machine, with no account and no query or
 * fragment in it (a token there would show in Ajustes to anyone who sees it).
 */
export function checkTracingAddress(url: string): void {
  try {
    const u = new URL(url);
    if (u.username || u.password || u.search || u.hash || url.includes('?') || url.includes('#')) throw new Error('credentials');
    safeAddress(url);
  } catch { throw new TracingError('bad-address'); }
}

const hintOf = (value: string): string => (value.length >= 12 ? value.slice(-4) : '');
/** Checked again on each use: a settings file written by hand, or by an older Battuta, sends nowhere else. */
const usable = (url: string): boolean => { try { checkTracingAddress(url); return true; } catch { return false; } };
const id = (bytes: 8 | 16): string => randomBytes(bytes).toString('hex');

export function createTracing(d: TracingDeps): Tracing {
  const now = d.now ?? Date.now;
  const recorder = new TurnRecorder({ id, version: d.version });
  let headers: Record<string, string> | null = null;
  let last: TracingView['last'] = null;

  const readHeaders = async (): Promise<Record<string, string>> => {
    if (headers) return headers;
    const raw = await (d.secrets.getLong ?? d.secrets.get).call(d.secrets, HEADERS_SECRET);
    let parsed: Record<string, string> = {};
    try {
      const v = raw ? JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown : {};
      if (v && typeof v === 'object' && !Array.isArray(v)) parsed = Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string'));
    } catch { parsed = {}; }
    headers = parsed;
    return parsed;
  };
  const writeHeaders = async (next: Record<string, string>): Promise<void> => {
    try {
      if (!Object.keys(next).length) await (d.secrets.deleteLong ?? d.secrets.delete).call(d.secrets, HEADERS_SECRET);
      else await (d.secrets.setLong ?? d.secrets.set).call(d.secrets, HEADERS_SECRET, Buffer.from(JSON.stringify(next)).toString('base64url'));
    } catch (e) {
      throw new TracingError(e instanceof SecretError && e.code === 'read-only' ? 'secrets-read-only' : 'secrets-failed');
    }
    headers = next;
  };
  const saved = (): { url: string } | null => { const s = d.settings(); return s?.url ? { url: s.url } : null; };
  const exporter = new OtlpExporter({
    fetch: d.fetch, now, ...d.exporter,
    target: async (): Promise<OtlpTarget | null> => { const s = d.settings(); return s?.on && s.url && usable(s.url) ? { url: s.url, headers: await readHeaders() } : null; },
    onSent: (r) => { last = r.ok ? { at: r.at, ok: true } : { at: r.at, ok: false, reason: r.reason }; },
  });

  return {
    observe(record, e) {
      const s = d.settings();
      if (!s?.on || !s.url) { if (recorder.held) recorder.clear(); return; }
      // The team's session, only when the turn is closing: one walk of the parent chain per turn.
      const teamRootId = e.type === 'result' || e.type === 'closed' ? d.teamRoot?.(record.id) ?? undefined : undefined;
      const trace = recorder.observe({
        sessionId: record.id, sessionName: record.name, assistant: record.assistant, model: record.model, project: basename(record.projectPath),
        origin: record.origin, parentId: record.parentId, routineId: record.routineId, routineRunId: record.routineRunId,
        spawnedIn: record.spawnedIn, lastTurnAt: record.lastTurnAt, teamRootId,
      }, e, now(), { text: s.text });
      if (trace) exporter.add(trace);
    },

    forget: (sessionId) => recorder.forget(sessionId),

    currentTurn: (sessionId) => recorder.currentTurn(sessionId),

    waiting(sessionId, waiting) {
      const s = d.settings();
      if (!s?.on || !s.url) return;
      recorder.waiting(sessionId, now(), waiting);
    },

    flow(o) {
      try {
        const s = d.settings();
        if (!s?.on || !s.url) return null;
        return new FlowTraceBuilder({
          ...o, text: s.text === true, app: d.version, id,
          // A trace that cannot be sent never stops the flow that made it.
          add: (trace) => { try { exporter.add(trace); } catch (e) { console.error('tracing: the flow trace was not added:', e instanceof Error ? e.message : e); } },
        });
      } catch (e) {
        console.error('tracing: the flow trace was not built:', e instanceof Error ? e.message : e);
        return null;
      }
    },

    question(o) {
      try {
        const s = d.settings();
        if (!s?.on || !s.url) return null;
        const traceId = o.parent?.traceId ?? id(16);
        const spanId = id(8);
        let done = false;
        return {
          end: (e) => {
            if (done) return;
            done = true;
            try {
              const span = questionSpan(o, e, { traceId, spanId });
              if (o.parent) o.parent.add(span);
              else exporter.add(questionTrace({ version: d.version, traceId, spanId, start: o, end: e }));
            } catch (err) {
              console.error('tracing: the question trace was not sent:', err instanceof Error ? err.message : err);
            }
          },
        };
      } catch (e) {
        console.error('tracing: the question trace was not built:', e instanceof Error ? e.message : e);
        return null;
      }
    },

    gateway(call) {
      const s = d.settings();
      if (!s?.on || !s.url) return;
      recorder.gateway(call);
    },

    async view() {
      const s = d.settings();
      const h = await readHeaders().catch(() => ({} as Record<string, string>));
      return {
        on: s?.on === true, url: s?.url ?? null, text: s?.text === true,
        headers: Object.entries(h).map(([name, value]) => ({ name, hint: hintOf(value) })),
        last, secretsReadOnly: d.secrets.kind === 'env',
      };
    },

    async change(c) {
      const before = d.settings();
      const url = c.url === undefined ? before?.url : c.url.trim() || undefined;
      if (c.url !== undefined && url) checkTracingAddress(url);
      const on = c.on ?? before?.on ?? false;
      if (on && !url) throw new TracingError('no-address');
      if (c.headers) {
        const old = await readHeaders().catch(() => ({} as Record<string, string>));
        const next: Record<string, string> = {};
        const seen = new Set<string>();
        for (const h of c.headers) {
          const low = h.name.toLowerCase();
          if (RESERVED.has(low) || low.startsWith('proxy-')) throw new TracingError('header-name');
          if (seen.has(low)) throw new TracingError('header-repeated');
          seen.add(low);
          const value = h.value ?? Object.entries(old).find(([n]) => n.toLowerCase() === low)?.[1];
          if (value === undefined) throw new TracingError('header-value');
          next[h.name] = value;
        }
        if (JSON.stringify(next) !== JSON.stringify(old)) await writeHeaders(next);
      }
      return { on, text: c.text ?? before?.text ?? false, ...(url ? { url } : {}) };
    },

    async test() {
      const s = saved();
      if (!s) return { ok: false, reason: 'no-address' };
      if (!usable(s.url)) return { ok: false, reason: 'bad-address' };
      let h: Record<string, string>;
      try { h = await readHeaders(); } catch { return { ok: false, reason: 'secrets' }; }
      return exporter.send([testTrace(id, d.version, now())], { url: s.url, headers: h });
    },

    stop: () => exporter.stop(),
  };
}
