/**
 * The trace calls the flow's engine makes, in one small file (spec 5, «Trazas»): a case and its
 * steps open and close here, so `engine.ts` keeps its size and its own logic. Each function takes a
 * null trace when the destination is off and does nothing then.
 */
import type { FlowCaseSpan, FlowStepSpan, FlowTrace } from '../tracing/index.ts';
import type { FlowStep } from './definition.ts';
import type { CaseRecord } from './state.ts';

export interface TracedCase { key: string; name: string }

/** The decision a case goes on with: its card's run, and how long the person took. */
export interface TracedDecision {
  run?: string | null;
  waitedMs?: number;
  cardAt?: number | null;
  decidedAt?: number | null;
}

export function openCase(trace: FlowTrace | null, c: TracedCase, decided: TracedDecision | undefined, start: number): FlowCaseSpan | null {
  return trace?.case({
    key: c.key, name: c.name, start,
    ...(decided ? { continued: true } : {}),
    ...(decided?.run ? { cardRun: decided.run } : {}),
    ...(decided?.waitedMs !== undefined ? { waitedMs: decided.waitedMs } : {}),
  }) ?? null;
}

export function closeCase(
  trace: FlowTrace | null, span: FlowCaseSpan | null, out: CaseRecord | { deferred: string }, ended: number,
  decided: TracedDecision | undefined, approvalStep: string | null,
): void {
  if ('deferred' in out) {
    span?.end({ end: ended, status: 'deferred' });
    return;
  }
  span?.end({
    end: ended, status: out.status,
    ...(out.failure ? { failure: out.failure.code ?? 'step_failed' } : {}),
    ...(out.continues ? { continues: true } : {}),
  });
  // The person's wait, with its real times: it is not time this run spent working.
  if (span && decided?.waitedMs !== undefined && approvalStep) {
    const from = decided.cardAt ?? ended - decided.waitedMs;
    trace?.wait({ parent: span.id, step: approvalStep, start: from, end: decided.decidedAt ?? from + decided.waitedMs });
  }
}

export function openStep(trace: FlowTrace | null, s: FlowStep, parent: string | undefined, caseKey: string | undefined, at: number): FlowStepSpan | null {
  return trace?.step({
    step: s.id, kind: s.tipo, start: at,
    ...(parent ? { parent } : {}), ...(caseKey ? { caseKey } : {}),
    ...(s.tipo === 'ia' ? { mode: s.modo ?? 'general' } : {}),
  }) ?? null;
}
