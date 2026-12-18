import { HttpError } from '../server/http.ts';
import { ModuleDisabled } from '../server/routes/modules.ts';
import { isDirectory } from '../system/fsinfo.ts';
import { firstReadyAssistant } from '../shared/assistants.ts';
import { makeT, type Lang } from '../shared/i18n/t.ts';
import { routineRecipe, type Routine, type Routines } from '../core/routines.ts';
import type { Run } from '../core/run-schema.ts';
import { SessionError, type SessionManager } from '../core/sessions.ts';
import type { Modules } from '../core/modules.ts';
import { flowMessage, stepPart, stepsMessage, type PastRun, type RepeatedFailure } from '../core/flows/index.ts';
import type { FlowConvertsView } from '../shared/api/flow-proposal.ts';
import { flowContext, type FlowContextDeps } from './flow-session-context.ts';

/**
 * The sessions Battuta opens about a routine and its steps (plan of Flujos, second part): «Pasarla a
 * pasos» on an AI routine (C5); «Arreglarla», «Editar con IA» and «Buscar mejoras» on a routine with
 * steps (C6), which propose the new version with `replaces` and try it with try_flow, so its card
 * shows the trial and asks for the enclosure's box again. A new session in the routine's project, with the same doors as «Editar»
 * (a forbidden or missing folder, the folder's trust), gets its first message with what it needs as
 * data; it answers with Battuta's own tools (try_flow, propose_routine), the same for every
 * assistant. Nothing of the routine changes here: only the person's yes on the card does.
 */

export interface FlowSessionsDeps extends FlowContextDeps {
  modules: Pick<Modules, 'on'>;
  routines: () => Routines;
  sessions: () => SessionManager | null;
  getLang: () => Lang;
  readiness: () => { ready: Parameters<typeof firstReadyAssistant>[0] };
  placeForbidden: (projectPath: string) => Promise<boolean>;
  trustGate: (cwd: string, assistant: string, choice?: 'without') => Promise<void>;
}

export type FlowSessionPurpose = 'steps' | 'fix' | 'edit' | 'improve';

/** How many of an AI routine's runs a session reads, and a card measures. */
const RUNS_READ = 5;
const RUNS_MEASURED = 10;

const finished = (r: Run) => r.status === 'ok' || r.status === 'failed';

export function createFlowSessions(d: FlowSessionsDeps) {
  const context = flowContext(d);
  const routineOf = (id: string): Routine & { runs: Run[] } => {
    const r = d.routines().view().routines.find((x) => x.id === id);
    if (!r) throw new HttpError(404, 'not-found');
    return r;
  };

  /** The files a run left, by their paths: what the session may open as real cases. */
  const pastRun = (r: Run): PastRun => ({
    at: r.at, status: makeT(d.getLang())(`routines.run.${r.status}`), files: (r.files ?? []).map((f) => f.path),
    ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}), ...(r.said ? { said: r.said } : {}), ...(r.error ? { error: r.error } : {}),
  });

  /**
   * A new session in the routine's project with `text` as its first message. Its folder gone or in a
   * forbidden place: 409 `routine-folder`, as «Editar» says it; a folder that needs trust: 409
   * `folder-trust`, and the page asks and comes back with `folderTrust`.
   */
  async function openWith(r: Routine, name: string, text: string, folderTrust?: 'without', flowDraft?: { name?: string }): Promise<string> {
    const sessions = d.sessions();
    if (!sessions) throw new HttpError(503, 'not-ready');
    const out = await d.placeForbidden(r.projectPath) ? 'forbidden' : !(await isDirectory(r.projectPath)) ? 'gone' : null;
    if (out) throw new HttpError(409, 'routine-folder', { reason: out, path: r.projectPath, kind: r.kind });
    await d.trustGate(r.projectPath, r.assistant ?? firstReadyAssistant(d.readiness().ready), folderTrust);
    const fail = (e: unknown): never => {
      if (e instanceof SessionError) throw new HttpError(e.code === 'stopping' ? 503 : e.code === 'forbidden' ? 400 : 409, e.code);
      throw e;
    };
    // Its first message is the person's words and Battuta's context: the chat paints only theirs.
    const sid = await sessions.createWaiting({ cwd: r.projectPath, permissionMode: 'default', ...(r.assistant ? { assistant: r.assistant } : {}), name, battutaContext: true, ...(flowDraft ? { flowDraft } : {}) }).catch(fail);
    // Its assistant failing to start (no model, a provider without its key): the session opens with
    // the reason in its chat and the whole message back in its box (sendFirst), never a bare «internal».
    await sessions.sendFirst(sid, text).catch((e: unknown) => {
      if (e instanceof SessionError) fail(e);
      console.error('flows: the session did not start:', e);
    });
    return sid;
  }

  /**
   * «Pasarla a pasos» only on an AI routine; the other three only on a routine with steps. «Editar con
   * IA» needs what the person wants; with a `step`, the session is told only that step (its card's
   * «Cambiar este paso»), and the rest of the flow is not read again. «Arreglarla» names the run (the
   * register's run has the routine run's id), and that run remembers the session, as an AI routine's
   * does.
   */
  async function open(id: string, o: { purpose: FlowSessionPurpose; run?: string; step?: string; text?: string; folderTrust?: 'without' }): Promise<{ sessionId: string }> {
    if (!d.modules.on('routines')) throw new ModuleDisabled('routines');
    const r = routineOf(id);
    const lang = d.getLang();
    const t = makeT(lang);
    const when = (at: number) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(at);
    if (o.purpose !== 'steps') {
      if (r.kind !== 'flow' || !r.flow) throw new HttpError(409, 'not-flow');
      const text = o.text?.trim() ?? '';
      if (o.purpose === 'edit' && !text) throw new HttpError(400, 'needs-text');
      const flowR = r as typeof r & { flow: { name: string; version: string } };
      const routine = await context.routineAsk(flowR);
      // A step that is not in the version that runs (another tab changed it): nothing to ask a session for.
      const step = o.purpose === 'edit' && o.step ? stepPart(routine.flujo, o.step) : null;
      if (o.purpose === 'edit' && o.step && !step) throw new HttpError(404, 'not-found');
      const row = o.run ? r.runs.find((x) => x.id === o.run) : undefined;
      const money = (usd: number) => new Intl.NumberFormat(lang, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 }).format(usd);
      const message = o.purpose === 'fix'
        ? flowMessage(t, { purpose: 'fix', routine, run: o.run ? await context.runAsk(t, flowR, o.run, row) : null, text }, { when, money })
        : o.purpose === 'edit'
          ? flowMessage(t, { purpose: 'edit', routine, ...(step ? { step } : {}), text }, { when, money })
          : flowMessage(t, { purpose: 'improve', routine, runs: await context.runLines(flowR), text }, { when, money });
      const name = step ? t('flows.session.stepEdit.name', { name: r.name }) : t(`flows.session.${o.purpose}.name`, { name: r.name });
      // Its flow's folder, by the flow's name: `routine.flujo` is the text of its flujo.json.
      const sessionId = await openWith(r, name, message, o.folderTrust, routine.flujo ? { name: flowR.flow.name } : {});
      if (row) await d.routines().fixRun(row.id, sessionId).catch((e: unknown) => console.error('flows: the run did not keep its fix session:', e));
      return { sessionId };
    }
    if (r.kind !== 'ai') throw new HttpError(409, 'not-ai');
    const recipe = routineRecipe(r)?.name;
    const text = stepsMessage(t, {
      routine: { id: r.id, name: r.name, schedule: r.schedule, ...(recipe ? { recipe } : { prompt: r.prompt ?? '' }), ...(r.model ? { model: r.model } : {}) },
      runs: r.runs.filter(finished).slice(-RUNS_READ).reverse().map(pastRun),
      text: o.text?.trim() ?? '',
    }, when);
    return { sessionId: await openWith(r, t('flows.session.steps.name', { name: r.name }), text, o.folderTrust, {}) };
  }

  /**
   * What an AI routine's own latest runs measured, for the card of the flow that would take its
   * place: the average cost (from the runs whose session still says it) and time per run. Nothing is
   * estimated: a value no run has stays null.
   */
  function convertsView(id: string): FlowConvertsView | null {
    const r = d.routines().view().routines.find((x) => x.id === id && x.kind === 'ai');
    if (!r) return null;
    const runs = r.runs.filter((x) => x.status === 'ok').slice(-RUNS_MEASURED);
    const costs = runs.map((x) => (x.sessionId ? d.sessions()?.view(x.sessionId)?.summary.totalCostUsd : undefined)).filter((x): x is number => typeof x === 'number' && x > 0);
    const times = runs.map((x) => x.durationMs).filter((x): x is number => typeof x === 'number');
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    return { id: r.id, name: r.name, paused: r.paused, runs: runs.length, costUsd: mean(costs), ms: mean(times) };
  }

  /** The failure the latest runs already show repeated, for «Ejecuciones» of a routine with steps; null otherwise. */
  async function hint(id: string): Promise<RepeatedFailure | null> {
    const r = routineOf(id);
    if (r.kind !== 'flow' || !r.flow) return null;
    return context.repeated(r as typeof r & { flow: { name: string; version: string } });
  }

  return { open, convertsView, hint };
}
