import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { HttpError } from '../server/http.ts';
import {
  FlowPublishError, FlowRunner, FlowStoreError, KeptVersions, StoreLedger, acceptanceOf, casePlacer, checkChoice, codeStepRunner, confirmFlow, connectorStep, createAiStep, documentReader,
  draftSteps, FlowMemory, flowFilesNow, flowText, flowsNow, keptRoutines, parseDefinition, proposalCard, publishFlow, readDraft, restoreKept, routineCard, runsHere, sketchOf, storedFlow, writingFlow,
  type AiRunner, type FlowAudit, type FlowLibraries, type FlowCards, type FlowError, type FlowRecords, type FlowRoutine, type PlaceNow, type PublishDeps, type PythonRunner,
  type InputChoices, type KeptPort, type OutputAllow, type OutputLedger, type Ports, type RunPorts, type RunSummary, type StoredVersion, type FlowTrials, type CardTrial,
} from '../core/flows/index.ts';
import { withStepModel } from '../core/flows/index.ts';
import { routineBeyond } from '../core/session-limits/index.ts';
import type { HeldLimits } from '../shared/session-limits.ts';
import { projectId } from '../core/projects.ts';
import { isDemoProject } from '../system/flow-included.ts';
import { KeptBytesFolder } from '../system/flow-step/index.ts';
import { fileTrasher } from './trash-file.ts';
import type { Trash } from '../core/trash.ts';
import type { Proposal, Routine, Routines } from '../core/routines.ts';
import type { AcceptChoiceSchema } from '../core/routine-schema.ts';
import type { ShortQuestions } from '../core/short-question.ts';
import type { Tracing } from '../core/tracing/index.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { Modules } from '../core/modules.ts';
import type { Exporter } from '../system/export/exporter.ts';
import type { PythonRuntime } from '../system/python/index.ts';
import type { BattutaTool } from '../engine/engine.ts';
import type { FlowCardService, FlowConvertsView, FlowDraftView, FlowMemoryView, FlowProposalView, FlowRoutineView } from '../shared/api/flow-proposal.ts';
import { validModelRef } from '../shared/models.ts';
import type { z } from 'zod';
import { pythonLibraries, stepEnclosure } from './python.ts';
import { flowTools } from './flow-tools.ts';
import type { Connectors } from '../core/connectors.ts';
import type { MailService, MailDraftOrder } from '../core/mail/index.ts';

/**
 * A routine of type `flow` on this server (plan of Flujos, P8a): its card, «Crear» keeping the fixed
 * copy that was shown, its runs started by the clock or «Lanzar ahora» over that copy, and the runs a
 * close or a cut left open taken up again at start. The rules are the core's (publish.ts, runner.ts);
 * this puts them together with this computer's Python, enclosure, AI and people.
 *
 * Never quietly without the enclosure: a run does not start when its version was accepted with more
 * enclosure than this computer gives now (it fails with `enclosure-lost` and the box is asked again,
 * POST …/flow/confirm). Where it cannot enclose (Windows), the steps run loose with the box, as an AI
 * routine runs; with several people too, the card saying the box is for everyone.
 */

export interface FlowRoutinesDeps {
  records: FlowRecords | null;
  /** False while the person's own store is not made yet: no run can be open in it (boot.ts). */
  storeMade?: () => Promise<boolean>;
  cards: FlowCards;
  trials: Pick<FlowTrials, 'latest'> | null;
  python: Pick<PythonRuntime, 'ensure' | 'status' | 'use'>;
  forbidden: string[];
  /** Folders a step never reads even under a path of the system's: Battuta's data and server folders. */
  deny: string[];
  questions: Pick<ShortQuestions, 'ask'>;
  exporter: Pick<Exporter, 'textOf'>;
  /** Only one person uses this Battuta: false with a multi-user layer, where the card warns that the box is for everyone. */
  onePerson: boolean;
  principal: { id: string; name: string };
  modules: Pick<Modules, 'on'>;
  routines: () => Routines;
  sessions: () => SessionManager | null;
  tryFlow: () => ((sessionId: string, card?: CardTrial) => BattutaTool) | null;
  serviceOf: (model: string) => FlowCardService | null;
  /** The audit sink of the cards' decisions (`tenancy.audit`): a line per acceptance of a version too. */
  audit: (e: FlowAudit) => Promise<void> | void;
  /** «Pasarla a pasos»: what the AI routine a proposal takes the place of measured in its own runs (wiring/flow-sessions.ts). */
  convertsOf?: (routineId: string) => FlowConvertsView | null;
  /** The flows' Python libraries (default: the ones set up with this Python); null: none can be installed. */
  libraries?: FlowLibraries | null;
  /** A server: its system folders (and whole homes) are never chosen as what a flow reads or where it leaves files. */
  pickSystem?: (real: string) => Promise<boolean>;
  /** The included flows' demo project: only that folder, by its real path and with its mark, runs without the last-minute wait. */
  demoRoot: string;
  /**
   * Where the versions of a file written as «siempre el mismo» are kept, in Battuta's data folder
   * (never the person's); and Battuta's trash, where the older files of «uno nuevo cada vuelta» go.
   * Without them, a flow leaves every file under a new name and keeps all of them.
   */
  kept?: { battutaHome: string; userHome: string; trash: Pick<Trash, 'keepFile'> };
  /** The person's connectors, for the `conector` steps and the tools of an AI step. */
  connectors?: () => Connectors | null;
  /** «Los flujos pueden llegar a la red privada» (`flowsPrivateNetworks`), read each time; absent: off. */
  privateNetwork?: () => boolean;
  /** «Confiar en lo que hago en mi ordenador»: whether the person lets this routine's steps run without the box they lack (`Access.trusted`). */
  trusted?: (routineId: string, said: string) => boolean;
  /**
   * `battuta__dejar_borrador`: a draft in the person's account as this routine's flow, never sent;
   * `battuta__accion_correo`: labels, moves, archives, stars, reads or trashes mail, never sends; and
   * `battuta__enviar_correo`: sends only with the person's permission for the routine, else a draft.
   */
  mail?: Pick<MailService, 'leaveDraft' | 'draftDecisionFor' | 'filtersApi' | 'routineSend'>;
  /** Trazas (spec 5): each run's tree, and the short questions of its AI steps inside it. */
  tracing?: Pick<Tracing, 'flow'> | null;
  /** Tests: the ports of a run (no Python, a fake model), this computer's enclosure, and the web the AI steps read (a local fake). */
  test?: { ports?: (o: RunPorts, real: { ledger: OutputLedger | null; kept: KeptPort | null; trash: ((abs: string) => Promise<boolean>) | null }) => { python: PythonRunner; ai: AiRunner }; coverage?: () => Promise<PlaceNow['coverage']>; recentMs?: number; web?: (url: string | URL, init?: RequestInit) => Promise<Response> };
  /** The limits of a routine's project (null: none; throws when they cannot be told): each run keeps them. */
  heldLimits?: (projectPath: string) => Promise<HeldLimits | null>;
  /** A model reference as the one that answers, to compare it with the limits. */
  canonModel?: (ref: string) => string;
}

/** Why a run did not start or end well, as the routine's run row keeps it (Te toca names it). */
type RunEnd = { status: 'ok' | 'failed' | 'interrupted'; error?: string };

/** The brakes turned off, for the audit line: « allow=anyFormula,noTops». */
const allowWords = (a: object | undefined) => (a && Object.keys(a).length ? ` allow=${Object.keys(a).join(',')}` : '');
const flowDir = (root: string, name: string) => join(root, '.battuta-project', 'flujos', name);
const hasCode = (v: StoredVersion) => {
  try { return (JSON.parse(v.files['flujo.json'] ?? '{}') as { pasos?: { tipo?: unknown }[] }).pasos?.some((p) => p.tipo === 'python') ?? false; } catch { return true; }
};

export function mountFlowRoutines(d: FlowRoutinesDeps) {
  const closing = new AbortController();
  const steps = stepEnclosure(d.python);
  const trying = new Set<string>();
  const libraries = d.libraries !== undefined ? d.libraries : pythonLibraries(d.python);
  const publishDeps: PublishDeps = { records: d.records, trials: d.trials, forbidden: d.forbidden, serviceOf: d.serviceOf, audit: d.audit, libraries };

  async function place(): Promise<PlaceNow> {
    const view = await steps.view();
    const coverage = d.test?.coverage ? await d.test.coverage() : view.coverage;
    return { coverage, shared: !d.onePerson, ...(d.privateNetwork?.() === true ? { privateNetwork: true } : {}), ...(view.install ? { install: view.install } : {}) };
  }

  const keptBytes = d.kept ? new KeptBytesFolder(join(d.kept.battutaHome, 'flow-kept')) : null;
  /** An older file of «uno nuevo cada vuelta» to Battuta's trash, with Files' own checks, as «Borrar» in Ficheros: true once it is there. */
  const trasher = d.kept ? fileTrasher(d.kept) : null;
  const toTrash = trasher ? async (abs: string): Promise<boolean> => (await trasher(abs, d.forbidden)) !== null : null;
  /** Where a routine keeps the versions of what it replaces; null without the data store or the folder. */
  const keptOf = (routine: string, scope: FlowRoutine['scope']) => (d.records && keptBytes ? new KeptVersions(d.records, keptBytes, { routine, scope }) : null);

  /** A draft left by a run of this routine: Battuta names it (the routine and its flow, as they are now), never the step. */
  const draftOf = (routineId: string) => {
    const actor = { kind: 'flow', id: routineId, for: d.principal.id };
    return {
      leave: (order: MailDraftOrder, confirmed: boolean) => {
        const r = d.routines().view().routines.find((x) => x.id === routineId);
        const name = r ? (r.flow?.name && r.flow.name !== r.name ? `${r.name} · ${r.flow.name}` : r.name) : routineId;
        return d.mail!.leaveDraft(order, { by: 'flow', actor, name, confirmed });
      },
      decision: () => d.mail!.draftDecisionFor(actor),
    };
  };
  /** A send of this routine (core/mail/routine-send/): by itself only with the person's permission for it. */
  const sendOf = (routineId: string) => {
    const actor = { kind: 'flow', id: routineId, for: d.principal.id };
    return {
      send: (order: MailDraftOrder, confirmed: boolean) => {
        const r = d.routines().view().routines.find((x) => x.id === routineId);
        const name = r ? (r.flow?.name && r.flow.name !== r.name ? `${r.name} · ${r.flow.name}` : r.name) : routineId;
        return d.mail!.routineSend.send(order, { routine: routineId, name, project: r?.projectPath ?? '', confirmed });
      },
      decision: () => d.mail!.draftDecisionFor(actor),
    };
  };
  const actionOf = (routineId: string) => {
    const actor = { kind: 'flow', id: routineId, for: d.principal.id };
    const r = d.routines().view().routines.find((x) => x.id === routineId);
    const name = r ? (r.flow?.name && r.flow.name !== r.name ? `${r.name} · ${r.flow.name}` : r.name) : routineId;
    return {
      apply: (request: Parameters<MailService['filtersApi']['flow']>[0], confirmed: boolean) =>
        d.mail!.filtersApi.flow(request, { actor, confirmed, name }),
      decision: () => d.mail!.filtersApi.decision(actor),
    };
  };

  /** A run's ports: P4's code step under the version's acceptance, writing only what this routine wrote, and the AI step reading the bytes held. */
  function ports(o: RunPorts): Ports {
    const outputs = d.records ? new StoreLedger(d.records, { routine: o.routine.id, scope: o.routine.scope }) : null;
    const kept = keptOf(o.routine.id, o.routine.scope);
    if (d.test?.ports) return d.test.ports(o, { ledger: outputs, kept, trash: toTrash });
    const accepted = acceptanceOf(o.version);
    const tools = flowTools({ connectors: d.connectors ?? (() => null), project: o.routine.projectRoot, caller: `flow:${o.routine.id}`, ...(d.test?.web ? { fetch: d.test.web } : {}), ...(d.mail ? { mailDraft: draftOf(o.routine.id), mailAction: actionOf(o.routine.id), mailSend: sendOf(o.routine.id) } : {}) });
    const ai = createAiStep({ questions: d.questions, readDocument: documentReader(d.exporter, o.held), projectPath: o.routine.projectRoot, tools, signal: o.signal });
    return {
      python: async (req) => codeStepRunner({
        python: d.python, enclosure: await steps.enclosure(), forbidden: d.forbidden, deny: d.deny, ...(d.pickSystem ? { system: d.pickSystem } : {}), outputs, held: o.held, fromDisk: true, signal: o.signal, output: o.routine.output ?? null,
        kept, trash: toTrash,
        // Only this version's own space, checked whole before each step; never installed now.
        libraries: o.version.libraries && libraries ? () => libraries.site(o.version.libraries!) : null,
        accepted, ...(d.privateNetwork ? { privateNetwork: d.privateNetwork } : {}),
        ...(d.trusted ? { trusted: () => d.trusted!(o.routine.id, o.version.name) } : {}),
      })(req),
      ai: async (req) => (o.signal.aborted ? { ok: false, error: 'Battuta is closing', code: 'closed', defer: true } : ai(req)),
      connector: connectorStep(tools, { signal: o.signal }),
      place: casePlacer({ held: o.held, from: Object.values(routinesInputs(o.routine) ?? {}), output: o.routine.output ?? null, ledger: outputs, forbidden: d.forbidden, deny: d.deny, ...(d.pickSystem ? { system: d.pickSystem } : {}) }),
    };
  }

  const unused = async () => ({ ok: false as const, error: 'not used' });
  const runner = new FlowRunner({
    records: d.records, python: unused, ai: unused, ports, closing: closing.signal, forbidden: d.forbidden, deny: d.deny, ...(d.pickSystem ? { system: d.pickSystem } : {}),
    ...(d.test?.recentMs !== undefined ? { recentMs: d.test.recentMs } : {}), ...(d.tracing ? { tracing: d.tracing } : {}),
    flowOf: async (v, r) => storedFlow(v, r.projectRoot, flowDir(r.projectRoot, v.name)),
    // A click's run of an older version (the one that made the card) may run here only as any run of it would.
    mayRun: async (id, version) => { const v = d.records ? await d.records.version(id, version) : null; return !!v && !(await refusal(v)); },
    onDecisionRun: (s) => {
      if (s.status === 'interrupted' || (s.status === 'done' && !s.counts.failed)) return;
      void d.routines().flowClickFailed(s.routine, s.runId, s.error ?? 'failed-after-click').catch(() => {});
    },
  });

  /** What the person chose, entry by entry; a flow with one entry from before kept it as `input`. */
  const routinesInputs = (r: FlowRoutine): InputChoices | null => r.inputs ?? (r.input ? { entrada: r.input } : null);
  const routineAt = async (r: Routine): Promise<FlowRoutine> => ({
    id: r.id, projectRoot: r.projectPath, scope: { kind: 'project', id: projectId(r.projectPath) },
    ...(await isDemoProject(r.projectPath, d.demoRoot) ? { demo: true } : {}),
    ...(r.flow?.inputs ? { inputs: r.flow.inputs } : {}), ...(r.flow?.input ? { input: r.flow.input } : {}),
    // The brakes the person turned off for what it leaves go with the folder, where a run checks it.
    ...(r.flow?.output ? { output: { ...r.flow.output, ...(r.flow.allow ? { allow: r.flow.allow } : {}) } } : {}),
  });
  const ended = (s: RunSummary): RunEnd => (s.status === 'done' ? { status: 'ok' } : s.status === 'interrupted' ? { status: 'interrupted' } : { status: 'failed', error: s.error ?? 'stopped' });

  /** Why the version cannot start a run here now, or null. */
  async function refusal(v: StoredVersion): Promise<string | null> {
    const can = runsHere(v, hasCode(v), await place());
    return can === 'ok' ? null : 'enclosure-lost';
  }

  /**
   * Its project's limits on this run (spec 6, «Los límites de un proyecto»), whoever made the routine: its
   * steps' models, web and connectors, and without the web no code this computer does not enclose.
   * Limits that cannot be told now refuse it.
   */
  async function beyondLimits(r: Routine, v: StoredVersion): Promise<string | null> {
    let held: HeldLimits | null;
    try { held = (await d.heldLimits?.(r.projectPath)) ?? null; } catch { return 'limits-unknown'; }
    if (!held) return null;
    const parsed = parseDefinition(v.files['flujo.json'] ?? '', new Map(Object.entries(v.files)));
    const codeLoose = !held.web && hasCode(v) && (await place()).coverage === 'none';
    return routineBeyond({ kind: 'flow', model: r.model ?? null, flow: parsed.ok ? parsed.definition : null }, held, { codeLoose, ...(d.canonModel ? { canon: d.canonModel } : {}) });
  }

  /** The clock or «Lanzar ahora» (Routines.start): its run, with the routine run's id, over the version kept. */
  async function runFlow(r: Routine, runId: string): Promise<RunEnd> {
    if (!d.records) return { status: 'failed', error: 'no-store' };
    if (!r.flow) return { status: 'failed', error: 'version-gone' };
    const v = await d.records.version(r.id, r.flow.version);
    if (!v) return { status: 'failed', error: 'version-gone' };
    const refused = await refusal(v);
    if (refused) return { status: 'failed', error: refused };
    const beyond = await beyondLimits(r, v);
    if (beyond) return { status: 'failed', error: beyond };
    if (hasCode(v) && !d.test?.ports) {
      // Downloaded the first time it is needed, as for a trial.
      try { await d.python.ensure(); } catch (e) { return { status: 'failed', error: `no-python: ${e instanceof Error ? e.message : String(e)}` }; }
    }
    try {
      return ended(await runner.start(await routineAt(r), { version: r.flow.version, trigger: 'routine', id: runId }));
    } catch (e) {
      return { status: 'failed', error: e instanceof FlowStoreError ? e.code : e instanceof Error ? e.message : String(e) };
    }
  }

  /**
   * A card with steps after it was decided: its routine's decided cases go on now, in a run that takes
   * nothing new (after the run going on, if there is one). One that cannot run here now (Rutinas off,
   * its box needed again, no Python) waits: the routine's next run takes them up first.
   */
  async function continueDecided(id: string): Promise<void> {
    if (!d.records || !d.modules.on('routines')) return;
    const r = d.routines().view().routines.find((x) => x.id === id && x.kind === 'flow');
    if (!r?.flow) return;
    // Each version whose cards were decided is asked whether it may run here (mayRun); the code of any of them needs Python.
    const v = await d.records.version(r.id, r.flow.version);
    try {
      if (v && hasCode(v) && !d.test?.ports) await d.python.ensure();
      await runner.continueDecided(await routineAt(r), r.flow.version);
    } catch (e) { console.error('flows: the decided cases did not go on now:', e instanceof Error ? e.message : String(e)); }
  }

  /**
   * At start: the runs a cut or a close left open go on where they were, without waiting for the
   * clock. One whose version may not run here now waits (its routine's run row says why), and the
   * routine's next run finishes it first. Rutinas off: nothing runs, and they wait for it.
   */
  let resuming: Promise<void> = Promise.resolve();
  function resumeAtStart(): Promise<void> {
    resuming = resumeNow();
    return resuming;
  }
  async function resumeNow(): Promise<void> {
    if (!d.records || !d.modules.on('routines')) return;
    // A store not made yet has no run left open, and reading it would make it (spec 6: no store
    // until a module needs one).
    if (d.storeMade && !(await d.storeMade())) return;
    const routines = d.routines();
    const waiting = new Map<string, string>();
    const flows = () => routines.view().routines.filter((r) => r.kind === 'flow');
    const summaries = await runner.resume(async (id, version) => {
      const r = flows().find((x) => x.id === id);
      if (!r) return null;
      const v = await d.records!.version(id, version);
      const refused = v ? await refusal(v) : null;
      if (refused) { waiting.set(id, refused); return 'later'; }
      return routineAt(r);
    });
    for (const s of summaries) await routines.endFlowRun(s.runId, ended(s));
    // A run row still going with no run going on: cut before its run was written, or waiting for its box.
    for (const r of flows()) {
      for (const run of r.runs) {
        if (run.status !== 'running' || runner.running(r.id)) continue;
        await routines.endFlowRun(run.id, { status: 'failed', error: waiting.get(r.id) ?? 'interrupted' });
      }
    }
  }

  const ownProposal = (pid: string): Proposal & { draft: { flujo: string } } => {
    const p = d.routines().proposal(pid);
    if (!p || p.draft.kind !== 'flow' || !p.draft.flujo) throw new HttpError(404, 'not-found');
    return p as Proposal & { draft: { flujo: string } };
  };
  const invalid = (errors: FlowError[]) => new HttpError(422, 'flow-invalid', { errors: errors.slice(0, 50) });

  /** The person's connectors in a project, for a card to say which tools only look up. */
  const describeIn = (project: string) => flowTools({ connectors: d.connectors ?? (() => null), project, caller: 'flow-card', ...(d.mail ? { mailDraft: 'describe-only' as const, mailAction: 'describe-only' as const, mailSend: 'describe-only' as const } : {}) }).describe;

  /** The card of a flow proposal, read now. */
  async function card(pid: string): Promise<FlowProposalView> {
    const p = ownProposal(pid);
    const read = await readDraft(p.cwd ?? p.projectPath, p.draft.flujo, p.draft.model ?? null, d.forbidden);
    if (!read.ok) throw invalid(read.errors);
    const old = p.draft.replaces ? d.routines().view().routines.find((r) => r.id === p.draft.replaces) : undefined;
    const replaced = old?.flow && d.records ? await d.records.version(old.id, old.flow.version) : null;
    const view = await proposalCard(publishDeps, {
      draft: read.draft, projectId: projectId(p.projectPath), place: await place(), replaced, describe: describeIn(p.projectPath),
      ...(p.flowPrint ? { proposedPrint: p.flowPrint } : {}), trying: trying.has(pid), answers: p.draft.answers,
    });
    const converts = p.draft.converts ? d.convertsOf?.(p.draft.converts) : null;
    return converts ? { ...view, converts } : view;
  }

  /**
   * «Nuevo flujo»: the flow the session in `cwd` is writing since `since`, drawn beside its chat. One
   * that passes the format, as its card will draw it; one that does not yet, what of it can be drawn.
   */
  async function sessionDraft(cwd: string, before: Record<string, number> | number): Promise<FlowDraftView> {
    const name = await writingFlow(cwd, before);
    if (!name) return { sketch: null };
    const read = await readDraft(cwd, name, null, d.forbidden).catch(() => null);
    if (read?.ok) {
      const def = read.draft.flow.definition;
      return { sketch: { flow: name, ready: true, steps: draftSteps(read.draft, d.serviceOf), noun: { one: def.casos.nombre.uno, many: def.casos.nombre.varios } } };
    }
    return { sketch: sketchOf(name, await flowText(cwd, name), await flowFilesNow(cwd, name)) };
  }

  /** «Crear» on a flow proposal: the copy kept is the one the card showed, accepted as this computer needs. */
  async function accept(pid: string, choice: z.infer<typeof AcceptChoiceSchema>): Promise<Routine> {
    const p = ownProposal(pid);
    if (!choice.flowPrint) throw new HttpError(400, 'flow-print');
    if (!d.records) throw new HttpError(503, 'no-store');
    const routine = p.draft.replaces ?? randomUUID();
    // What the person chose with the picker, checked against what the flow asks and against the disk, before anything is kept.
    const read = await readDraft(p.cwd ?? p.projectPath, p.draft.flujo, p.draft.model ?? null, d.forbidden);
    if (!read.ok) throw invalid(read.errors);
    const chosen = await checkChoice(read.draft.flow.definition, { inputs: choice.flowInputs, input: choice.flowInput, output: choice.flowOutput, limits: choice.flowLimits, move: choice.flowMove, writing: choice.flowWriting, allow: choice.flowAllow }, {
      forbidden: d.forbidden, deny: d.deny, ...(d.pickSystem ? { system: d.pickSystem } : {}),
    });
    if (!chosen.ok) throw new HttpError(400, chosen.code, { ...(chosen.reason ? { reason: chosen.reason } : {}), ...(chosen.entry ? { entry: chosen.entry } : {}) });
    let version: StoredVersion;
    try {
      version = await publishFlow(publishDeps, {
        cwd: p.cwd ?? p.projectPath, name: p.draft.flujo, routineModel: p.draft.model ?? null, expectedPrint: choice.flowPrint, expectedExamples: choice.examplesPrint ?? null,
        routine, scope: { kind: 'project', id: projectId(p.projectPath) }, place: await place(), confirmed: choice.confirm === true, by: d.principal.id,
        answers: p.draft.answers === 'user' ? 'user' : 'session',
      });
    } catch (e) {
      if (e instanceof FlowPublishError) {
        if (e.code === 'changed') throw new HttpError(409, 'flow-changed', { card: await card(pid) });
        if (e.code === 'invalid') throw invalid(e.errors);
        // Not installed: nothing kept. The word first (network, sha256, sdist, undeclared…) and the reason, for the card.
        if (e.code === 'libraries') throw new HttpError(409, 'flow-libraries', { reason: e.message.split(':')[0], message: e.message.slice(0, 400) });
        throw new HttpError(400, 'needs-confirmation');
      }
      if (e instanceof FlowStoreError && e.code === 'no-store') throw new HttpError(503, 'no-store');
      throw e;
    }
    let made: Routine;
    try {
      made = await d.routines().accept(pid, choice, {
        id: routine,
        flow: { name: version.name, version: version.fingerprint, ...(chosen.inputs ? { inputs: chosen.inputs } : {}), ...(chosen.output ? { output: chosen.output } : {}), ...(chosen.allow ? { allow: chosen.allow } : {}) },
      });
    } catch (e) {
      // Not created: its version goes with it (a change keeps its routine's own, which a run names or which is its version now).
      if (!p.draft.replaces) await d.records.trimVersions(routine, '').catch(() => {});
      throw e;
    }
    await d.records.trimVersions(routine, version.fingerprint).catch((e: unknown) => console.error('flows: old versions not trimmed:', e));
    // «Pasarla a pasos»: the AI routine it takes the place of is paused now, never before, and never
    // removed: «Deshacer» resumes it. One already paused, or gone, or not an AI routine, stays as it is.
    const old = p.draft.converts ? d.routines().view().routines.find((r) => r.id === p.draft.converts && r.kind === 'ai' && !r.paused) : undefined;
    if (old) await d.routines().update(old.id, { paused: true }).catch((e: unknown) => console.error('flows: the routine turned into steps was not paused:', e));
    d.sessions()?.note(p.sessionId, { type: 'proposal-done', id: pid, outcome: 'created' });
    return made;
  }

  /**
   * «Probar» on the card: the proposal's session runs its examples as try_flow does (its doors, its
   * card, its record). With that session closed or gone nothing would run: said now (`session-closed`),
   * never a card left waiting for a trial that does not come. It tries with the brakes and tops the
   * card has now (what the person sees is what is tried), the brake of another index among them.
   */
  function tryProposal(pid: string, sent: Pick<z.infer<typeof AcceptChoiceSchema>, 'flowLimits' | 'flowAllow'> = {}): void {
    const p = ownProposal(pid);
    const allow: OutputAllow = {};
    for (const k of ['anyFormula', 'runnable', 'noTops'] as const) if (sent.flowAllow?.[k]) allow[k] = true;
    const card: CardTrial = { ...(Object.keys(allow).length ? { allow } : {}), ...(sent.flowLimits ? { limits: sent.flowLimits } : {}), ...(sent.flowAllow?.otherIndex ? { otherIndex: true } : {}) };
    const tool = d.tryFlow()?.(p.sessionId, card);
    if (!tool) throw new HttpError(409, 'try-unavailable');
    if (d.sessions()?.view(p.sessionId)?.summary.status !== 'open') throw new HttpError(409, 'session-closed');
    if (trying.has(pid)) throw new HttpError(409, 'busy');
    trying.add(pid);
    void Promise.resolve(tool.run({ flow: p.draft.flujo, ...(p.draft.model ? { model: p.draft.model } : {}) }))
      .catch((e: unknown) => console.error('flows: «Probar» failed:', e))
      .finally(() => trying.delete(pid));
  }

  const ownFlow = (id: string): Routine & { flow: { name: string; version: string } } => {
    const r = d.routines().view().routines.find((x) => x.id === id);
    if (!r || r.kind !== 'flow' || !r.flow) throw new HttpError(404, 'not-found');
    return r as Routine & { flow: { name: string; version: string } };
  };

  /** «Qué hace» of a flow routine: its stored copy, how it was accepted, whether it runs here, and whether the draft moved on. */
  async function routineView(id: string): Promise<FlowRoutineView> {
    const r = ownFlow(id);
    if (!d.records) throw new HttpError(503, 'no-store');
    const v = await d.records.version(r.id, r.flow.version);
    if (!v) throw new HttpError(404, 'version-gone');
    const read = await readDraft(r.projectPath, r.flow.name, r.model ?? null, d.forbidden).catch(() => null);
    const view = await routineCard(publishDeps, { version: v, projectId: projectId(r.projectPath), place: await place(), describe: describeIn(r.projectPath), draft: read?.ok ? read.draft : null, model: r.model ?? null, chosen: { from: r.flow.inputs ?? (r.flow.input ? { entrada: r.flow.input } : undefined), to: r.flow.output, allow: r.flow.allow } });
    if (!view) throw new HttpError(404, 'version-gone');
    return view;
  }

  /**
   * «Cambiar» in «Qué hace»: what the person chose with the picker, checked against what its stored
   * version asks and against the disk as «Crear» checks it (same codes), and kept only when all of it
   * passes. The version, its acceptance and its box do not change: the flow is the same, only its
   * places. A run going on keeps what it already read; the next one reads the new places.
   */
  async function choose(id: string, choice: Pick<z.infer<typeof AcceptChoiceSchema>, 'flowInputs' | 'flowInput' | 'flowOutput' | 'flowLimits' | 'flowMove' | 'flowWriting' | 'flowAllow'>): Promise<FlowRoutineView> {
    const r = ownFlow(id);
    if (!d.records) throw new HttpError(503, 'no-store');
    const v = await d.records.version(r.id, r.flow.version);
    if (!v) throw new HttpError(404, 'version-gone');
    const files = new Map(Object.entries(v.files));
    const parsed = parseDefinition(files.get('flujo.json') ?? '', files);
    if (!parsed.ok) throw invalid(parsed.errors);
    const chosen = await checkChoice(parsed.definition, { inputs: choice.flowInputs, input: choice.flowInput, output: choice.flowOutput, limits: choice.flowLimits, move: choice.flowMove, writing: choice.flowWriting, allow: choice.flowAllow }, {
      forbidden: d.forbidden, deny: d.deny, ...(d.pickSystem ? { system: d.pickSystem } : {}),
    });
    if (!chosen.ok) throw new HttpError(400, chosen.code, { ...(chosen.reason ? { reason: chosen.reason } : {}), ...(chosen.entry ? { entry: chosen.entry } : {}) });
    const { input: _old, inputs: _inputs, output: _output, allow: _allow, ...flow } = r.flow as NonNullable<Routine['flow']>;
    await d.routines().update(r.id, { flow: { ...flow, ...(chosen.inputs ? { inputs: chosen.inputs } : {}), ...(chosen.output ? { output: chosen.output } : {}), ...(chosen.allow ? { allow: chosen.allow } : {}) } });
    try { await d.audit({ at: Date.now(), principal: d.principal.id, action: 'flow.chosen', detail: `routine=${r.id} version=${r.flow.version}${chosen.output?.move ? ' move' : ''}${allowWords(chosen.allow)}` }); } catch { /* the sink says it in its own log */ }
    return routineView(id);
  }

  /**
   * The model of one AI step, chosen on its card (plan of Flujos, tanda 3): `modelo` written on that
   * step of the version's flujo.json, or taken out («Por defecto»). Checked whole before anything is
   * kept, as «Cambiar»: the step exists and is an AI one, and the reference is a model's. The new
   * version keeps the acceptance of the one it comes from; nothing else changes.
   */
  async function setStepModel(id: string, stepId: string, model: string | null): Promise<FlowRoutineView> {
    const r = ownFlow(id);
    if (!d.records) throw new HttpError(503, 'no-store');
    if (model !== null && !validModelRef(model)) throw new HttpError(400, 'bad-model');
    const v = await d.records.version(r.id, r.flow.version);
    if (!v) throw new HttpError(404, 'version-gone');
    let next: StoredVersion;
    try {
      next = withStepModel(v, stepId, model, { routineModel: r.model ?? null, by: d.principal.id, at: Date.now() });
    } catch (e) {
      if (e instanceof FlowStoreError) throw new HttpError(404, 'not-found');
      if (e instanceof FlowPublishError) throw invalid(e.errors);
      throw e;
    }
    if (next.fingerprint !== v.fingerprint) {
      await d.records.saveVersion(next, { kind: 'project', id: projectId(r.projectPath) });
      // Only the version changes: the places the person chose, their tops, «mover» and the brakes stay
      // as they were (update writes the whole `flow`, so it goes back whole, with the new version).
      await d.routines().update(r.id, { flow: { ...r.flow, version: next.fingerprint } });
      await d.records.trimVersions(r.id, next.fingerprint).catch((e: unknown) => console.error('flows: old versions not trimmed:', e));
      try { await d.audit({ at: next.acceptedAt, principal: d.principal.id, action: 'flow.step-model', detail: `routine=${r.id} version=${next.fingerprint} step=${stepId} model=${model ?? 'default'}` }); } catch { /* the sink says it in its own log */ }
    }
    return routineView(id);
  }

  /** The box again, for this computer (its enclosure was lost, or the data came from another one): the version it names. */
  async function confirm(id: string, print: string): Promise<void> {
    const r = ownFlow(id);
    if (!d.records) throw new HttpError(503, 'no-store');
    if (r.flow.version !== print) throw new HttpError(409, 'flow-changed');
    const v = await d.records.version(r.id, r.flow.version);
    if (!v) throw new HttpError(404, 'version-gone');
    // Enclosed fully here it always is, whatever was ticked: nothing changes. Else one more acceptance, the earlier ones kept.
    await confirmFlow(publishDeps, { version: v, hasCode: hasCode(v), scope: { kind: 'project', id: projectId(r.projectPath) }, place: await place(), by: d.principal.id });
  }

  /**
   * «Volver a esta versión» on a run: a version this routine kept, back at its file inside the folder
   * chosen now; the file there is kept first (`kept`, when it was the person's). `gone`: no longer kept.
   */
  async function restoreVersion(id: string, versionId: string): Promise<{ path: string; same?: true; kept?: string }> {
    const r = ownFlow(id);
    const scope = { kind: 'project' as const, id: projectId(r.projectPath) };
    const kept = keptOf(r.id, scope);
    if (!kept || !d.records) throw new HttpError(503, 'no-store');
    const done = await restoreKept({
      id: versionId, kept, ledger: new StoreLedger(d.records, { routine: r.id, scope }), dest: r.flow.output ?? null,
      forbidden: d.forbidden, deny: d.deny, ...(d.pickSystem ? { system: d.pickSystem } : {}),
    });
    if (!done.ok) throw new HttpError(done.code === 'gone' ? 404 : 409, `version-${done.code}`);
    try { await d.audit({ at: Date.now(), principal: d.principal.id, action: 'flow.version-restored', detail: `routine=${r.id} version=${versionId}` }); } catch { /* the sink says it in its own log */ }
    const { ok: _ok, ...rest } = done;
    return rest;
  }

  /** Once a day: the versions past their days, of every routine that has them (one that no longer runs too). */
  async function sweepKept(): Promise<void> {
    if (!d.records || !keptBytes) return;
    for (const x of await keptRoutines(d.records)) await keptOf(x.routine, x.scope)?.sweep();
  }

  /** «Memoria del flujo» of Ajustes: what it keeps now, empty until an end step writes it. */
  function memoryOf(r: Routine): FlowMemory {
    if (!d.records) throw new HttpError(503, 'no-store');
    return new FlowMemory(d.records, { routine: r.id, scope: { kind: 'project', id: projectId(r.projectPath) } });
  }
  async function memoryView(id: string): Promise<FlowMemoryView> { return memoryOf(ownFlow(id)).view(); }
  async function memoryReset(id: string): Promise<FlowMemoryView> {
    const r = ownFlow(id);
    const memory = memoryOf(r);
    await memory.reset();
    try { await d.audit({ at: Date.now(), principal: d.principal.id, action: 'flow.memory', detail: `routine=${r.id} reset` }); } catch { /* the sink says it in its own log */ }
    return memory.view();
  }
  async function memoryBack(id: string): Promise<FlowMemoryView> {
    const r = ownFlow(id);
    const memory = memoryOf(r);
    if (!(await memory.back())) throw new HttpError(409, 'no-memory');
    try { await d.audit({ at: Date.now(), principal: d.principal.id, action: 'flow.memory', detail: `routine=${r.id} back` }); } catch { /* the sink says it in its own log */ }
    return memory.view();
  }

  const isFlow = (id: string) => d.routines().view().routines.some((r) => r.id === id && r.kind === 'flow');
  return {
    runFlow, resumeAtStart, continueDecided, card, accept, tryProposal, routineView, confirm, choose, setStepModel, restoreVersion, sweepKept, sessionDraft, flowsNow,
    memory: memoryView, memoryReset, memoryBack,
    /** This computer's enclosure and the flow publishing pieces, for the included flows (wiring/included-flows.ts). */
    place, publishDeps,
    /** The cases of a flow routine waiting for the person: «Eliminar» says how many first. */
    waiting: async (id: string) => (d.records && isFlow(id) ? d.cards.waitingCount(id) : 0),
    /** Deleted: its run stops and its waiting cards close as «rutina borrada»; how many. */
    removed: async (id: string, wasFlow: boolean) => {
      // Its «puede enviar» goes with it: a restored routine asks for it again.
      if (wasFlow) await d.mail?.routineSend.forget(id).catch((e: unknown) => console.error('mail routine send:', e));
      if (!wasFlow || !d.records) return 0;
      await runner.stop(id);
      return d.cards.routineDeleted(id);
    },
    restored: async (id: string) => (d.records && isFlow(id) ? d.cards.routineRestored(id) : 0),
    /** The draft a session proposes: read once, and its fingerprint then, or the errors to tell it. */
    check: async (cwd: string, name: string, model: string | null) => {
      const read = await readDraft(cwd, name, model, d.forbidden);
      return read.ok ? { print: read.draft.print } : { errors: read.errors };
    },
    /** Battuta is closing: no case starts any more, and the runs going on stay open for the next start. */
    close: async (waitMs = 5_000) => {
      closing.abort();
      await Promise.race([Promise.all([runner.idle(), resuming.catch(() => {})]), new Promise((r) => setTimeout(r, waitMs).unref?.())]);
    },
    runner,
  };
}
