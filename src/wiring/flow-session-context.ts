import type { Routine } from '../core/routines.ts';
import type { Run } from '../core/run-schema.ts';
import {
  readDraft, repeatedFailure,
  type FailedCase, type FlowAskRoutine, type FlowRecords, type FlowRegister, type FlowRunAsk, type FlowRunLine, type RepeatedFailure, type RunFailures,
} from '../core/flows/index.ts';
import type { FlowRegisterRunDetail } from '../shared/api/flow-register.ts';
import type { T } from '../shared/i18n/t.ts';

/**
 * What a session about a routine with steps is handed (plan of Flujos, second part, C6): the version
 * that runs (its flujo.json, and whether the project's folder moved on), a run with its failed cases
 * and the step each failed in, a summary of the latest runs, and the failure the runs already show
 * repeated. Read from the register and the stored copy only when the person asks; nothing here runs
 * on a schedule.
 */

export interface FlowContextDeps {
  records: Pick<FlowRecords, 'version'> | null;
  register: Pick<FlowRegister, 'runs' | 'run'> | null;
  forbidden: string[];
}

type FlowRoutine = Routine & { flow: { name: string; version: string } };

/** How many finished runs «Buscar mejoras» and the repeated failure read. */
const RUNS_READ = 5;

/** The failed cases of a run, each with the step it failed in, in its words, and what that step got and gave. */
export function failedCases(detail: FlowRegisterRunDetail): FailedCase[] {
  return detail.cases.filter((c) => c.failure).map((c) => {
    const step = c.steps.filter((s) => s.step === c.failure!.step).at(-1);
    return { name: c.name, step: step?.label ?? c.failure!.step, error: c.failure!.error, input: step?.input ?? null, output: step?.output ?? null };
  });
}

export function flowContext(d: FlowContextDeps) {
  /** The routine as a session reads it: the version that runs and whether the project's folder is still it. */
  async function routineAsk(r: FlowRoutine): Promise<FlowAskRoutine> {
    const v = d.records ? await d.records.version(r.id, r.flow.version).catch(() => null) : null;
    const read = await readDraft(r.projectPath, r.flow.name, r.model ?? null, d.forbidden).catch(() => null);
    return {
      id: r.id, name: r.name, flow: r.flow.name, version: r.flow.version,
      flujo: v?.files['flujo.json'] ?? null, draftChanged: !read?.ok || read.draft.print !== r.flow.version,
    };
  }

  /** A run as «Arreglarla» hands it over: from the register, or only its routine row when it never started. */
  async function runAsk(t: T, r: FlowRoutine, runId: string, row: Run | undefined): Promise<FlowRunAsk | null> {
    const detail = d.register ? await d.register.run(r.id, runId).catch(() => null) : null;
    if (!detail && !row) return null;
    const status = detail ? t(detail.status === 'running' ? 'flows.register.running' : detail.status === 'stopped' ? 'flows.register.stopped' : 'flows.register.done') : t(`routines.run.${row!.status}`);
    return {
      at: detail?.startedAt ?? row!.at, status, error: detail?.error ?? row?.error ?? null,
      counts: detail ? { done: detail.counts.done, waiting: detail.counts.waiting, failed: detail.counts.failed } : null,
      failed: detail ? failedCases(detail) : [],
    };
  }

  /** The latest finished runs of the register, with their cases. */
  async function latest(r: FlowRoutine): Promise<FlowRegisterRunDetail[]> {
    if (!d.register) return [];
    const page = await d.register.runs(r.id, RUNS_READ + 1).catch(() => null);
    const out: FlowRegisterRunDetail[] = [];
    for (const run of (page?.runs ?? []).filter((x) => x.status !== 'running').slice(0, RUNS_READ)) {
      const detail = await d.register.run(r.id, run.id).catch(() => null);
      if (detail) out.push(detail);
    }
    return out;
  }

  /** «Buscar mejoras»: each run in a line, with its failures grouped by step. */
  async function runLines(r: FlowRoutine): Promise<FlowRunLine[]> {
    return (await latest(r)).map((x) => {
      const groups = new Map<string, { step: string; error: string; n: number }>();
      for (const c of failedCases(x)) {
        const key = `${c.step}\0${c.error}`;
        groups.set(key, { step: c.step, error: c.error, n: (groups.get(key)?.n ?? 0) + 1 });
      }
      return { at: x.startedAt, done: x.counts.done, waiting: x.counts.waiting, failed: x.counts.failed, costUsd: x.costUnknown ? null : x.costUsd, failures: [...groups.values()] };
    });
  }

  /**
   * The same step failing the same way in two or more of the latest runs of the version that runs, or
   * null: once a change is applied, the runs of the version before no longer say anything about it.
   */
  async function repeated(r: FlowRoutine): Promise<RepeatedFailure | null> {
    const ofVersion = (await latest(r)).filter((x) => x.version?.print === r.flow.version);
    // A case's count of failed runs spans versions: never more than the runs of this one read.
    const runs: RunFailures[] = ofVersion.map((x) => ({
      run: x.id, at: x.startedAt,
      failures: x.cases.filter((c) => c.failure).map((c) => ({ step: c.failure!.step, label: c.steps.find((s) => s.step === c.failure!.step)?.label ?? c.failure!.step, error: c.failure!.error, failedRuns: Math.min(c.failedRuns, ofVersion.length) })),
    }));
    return repeatedFailure(runs);
  }

  return { routineAsk, runAsk, runLines, repeated };
}
