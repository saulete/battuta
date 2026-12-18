/**
 * The register of a flow routine's runs, as its screen reads it (spec 6, «El estado guardado de un
 * flujo»): each run with what it left, the cases it took and who approved what. Everything that
 * comes from a document, the AI or a script is text here: the page paints it as text, never HTML.
 */
export interface FlowRegisterCounts {
  /** Cases that ended well in this run. */
  done: number;
  /** Cards that still wait for the person. */
  waiting: number;
  /** Cases that could not be reviewed in this run and will be taken again by the next. */
  failed: number;
  /** Files that were exact copies of another of the run, and cases an earlier run already took. */
  repeated: number;
  seen: number;
  /** Files left for the next run because they changed in the last minute. */
  recent: number;
  /** Cases a stopped run left for the next one. */
  left: number;
}

export interface FlowRegisterFile {
  /** The file's name as it was left: data, never a path the page follows. */
  name: string;
  /** The subfolder of the chosen folder it went to ('' for that folder itself); absent in a run from before it was kept. */
  folder?: string;
  /** A `dejar` step moved the person's original there (it is no longer where it was). */
  moved?: true;
  /** «Siempre el mismo»: it took the place of the same file of an earlier run. */
  replaced?: true;
  /** The version of the file as this run left it, kept apart («Volver a esta versión»). */
  version?: string;
  /** The person had changed the file: that version was kept before replacing it («Volver a esa»). */
  kept?: string;
  /** Left under a new name: the file there was never this routine's. */
  apart?: true;
  /** An older file of this routine, taken to Battuta's trash to keep only the last ones. */
  trashed?: true;
}

export interface FlowRegisterRun {
  id: string;
  /** The day of the run, YYYY-MM-DD. */
  date: string;
  startedAt: number;
  endedAt: number | null;
  status: 'running' | 'done' | 'stopped';
  counts: FlowRegisterCounts;
  costUsd: number;
  costUnknown: boolean;
  /** Why it stopped (a code or a text); null when it ended. */
  error: string | null;
  trigger: string;
  /** «factura» / «facturas», from the flow's own words for a case; null when the version is gone. */
  caseName: { uno: string; varios: string } | null;
}

export interface FlowRegisterDecision {
  id: string;
  seq: number;
  /** The output's id as the flow names it (technical); `texto` is its words. */
  salida: string;
  /** Its words, as the card showed them; empty for an output with no words. */
  texto: string;
  comment: string | null;
  by: string;
  byName: string;
  at: number;
  /** The decision this one corrects; null for the first. */
  replaces: string | null;
}

export interface FlowRegisterCard {
  id: string;
  kind: 'approval' | 'unreviewed';
  status: 'waiting' | 'decided' | 'closed';
  fields: { nombre: string; valor: unknown }[];
  salidas: { id: string; texto: string }[];
  failure: { step: string; error: string } | null;
  closedReason: string | null;
  /** Every decision on this card, oldest first: the corrected ones stay. */
  decisions: FlowRegisterDecision[];
  /** The one in force (the last), or null while it waits. */
  current: FlowRegisterDecision | null;
}

export interface FlowRegisterStep {
  id: string;
  /** The step's id in the flow. */
  step: string;
  /** Its words for the person (`explica`), or the id when the version cannot be read. */
  label: string;
  /** `place`: a `dejar` step, which leaves the case's own file in its subfolder. */
  kind: 'ai' | 'python' | 'approval' | 'place' | 'other';
  /** The attempt within this run: 0 is a step that runs nothing (a skip, the approval). */
  attempt: number;
  status: 'running' | 'ok' | 'failed' | 'failed-continue' | 'skipped' | 'cut' | 'deferred';
  input: string | null;
  output: string | null;
  /** The output was longer than what the page shows: it is in the store. */
  outputCut: boolean;
  error: string | null;
  model: string | null;
  tokens: number | null;
  costUsd: number | null;
  costUnknown: boolean;
  ms: number | null;
  startedAt: number;
  endedAt: number | null;
}

export interface FlowRegisterCase {
  /** The case's key (its file's sha256 in the flow), never a name the page follows. */
  key: string;
  /** The file's name as it came: data, painted as text. */
  name: string;
  status: 'done' | 'waiting' | 'failed' | 'unreviewed' | 'running' | 'deferred';
  /** Why it could not be reviewed, when it failed. */
  failure: { step: string; error: string } | null;
  failedRuns: number;
  /** The fields of `resultado`, as the flow computes them. */
  result: Record<string, unknown> | null;
  card: FlowRegisterCard | null;
  steps: FlowRegisterStep[];
}

/** A run that ended well without a card and without a file for the person, and what explains it. */
export interface FlowRegisterNothing {
  /** What the last code step that ran left in its `motivo`, when it is a text. */
  motivo: string | null;
  /** The step that ran last, in the flow's words, when the code did not say why. */
  last: string | null;
}

export interface FlowRegisterRunDetail extends FlowRegisterRun {
  /** The version it ran with; `print` is its fingerprint, the routine's `flow.version` while it is the one that runs. */
  version: { name: string; print: string; acceptedBy: string; acceptedAt: number; enclosed: boolean } | null;
  /** What the run steps said they left, by name. */
  left: FlowRegisterFile[];
  cases: FlowRegisterCase[];
  /** The steps of the run itself (an export, say): no case. */
  steps: FlowRegisterStep[];
  /** How many cases the run has in all: a very long run is read in part. */
  casesTotal: number;
  /** Why it left nothing for the person; null when it left a card or a file, or did not end. */
  nothing: FlowRegisterNothing | null;
}

export interface FlowRegisterRuns {
  runs: FlowRegisterRun[];
  /** How many the routine has in all: the list shows the newest ones. */
  total: number;
}
