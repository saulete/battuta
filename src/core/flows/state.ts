/**
 * What the engine keeps of a flow between cases and runs, and its version in memory. A trial uses
 * the memory version, empty, so it neither reads nor writes the routine's state (spec 6, «El
 * ensayo»); the state saved in the data store implements the same interface in its own piece.
 */

/** `unreviewed`: it waits for the person to look at it by hand, never taken again by a run on its own. */
export type CaseStatus = 'done' | 'waiting' | 'failed' | 'unreviewed';

/** The decision taken on a waiting case: which output the person chose. */
export interface Decision { salida: string }

/** What an approval step leaves for the person: its fields already resolved, each with the words it came from, and its outputs. */
export interface Card {
  step: string;
  /** `cita`: the exact words of a `leer` step the value was copied from, when it has them. */
  fields: { nombre: string; valor: unknown; cita?: string }[];
  /**
   * `edita`: this output lets the person change a text, shown filled in with `valor`. `tools`: the
   * connector tools that run if the person chooses it («odoo: create»).
   */
  salidas: { id: string; texto: string; edita?: { valor: unknown }; tools?: string[] }[];
}

export interface CaseRecord {
  runId: string;
  key: string;
  name: string;
  status: CaseStatus;
  /** The fields of `resultado`; null for a failed case. */
  result: Record<string, unknown> | null;
  /** What each case step left; null for one that did not run. */
  steps: Record<string, Record<string, unknown> | null>;
  card: Card | null;
  /** `code` names an AI step's failure for the screen (ai-step.ts, `AiStepCode`). */
  failure: { step: string; error: string; code?: string } | null;
  decision: Decision | null;
  /** The case's file (its key: the bytes the run took) and the data the split gave it, kept so it can go on after the click. */
  file?: { path: string; key: string } | null;
  datos?: Record<string, unknown>;
  /** Waiting, with steps after the click: it goes on once the person decides. */
  continues?: true;
  /** It went on after the person's click (the decision is the card's, kept as it is). */
  continued?: true;
}

/** A case of the run, as the steps at the end of the run get it in `casos`. */
export interface RunCaseRow {
  nombre: string;
  clave: string;
  estado: 'terminado' | 'esperando' | 'fallado';
  resultado: Record<string, unknown> | null;
  decision: Decision | null;
  fallo: { step: string; error: string } | null;
}

/** What an AI step spent: `costUsd` null when the provider did not say; `tokens` as the provider counted them. */
export interface StepUsage { model: string; costUsd: number | null; tokens?: number | null }

/** One attempt of one step, for the register. */
export interface StepRecord {
  runId: string;
  /** The case's key; null for a run step. */
  caseKey: string | null;
  step: string;
  /** `failed-continue`: it failed with `si_falla: "seguir"`; its output says `fallo` and the case went on. */
  status: 'ok' | 'failed' | 'failed-continue' | 'skipped';
  output: Record<string, unknown> | null;
  error: string | null;
  usage: StepUsage | null;
  ms: number;
  /** In a routine's run, the files the step left for the person (absent: a step that leaves none, or a trial). */
  left?: LeftFile[];
  /**
   * A step at the end of a run whose answer left `estado`: the flow's memory for the next run
   * (memory.ts). The split also answers with `casos` and no `caseKey`, so this says which one writes
   * it; absent for every other step.
   */
  memory?: true;
}

/**
 * A file a step left for the person: where it is now, relative to the chosen folder, and whether it
 * was moved there (`dejar`). For how it was written (writing.ts): `replaced`, it took the place of
 * the same file of an earlier run; `version`, the id of these bytes kept in Battuta's data («Volver a
 * esta versión»); `kept`, the version of the person's found there and kept before replacing it;
 * `apart`, left under a new name because the file there was never this routine's; `trashed`, an
 * older file of this routine taken to Battuta's trash to keep only the last ones.
 */
export interface LeftFile { path: string; moved?: true; replaced?: true; version?: string; kept?: string; apart?: true; trashed?: true }

/** A line of anteriores.jsonl: a case that ended or waits, with only its result and decision. */
export interface PreviousRow {
  nombre: string;
  clave: string;
  vuelta: string;
  estado: 'terminado' | 'esperando';
  resultado: Record<string, unknown>;
  decision: Decision | null;
}

export interface FlowState {
  /** The status of the case with this key, if any run took it. */
  status(key: string): Promise<CaseStatus | null>;
  /** The newest `limit` cases that ended or wait, oldest first, and how many older ones were left out. */
  previous(limit: number): Promise<{ rows: PreviousRow[]; omitted: number }>;
  saveCase(record: CaseRecord): Promise<void>;
  saveStep(record: StepRecord): Promise<void>;
  /**
   * A saved state only (store-state.ts): what the case (or, for null, the run) already did in this
   * run, so a run cut by a restart goes on from the step that was cut and never does a finished
   * step again; null for a case this run has not taken yet.
   */
  resume?(caseKey: string | null): Promise<Record<string, Record<string, unknown>> | null>;
  /**
   * A saved state only: marks the attempt as running before its step runs. A text is why it may
   * not run (it was cut too many times) and the step fails with it.
   */
  begin?(attempt: { caseKey: string | null; caseName: string | null; step: string; input: Record<string, unknown> | null }): Promise<string | null>;
  /** A saved state only: a decided case taken up in this run, with what its steps left before the click (a restart goes on from there). */
  adopt?(c: { key: string }): Promise<Record<string, Record<string, unknown>> | null>;
  /** Every case this run ended, for the steps at the end (also those ended before a restart). */
  runCases?(runId: string): Promise<RunCaseRow[]>;
  /**
   * A saved state only: whether the steps at the end run now. A regular run leaves them for later
   * when cards of its own wait with steps after the click; a click's run runs them once, when the
   * last of those cards was decided. Without it, a regular run runs them and a click's run does not.
   */
  finalNow?(decision: boolean): Promise<boolean>;
  /** A saved state only: a regular run stopped in the middle hands its cases to the next sheet. */
  leaveFinal?(): Promise<void>;
}

const toRow = (c: CaseRecord): PreviousRow => ({
  nombre: c.name, clave: c.key, vuelta: c.runId, estado: c.status === 'waiting' ? 'esperando' : 'terminado',
  resultado: c.result ?? {}, decision: c.decision,
});

/** The state in memory: one record per key (the newest), in the order they were saved. */
export class MemoryFlowState implements FlowState {
  readonly #cases = new Map<string, CaseRecord>();
  readonly #steps: StepRecord[] = [];

  async status(key: string): Promise<CaseStatus | null> {
    const s = this.#cases.get(key)?.status ?? null;
    // A case the person has to look at by hand waits like a card: a run never takes it again.
    return s === 'unreviewed' ? 'waiting' : s;
  }

  async previous(limit: number): Promise<{ rows: PreviousRow[]; omitted: number }> {
    const kept = [...this.#cases.values()].filter((c) => c.status === 'done' || c.status === 'waiting');
    const rows = kept.slice(Math.max(0, kept.length - limit)).map(toRow);
    return { rows, omitted: kept.length - rows.length };
  }

  async saveCase(record: CaseRecord): Promise<void> {
    // A case taken again (it had failed) moves to the end: it is the newest result now.
    this.#cases.delete(record.key);
    this.#cases.set(record.key, record);
  }

  async saveStep(record: StepRecord): Promise<void> {
    this.#steps.push(record);
  }

  async runCases(runId: string): Promise<RunCaseRow[]> {
    return [...this.#cases.values()].filter((c) => c.runId === runId).map((c) => ({
      nombre: c.name, clave: c.key, estado: c.status === 'waiting' || c.status === 'unreviewed' ? 'esperando' : c.status === 'failed' ? 'fallado' : 'terminado', resultado: c.result, decision: c.decision, fallo: c.failure,
    }));
  }

  /** The register, oldest first. */
  steps(): readonly StepRecord[] {
    return this.#steps;
  }
}
