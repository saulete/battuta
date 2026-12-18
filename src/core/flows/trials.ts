import type { DataStore, StoreContext, StoreSpaceSpec } from '../data-store.ts';
import type { TrialReport } from './examples.ts';
import type { StepCoverage } from './step-files.ts';

/**
 * `flow.trials` (plan of Flujos, §2): one row per trial of a flow's examples, tied to the two
 * fingerprints it ran with, so a routine's card says «60 de 60» from Battuta's own record and never
 * from what a session says. Only the latest 20 per flow of a project are kept.
 *
 * Only this space, for try_flow; the other `flow.*` spaces (versions, runs, cases, steps, cards,
 * decisions) belong to the saved state of piece P6, which can take this one over as it is.
 */
export const FLOW_TRIALS_SPACE = 'flow.trials';
export const FLOW_TRIALS_SPEC: StoreSpaceSpec = {
  name: FLOW_TRIALS_SPACE,
  fields: {
    /** The flow's folder name in `.battuta-project/flujos/`. */
    flow: { type: 'text', index: true },
    flowPrint: { type: 'text', index: true },
    examplesPrint: { type: 'text', index: true },
    /** One case tried alone (its name); empty for all of them. */
    only: { type: 'text' },
    total: { type: 'number' },
    passed: { type: 'number' },
    approvals: { type: 'number' },
    costUsd: { type: 'number' },
    costUnknown: { type: 'boolean' },
    /** How long the whole trial took, in milliseconds; null in a trial recorded before it was kept. */
    ms: { type: 'number' },
    /** The model of each AI step, as JSON. */
    models: { type: 'text' },
    /** The failures, as JSON, capped. */
    failures: { type: 'text' },
    /** Why it stopped before its last case (the call's cap, the day's, a stop), or empty. */
    stopped: { type: 'text' },
    /** How much of the code steps this computer enclosed: full, partial or none (StepCoverage). */
    enclosure: { type: 'text' },
    sessionId: { type: 'text' },
    assistant: { type: 'text' },
    at: { type: 'time', index: true },
  },
};

const KEEP = 20;
const FAILURES_MAX = 64 * 1024;

export interface TrialRecord {
  projectId: string;
  flow: string;
  only: string | null;
  report: TrialReport;
  /** How long it took, measured around the trial. */
  ms: number;
  models: Record<string, string | null>;
  enclosure: StepCoverage;
  sessionId: string;
  assistant: string;
  at: number;
}

export class FlowTrials {
  private readonly store: DataStore;
  private readonly person: { id: string; name: string };
  private opened: Promise<void> | null = null;

  constructor(o: { store: DataStore; person: { id: string; name: string } }) {
    this.store = o.store;
    this.person = { ...o.person };
  }

  private open(): Promise<void> {
    // Opened when the first trial is recorded; a failed open is tried again the next time.
    this.opened ??= this.store.open(FLOW_TRIALS_SPEC).catch((e: unknown) => { this.opened = null; throw e; });
    return this.opened;
  }

  /** Records a trial and keeps the latest 20 of that flow, in one batch. The session that asked acts for the person. */
  async record(r: TrialRecord): Promise<void> {
    await this.open();
    const ctx: StoreContext = { person: { ...this.person }, actor: { kind: 'session', id: r.sessionId } };
    const scope = { kind: 'project' as const, id: r.projectId };
    let failures = JSON.stringify(r.report.failures);
    if (failures.length > FAILURES_MAX) failures = JSON.stringify(r.report.failures.slice(0, 100));
    await this.store.batch(ctx, [
      {
        op: 'insert', space: FLOW_TRIALS_SPACE, records: [{
          scope,
          data: {
            flow: r.flow, flowPrint: r.report.fingerprints.flow, examplesPrint: r.report.fingerprints.examples, only: r.only ?? '',
            total: r.report.total, passed: r.report.passed, approvals: r.report.approvals,
            costUsd: r.report.cost.usd, costUnknown: r.report.cost.unknown, ms: r.ms, models: JSON.stringify(r.models),
            failures: failures.length > FAILURES_MAX ? '[]' : failures, stopped: r.report.stopped?.code ?? '',
            enclosure: r.enclosure, sessionId: r.sessionId, assistant: r.assistant, at: r.at,
          },
        }],
      },
      { op: 'trim', space: FLOW_TRIALS_SPACE, trim: { scope: [scope], where: [{ field: 'flow', op: 'eq', value: r.flow }], keep: KEEP, order: [{ field: 'at', desc: true }] } },
    ]);
  }

  /** The latest trials of a flow of a project, newest first. */
  async latest(projectId: string, flow: string, limit = KEEP): Promise<Record<string, unknown>[]> {
    await this.open();
    const ctx: StoreContext = { person: { ...this.person }, actor: { kind: 'person', id: this.person.id } };
    const rows = await this.store.find(ctx, FLOW_TRIALS_SPACE, { scope: [{ kind: 'project', id: projectId }], where: [{ field: 'flow', op: 'eq', value: flow }], order: [{ field: 'at', desc: true }], limit });
    return rows.map((x) => x.data);
  }
}
