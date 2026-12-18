import { PythonRuntime, PYTHON_RELEASE, pythonPlatform, type PythonRelease } from '../system/python/index.ts';
import { indexNet, PythonLibraries } from '../system/python-libs/index.ts';
import { proveEnclosure, systemCoverage, type FlowLibraries, type StepCoverage } from '../core/flows/index.ts';
import { detectEnclosure, type Enclosure } from '../system/enclose.ts';
import { defaultWorkBase, sweepWorkFolders } from '../system/flow-step/index.ts';
import type { StepEnclosureView } from '../shared/api.ts';
import { ProcessIdentity } from '../system/process-identity.ts';
import { safeNet } from '../system/safe-net/index.ts';
import type { Fetch } from '../system/releases.ts';

const libraries = new WeakMap<object, FlowLibraries>();

/** The libraries of the flows for this Python (plan of Flujos, second part, A2); null for a Python not set up here (tests). */
export function pythonLibraries(python: object): FlowLibraries | null {
  return libraries.get(python) ?? null;
}

/** Tests: the release Python comes from, this system's key in it, the network and what the interpreter says. */
export interface PythonDownload { release: PythonRelease; platform: string | null; fetch: Fetch; probe?: (exe: string) => Promise<string> }

/**
 * The Python of the routines' steps of code (plan of Flujos, §3), set up at start: one copy for the
 * whole server in its folder, downloaded the first time it is needed (never here). At start, what a
 * process cut halfway left and other versions are swept, as for OpenCode's program.
 */
export async function startPython(serverHome: string, test?: PythonDownload, flowsPrivate: () => boolean = () => false): Promise<PythonRuntime> {
  const python = new PythonRuntime({
    home: serverHome,
    release: test?.release ?? PYTHON_RELEASE,
    platform: test ? test.platform : pythonPlatform(),
    fetch: test?.fetch ?? ((u, i) => fetch(u, i)),
    // One download for the whole server: each person's process waits for the one that downloads.
    identity: new ProcessIdentity(),
    ...(test?.probe ? { probe: test.probe } : {}),
  });
  // The libraries flows declare, beside it in the server's folder, for its version and this system.
  const release = test?.release ?? PYTHON_RELEASE;
  // Another index the person allowed: through the checked network, never this computer nor a cloud's
  // metadata, and a private network (an office's own index) only while «Los flujos pueden llegar a la
  // red privada» is on, read at each request. Made the first time one is used.
  let checked: ReturnType<typeof safeNet> | undefined;
  const indexFetch = test?.fetch ?? ((u: string, i?: RequestInit) => (checked ??= safeNet(indexNet(flowsPrivate))).fetch(u, i));
  libraries.set(python, new PythonLibraries({ home: serverHome, platform: test ? test.platform : pythonPlatform(), pythonVersion: release.version, fetch: test?.fetch ?? ((u, i) => fetch(u, i)), indexFetch, indexPrivate: flowsPrivate }));
  await python.sweep().catch((e: unknown) => console.error('python sweep:', e));
  // What a step cut halfway left in its work folder (customers' data): gone at start.
  await sweepWorkFolders(await defaultWorkBase()).catch((e: unknown) => console.error('flow steps sweep:', e));
  return python;
}

/** This computer's enclosure for the steps of code: detected once, proved with Battuta's Python once it is there. */
export interface StepEnclosure {
  enclosure(): Promise<Enclosure>;
  /** Fully, in part (macOS) or not: what the system covers and, once Python is there, the proof with it (the same proof a step waits for). */
  coverage(): Promise<StepCoverage>;
  view(): Promise<StepEnclosureView>;
}

const shared = new WeakMap<object, StepEnclosure>();

/**
 * Whether this computer encloses the routines' steps of code (plan of Flujos, §3), one for each
 * Python, so Estado, try_flow and the cards say the same: the system's enclosure, detected once, and
 * proved with Battuta's Python once it is there. Until Python is there, what the system says.
 */
export function stepEnclosure(python: Pick<PythonRuntime, 'status'>): StepEnclosure {
  const known = shared.get(python);
  if (known) return known;
  let detected: Promise<Enclosure> | undefined;
  const enclosure = () => (detected ??= detectEnclosure());
  const coverage = async (): Promise<StepCoverage> => {
    const e = await enclosure();
    const s = python.status();
    return s.state === 'ready' ? (await proveEnclosure(e, s.path)).coverage : systemCoverage(e);
  };
  const made: StepEnclosure = {
    enclosure,
    coverage,
    view: async () => {
      const [e, c] = await Promise.all([enclosure(), coverage()]);
      return { coverage: c, ...(c === 'none' && process.platform === 'linux' && e.reason === 'not-covered' ? { install: 'bubblewrap' as const } : {}) };
    },
  };
  shared.set(python, made);
  return made;
}
