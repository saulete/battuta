import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { forbiddenPlace, type ForbiddenRoots } from '../../system/changed-files.ts';
import { entryKind, readPlain, readTree, realOrNearest, type TreeLimits, type TreeProblem } from '../../system/flow-files.ts';
import { realPathNow } from '../../system/fsinfo.ts';
import { caseKeyOf, matchesPattern, parseDefinition, type FlowDefinition, type FlowError, type FlowResult } from './definition.ts';
import { parseExpected, type Expected } from './examples.ts';
import { exampleInput, type FlowInput } from './input.ts';

/**
 * Reading a flow and its examples from the project (spec 6, «Dónde vive el borrador»), once: what
 * is read here is what is fingerprinted, tried and, later, copied.
 */

/** Spec 6, «Las reglas que el formato comprueba», 7: small text files, so a copy fits a store row. */
export const FLOW_LIMITS: TreeLimits = { files: 40, fileBytes: 256 * 1024, totalBytes: 1024 * 1024 };
/** The examples carry documents (PDFs), so they are bigger, but still bounded. */
export const EXAMPLE_LIMITS: TreeLimits = { files: 500, fileBytes: 10 * 1024 * 1024, totalBytes: 50 * 1024 * 1024 };

export const FLOW_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const EXAMPLES = 'ejemplos';

export interface LoadedFlow {
  name: string;
  /** The project's real path. */
  projectRoot: string;
  /** The flow's folder. */
  dir: string;
  definition: FlowDefinition;
  /** Every file of the flow by its path in the folder (`/`-separated), examples apart. */
  files: ReadonlyMap<string, string>;
}

/**
 * One case: its name as it came, its key, and its file (none for a case of data alone: a row, a
 * client), with the data the split gave it. A case of the first form is a file, its key the sha256 of its bytes.
 */
export interface FlowCase {
  name: string; key: string; path: string | null; datos?: Record<string, unknown>;
  /** Its file's key when it is not the case's (a split's case with data). */
  fileKey?: string;
  /** A case of a split taken up after a restart whose file is no longer there as the run read it: why it fails. */
  gone?: string;
}

export interface LoadedExamples {
  dir: string;
  files: ReadonlyMap<string, Buffer>;
  expected: Expected;
  /** The example cases of the first form (ejemplos/casos/); none for a flow with `entrada`, whose cases its split makes. */
  cases: FlowCase[];
  /** A flow with `entrada`: the examples' own choice (ejemplos/entrada/), read once. */
  input?: FlowInput;
  /** The flow's memory the trial starts with (ejemplos/estado.json); absent: `{}`. It never touches the routine's. */
  estado?: Record<string, unknown>;
}

const fail = (rule: string, at: string, message: string): { ok: false; errors: FlowError[] } => ({ ok: false, errors: [{ rule, at, message }] });

function treeError(p: TreeProblem, prefix = ''): { ok: false; errors: FlowError[] } {
  const at = prefix + p.path;
  switch (p.kind) {
    case 'symlink': return fail('symlink', at, 'a link is not allowed in a flow folder: copy the file instead');
    case 'hard-link': return fail('hard-link', at, 'this file has another name on the disk (a hard link): copy it instead');
    case 'same-name': return fail('same-name', at, `«${p.path}» and «${p.other}» differ only in capitals or accents: a Mac or Windows takes them for one`);
    case 'not-a-file': return fail('not-a-file', at, 'only plain files and folders');
    case 'not-text': return fail('limits', at, 'only UTF-8 text');
    case 'too-many': return fail('limits', at, `more than ${p.limit} files`);
    case 'too-big': return fail('limits', at, `bigger than ${p.limit / 1024} KB`);
    case 'total': return fail('limits', at, `more than ${p.limit / 1024} KB in all`);
  }
}

/** A real folder, not a link: what each level up to the flow folder must be. */
async function plainFolder(path: string, at: string): Promise<{ ok: false; errors: FlowError[] } | null> {
  const kind = await entryKind(path);
  if (kind === 'folder') return null;
  if (kind === 'link') return fail('symlink', at, 'a flow folder cannot be a link');
  return fail('missing', at, kind === 'missing' ? 'it is not there' : 'not a folder');
}

/** Spec 6, rule 1, on the disk: each path of the project by its real path, through any link. */
export async function projectPathErrors(root: string, def: FlowDefinition, forbidden: string[] | ForbiddenRoots): Promise<FlowError[]> {
  const paths: [string, string][] = def.casos.carpeta !== undefined ? [['casos.carpeta', def.casos.carpeta]] : [];
  def.pasos.forEach((s, i) => {
    if (s.tipo !== 'python') return;
    (s.lee ?? []).forEach((p, j) => paths.push([`pasos.${i}.lee.${j}`, p]));
    if (s.escribe !== undefined) paths.push([`pasos.${i}.escribe`, s.escribe]);
  });
  const errors: FlowError[] = [];
  for (const [at, p] of paths) {
    const bad = await placeProblem(root, await realOrNearest(join(root, ...p.split('/'))), forbidden);
    if (bad === 'outside-project') errors.push({ rule: 'outside-project', at, message: `«${p}» leads outside the project, to its root or to a hidden folder` });
    else if (bad === 'forbidden') errors.push({ rule: 'forbidden', at, message: `«${p}» is in a forbidden place` });
  }
  return errors;
}

/**
 * Why a real path (null: a dangling link on the way) is not a place of the project a flow may use,
 * or null: inside the project and not its root, nothing hidden on the way, not a forbidden place.
 * Only that: the names are the disk's own (an invoice called «Factura 2026:0345.pdf» is read as any
 * other); the names a flow may write are the format's rule (projectPathProblem), not this one.
 */
export async function placeProblem(root: string, real: string | null, forbidden: string[] | ForbiddenRoots): Promise<'outside-project' | 'forbidden' | null> {
  const rel = real === null ? null : relative(root, real);
  if (real === null || rel === null || rel === '' || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).some((x) => x.startsWith('.'))) return 'outside-project';
  return await forbiddenPlace(real, forbidden) ? 'forbidden' : null;
}

/**
 * The flow `name` of the project: read once, checked against the format and its paths against
 * the disk. `forbidden` is the list of forbidden places (files.ts, forbiddenPaths).
 */
export async function loadFlow(projectRoot: string, name: string, o: { forbidden: string[] | ForbiddenRoots }): Promise<FlowResult<{ flow: LoadedFlow }>> {
  if (!FLOW_NAME.test(name)) return fail('name', name, 'a flow name is lowercase letters, digits and dashes');
  const root = await realPathNow(projectRoot);
  if (!root) return fail('missing', projectRoot, 'the project is not there');
  let dir = root;
  for (const part of ['.battuta-project', 'flujos', name]) {
    dir = join(dir, part);
    const bad = await plainFolder(dir, relative(root, dir).split(sep).join('/'));
    if (bad) return bad;
  }
  const tree = await readTree(dir, FLOW_LIMITS, { skipTop: EXAMPLES, text: true });
  if (!tree.ok) return treeError(tree.problem);
  const files = new Map([...tree.files].map(([k, v]) => [k, v.toString('utf8')]));
  const text = files.get('flujo.json');
  if (text === undefined) return fail('missing', 'flujo.json', 'the flow folder has no flujo.json');
  const parsed = parseDefinition(text, files);
  if (!parsed.ok) return parsed;
  const errors = await projectPathErrors(root, parsed.definition, o.forbidden);
  if (errors.length) return { ok: false, errors };
  return { ok: true, flow: { name, projectRoot: root, dir, definition: parsed.definition, files } };
}

/** The most bytes a case's file may have: what a step reads at most. */
export const CASE_MAX_BYTES = 50 * 1024 * 1024;

/**
 * A case from a file, read once without following a link: its bytes give its key, its name travels
 * as data. Null when it is not a plain file any more (a link put in its place) or is too big.
 */
export async function readCaseOnce(path: string): Promise<(FlowCase & { bytes: Buffer }) | null> {
  const got = await readPlain(path, CASE_MAX_BYTES);
  if (!('bytes' in got) || !got.bytes) return null;
  return { name: basename(path).normalize('NFC'), key: caseKeyOf(got.bytes), path, bytes: got.bytes };
}

/** The same, for one that must be there (the engine's tests): it throws otherwise. */
export async function readCase(path: string): Promise<FlowCase> {
  const c = await readCaseOnce(path);
  if (!c) throw new Error(`${basename(path)} is not a plain file within ${CASE_MAX_BYTES / 1024 / 1024} MB`);
  return { name: c.name, key: c.key, path: c.path };
}

/**
 * The examples of a flow (spec 6, «Los ejemplos»): esperado.json, the files under casos/ and, in
 * datos/, a copy of every file a step reads. Every case has its answer and every answer its case: an example without an
 * answer, or one quietly dropped, cannot pass for a success.
 */
export async function loadExamples(flow: LoadedFlow): Promise<FlowResult<{ examples: LoadedExamples }>> {
  const dir = join(flow.dir, EXAMPLES);
  const bad = await plainFolder(dir, `${EXAMPLES}/`);
  if (bad) return bad;
  const tree = await readTree(dir, EXAMPLE_LIMITS, { text: false });
  if (!tree.ok) return treeError(tree.problem, `${EXAMPLES}/`);
  const files = tree.files;
  const text = files.get('esperado.json');
  if (text === undefined) return fail('missing', `${EXAMPLES}/esperado.json`, 'the examples need esperado.json with what each case should give');
  const parsed = parseExpected(text.toString('utf8'), flow.definition);
  if (!parsed.ok) return parsed;
  const expected = parsed.expected;
  const saved = exampleState(files);
  if (!saved.ok) return saved;
  const estado = saved.value ? { estado: saved.value } : {};
  const chosen = flow.definition.entradas;
  if (flow.definition.abierto) {
    // What a trial splits is the examples' own choice: a folder (ejemplos/entrada/), one file in it, or
    // nothing. With several entries, each has its own folder under entrada/, named after its id.
    const inside = [...files.keys()].filter((k) => k.startsWith('entrada/'));
    if (chosen.length === 1) {
      const kind = chosen[0]!.tipo;
      if (kind === 'carpeta' && !inside.length) return fail('empty', `${EXAMPLES}/entrada/`, 'the examples need entrada/ with a folder like the one the person will choose');
      if (kind === 'fichero' && (inside.length !== 1 || inside[0]!.split('/').length !== 2)) return fail('empty', `${EXAMPLES}/entrada/`, 'the examples need entrada/ with one file like the one the person will choose');
    } else if (chosen.length > 1) {
      const ids = new Set(chosen.map((e) => e.id));
      for (const k of inside) {
        const parts = k.split('/');
        if (parts.length < 3 || !ids.has(parts[1]!)) return fail('empty', `${EXAMPLES}/entrada/${parts[1] ?? ''}/`, 'each thing that enters needs its own folder under entrada/, named after its id');
      }
      for (const e of chosen) {
        const own = inside.filter((k) => k.startsWith(`entrada/${e.id}/`));
        if (e.tipo === 'carpeta' && !own.length) return fail('empty', `${EXAMPLES}/entrada/${e.id}/`, 'the examples need a folder with what the person will choose');
        if (e.tipo === 'fichero' && (own.length !== 1 || own[0]!.split('/').length !== 3)) return fail('empty', `${EXAMPLES}/entrada/${e.id}/`, 'the examples need one file like the one the person will choose');
      }
    } else if (inside.length) return fail('no-input', `${EXAMPLES}/entrada/`, 'this flow takes nothing from the person: no entrada/ in its examples');
    const missing = dataErrors(flow, files);
    if (missing.length) return { ok: false, errors: missing };
    return { ok: true, examples: { dir, files, expected, cases: [], input: exampleInput(chosen, dir, files), ...estado } };
  }
  const names = [...files.keys()].filter((k) => k.startsWith('casos/')).map((k) => k.slice('casos/'.length));
  if (!names.length) return fail('empty', `${EXAMPLES}/casos/`, 'there are no example cases');
  // Every problem at once: sixty examples are not fixed one answer per trial.
  const patron = flow.definition.casos.patron ?? '';
  const errors: FlowError[] = [];
  for (const n of names) {
    if (n.includes('/') || !matchesPattern(n, patron)) errors.push({ rule: 'pattern', at: `${EXAMPLES}/casos/${n}`, message: `not a case: its name does not fit «${patron}» (only files of that pattern, no subfolders)` });
  }
  for (const n of names) if (!Object.hasOwn(expected.casos, n)) errors.push({ rule: 'unanswered', at: `${EXAMPLES}/esperado.json`, message: `«${n}» has no answer in esperado.json: add what it should give, from the user` });
  for (const n of Object.keys(expected.casos)) if (!names.includes(n)) errors.push({ rule: 'no-case', at: `${EXAMPLES}/esperado.json`, message: `«${n}» is not in ${EXAMPLES}/casos/` });
  errors.push(...dataErrors(flow, files));
  if (errors.length) return { ok: false, errors };
  const cases = names.sort().map((n) => ({ name: n, key: caseKeyOf(files.get(`casos/${n}`) ?? Buffer.alloc(0)), path: join(dir, 'casos', n) }));
  return { ok: true, examples: { dir, files, expected, cases, ...estado } };
}

/** ejemplos/estado.json, the memory a trial starts with; none: the empty one. It must be a JSON object. */
function exampleState(files: ReadonlyMap<string, Buffer>): FlowResult<{ value: Record<string, unknown> | null }> {
  const bytes = files.get('estado.json');
  if (bytes === undefined) return { ok: true, value: null };
  let value: unknown;
  try { value = JSON.parse(bytes.toString('utf8')); } catch (e) {
    return fail('json', `${EXAMPLES}/estado.json`, `it is not JSON: ${(e as Error).message}`);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail('json', `${EXAMPLES}/estado.json`, 'it must be a JSON object: the memory the trial starts with');
  return { ok: true, value: value as Record<string, unknown> };
}

/**
 * The trial reads its data only from ejemplos/datos/, never the project: today's pedidos.csv is
 * covered by no fingerprint, and «60 de 60» has to come out the same a month later.
 */
function dataErrors(flow: LoadedFlow, files: ReadonlyMap<string, Buffer>): FlowError[] {
  const errors: FlowError[] = [];
  for (const s of flow.definition.pasos) {
    if (s.tipo !== 'python') continue;
    for (const p of s.lee ?? []) if (!files.has(`datos/${p}`)) errors.push({ rule: 'no-data', at: `${EXAMPLES}/datos/${p}`, message: `«${p}», which step «${s.id}» reads, needs its copy in ${EXAMPLES}/datos/${p}` });
  }
  return errors;
}

