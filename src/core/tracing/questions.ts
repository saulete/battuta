/**
 * A short question, as a `chat <model>` span (spec 5, «Trazas»): the calls that do not go through a
 * session (mail, a flow's AI step, a note). One span per call to the provider, with its tokens, its
 * real cost and its error, and `battuta.caller` so the line in Uso and the trace name the same
 * caller. Outside a flow it is a trace of its own; inside one it hangs from the step's span, which
 * is the parent the caller gives.
 *
 * It is the only place outside `spans.ts` that writes the `gen_ai.*` names of a model call; the
 * shape is the same as a session's `chat`, so a destination groups both the same way.
 *
 * Never its text: a short question's input is the content of a file or a mail (an invoice, a body),
 * and Ajustes promises that content does not leave with the text option, which is for the person's
 * messages and the assistant's answers in a session. Neither the question nor the answer goes here.
 */
import type { TurnUsage } from '../../shared/events.ts';
import type { CostSource } from '../../shared/usage.ts';
import { CLAUDE } from '../../shared/models.ts';
import type { Attributes, Trace, TraceSpan } from './spans.ts';

/** Where a span hangs: a trace, a span of it, and the way to add this one to it. */
export interface SpanParent {
  readonly traceId: string;
  readonly spanId: string;
  add(span: TraceSpan): void;
}

export interface QuestionStart {
  /** Who asks (mail, `flows`…): its line in Uso and its `battuta.caller`. */
  caller: string;
  /** `direct`, `claude-code` or `opencode`. */
  assistant: string;
  /** The provider's id, as Battuta knows it. */
  provider: string;
  /** The model Battuta asked for. */
  model: string;
  /** Milliseconds since the epoch. */
  start: number;
  /** A flow step's span: the question hangs from it. Absent: a trace of its own. */
  parent?: SpanParent;
}

export interface QuestionEnd {
  end: number;
  usage: TurnUsage | null;
  costUsd: number | null;
  costSource: CostSource;
  /** The model that answered, when the provider said one. */
  model?: string;
  /** Why it failed, in a word (`provider`, `timeout`…): never the provider's own words. */
  error?: string;
}

export interface QuestionSpan {
  /** Ends the span and sends its trace, or adds it to the flow's. Called once. */
  end(o: QuestionEnd): void;
}

/** The tracer a short question asks for one span; null while Trazas is off. */
export type QuestionTracer = (o: QuestionStart) => QuestionSpan | null;

const provider = (p: string): string => (p === CLAUDE ? 'anthropic' : p);

/** The attributes of a model call, in the conventions' names; the same shape a session's `chat` has. */
export function questionAttributes(start: QuestionStart, end: QuestionEnd): Attributes {
  const answered = end.model ?? start.model;
  const attributes: Attributes = {
    'gen_ai.operation.name': 'chat',
    'gen_ai.provider.name': provider(start.provider),
    'gen_ai.request.model': start.model,
    'gen_ai.response.model': answered,
    'battuta.caller': start.caller,
    'battuta.assistant': start.assistant,
    'battuta.cost_source': end.costSource,
  };
  if (start.parent) attributes['battuta.trace.kind'] = 'short-question-in-flow';
  const u = end.usage;
  if (u) {
    attributes['gen_ai.usage.input_tokens'] = u.inputTokens + u.cacheReadTokens + u.cacheCreationTokens;
    attributes['gen_ai.usage.output_tokens'] = u.outputTokens;
    attributes['gen_ai.usage.cache_read.input_tokens'] = u.cacheReadTokens;
    attributes['gen_ai.usage.cache_creation.input_tokens'] = u.cacheCreationTokens;
    if (u.estimated) attributes['battuta.usage.estimated'] = true;
  }
  if (end.costUsd !== null) attributes['battuta.cost_usd'] = end.costUsd;
  if (end.error) attributes['error.type'] = end.error;
  return attributes;
}

/** The span of one short question, finished, with the ids its trace gave it. */
export function questionSpan(start: QuestionStart, end: QuestionEnd, ids: { traceId: string; spanId: string }): TraceSpan {
  return {
    traceId: ids.traceId, spanId: ids.spanId, ...(start.parent ? { parentSpanId: start.parent.spanId } : {}),
    name: `chat ${end.model ?? start.model}`, kind: 'client', start: start.start, end: Math.max(end.end, start.start),
    attributes: questionAttributes(start, end), ...(end.error ? { error: true as const } : {}),
  };
}

/** A short question outside a flow: its own trace, with the caller in the whole trace to filter by. */
export function questionTrace(o: {
  version: string; traceId: string; spanId: string; start: QuestionStart; end: QuestionEnd;
}): Trace {
  const span = questionSpan(o.start, o.end, { traceId: o.traceId, spanId: o.spanId });
  const resource: Attributes = {
    'service.name': 'battuta', 'service.version': o.version,
    'battuta.trace.kind': 'short-question',
    'battuta.caller': o.start.caller,
    'battuta.assistant': o.start.assistant,
    'battuta.provider': o.start.provider,
    ...(o.end.error ? { 'battuta.question.failed': true } : {}),
  };
  return { resource, spans: [span] };
}
