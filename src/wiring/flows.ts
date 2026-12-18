import { codeStepRunner, FlowCards, FlowRecords, FlowRegister, proveEnclosure, trialSpace, tryFlowTool, FlowTrials, type FlowLibraries, type FlowSteps, type TryFlowDeps } from '../core/flows/index.ts';
import { projectId } from '../core/projects.ts';
import { mainCheckout } from '../system/git.ts';
import { repoTrusted, type RepoTrustSource } from '../system/repo-runners.ts';
import { makeT, type Lang } from '../shared/i18n/t.ts';
import { isTrialSummary } from '../shared/automation-place.ts';
import type { Access } from '../core/access.ts';
import type { DataStore } from '../core/data-store.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { PythonRuntime } from '../system/python/index.ts';
import type { Enclosure } from '../system/enclose.ts';
import { pythonLibraries, stepEnclosure } from './python.ts';
import type { Principal, Tenancy } from '../core/tenancy.ts';
import type { Connectors } from '../core/connectors.ts';
import { flowTools } from './flow-tools.ts';
import type { HeldLimits } from '../shared/session-limits.ts';

export interface FlowsDeps {
  dataStore: DataStore | null;
  principal: Principal;
  tenancy: Tenancy;
  /**
   * The events of this core, which belongs to one person: a run that leaves a card waiting, a
   * decision and a routine's cards closing or opening say so, so «Te toca» reads them without a reload.
   */
  publish?: (type: string, data: unknown) => void;
}

/**
 * Flows' saved state (spec 6, «El estado guardado de un flujo»): the person's `flow.*` spaces and
 * the cards of «Te toca», with each decision audited through the same sink as Correo. Without a
 * data store there are none, and their routes say so (503). The run, its clock and its start-up
 * resume come with the routine of type `flow`.
 */
export function createFlows(d: FlowsDeps) {
  const cardsChanged = () => d.publish?.('flow-cards', {});
  const flowRecords = d.dataStore ? new FlowRecords(d.dataStore, { id: d.principal.id, name: d.principal.name }, cardsChanged) : null;
  // A click with steps after it: the routine goes on with them (the flow routines are made later, and set it).
  let decided: (routine: string) => void = () => {};
  const flowCards = new FlowCards({ records: flowRecords, audit: (e) => d.tenancy.audit.record(e), decided: (routine) => decided(routine), changed: cardsChanged });
  const flowRegister = flowRecords ? new FlowRegister(flowRecords) : null;
  return { flowRecords, flowCards, flowRegister, onDecided: (fn: (routine: string) => void) => { decided = fn; } };
}

export interface FlowsWiringDeps {
  forbidden: string[];
  /** Folders a step never reads even under a path of the system's: Battuta's data and server folders. */
  deny: string[];
  access: Pick<Access, 'decide' | 'actor' | 'trusted'>;
  python: Pick<PythonRuntime, 'ensure' | 'status' | 'use'>;
  /** The routines' own check of a place (wiring/routines.ts, routinePlaceForbidden). */
  placeForbidden: (path: string) => Promise<boolean>;
  repoTrust: RepoTrustSource;
  getSessions: () => SessionManager | null;
  questions: TryFlowDeps['questions'];
  exporter: TryFlowDeps['exporter'];
  dataStore: DataStore | null;
  principal: { id: string; name: string };
  lang: () => Lang;
  closing: () => boolean;
  /** Only one person uses this Battuta (no multi-user layer). */
  onePerson: boolean;
  /** The person's connectors, for a trial's `conector` steps and the tools of its AI steps. */
  connectors?: () => Connectors | null;
  /** «Los flujos pueden llegar a la red privada» (`flowsPrivateNetworks`), read at each step: Ajustes changes it in place. */
  privateNetwork: () => boolean;
  /** The limits a project holds its sessions to (null: none); throws when they cannot be told. */
  heldLimits?: (projectPath: string) => Promise<HeldLimits | null>;
  /** A model reference as the one that answers, to compare it with the limits. */
  canonModel?: (ref: string) => string;
}

/**
 * The code steps of a trial (plan of Flujos, P7 on P4): piece P4's step (codeStepRunner) with no
 * ledger, so it checks everything a run checks and writes nothing in the project, under this
 * computer's enclosure, proved with Battuta's Python (the proof Estado shows).
 */
export function flowSteps(d: {
  python: Pick<PythonRuntime, 'ensure' | 'status' | 'use'>;
  enclosure: () => Promise<Enclosure>;
  forbidden: string[];
  deny: string[];
  /** Tests: where the work folders go (default the system's temporary folder). */
  workBase?: string;
  /** Several people share this Battuta: the person asked before a trial runs loose is told it is for everyone. */
  shared?: boolean;
  /** The flows' Python libraries; null: none can be installed here. */
  libraries?: FlowLibraries | null;
  /** The setting «Los flujos pueden llegar a la red privada»; absent: off. */
  privateNetwork?: () => boolean;
}): FlowSteps {
  const lib = d.libraries ?? null;
  return {
    ...(d.shared ? { shared: true } : {}),
    ...(d.privateNetwork ? { privateNetwork: d.privateNetwork } : {}),
    coverage: async () => {
      const e = await d.enclosure();
      const s = d.python.status();
      return s.state === 'ready' ? (await proveEnclosure(e, s.path)).coverage : 'none';
    },
    ready: async (signal) => {
      // Downloaded the first time it is needed; a stopped turn stops waiting for it, never another's download.
      await Promise.race([d.python.ensure(), new Promise<never>((_, reject) => {
        if (signal.aborted) reject(new Error('stopped'));
        signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true });
      })]);
    },
    // A trial's own space, by what it installs: never an accepted version's.
    ...(lib ? {
      install: async (libs, signal) => {
        if (!lib.platform) throw new Error('platform: Battuta\'s Python has no package for this system');
        const installed = await lib.install(libs, trialSpace(libs, lib.platform), signal);
        return () => lib.site(installed);
      },
    } satisfies Pick<FlowSteps, 'install'> : {}),
    runner: ({ accepted, held, signal, libraries, brakes }) => async (req) => codeStepRunner({
      python: d.python, enclosure: await d.enclosure(), accepted, forbidden: d.forbidden, deny: d.deny, outputs: null, held, signal, libraries, ...(brakes ? { brakes } : {}),
      ...(d.privateNetwork ? { privateNetwork: d.privateNetwork } : {}),
      ...(d.workBase ? { workBase: d.workBase } : {}),
    })(req),
  };
}

/** The flows' wiring that exists today: `try_flow` for the sessions (plan of Flujos, P7). */
export async function mountFlows(d: FlowsWiringDeps) {
  const steps = flowSteps({ python: d.python, enclosure: stepEnclosure(d.python).enclosure, forbidden: d.forbidden, deny: d.deny, shared: !d.onePerson, libraries: pythonLibraries(d.python), privateNetwork: d.privateNetwork });
  const tryFlow = tryFlowTool({
    session: (id) => {
      const s = d.getSessions()?.view(id)?.summary;
      if (!s) return null;
      return {
        cwd: s.cwd, projectId: projectId(s.projectPath), assistant: s.assistant, permissionMode: s.permissionMode, modelRef: s.modelRef,
        open: s.status === 'open', automated: s.origin === 'routine' || !!s.routineId || isTrialSummary(s),
      };
    },
    // Denied by name in access.json: `{ subject: { kind: 'battuta-tool', id: 'try_flow' }, decision: 'no' }`.
    denied: () => d.access.decide({ actor: d.access.actor(), subject: { kind: 'battuta-tool', id: 'try_flow' }, action: 'run', base: 'yes' }).decision === 'no',
    place: async (cwd) => {
      if (await d.placeForbidden(cwd)) return 'forbidden';
      const root = await mainCheckout(cwd).catch(() => null);
      return root && !(await repoTrusted(root, d.repoTrust)) ? 'repo-untrusted' : null;
    },
    forbidden: d.forbidden,
    steps,
    ask: async (sessionId, r) => {
      const sessions = d.getSessions();
      if (!sessions) return 'cancelled';
      // The card of a command: what is tried and the warning as its sentence, the scripts as its order.
      const a = await sessions.battutaToolAsk(sessionId, {
        tool: 'try_flow', input: { command: r.command, ...r.input }, signal: r.signal,
        toolCall: { kind: 'execute', title: r.title, detail: { command: r.command, description: `${r.title}.\n${r.description}` } },
      });
      return a === 'always' ? 'allow' : a;
    },
    trusted: (sessionId, what) => d.access.trusted({ kind: 'session', id: sessionId, for: d.access.actor().id }, { kind: 'flow-code', ...what }),
    questions: d.questions,
    exporter: d.exporter,
    trials: d.dataStore ? new FlowTrials({ store: d.dataStore, person: d.principal }) : null,
    closing: d.closing,
    texts: () => ({ t: makeT(d.lang()), lang: d.lang() }),
    tools: (s, sessionId) => {
      const projectPath = d.getSessions()?.view(sessionId)?.summary.projectPath ?? s.cwd;
      // A trial says what Battuta's draft tool is and never leaves one (nothing changes in a trial).
      return flowTools({ connectors: d.connectors ?? (() => null), project: projectPath, cwd: s.cwd, caller: sessionId, mailDraft: 'describe-only', mailAction: 'describe-only' });
    },
    // The project's limits hold a trial too: its AI steps' models, the web and the connectors.
    limits: async (sessionId) => {
      const v = d.getSessions()?.view(sessionId)?.summary;
      if (!v) return 'unknown';
      try { return (await d.heldLimits?.(v.projectPath)) ?? null; } catch { return 'unknown'; }
    },
    ...(d.canonModel ? { canon: d.canonModel } : {}),
  });
  return { tryFlow };
}
