import type { StoreFilter, StoreRecord } from '../data-store.ts';
import { parseDefinition, type FlowDefinition, type FlowStep } from './definition.ts';
import type { RunCounts } from './runner.ts';
import { FlowRecords, parse, type StoredVersion } from './store-state.ts';
import { SPLIT_FILES } from './split.ts';
import type {
  FlowRegisterCard, FlowRegisterCase, FlowRegisterCounts, FlowRegisterDecision, FlowRegisterFile, FlowRegisterNothing, FlowRegisterRun,
  FlowRegisterRunDetail, FlowRegisterRuns, FlowRegisterStep,
} from '../../shared/api/flow-register.ts';

/**
 * The register of a routine's runs as the page reads it (spec 6, «El estado guardado de un flujo»):
 * the runs with their live counts, each case with its steps and its decisions, and the rows of every
 * decision of the routine for «Descargar la hoja». Read only: nothing here writes or changes a run.
 *
 * Everything that comes from outside (a file's name, a step's output, an error, a comment) leaves
 * here as text; the page paints it as text. A step's output is cut for the screen and said so: the
 * store keeps it whole.
 */

/** The most of an input or an output the page is given: the rest is in the store. */
export const REGISTER_TEXT_MAX = 8_000;
/** A run with more cases than this is read in part; the page says how many there are. */
export const REGISTER_CASES_MAX = 1_000;
/** The cards of one read, and the runs of one page. */
const PAGE = 1_000;

const EMPTY: RunCounts = { done: 0, waiting: 0, failed: 0, unreviewed: 0, repeated: 0, seen: 0, recent: 0, left: 0 };

/** The file a string names, or null: a plain name with an extension (any: a flow leaves any kind of file), never a sentence, a number or a URL. */
const FILE_EXT = /[^.]\.[A-Za-z][A-Za-z0-9]{0,9}$/;
const asFile = (s: string): string | null => {
  const text = s.trim();
  if (!text || text.length > 200 || /\s/.test(text) || /^[a-z][a-z0-9+.-]*:/i.test(text)) return null;
  return FILE_EXT.test(text) ? text : null;
};

/** The names a JSON step output says it left: values that look like a file, at any depth. */
export function leftFiles(text: string | null): FlowRegisterFile[] {
  if (!text) return [];
  let value: unknown;
  try { value = JSON.parse(text); } catch { return []; }
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (v: unknown, depth: number) => {
    if (depth > 4) return;
    if (typeof v === 'string') {
      const file = asFile(v);
      if (file && !seen.has(file)) { seen.add(file); out.push(file); }
      return;
    }
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (v && typeof v === 'object') for (const x of Object.values(v as Record<string, unknown>)) walk(x, depth + 1);
  };
  walk(value, 0);
  return out.map((name) => ({ name }));
}

const VERSION_ID = /^k[0-9a-f]{40}$/;
/** A file kept with a step's row as it was left: its folder under the chosen one ('' for that one), its name and how it was written. */
const keptFile = (f: unknown): FlowRegisterFile | null => {
  if (!f || typeof f !== 'object' || typeof (f as { path?: unknown }).path !== 'string') return null;
  const x = f as { path: string; moved?: unknown; replaced?: unknown; version?: unknown; kept?: unknown; apart?: unknown; trashed?: unknown };
  const parts = x.path.split('/').filter(Boolean);
  const name = parts.pop();
  if (!name) return null;
  const flag = (k: 'moved' | 'replaced' | 'apart' | 'trashed') => (x[k] === true ? { [k]: true as const } : {});
  const id = (k: 'version' | 'kept') => (typeof x[k] === 'string' && VERSION_ID.test(x[k]) ? { [k]: x[k] } : {});
  return { name, folder: parts.join('/'), ...flag('moved'), ...flag('replaced'), ...flag('apart'), ...flag('trashed'), ...id('version'), ...id('kept') };
};

/** A file of `flow.outputs` as «Dejó» shows it: its name and the subfolder of the chosen folder (`rel`). A row from before `rel` is left out: its step row already lists it, with the subfolder, and its name alone would repeat it. */
const outputFile = (r: StoreRecord): FlowRegisterFile | null => {
  if (typeof r.data.rel !== 'string') return null;
  const parts = r.data.rel.split('/').filter(Boolean);
  const name = parts.pop();
  return name ? { name, folder: parts.join('/') } : null;
};

/**
 * What a run left for the person (spec 6, «Dejó»): the files its steps wrote in the chosen folder,
 * each case's own file a `dejar` step left in its subfolder, one line each, as each step's row keeps
 * them. A case that went on after the click writes for the run that made its card: its files come
 * from `flow.outputs`, by that run, so its «Dejó» lists them too. A run from before those rows kept
 * it: the names the steps at the end said, never the split's (it names the files it divides into
 * cases, not what it leaves).
 */
function leftOf(rows: readonly StoreRecord[], runSteps: readonly FlowRegisterStep[], outputs: readonly StoreRecord[] = []): FlowRegisterFile[] {
  const out: FlowRegisterFile[] = [];
  const seen = new Set<string>();
  const add = (f: FlowRegisterFile) => {
    const key = `${f.folder ?? ''}/${f.name}`;
    if (!seen.has(key)) { seen.add(key); out.push(f); }
  };
  const kept = rows.filter((r) => typeof r.data.left === 'string');
  for (const r of kept) for (const f of parse<unknown[]>(r.data.left, [])) { const file = keptFile(f); if (file) add(file); }
  if (!kept.length) {
    for (const s of runSteps) {
      if (s.output?.includes(`"${SPLIT_FILES}"`)) continue;
      for (const f of leftFiles(s.output)) add(f);
    }
  }
  // A case that went on after the click wrote for the run that made its card: only the files no step
  // row of this run already lists, so the version and the folder a step row carries are not lost.
  for (const r of outputs) { const file = outputFile(r); if (file) add(file); }
  return out;
}

/** The most of a code step's `motivo` the run's line shows: the rest is in the step's row. */
const MOTIVO_MAX = 500;

/**
 * Why a run that ended without a card and without a file for the person left nothing: the `motivo` a
 * code step left in plain words, or the last step that ran (the ones after it did not hold).
 */
function whyNothing(rows: readonly StoreRecord[], info: Map<string, { label: string; kind: FlowRegisterStep['kind'] }>): FlowRegisterNothing {
  const ran = rows.filter((r) => r.data.status === 'ok' || r.data.status === 'failed-continue');
  let motivo: string | null = null;
  // Only the last code step that ran: a reason is what it said, not what an earlier one said.
  for (let i = ran.length - 1; i >= 0; i--) {
    const r = ran[i]!;
    if (info.get(String(r.data.step))?.kind !== 'python') continue;
    const output = typeof r.data.output === 'string' ? parse<Record<string, unknown>>(r.data.output, {}) : null;
    const text = output && typeof output.motivo === 'string' ? output.motivo.trim() : '';
    if (text) motivo = text.length > MOTIVO_MAX ? `${text.slice(0, MOTIVO_MAX)}…` : text;
    break;
  }
  const last = ran.at(-1);
  const step = last ? String(last.data.step) : null;
  return { motivo, last: step ? info.get(step)?.label ?? step : null };
}

/** A run that ended well with every case done and no card or file for the person: why it left nothing; else null. */
function nothingOf(o: { status: FlowRegisterRun['status']; cases: readonly FlowRegisterCase[]; left: readonly FlowRegisterFile[]; rows: readonly StoreRecord[]; info: Map<string, { label: string; kind: FlowRegisterStep['kind'] }> }): FlowRegisterNothing | null {
  if (o.status !== 'done' || o.left.length || !o.cases.length) return null;
  if (!o.cases.every((c) => c.status === 'done' && !c.card)) return null;
  return whyNothing(o.rows, o.info);
}

const cut = (text: unknown): { text: string | null; cut: boolean } => {
  if (typeof text !== 'string' || text === '') return { text: null, cut: false };
  return text.length > REGISTER_TEXT_MAX
    ? { text: `${text.slice(0, REGISTER_TEXT_MAX)}…`, cut: true }
    : { text, cut: false };
};

const valueText = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try { return JSON.stringify(value); } catch { return String(value); }
};

const countsOf = (r: StoreRecord): RunCounts => ({ ...EMPTY, ...parse<Partial<RunCounts>>(r.data.counts, {}) });

const statusOf = (s: unknown): FlowRegisterRun['status'] => (s === 'running' ? 'running' : s === 'stopped' ? 'stopped' : 'done');
const caseStatusOf = (s: unknown): FlowRegisterCase['status'] =>
  s === 'waiting' || s === 'failed' || s === 'unreviewed' || s === 'running' || s === 'deferred' ? s : 'done';
const stepStatusOf = (s: unknown): FlowRegisterStep['status'] =>
  s === 'running' || s === 'failed' || s === 'failed-continue' || s === 'skipped' || s === 'cut' || s === 'deferred' ? s : s === 'ok' ? 'ok' : 'failed';

const decisionView = (r: StoreRecord, card: FlowRegisterCard | null): FlowRegisterDecision => {
  const salida = String(r.data.salida);
  return {
    id: r.id, seq: Number(r.data.seq), salida,
    texto: card?.salidas.find((s) => s.id === salida)?.texto ?? '',
    comment: typeof r.data.comment === 'string' ? r.data.comment : null,
    by: String(r.data.by), byName: String(r.data.byName ?? ''), at: Number(r.data.at),
    replaces: typeof r.data.replaces === 'string' ? r.data.replaces : null,
  };
};

/** The step's words and kind from the version's own `flujo.json`; the id when it cannot be read. */
function stepInfo(version: StoredVersion | null): Map<string, { label: string; kind: FlowRegisterStep['kind'] }> {
  const out = new Map<string, { label: string; kind: FlowRegisterStep['kind'] }>();
  if (!version) return out;
  try {
    const files = new Map(Object.entries(version.files));
    const text = files.get('flujo.json');
    if (!text) return out;
    const parsed = parseDefinition(text, files);
    if (!parsed.ok) return out;
    for (const s of parsed.definition.pasos) out.set(s.id, { label: s.explica, kind: stepKind(s) });
  } catch { /* a version written by another Battuta: the ids are still read */ }
  return out;
}

const stepKind = (s: FlowStep): FlowRegisterStep['kind'] =>
  s.tipo === 'python' ? 'python' : s.tipo === 'visto_bueno' ? 'approval' : s.tipo === 'dejar' ? 'place' : 'ai';

const caseNameOf = (definition: FlowDefinition | null): { uno: string; varios: string } | null =>
  definition ? definition.casos.nombre : null;

function stepView(r: StoreRecord, info: Map<string, { label: string; kind: FlowRegisterStep['kind'] }>): FlowRegisterStep {
  const step = String(r.data.step);
  const input = typeof r.data.input === 'string' ? r.data.input : null;
  const output = typeof r.data.output === 'string' ? r.data.output : null;
  const shown = cut(output);
  return {
    id: r.id, step, label: info.get(step)?.label ?? step, kind: info.get(step)?.kind ?? 'other',
    attempt: Number(r.data.attempt ?? 0), status: stepStatusOf(r.data.status),
    input, output: shown.text, outputCut: shown.cut,
    error: typeof r.data.error === 'string' ? r.data.error : null,
    model: typeof r.data.model === 'string' ? r.data.model : null,
    tokens: typeof r.data.tokens === 'number' ? r.data.tokens : null,
    costUsd: typeof r.data.costUsd === 'number' ? r.data.costUsd : null,
    costUnknown: r.data.costUnknown === true,
    ms: typeof r.data.ms === 'number' ? r.data.ms : null,
    startedAt: Number(r.data.startedAt ?? r.createdAt),
    endedAt: typeof r.data.endedAt === 'number' ? r.data.endedAt : null,
  };
}

/** One row of «Descargar la hoja»: a decision with the one it corrects. */
export interface FlowRegisterDecisionRow {
  runDate: string;
  caseName: string;
  /** What the card was about, in the flow's fields or its failure. */
  why: string;
  decision: string;
  comment: string;
  by: string;
  at: number;
  corrects: { decision: string; by: string; at: number } | null;
}

export class FlowRegister {
  readonly #r: FlowRecords;

  constructor(r: FlowRecords) { this.#r = r; }

  #ctx() { return this.#r.ctx({ kind: 'person', id: this.#r.person.id }); }

  async #decisionsOf(cardIds: readonly string[]): Promise<Map<string, StoreRecord[]>> {
    const out = new Map<string, StoreRecord[]>();
    for (let i = 0; i < cardIds.length; i += 100) {
      const rows = await this.#r.all(this.#ctx(), 'flow.decisions', {
        where: [{ field: 'card', op: 'in', value: cardIds.slice(i, i + 100) } as StoreFilter],
        order: [{ field: 'seq' }],
      });
      for (const row of rows) {
        const id = String(row.data.card);
        const list = out.get(id) ?? [];
        list.push(row);
        out.set(id, list);
      }
    }
    return out;
  }

  #cardView(r: StoreRecord, decisions: StoreRecord[]): FlowRegisterCard {
    const fields = parse<{ nombre: string; valor: unknown }[]>(r.data.fields, []);
    const salidas = parse<{ id: string; texto: string }[]>(r.data.salidas, []);
    const base: FlowRegisterCard = {
      id: r.id,
      kind: r.data.kind === 'unreviewed' ? 'unreviewed' : 'approval',
      status: r.data.status === 'decided' ? 'decided' : r.data.status === 'closed' ? 'closed' : 'waiting',
      fields, salidas,
      failure: parse<{ step: string; error: string } | null>(r.data.failure, null),
      closedReason: typeof r.data.closedReason === 'string' ? r.data.closedReason : null,
      decisions: [], current: null,
    };
    base.decisions = decisions.map((d) => decisionView(d, base));
    const currentId = typeof r.data.decision === 'string' ? r.data.decision : null;
    base.current = base.decisions.find((d) => d.id === currentId) ?? base.decisions.at(-1) ?? null;
    return base;
  }

  #runView(row: StoreRecord, cards: StoreRecord[], caseName: { uno: string; varios: string } | null): FlowRegisterRun {
    const stored = countsOf(row);
    const endedAt = typeof row.data.endedAt === 'number' ? row.data.endedAt : null;
    // Counts at the close already saw the cards decided up to then; only a later answer moves a case
    // to done. A decision taken while the run still went is already in them.
    const decidedAfter = endedAt === null ? 0 : cards.filter((c) => c.data.status === 'decided' && Number(c.updatedAt) > endedAt).length;
    const counts: FlowRegisterCounts = {
      done: stored.done + decidedAfter,
      waiting: cards.filter((c) => c.data.status === 'waiting').length,
      failed: stored.failed,
      repeated: stored.repeated,
      seen: stored.seen,
      recent: stored.recent,
      left: stored.left,
    };
    return {
      id: row.id,
      date: String(row.data.date ?? ''),
      startedAt: Number(row.data.startedAt ?? row.createdAt),
      endedAt: typeof row.data.endedAt === 'number' ? row.data.endedAt : null,
      status: statusOf(row.data.status),
      counts,
      costUsd: Number(row.data.costUsd ?? 0),
      costUnknown: row.data.costUnknown === true,
      error: typeof row.data.error === 'string' ? row.data.error : null,
      trigger: String(row.data.trigger ?? ''),
      caseName,
    };
  }

  /** A page of the routine's runs, newest first, with their live counts. */
  async runs(routine: string, limit = 20): Promise<FlowRegisterRuns> {
    const ctx = this.#ctx();
    const size = Math.min(Math.max(1, limit), 100);
    const total = await this.#r.count(ctx, 'flow.runs', [{ field: 'routine', op: 'eq', value: routine }]);
    const rows = await this.#r.find(ctx, 'flow.runs', {
      where: [{ field: 'routine', op: 'eq', value: routine }],
      order: [{ field: 'startedAt', desc: true }, { field: 'id', desc: true }],
      limit: size,
    });
    const ids = rows.map((r) => r.id);
    const cards = ids.length
      ? await this.#r.all(ctx, 'flow.cards', {
        where: [{ field: 'routine', op: 'eq', value: routine }, { field: 'run', op: 'in', value: ids } as StoreFilter],
        order: [{ field: 'createdAt' }],
      }, PAGE)
      : [];
    const byRun = new Map<string, StoreRecord[]>();
    for (const c of cards) {
      const id = String(c.data.run);
      byRun.set(id, [...(byRun.get(id) ?? []), c]);
    }
    const version = rows.length ? await this.#r.version(routine, String(rows[0]!.data.version)) : null;
    const name = caseNameOf(version ? definitionOf(version) : null);
    const runs = [];
    for (const row of rows) {
      const view = this.#runView(row, byRun.get(row.id) ?? [], name);
      // A run still going has no counts at its close: its cases now say how it goes.
      if (view.status === 'running') view.counts = await this.#liveCounts(row.id);
      runs.push(view);
    }
    return { runs, total };
  }

  /** The counts of a run still going, from its cases: what ended, what waits, what failed and what was left. */
  async #liveCounts(runId: string): Promise<FlowRegisterCounts> {
    const ctx = this.#ctx();
    const by = async (status: string) => this.#r.count(ctx, 'flow.cases', [{ field: 'run', op: 'eq', value: runId }, { field: 'status', op: 'eq', value: status }]);
    const [done, waiting, unreviewed, failed, deferred] = await Promise.all([by('done'), by('waiting'), by('unreviewed'), by('failed'), by('deferred')]);
    return { done, waiting: waiting + unreviewed, failed, repeated: 0, seen: 0, recent: 0, left: deferred };
  }

  /**
   * The versions «Dejó» offers, as they are kept now: «Volver a esta versión» only while the run's
   * file is still kept, and «Volver a la tuya» while there is a version of the person's under this
   * run (found changed when the run replaced it, or before «Volver a esta versión» from this run):
   * the newest of each file.
   */
  async #versionsNow(routine: string, runId: string, left: FlowRegisterFile[]): Promise<FlowRegisterFile[]> {
    if (!left.some((f) => f.version || f.kept || f.replaced)) return left;
    const rows = await this.#r.all(this.#ctx(), 'flow.kept', { where: [{ field: 'routine', op: 'eq', value: routine }, { field: 'run', op: 'eq', value: runId }], order: [{ field: 'at', desc: true }, { field: 'id' }] }, 5000);
    const ids = new Set(rows.map((r) => r.id));
    const mine = new Map<string, string>();
    for (const r of rows) if (r.data.why === 'person' && !mine.has(String(r.data.rel))) mine.set(String(r.data.rel), r.id);
    return left.map((f) => {
      const { version, kept: _kept, ...rest } = f;
      const theirs = mine.get(f.folder ? `${f.folder}/${f.name}` : f.name);
      return { ...rest, ...(version && ids.has(version) ? { version } : {}), ...(theirs ? { kept: theirs } : {}) };
    });
  }

  /** One run with its cases, its steps and who approved what; null when it is not this routine's. */
  async run(routine: string, runId: string): Promise<FlowRegisterRunDetail | null> {
    const ctx = this.#ctx();
    const row = await this.#r.get(ctx, 'flow.runs', runId);
    if (!row || String(row.data.routine) !== routine) return null;
    const version = await this.#r.version(routine, String(row.data.version));
    const definition = version ? definitionOf(version) : null;
    const info = stepInfo(version);
    const caseRows = await this.#r.find(ctx, 'flow.cases', {
      where: [{ field: 'run', op: 'eq', value: runId }],
      order: [{ field: 'name' }, { field: 'id' }],
      limit: REGISTER_CASES_MAX,
    });
    const totalCases = await this.#r.count(ctx, 'flow.cases', [{ field: 'run', op: 'eq', value: runId }]);
    const stepRows = await this.#r.all(ctx, 'flow.steps', {
      where: [{ field: 'run', op: 'eq', value: runId }],
      order: [{ field: 'startedAt' }, { field: 'id' }],
    }, 20_000);
    const cardRows = await this.#r.all(ctx, 'flow.cards', {
      where: [{ field: 'run', op: 'eq', value: runId }],
      order: [{ field: 'createdAt' }],
    }, PAGE);
    const decisions = await this.#decisionsOf(cardRows.map((c) => c.id));
    const cardsByCase = new Map<string, FlowRegisterCard>();
    for (const c of cardRows) cardsByCase.set(String(c.data.case), this.#cardView(c, decisions.get(c.id) ?? []));
    const stepsByCase = new Map<string, FlowRegisterStep[]>();
    const runSteps: FlowRegisterStep[] = [];
    for (const s of stepRows) {
      const view = stepView(s, info);
      if (s.data.caseKey === '') runSteps.push(view);
      else stepsByCase.set(String(s.data.caseKey), [...(stepsByCase.get(String(s.data.caseKey)) ?? []), view]);
    }
    const cases: FlowRegisterCase[] = caseRows.map((c) => ({
      key: String(c.data.key),
      name: String(c.data.name),
      status: caseStatusOf(c.data.status),
      failure: parse<{ step: string; error: string } | null>(c.data.failure, null),
      failedRuns: Number(c.data.failedRuns ?? 0),
      result: parse<Record<string, unknown> | null>(c.data.result, null),
      card: cardsByCase.get(c.id) ?? null,
      steps: stepsByCase.get(String(c.data.key)) ?? [],
    }));
    const outputRows = await this.#r.all(ctx, 'flow.outputs', {
      where: [{ field: 'routine', op: 'eq', value: routine }, { field: 'run', op: 'eq', value: runId }],
      order: [{ field: 'at', desc: true }, { field: 'id' }],
    }, 5000);
    const left = await this.#versionsNow(routine, runId, leftOf(stepRows, runSteps, outputRows));
    const view = this.#runView(row, cardRows, caseNameOf(definition));
    const detail: FlowRegisterRunDetail = {
      ...view,
      nothing: nothingOf({ status: view.status, cases, left, rows: stepRows, info }),
      version: version ? { name: version.name, print: version.fingerprint, acceptedBy: version.acceptedBy, acceptedAt: version.acceptedAt, enclosed: version.enclosed } : null,
      left,
      cases,
      steps: runSteps,
      casesTotal: totalCases,
    };
    return detail;
  }

  /**
   * Every decision of the routine, oldest first, with the one each corrects: the rows of
   * «Descargar la hoja». Cards and decisions are never trimmed, so this is the whole record (a
   * thousand cards at a time).
   */
  async decisions(routine: string): Promise<FlowRegisterDecisionRow[]> {
    const ctx = this.#ctx();
    const cards = await this.#r.all(ctx, 'flow.cards', {
      where: [{ field: 'routine', op: 'eq', value: routine }],
      order: [{ field: 'createdAt' }, { field: 'id' }],
    });
    const runs = await this.#r.all(ctx, 'flow.runs', {
      where: [{ field: 'routine', op: 'eq', value: routine }],
      order: [{ field: 'startedAt' }],
    });
    const runDate = new Map(runs.map((r) => [r.id, String(r.data.date ?? '')]));
    const decisions = await this.#decisionsOf(cards.map((c) => c.id));
    const rows: FlowRegisterDecisionRow[] = [];
    for (const card of cards) {
      const list = decisions.get(card.id) ?? [];
      if (!list.length) continue;
      const cardView = this.#cardView(card, list);
      const viewed = cardView.decisions;
      const byId = new Map(viewed.map((d) => [d.id, d]));
      const why = cardView.failure ? cardView.failure.error : cardView.fields
        .map((f) => `${f.nombre}: ${valueText(f.valor)}`.slice(0, 300)).join(' · ');
      for (const d of viewed) {
        const before = d.replaces ? byId.get(d.replaces) ?? null : null;
        rows.push({
          runDate: runDate.get(String(card.data.run)) ?? '',
          caseName: String(card.data.name),
          why,
          decision: d.texto || d.salida,
          comment: d.comment ?? '',
          by: d.byName || d.by,
          at: d.at,
          corrects: before ? { decision: before.texto || before.salida, by: before.byName || before.by, at: before.at } : null,
        });
      }
    }
    rows.sort((a, b) => a.at - b.at);
    return rows;
  }
}

/** The version's own definition, for the words the session wrote; null when it cannot be read. */
function definitionOf(version: StoredVersion): FlowDefinition | null {
  try {
    const files = new Map(Object.entries(version.files));
    const text = files.get('flujo.json');
    if (!text) return null;
    const parsed = parseDefinition(text, files);
    return parsed.ok ? parsed.definition : null;
  } catch { return null; }
}
