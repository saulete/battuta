/**
 * A flow's run as one trace (spec 5, «Trazas»): its root (`invoke_agent flow`), one span per case,
 * one per step and the `chat` inside each AI step. A run that stops half way still leaves the tree
 * it made. What is filtered (the flow, the run, the routine, the project, the status, the cost and
 * whether it waits for the person) goes in the trace's resource too: a destination keeps it for
 * the whole trace, where a search is fast; a search by a span's attribute reads every span.
 *
 * A card waiting for the person ends its run; when the person decides, the click's run opens the
 * case again with a `wait person` span of the real wait (`cardAt` → `decidedAt`), so the time spent
 * waiting is not mixed with the time spent working. No path and no document text leaves here.
 */
import type { Attributes, Trace, TraceSpan } from './spans.ts';
import type { SpanParent } from './questions.ts';

/** What an AI step spent, as the flow's engine knows it. */
export interface TraceUsage { model?: string | null; costUsd: number | null; tokens?: number | null }

export interface FlowTraceStart {
  /** The routine's id: the flow's identity for filtering. */
  routine: string;
  /** The flow's name, as the person wrote it. */
  flow: string;
  /** The version's fingerprint. */
  flowVersion: string;
  /** The run's id. */
  run: string;
  /** `routine`, `decision`, `now`… */
  trigger: string;
  /** The project by its folder's name, never its path. */
  project: string;
  /** The runs that left the cards this click's run takes, if any. */
  cardRuns?: string[];
  /** Milliseconds since the epoch. */
  start: number;
  /** The text option: case names (a file's name) leave only then. */
  text: boolean;
}

/** What a caller gives; the text option, the app's version and the exporter are the tracer's. */
export type FlowTraceOptions = Omit<FlowTraceStart, 'text'>;

export interface FlowCaseStart {
  key: string;
  name: string;
  /** A case that goes on after the person's click. */
  continued?: boolean;
  /** The wait for the person, when this case goes on after a decision. */
  waitedMs?: number;
  /** The run that left its card, for a case of a click's run. */
  cardRun?: string | null;
  start?: number;
}

export interface FlowCaseEnd {
  end: number;
  status: 'done' | 'waiting' | 'failed' | 'unreviewed' | 'deferred';
  /** The step that failed, for the tree. */
  failure?: string;
  /** It goes on after the click (its wait is in the click's run). */
  continues?: boolean;
}

export interface FlowStepStart {
  /** The step's id in `flujo.json`. */
  step: string;
  /** `python`, `ia`, `visto_bueno`, `dejar` or `conector`. */
  kind: string;
  /** The AI step's form: `leer`, `redactar` or `general`. */
  mode?: string;
  /** The case it belongs to; absent for a step at the end of the run. */
  parent?: string;
  /** The case's key, for a destination that shows the step without reading its parent. */
  caseKey?: string;
  start: number;
}

export interface FlowStepEnd {
  end: number;
  status: 'ok' | 'failed' | 'skipped' | 'waiting' | 'deferred';
  /** Why it failed, in a word (`budget`, `timeout`, `step_failed`…). */
  code?: string;
  /** It failed and the case went on (`si_falla: "seguir"`). */
  continued?: boolean;
  /** An AI step's spend. */
  usage?: TraceUsage | null;
  /** How many times it was tried. */
  attempts?: number;
  /** The step already ran before a restart: it was not done again. */
  resumed?: boolean;
  /** The person's yes: this step hands the case to «Te toca». */
  wait?: 'person';
}

export interface FlowRunEnd {
  end: number;
  status: 'done' | 'stopped' | 'interrupted';
  counts: { done: number; waiting: number; failed: number; unreviewed: number; left?: number };
  cost: { usd: number; unknown: boolean };
  /** A short code, never a sentence that may hold a path. */
  error?: string | null;
}

export interface FlowCaseSpan {
  readonly id: string;
  end(o: FlowCaseEnd): void;
}

export interface FlowStepSpan extends SpanParent {
  readonly id: string;
  end(o: FlowStepEnd): void;
}

export interface FlowTrace {
  readonly traceId: string;
  readonly rootId: string;
  case(o: FlowCaseStart): FlowCaseSpan;
  step(o: FlowStepStart): FlowStepSpan;
  /** The person's wait, from the card to the decision, in the click's run. */
  wait(o: { parent: string; step: string; start: number; end: number }): void;
  /** Closes the root and hands the trace to the exporter. Once. */
  end(o: FlowRunEnd): void;
}

const safeCode = (error: string | null | undefined): string => (error && /^[a-z0-9][a-z0-9-]{0,60}$/.test(error) ? error : 'failed');
/** The spans of one run, at most: the exporter drops a trace beyond 5.000 whole, so a huge run keeps its head. */
export const FLOW_SPANS_MAX = 4_000;
/** A huge run leaves in pieces of this many spans, the same trace id: one full queue does not lose it whole. */
export const FLOW_SEND_CHUNK = 1_500;

export class FlowTraceBuilder implements FlowTrace {
  readonly traceId: string;
  readonly rootId: string;
  private readonly d: FlowTraceStart & { app: string; id: (bytes: 8 | 16) => string; add: (trace: Trace) => void };
  private readonly spans: TraceSpan[] = [];
  private dropped = 0;
  private closed = false;

  constructor(d: FlowTraceStart & { app: string; id: (bytes: 8 | 16) => string; add: (trace: Trace) => void }) {
    this.d = d;
    this.traceId = d.id(16);
    this.rootId = d.id(8);
  }

  private push(span: TraceSpan): void {
    if (this.spans.length >= FLOW_SPANS_MAX) this.dropped++;
    else this.spans.push(span);
  }

  case(o: FlowCaseStart): FlowCaseSpan {
    const spanId = this.d.id(8);
    const start = o.start ?? Date.now();
    const attributes: Attributes = {
      'battuta.trace.kind': 'flow-case',
      'battuta.flow.id': this.d.routine,
      'battuta.flow.run': this.d.run,
      'battuta.case.key': o.key,
      ...(o.continued ? { 'battuta.case.continued': true } : {}),
      ...(o.cardRun ? { 'battuta.case.card_run': o.cardRun } : {}),
      ...(o.waitedMs !== undefined ? { 'battuta.case.wait_ms': o.waitedMs } : {}),
      ...(this.d.text ? { 'battuta.case.name': o.name } : {}),
    };
    const span: TraceSpan = {
      traceId: this.traceId, spanId, parentSpanId: this.rootId,
      name: this.d.text ? `case ${o.name}` : `case ${o.key.slice(0, 8)}`, kind: 'internal', start, end: start, attributes,
    };
    this.push(span);
    let done = false;
    return {
      id: spanId,
      end: (e) => {
        if (done) return;
        done = true;
        span.end = Math.max(e.end, start);
        span.attributes['battuta.case.status'] = e.status;
        if (e.failure) span.attributes['error.type'] = safeCode(e.failure);
        if (e.continues) span.attributes['battuta.case.continues'] = true;
        if (e.status === 'waiting') span.attributes['battuta.wait'] = 'person';
        if (e.status === 'failed' || e.status === 'unreviewed') span.error = true;
      },
    };
  }

  step(o: FlowStepStart): FlowStepSpan {
    const spanId = this.d.id(8);
    const span: TraceSpan = {
      traceId: this.traceId, spanId, parentSpanId: o.parent ?? this.rootId,
      name: `step ${o.step}`, kind: 'internal', start: o.start, end: o.start,
      attributes: {
        'battuta.trace.kind': 'flow-step',
        'battuta.flow.id': this.d.routine,
        'battuta.flow.run': this.d.run,
        'battuta.step': o.step,
        'battuta.step.kind': o.kind,
        ...(o.mode ? { 'battuta.ai.mode': o.mode } : {}),
        ...(o.caseKey ? { 'battuta.case.key': o.caseKey } : {}),
      },
    };
    this.push(span);
    let done = false;
    return {
      id: spanId, traceId: this.traceId, spanId,
      add: (child) => this.push(child),
      end: (e) => {
        if (done) return;
        done = true;
        span.end = Math.max(e.end, o.start);
        span.attributes['battuta.step.status'] = e.status;
        if (e.code) span.attributes['error.type'] = safeCode(e.code);
        if (e.continued) span.attributes['battuta.step.continued'] = true;
        if (e.attempts !== undefined) span.attributes['battuta.step.attempts'] = e.attempts;
        if (e.resumed) span.attributes['battuta.step.resumed'] = true;
        if (e.wait === 'person') { span.attributes['battuta.wait'] = 'person'; span.attributes['battuta.card.created'] = o.start; }
        const u = e.usage;
        if (u) {
          if (u.costUsd !== null) span.attributes['battuta.cost_usd'] = u.costUsd;
          if (u.tokens !== null && u.tokens !== undefined) span.attributes['battuta.usage.total_tokens'] = u.tokens;
          if (u.model) span.attributes['gen_ai.request.model'] = u.model;
        }
        if (e.status === 'failed') span.error = true;
      },
    };
  }

  wait(o: { parent: string; step: string; start: number; end: number }): void {
    this.push({
      traceId: this.traceId, spanId: this.d.id(8), parentSpanId: o.parent,
      name: `wait person ${o.step}`, kind: 'internal', start: o.start, end: Math.max(o.end, o.start),
      attributes: {
        'battuta.trace.kind': 'flow-wait', 'battuta.wait': 'person', 'battuta.step': o.step,
        'battuta.flow.id': this.d.routine, 'battuta.flow.run': this.d.run, 'battuta.wait.ms': Math.max(0, o.end - o.start),
      },
    });
  }

  end(e: FlowRunEnd): void {
    if (this.closed) return;
    this.closed = true;
    const failed = e.status !== 'done' || (e.error !== null && e.error !== undefined);
    const errorType = failed ? safeCode(e.error) : undefined;
    const common: Attributes = {
      'battuta.flow.id': this.d.routine,
      'battuta.flow.name': this.d.flow,
      'battuta.flow.version': this.d.flowVersion,
      'battuta.flow.run': this.d.run,
      'battuta.flow.trigger': this.d.trigger,
      ...(this.d.cardRuns?.length === 1 ? { 'battuta.flow.card_run': this.d.cardRuns[0]! } : {}),
      ...(this.d.cardRuns && this.d.cardRuns.length > 1 ? { 'battuta.flow.card_runs': this.d.cardRuns.join(',') } : {}),
      'battuta.flow.status': e.status,
      'battuta.flow.cases.done': e.counts.done,
      'battuta.flow.cases.waiting': e.counts.waiting,
      'battuta.flow.cases.failed': e.counts.failed,
      'battuta.flow.cases.unreviewed': e.counts.unreviewed,
      'battuta.flow.cost_usd': e.cost.usd,
      'battuta.flow.cost_unknown': e.cost.unknown,
      'battuta.flow.waiting': e.counts.waiting > 0 || (e.counts.left ?? 0) > 0,
      ...(e.counts.left !== undefined ? { 'battuta.flow.cases.left': e.counts.left } : {}),
      ...(this.dropped ? { 'battuta.spans_dropped': this.dropped } : {}),
      ...(errorType ? { 'error.type': errorType } : {}),
    };
    const root: TraceSpan = {
      traceId: this.traceId, spanId: this.rootId, name: `invoke_agent flow ${this.d.flow}`, kind: 'internal',
      start: this.d.start, end: Math.max(e.end, this.d.start),
      attributes: { 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': 'battuta-flow', ...common },
      ...(failed ? { error: true as const } : {}),
    };
    const resource: Attributes = {
      'service.name': 'battuta', 'service.version': this.d.app,
      'battuta.trace.kind': 'flow', 'battuta.project': this.d.project, ...common,
    };
    const spans = [root, ...this.spans];
    for (let i = 0; i < spans.length; i += FLOW_SEND_CHUNK) this.d.add({ resource, spans: spans.slice(i, i + FLOW_SEND_CHUNK) });
  }
}
