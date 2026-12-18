import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { INCLUDED_FLOWS, flowSchedule, type IncludedFlow } from '../kit/flows.ts';
import {
  FlowPublishError, FlowStoreError, IncludedFlowError, includedFlowOr, acceptanceHere, checkChoice, examplesSummary, includedPrint,
  KIT_FLOWS, kitExamplesOf, proposalCard, projectPathErrors, publishFlow, readDraft, readIncludedFiles, resolveIncluded, resolvedModels,
  type Draft, type FlowRecords, type PlaceNow, type PublishDeps, type StoredVersion,
} from '../core/flows/index.ts';
import { entryKind } from '../system/flow-files.ts';
import { realPathNow } from '../system/fsinfo.ts';
import { isFlowDemo, markFlowDemo, removeFlowFolder, writeDemoCases, writeFlowFolder } from '../system/flow-included.ts';
import { projectId, type Projects } from '../core/projects.ts';
import type { ProjectView } from '../shared/api/projects.ts';
import { RunGoing, type Routine } from '../core/routines.ts';
import type { ProjectDelete } from '../core/project-delete.ts';
import type { Routines } from '../core/routines.ts';
import type { AssistantId } from '../shared/assistants.ts';
import type { ForbiddenRoots } from '../system/changed-files.ts';
import type { IncludedFlowCardView, IncludedFlowChoice, IncludedFlowDemoView, IncludedFlowUse, IncludedFlowView } from '../shared/api/included-flows.ts';
import type { FlowCardEnclosure } from '../shared/api/flow-proposal.ts';

/**
 * «Incluidos en Battuta» in Flujos (plan of Flujos, C4): the kit's flow becomes a routine of the
 * person's project with what enters and where it leaves chosen with their own picker («Usar»), or
 * runs for real over a few invented files in a demo project of Battuta's own («Ver cómo funciona»).
 * The flow is kept exactly as any other flow's card keeps it: the draft is written, read once by
 * `readDraft` and published with the fingerprints the card showed, so «Crear» refuses a flow that
 * changed between the card and the click.
 *
 * What enters is the person's: their invoices' folder and their orders file, anywhere permitted,
 * never inside their project unless they want it there. The demo's own are Battuta's, inside
 * `<home>/Battuta/ejemplo-facturas`, marked with FLOW_DEMO_MARK so only that folder is ever deleted.
 */

/** The demo project's folder: the same name in every language, as Mi Espacio and the office demo. */
const DEMO_FOLDER = 'ejemplo-facturas';

export interface IncludedFlowsDeps {
  projects: Pick<Projects, 'scan' | 'create' | 'add'>;
  projectDelete: Pick<ProjectDelete, 'plan' | 'delete'>;
  routines: () => Routines;
  records: FlowRecords | null;
  /** The enclosure and publishing pieces of the flows (wiring/flow-routines.ts). */
  flow: { place: () => Promise<PlaceNow>; publishDeps: PublishDeps };
  forbidden: string[] | ForbiddenRoots;
  /** Battuta's own folders and, on a server, its system folders: never what a run reads or where it leaves files. */
  deny: readonly string[];
  system?: (real: string) => Promise<boolean>;
  /** Only one person uses this Battuta: false where a code step runs only enclosed fully. */
  onePerson: boolean;
  assistant: () => AssistantId | undefined;
  modelOf: (assistant: AssistantId) => string | undefined;
  /** Why that assistant and that model do not go together here (a provider it does not serve), or null. */
  fits: (assistant: AssistantId, model: string) => string | null;
  /** The flow's name in the person's language (the routine's). */
  title: (id: string) => string;
  /** The demo project's name in the person's language. */
  demoName: () => string;
  /** Where Battuta's own projects go: next to Mi Espacio, never inside a person's project. */
  demoParent: string;
  principal: { id: string };
  /** A demo routine's waiting cards close with it (wiring/flow-routines.ts). */
  flowRemoved: (routineId: string, wasFlow: boolean) => Promise<number>;
}

const draftDir = (root: string, name: string) => join(root, '.battuta-project', 'flujos', name);

export function mountIncludedFlows(d: IncludedFlowsDeps) {
  /** The project of the form: one of this person's, there and not taken out. */
  async function projectOf(path: string): Promise<ProjectView> {
    const p = (await d.projects.scan()).find((x) => x.path === path && x.exists && !x.deleted && !x.hidden);
    if (!p) throw new IncludedFlowError('no-project', `«${path}» is not one of this person's projects`);
    return p;
  }

  /** The assistant of the moment and its default model: without both, an AI step has no model. */
  function modelNow(): string | null {
    const assistant = d.assistant();
    const model = assistant ? d.modelOf(assistant) ?? null : null;
    if (!assistant || !model || d.fits(assistant, model)) return null;
    return model;
  }

  const enclosureOf = (place: PlaceNow): FlowCardEnclosure => {
    const how = acceptanceHere({ coverage: place.coverage, hasCode: true, confirmed: false });
    return {
      hasCode: true, coverage: place.coverage, needsConfirmation: how === 'needs-confirmation',
      ...(how === 'needs-confirmation' && !d.onePerson ? { shared: true } : {}),
      ...(place.install ? { install: place.install } : {}),
    };
  };

  /** The card of the included flow, as the form shows it before «Crear». */
  async function cardOf(f: IncludedFlow, choice: IncludedFlowChoice, model: string | null): Promise<{ view: IncludedFlowCardView; draft: Draft; files: ReadonlyMap<string, string> }> {
    const root = (await projectOf(choice.projectPath)).path;
    // The places of the project are checked by its real path, as `loadFlow` does: a system's temporary
    // folder is a link on a Mac, and a draft under it must not read as outside the project.
    const real = await realPathNow(root);
    if (!real) throw new IncludedFlowError('no-project', `«${root}» is not there`);
    const resolved = resolveIncluded(f, await readIncludedFiles(f));
    if (!resolved.ok) throw new IncludedFlowError('invalid', 'the included flow is not valid', resolved.errors);
    const errors = await projectPathErrors(real, resolved.definition, d.forbidden);
    if (errors.length) throw new IncludedFlowError('invalid', 'a place is not one the flow may use', errors);
    const models = resolvedModels(resolved.definition, model);
    const print = includedPrint(resolved.files, new Map(Object.entries(models)));
    const draft: Draft = {
      flow: { name: f.name, projectRoot: root, dir: draftDir(root, f.name), definition: resolved.definition, files: resolved.files },
      models, print, examples: null, examplesProblem: null,
    };
    const card = await proposalCard(d.flow.publishDeps, { draft, projectId: projectId(root), place: await d.flow.place() });
    return { view: { card }, draft, files: resolved.files };
  }

  /** The demo project, by how `demoParent` is spelt and by its real one (a temporary folder is a link). */
  async function findDemo(): Promise<ProjectView | null> {
    const spellings = [join(d.demoParent, DEMO_FOLDER)];
    const real = await realPathNow(d.demoParent);
    if (real) spellings.push(join(real, DEMO_FOLDER));
    return (await d.projects.scan()).find((p) => p.exists && !p.deleted && spellings.includes(p.path)) ?? null;
  }

  async function list(): Promise<IncludedFlowView[]> {
    const place = await d.flow.place();
    const routines = d.routines().view().routines;
    const demoProject = await findDemo();
    return INCLUDED_FLOWS.map((f) => {
      const demo = demoProject ? routines.find((r) => r.kind === 'flow' && r.flow?.name === f.name && r.projectPath === demoProject.path) : undefined;
      return {
        id: f.id, name: f.name, time: f.time,
        demo: demo ? { routineId: demo.id, projectId: projectId(demo.projectPath) } : null,
        enclosure: enclosureOf(place),
      };
    });
  }

  async function card(id: string, choice: IncludedFlowChoice): Promise<IncludedFlowCardView> {
    const f = includedFlowOr(id);
    return (await cardOf(f, choice, modelNow())).view;
  }

  /** «Crear»: the flow's own files, what the person chose and the card's fingerprints. */
  async function use(id: string, body: IncludedFlowUse): Promise<{ routineId: string; projectId: string }> {
    const f = includedFlowOr(id);
    const schedule = flowSchedule(f, body.time);
    if (!schedule) throw new IncludedFlowError('invalid', 'the time is not one', [{ rule: 'schedule', at: 'time', message: 'HH:MM, 24 hours' }]);
    const model = modelNow();
    if (!model) throw new IncludedFlowError('no-assistant', 'no assistant is ready');
    const { draft, files } = await cardOf(f, body, model);
    if (body.flowPrint !== draft.print) throw new IncludedFlowError('changed', 'the flow changed while the card was open');
    const chosen = await checkChoice(draft.flow.definition, { inputs: body.inputs, output: body.output }, {
      forbidden: d.forbidden, deny: d.deny, ...(d.system ? { system: d.system } : {}),
    });
    if (!chosen.ok) throw new IncludedFlowError(chosen.code, chosen.reason ?? chosen.code, [], { ...(chosen.reason ? { reason: chosen.reason } : {}), ...(chosen.entry ? { entry: chosen.entry } : {}) });
    const root = draft.flow.projectRoot;
    const routine = randomUUID();
    let version: StoredVersion | null = null;
    const wrote = await writeFlowFolder(root, f.name, files);
    if (wrote === 'exists') throw new IncludedFlowError('exists', `«${f.name}» is already a flow of that project`);
    try {
      const read = await readDraft(root, f.name, model, d.forbidden);
      if (!read.ok) throw new IncludedFlowError('invalid', 'the written flow is not valid', read.errors);
      version = await publishFlow(d.flow.publishDeps, {
        cwd: root, name: f.name, routineModel: model, expectedPrint: draft.print, expectedExamples: null,
        routine, scope: { kind: 'project', id: projectId(root) }, place: await d.flow.place(), confirmed: body.confirm === true, by: d.principal.id,
      });
      // The version and the routine it runs are kept under the same id: a run finds it by that one.
      const made = await d.routines().add({
        name: d.title(f.id), projectPath: root, kind: 'flow', schedule,
        flow: { name: version.name, version: version.fingerprint, inputs: chosen.inputs ?? {}, ...(chosen.output ? { output: chosen.output } : {}) },
        missed: 'once', notify: 'files',
      }, routine);
      await d.records?.trimVersions(routine, version.fingerprint).catch((e: unknown) => console.error('flows: old versions not trimmed:', e));
      return { routineId: made.id, projectId: projectId(root) };
    } catch (e) {
      // The draft was made a moment ago by this call: nothing of it is the person's, and a retry must
      // find the way free. A version kept goes with it.
      await removeFlowFolder(root, f.name).catch(() => {});
      if (version) await d.records?.trimVersions(routine, '').catch(() => {});
      throw publishError(e);
    }
  }

  /** The demo project, made by Battuta and marked: never a folder of the person's with that name. */
  async function demoProject(): Promise<ProjectView> {
    const found = await findDemo();
    if (found) {
      if (!(await isFlowDemo(found.path))) throw new IncludedFlowError('exists', 'there is a folder of that name that Battuta did not make');
      return found;
    }
    const root = join(d.demoParent, DEMO_FOLDER);
    if ((await entryKind(root)) !== 'missing') {
      if (!(await isFlowDemo(root))) throw new IncludedFlowError('exists', 'there is a folder of that name that Battuta did not make');
      return d.projects.add(root);
    }
    const { project } = await d.projects.create(d.demoName(), { parent: d.demoParent, ensureParent: true, folder: DEMO_FOLDER });
    await markFlowDemo(project.path);
    return project;
  }

  /** «Ver cómo funciona»: the demo project, its flow and its invented files, and a real run over them. */
  async function demo(id: string, confirm: boolean): Promise<IncludedFlowDemoView> {
    const f = includedFlowOr(id);
    const model = modelNow();
    if (!model) throw new IncludedFlowError('no-assistant', 'no assistant is ready');
    const place = await d.flow.place();
    const how = acceptanceHere({ coverage: place.coverage, hasCode: true, confirmed: confirm });
    if (how === 'needs-confirmation') throw new IncludedFlowError('needs-confirmation', 'this computer asks for the box before the code steps run');
    const project = await demoProject();
    // The flow is written once: an example left from an earlier demo is used as it is, and nothing of
    // it is rewritten under the person's back.
    if ((await entryKind(draftDir(project.path, f.name))) === 'missing') {
      const resolved = resolveIncluded(f, await readIncludedFiles(f));
      if (!resolved.ok) throw new IncludedFlowError('invalid', 'the included flow is not valid', resolved.errors);
      await writeFlowFolder(project.path, f.name, resolved.files, kitExamplesOf(f));
    }
    const read = await readDraft(project.path, f.name, model, d.forbidden);
    if (!read.ok) throw new IncludedFlowError('invalid', 'the included flow is not valid', read.errors);
    // The demo's own places: Battuta's, inside its own project, never the person's.
    const places = await writeDemoCases(join(KIT_FLOWS, f.kit), project.path, read.draft.flow.definition.entradas);
    const chosen = await checkChoice(read.draft.flow.definition, { inputs: places.inputs, output: places.output }, {
      forbidden: d.forbidden, deny: d.deny, ...(d.system ? { system: d.system } : {}),
    });
    if (!chosen.ok) throw new IncludedFlowError(chosen.code, `the demo's places are not valid: ${chosen.reason ?? chosen.code}`, [], { ...(chosen.reason ? { reason: chosen.reason } : {}) });
    const examples = read.draft.examples ? examplesSummary(read.draft.examples).print : null;
    let routine: Routine | undefined = d.routines().view().routines.find((r) => r.projectPath === project.path && r.kind === 'flow' && r.flow?.name === f.name);
    const kept = routine && d.records ? await d.records.version(routine.id, routine.flow!.version) : null;
    if (!kept) {
      // The version and the routine it runs are kept under the same id: a run finds it by that one.
      const id = routine?.id ?? randomUUID();
      const version = await publishFlow(d.flow.publishDeps, {
        cwd: project.path, name: f.name, routineModel: model, expectedPrint: read.draft.print, expectedExamples: examples,
        routine: id, scope: { kind: 'project', id: projectId(project.path) }, place,
        confirmed: confirm, by: d.principal.id,
      }).catch((e: unknown) => { throw publishError(e); });
      const flow = { name: version.name, version: version.fingerprint, inputs: chosen.inputs ?? {}, ...(chosen.output ? { output: chosen.output } : {}) };
      if (routine) await d.routines().update(routine.id, { flow });
      else {
        routine = await d.routines().add({
          name: d.title(f.id), projectPath: project.path, kind: 'flow', schedule: flowSchedule(f, f.time)!,
          flow, missed: 'once', notify: 'files', paused: true,
        }, id);
      }
    } else if (routine) {
      // What the demo chooses now is Battuta's, and the project stays the same: kept with its routine.
      await d.routines().update(routine.id, {
        flow: { name: routine.flow!.name, version: routine.flow!.version, inputs: chosen.inputs ?? {}, ...(chosen.output ? { output: chosen.output } : {}) },
      });
    }
    let runId: string;
    try {
      runId = (await d.routines().runNow(routine!.id)).id;
    } catch (e) {
      if (!(e instanceof RunGoing)) throw e;
      runId = e.run.id;
    }
    return { routineId: routine!.id, projectId: projectId(project.path), runId };
  }

  /** «Borrar el ejemplo»: its routine and its waiting cards, then its folder to the trash, as a project. */
  async function removeDemo(id: string): Promise<void> {
    includedFlowOr(id);
    const project = await findDemo();
    if (!project || !(await isFlowDemo(project.path))) throw new IncludedFlowError('not-demo', 'there is no demo of this flow');
    const routine = d.routines().view().routines.find((r) => r.projectPath === project.path);
    if (routine) {
      await d.routines().remove(routine.id);
      await d.flowRemoved(routine.id, routine.kind === 'flow');
    }
    const plan = await d.projectDelete.plan(project.id);
    if (plan.refused) throw new IncludedFlowError('not-demo', `the demo project cannot be deleted: ${plan.refused}`);
    await d.projectDelete.delete(project.id, project.name, plan.fingerprint);
  }

  /** The flow's own refusals, in the values the route answers with (the card again when it changed). */
  function publishError(e: unknown): unknown {
    if (e instanceof IncludedFlowError) return e;
    if (e instanceof FlowPublishError) {
      if (e.code === 'needs-confirmation') return new IncludedFlowError('needs-confirmation', 'the box is needed');
      if (e.code === 'changed') return new IncludedFlowError('changed', 'the flow changed while the card was open');
      return new IncludedFlowError('invalid', 'the flow is not valid', e.errors);
    }
    if (e instanceof FlowStoreError && e.code === 'no-store') return e;
    return e;
  }

  return { list, card, use, demo, removeDemo, demoRoot: () => join(d.demoParent, DEMO_FOLDER) };
}

/** The demo project's folder, for its tests. */
export const flowDemoFolder = DEMO_FOLDER;
