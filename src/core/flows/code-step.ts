import { createHash } from 'node:crypto';
import { join, sep } from 'node:path';
import type { ForbiddenRoots } from '../../system/changed-files.ts';
import type { Enclosure } from '../../system/enclose.ts';
import { realOrNearest } from '../../system/flow-files.ts';
import {
  defaultWorkBase, enclosureGap, fillWorkFolder, listEntries, logTail, newWorkFolder, placeFile, presentFile, probeStepEnclosure,
  projectFolder, readLeft, readSalida, removeWorkFolder, runStep, type ProxyRules, type RunLimits, type WorkContents,
} from '../../system/flow-step/index.ts';
import { ANY_SITE } from './definition.ts';
import type { PythonOutcome, PythonRequest, PythonRunner } from './engine.ts';
import { placeProblem } from './folder.ts';
import { inInput } from './input.ts';
import { leaveOpen } from './open-output.ts';
import type { OutputChoice, TrialBrakes } from './output-rules.ts';
import { forbiddenPlace } from '../../system/changed-files.ts';
import { OUTPUT_MAX_BYTES, parseOutput } from './python-step.ts';
import { neutralizeCsv, OUTPUT_LIMITS, outputsProblem, stepCover, type OutputLedger, type StepAcceptance, type StepCoverage } from './step-files.ts';
import type { KeptPort } from './kept.ts';
import type { LeftFile } from './state.ts';
import { writingOf } from './writing.ts';

/**
 * The python step for real (plan of Flujos, §3 and §2), the port the engine is given: whether it may
 * run here, what enters its work folder, running it, and what leaves it for the project.
 *
 * - **Never quietly without the enclosure.** Where this computer encloses (proved once with Battuta's
 *   own Python), it always does. Where it encloses only in part (macOS), it runs with a box; where it
 *   cannot (Windows), loose, only if the person confirmed it; and a version accepted enclosed never
 *   runs loose. «needs-confirmation» and «enclosure-lost» refuse it before anything is read or run
 *   (stepCover).
 * - **What enters:** the flow's copy as given (never read again from the project), its input, the
 *   case's file under its fixed name and what it declares in `lee`, each by its real path at that
 *   moment: inside the project, nothing hidden on the way, not forbidden, never through a link that
 *   leaves (the examples' own folder in a trial); or, when a trial hands them (`held`), the bytes it
 *   read once and fingerprinted, never read again from the disk.
 * - **What leaves:** only once it ended well, with no process of its own left, a salida.json that is
 *   an object, and salida/ within the rules (step-files.ts). The folder it writes to is looked at
 *   again when writing; a file there is only replaced if this routine wrote exactly it; a sheet is
 *   written without formulas. A trial (no ledger) checks all this and writes nothing.
 *
 * A failure is `{ ok: false, error }` with a word first that says which (`timeout:`, `disk:`,
 * `outputs:`…), so the record and the saved state can tell them apart; the step's own text comes
 * after, cut.
 */

export interface StepLimits extends RunLimits {
  /** The most bytes a file the step reads (or its case) may have. */
  readBytes: number;
}

export const STEP_LIMITS: StepLimits = {
  timeoutMs: 5 * 60_000, cpuSeconds: 300, fileBytes: 64 * 1024 * 1024,
  workBytes: 512 * 1024 * 1024, workEntries: 10_000, diskFloor: 1024 * 1024 * 1024, memoryBytes: 2 * 1024 * 1024 * 1024, readBytes: 50 * 1024 * 1024,
};

/** What «Sin topes» lifts for a step: the size of a file it reads or writes, and all its folder holds (a number the system keeps, not Infinity). */
const NO_STEP_TOPS: Pick<StepLimits, 'fileBytes' | 'workBytes' | 'workEntries' | 'readBytes'> = {
  fileBytes: Number.MAX_SAFE_INTEGER, workBytes: Number.MAX_SAFE_INTEGER, workEntries: Number.MAX_SAFE_INTEGER, readBytes: Number.MAX_SAFE_INTEGER,
};

export interface CodeStepOptions {
  /** The interpreter with its tree checked, held while the step runs (a new download waits for it). */
  python: { use<T>(fn: (exe: string) => Promise<T>): Promise<T> };
  /** This system's enclosure (enclose.ts); proved again with Battuta's Python before the first step. */
  enclosure: Enclosure;
  /** How the version was accepted; null: nobody confirmed running it without the enclosure. */
  accepted: StepAcceptance | null;
  /**
   * «Confiar en lo que hago en mi ordenador» (spec 6): whether the person lets a step that would need
   * their box run as if they had ticked it. Asked only then, never stored in the version.
   */
  trusted?: () => boolean;
  forbidden: string[] | ForbiddenRoots;
  /** Folders a step never reads even under a path of the system's: Battuta's data and server folders. */
  deny: string[];
  /** A server: its system folders, never where a step leaves files (checked again at each write). */
  system?: (real: string) => Promise<boolean>;
  /** Where what a routine wrote is kept; null in a trial, which writes nothing in the project. */
  outputs: OutputLedger | null;
  /**
   * The folder the person chose for what the flow leaves (a flow with `salida`), with its tops; none
   * in a trial, which checks what would leave and writes nothing.
   */
  output?: OutputChoice | null;
  /** Where the versions of a file written as «siempre el mismo» are kept, and Battuta's trash for the older ones of «uno nuevo» (writing.ts); none in a trial. */
  kept?: KeptPort | null;
  trash?: ((abs: string) => Promise<boolean>) | null;
  /** A trial from a proposal's card (no ledger): the brakes and tops the person has there now; absent, every brake on. */
  brakes?: TrialBrakes | null;
  /**
   * A trial's examples, read once and fingerprinted: the bytes of the case and of what it reads, by
   * their absolute path. When given, nothing of them is copied from the disk, so what runs is exactly
   * what the trial's fingerprint names even if a file changes halfway; a path it lacks fails the step.
   */
  held?: (path: string) => Buffer | undefined;
  /**
   * A routine's run: what `held` lacks (a file a step reads, `lee`) comes from the project as it is
   * now, by its real path; only the case's bytes are held.
   */
  fromDisk?: boolean;
  /**
   * The folder of the flow's libraries for this version (or this trial), checked whole before each
   * step (libraries.ts); absent or null: none installed, and a flow that declares some does not run.
   */
  libraries?: (() => Promise<string>) | null;
  /** Where the work folders go (default the system's temporary folder, out of the folders denied). */
  workBase?: string;
  limits?: Partial<StepLimits>;
  signal?: AbortSignal;
  /**
   * The setting «Los flujos pueden llegar a la red privada» of whoever runs Battuta: a step that goes
   * out reaches a private network only with it. Absent: never. This computer and a cloud's metadata, never.
   */
  privateNetwork?: () => boolean;
  /** Tests: the proxy's resolver and this computer's addresses (net-proxy.ts). */
  net?: Pick<ProxyRules, 'resolve' | 'own'>;
}

const fail = (word: string, message: string): PythonOutcome => ({ ok: false, error: `${word}: ${message}` });
/** What the proxy of a step that goes out lets through: its sites, and a private network only with the setting. */
const proxyRules = (red: typeof ANY_SITE | readonly string[], o: CodeStepOptions): ProxyRules => ({
  sites: red === ANY_SITE ? 'any' : red, allowPrivate: o.privateNetwork ?? (() => false), ...o.net,
});
const cut = (s: string, n = 1500) => (s.length > n ? `…${s.slice(-n)}` : s);
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** What the system's enclosure covers for a step before Python proves it: what Estado says until Python is there. */
export function systemCoverage(e: Enclosure): StepCoverage {
  if (!e.available) return 'none';
  return enclosureGap(e) ? 'partial' : 'full';
}

/**
 * The enclosure proved with this Python, once per enclosure and interpreter (also what Estado says):
 * `full`, `partial` when it encloses but leaves something open on this system, `none` when the
 * system cannot or the proof with Python failed. A proof that fails is not kept for good: a slow
 * moment of the computer would leave every step «not enclosed» until the next restart, and a version
 * accepted enclosed would not run. It is proved again after a minute.
 */
export const FAILED_PROOF_MS = 60_000;
type Proof = { coverage: StepCoverage; reason?: string };
const proved = new WeakMap<Enclosure, Map<string, { proof: Promise<Proof>; failedAt?: number }>>();
export function proveEnclosure(e: Enclosure, exe: string, o: { probe?: typeof probeStepEnclosure; now?: () => number } = {}): Promise<Proof> {
  const now = o.now ?? Date.now;
  let byExe = proved.get(e);
  if (!byExe) { byExe = new Map(); proved.set(e, byExe); }
  const known = byExe.get(exe);
  if (known && (known.failedAt === undefined || now() - known.failedAt < FAILED_PROOF_MS)) return known.proof;
  const entry: { proof: Promise<Proof>; failedAt?: number } = { proof: Promise.resolve({ coverage: 'none' }) };
  entry.proof = (o.probe ?? probeStepEnclosure)(exe, e).then(
    (r) => (r.available ? { coverage: r.gap ? 'partial' as const : 'full' as const, ...(r.gap ? { reason: r.gap } : {}) } : { coverage: 'none' as const, reason: r.reason }),
    (err: unknown) => ({ coverage: 'none' as const, reason: `failed: ${(err as Error).message}` }),
  ).then((p) => {
    // The system saying it cannot enclose stays as it is; a proof that ran and failed is tried again later.
    if (p.coverage === 'none' && p.reason?.startsWith('failed')) entry.failedAt = now();
    return p;
  });
  byExe.set(exe, entry);
  return entry.proof;
}

const coverRefusal = (cover: string, coverage: StepCoverage): PythonOutcome | null => {
  if (cover === 'needs-confirmation' && coverage === 'partial') return fail('needs-confirmation', 'this computer encloses the steps of code only in part (they can read the environment of the person\'s other processes): they run only if the person confirms it for this version');
  if (cover === 'needs-confirmation') return fail('needs-confirmation', 'this computer cannot enclose the steps of code: they run with the person\'s user only if the person confirms it');
  if (cover === 'enclosure-lost') return fail('enclosure-lost', 'this version was accepted enclosed and this computer can no longer enclose the steps of code');
  return null;
};

/** The step's cover here; a box it lacks is the person's trust, when they trust it. */
function coverWith(o: Pick<CodeStepOptions, 'accepted' | 'trusted'>, coverage: StepCoverage) {
  const cover = stepCover({ coverage, accepted: o.accepted });
  return (cover === 'needs-confirmation' || cover === 'enclosure-lost') && o.trusted?.() ? stepCover({ coverage, accepted: 'confirmed' }) : cover;
}

export function codeStepRunner(o: CodeStepOptions): PythonRunner {
  // «Sin topes»: no size nor count of files from Battuta; its time, its memory and the room left on its disk stay.
  const limits: StepLimits = { ...STEP_LIMITS, ...((o.output ?? o.brakes)?.allow?.noTops ? NO_STEP_TOPS : {}), ...o.limits };
  return async (req) => {
    const before = systemCoverage(o.enclosure);
    const refused = coverRefusal(coverWith(o, before), before);
    if (refused) return refused;
    const root = req.flow.projectRoot;
    // A routine's run has no examples: its flow folder in the project is not the copy that runs, and
    // an «ejemplos» turned into a link there must not let a read leave the project.
    const examples = o.fromDisk ? null : await realOrNearest(join(req.flow.dir, 'ejemplos'));
    // A file that enters, by its real path now: in the project (or the examples' folder of a trial).
    const entering = async (from: string, name: string): Promise<{ real: string } | { error: PythonOutcome }> => {
      const real = await realOrNearest(from);
      if (real && examples && real.startsWith(`${examples}${sep}`)) return { real };
      // A file of what the person chose: inside it by its real path now, never a forbidden place.
      if (real && inInput(req.chosen, real)) {
        return await forbiddenPlace(real, o.forbidden) ? { error: fail('entrada', `«${name}» is in a forbidden place`) } : { real };
      }
      const bad = await placeProblem(root, real, o.forbidden);
      if (bad) return { error: fail('lee', `«${name}» ${bad === 'forbidden' ? 'is in a forbidden place' : 'leads outside the project, to its root or to a hidden folder'}`) };
      return { real: real! };
    };
    // Held (a trial): the bytes already read and fingerprinted; else the file on the disk, by its real path now.
    const source = async (from: string, name: string): Promise<{ real: string } | { bytes: Buffer } | { error: PythonOutcome }> => {
      if (!o.held) return entering(from, name);
      const bytes = o.held(from);
      if (bytes) return { bytes };
      return o.fromDisk ? entering(from, name) : { error: fail('lee', `«${name}» is not among the examples read`) };
    };
    const reads: WorkContents['reads'] = [];
    // What the person chose, whole, under fixed names (the split, and the one case of a run without one).
    for (const f of req.entry?.files ?? []) {
      const got = await source(f.path, f.fixed);
      if ('error' in got) return got.error;
      reads.push({ ...got, path: f.fixed });
    }
    for (const r of req.reads) {
      const got = await source(r.from, r.path);
      if ('error' in got) return got.error;
      reads.push({ ...got, path: r.path });
    }
    let caseFile: WorkContents['caseFile'] = null;
    if (req.caseFile) {
      const got = await source(req.caseFile.path, req.caseFile.fixedName);
      if ('error' in got) return got.error;
      caseFile = { ...got, fixedName: req.caseFile.fixedName };
    }
    // Its own libraries or none: installed when the version was accepted, never now.
    let libs: string | undefined;
    if (req.flow.definition.librerias?.length) {
      if (!o.libraries) return fail('libraries', 'the libraries of this version are not installed on this computer: accept the version again to install them');
      try { libs = await o.libraries(); } catch (e) { return fail('libraries', (e as Error).message.replace(/^libraries: /, '')); }
    }
    return o.python.use(async (exe) => {
      let enclosure: Enclosure | null = null;
      if (o.enclosure.available) {
        // The system said yes; Python under it proves how much (none: as if it could not enclose).
        const { coverage } = await proveEnclosure(o.enclosure, exe);
        const again = coverRefusal(coverWith(o, coverage), coverage);
        if (again) return again;
        if (coverage !== 'none') enclosure = o.enclosure;
      }
      const work = await newWorkFolder(o.workBase ?? await defaultWorkBase());
      try {
        try {
          const { input: given } = req;
          await fillWorkFolder(work, { files: req.flow.files, entrada: given.entrada, anteriores: given.anteriores, caseFile, reads, readBytes: limits.readBytes, ...(req.estado ? { estado: req.estado } : {}) });
        } catch (e) { return fail('lee', (e as Error).message); }
        const r = await runStep({ exe, work, script: req.step.script, enclosure, deny: o.deny, limits, ...(o.signal ? { signal: o.signal } : {}), ...(libs ? { libs } : {}), ...(req.step.red !== undefined ? { network: proxyRules(req.step.red, o) } : {}) });
        if (r.disk) return fail('disk', `the step wrote more than ${Math.round(limits.workBytes / 1024 / 1024)} MB or ${limits.workEntries} files, or left its disk with less than ${Math.round(limits.diskFloor / 1024 / 1024)} MB free`);
        if (r.memory) return fail('memory', `the step took more than ${Math.round(limits.memoryBytes / 1024 / 1024)} MB of memory`);
        if (r.timedOut) return fail('timeout', `the step ran past its time limit (${Math.round(limits.timeoutMs / 1000)} s)`);
        if (o.signal?.aborted) return fail('cancelled', 'the step was stopped');
        if (r.alive) return fail('alive', 'a process the step started was still alive when it ended');
        if (r.exitCode !== 0) return fail('exit', `the step ended with ${r.exitCode === null ? `no code${r.error ? ` (${r.error})` : ''}` : `code ${r.exitCode}`}${await tailOf(work, exe, libs)}`);
        const salida = await readSalida(work, OUTPUT_MAX_BYTES);
        if (!salida.ok) return fail('salida', salida.error);
        const parsed = parseOutput(salida.text);
        if (!parsed.ok) return fail('salida', parsed.error);
        const wrote: LeftFile[] = [];
        const left = await leave(work, req, o, wrote);
        if (left) return left;
        // A run (a ledger): what it left, even nothing; a trial writes nothing and says nothing of it.
        return { ok: true, salida: salida.text, ...(o.outputs ? { left: wrote } : {}) };
      } finally { await removeWorkFolder(work); }
    });
  };
}

/** What the step printed last, with its paths relative to the work folder (logTail). */
async function tailOf(work: string, exe: string, libs?: string): Promise<string> {
  const tail = await logTail(work, { python: exe, ...(libs ? { libs } : {}) });
  return tail ? `: ${cut(tail)}` : '';
}

/**
 * salida/ checked as a whole, then copied to `escribe` (when there is a ledger): every file read once,
 * a sheet neutralized, each name in the project either free or this routine's own, claimed before it
 * is written. Nothing is written unless everything passes. Null when all went well.
 */
async function leave(work: string, req: PythonRequest, o: CodeStepOptions, wrote: LeftFile[]): Promise<PythonOutcome | null> {
  // A flow with `salida` and a step with no `escribe`: any file, to the folder the person chose, with the brakes of output-rules.ts.
  if (req.flow.definition.salida && req.step.escribe === undefined) {
    const stamp = `${req.run?.date ?? 'sin-fecha'}-${req.run?.time ?? '0000'}`;
    const slot = req.run ? [req.run.id, req.caseKey ?? '', req.step.id].join('\0') : undefined;
    const bad = await leaveOpen(work, {
      dest: o.outputs ? o.output ?? null : null, stamp, ledger: o.outputs, forbidden: o.forbidden, deny: o.deny, ...(o.system ? { system: o.system } : {}), ...(slot ? { slot } : {}), wrote,
      ...(!o.outputs && o.brakes ? { brakes: o.brakes } : {}),
      writing: writingOf(req.step, o.output?.writing), series: req.step.id, run: req.outputRun ?? req.run?.id ?? null, kept: o.kept ?? null, trash: o.trash ?? null,
    });
    return bad ? fail('outputs', bad) : null;
  }
  // salida/ itself too: the step may have put a link, or a folder nobody can list, in its place.
  const entries = await listEntries(join(work, 'salida'), OUTPUT_LIMITS.files * 4).catch((e: NodeJS.ErrnoException) => e);
  if (entries instanceof Error) return fail('outputs', `salida/ cannot be listed: ${entries.code ?? entries.message}`);
  if (entries === null) return fail('outputs', `more than ${OUTPUT_LIMITS.files} files`);
  const bad = outputsProblem(entries);
  if (bad) return fail('outputs', bad);
  const files: { path: string; bytes: Buffer }[] = [];
  for (const e of entries) {
    if (e.kind !== 'file') continue;
    let bytes: Buffer;
    try { bytes = await readLeft(join(work, 'salida', ...e.path.split('/')), OUTPUT_LIMITS.fileBytes); } catch (err) {
      return fail('outputs', `«${e.path}»: ${(err as Error).message}`);
    }
    files.push({ path: e.path, bytes: e.path.endsWith('.csv') ? Buffer.from(neutralizeCsv(bytes.toString('utf8'))) : bytes });
  }
  const escribe = req.step.escribe;
  if (!o.outputs || escribe === undefined || !files.length) return null;
  const root = req.flow.projectRoot;
  // The folder, looked at again now: a link or a hidden folder put in its place since the flow was read.
  const whereBad = await placeProblem(root, await realOrNearest(join(root, ...escribe.split('/'))), o.forbidden);
  if (whereBad) return fail('outputs', `«${escribe}» ${whereBad === 'forbidden' ? 'is in a forbidden place' : 'leads outside the project, to its root or to a hidden folder'}`);
  const planned: { dir: string; name: string; path: string; bytes: Buffer; replace: boolean }[] = [];
  try {
    for (const f of files) {
      const parts = f.path.split('/');
      const name = parts.pop()!;
      const dir = await projectFolder(root, [...escribe.split('/'), ...parts]);
      const path = `${escribe}/${f.path}`;
      const there = await presentFile(join(dir, name));
      if (there.kind === 'other') return fail('outputs', `«${path}» is there and is not a plain file`);
      if (there.kind === 'file' && !await o.outputs.owns(path, there.sha256)) return fail('outputs', `«${path}» is already there and this routine did not write it (or it changed since): move it or remove it`);
      planned.push({ dir, name, path, bytes: f.bytes, replace: there.kind === 'file' });
    }
    for (const p of planned) {
      await o.outputs.claim(p.path, sha256(p.bytes));
      await placeFile(p.dir, p.name, p.bytes, p.replace);
      wrote.push({ path: p.path });
    }
  } catch (e) { return fail('outputs', (e as Error).message); }
  return null;
}
