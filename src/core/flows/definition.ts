import { createHash } from 'node:crypto';
import { z } from 'zod';
import { windowsNameProblem } from '../../shared/folder-name.ts';
import { REF_PATTERN, parseCondition, parseRef } from './condition.ts';
import { jsonSchemaProblem } from '../short-json.ts';
import { quotesSchemaProblem } from './ai-step.ts';
import { workNameProblem } from './step-files.ts';
import { LibrariesSchema, librariesProblem } from './libraries.ts';
import { READ_WEB } from './connector-step.ts';

/**
 * flujo.json v1 (spec 6, «Rutinas con pasos (flujos): el formato»): its schema, the rules the format
 * checks and the two fingerprints. Pure: it reads nothing from the disk; folder.ts brings the files.
 *
 * The keys are Spanish on purpose: the file is written by a session in the person's project and
 * read by people in an office; the plan fixes these words, and the code around them stays English.
 */

/** One problem of a flow: which rule, where (a dotted path in flujo.json or a file name) and why. */
export interface FlowError { rule: string; at: string; message: string }

export type FlowResult<T> = { ok: true } & T | { ok: false; errors: FlowError[] };

/** In `datos`, the data the split gave the case. */
export const CASE_DATA = 'caso';
/** In `datos` of a step at the end of the run, the results of all the cases of the run. */
export const RUN_CASES = 'casos';
/** What a step that failed and went on (`si_falla: "seguir"`) leaves: its failure in words, for the steps after it. */
export const FAIL_FIELD = 'fallo';

const id = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lowercase letters, digits and _, starting with a letter');
const ref = z.string().regex(REF_PATTERN, '<paso>.<campo>');
const explain = z.string().trim().min(1).max(400);
const label = z.string().trim().min(1).max(60);
const flowFile = z.string().min(1).max(200);
const projectPath = z.string().min(1).max(400);
const condition = z.string().min(1).max(400);
const model = z.string().min(1).max(200);
/** What a step does when it fails: `parar` (the case stops, as always) or `seguir` (it leaves `fallo` and the next steps run). */
const whenFails = z.enum(['parar', 'seguir']).optional();

/** A site a code step may reach: a host name, without scheme, port or path (`*.` for its subdomains). */
const site = z.string().max(253).regex(/^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/, 'a site like ejemplo.com, without https:// or a path');
/** The internet a code step uses (`red`): any site, or the sites it names. Without it, none, as always. */
export const ANY_SITE = 'cualquiera';
const network = z.union([z.literal(ANY_SITE), z.array(site).min(1).max(20)]);
const python = z.strictObject({
  id, explica: explain, tipo: z.literal('python'), script: flowFile,
  lee: z.array(projectPath).max(20).optional(), escribe: projectPath.optional(),
  ambito: z.enum(['caso', 'vuelta', 'reparto']).optional(), si: condition.optional(), si_falla: whenFails,
  /**
   * How the files it leaves in the folder the person chose are written (writing.ts): `mismo`, the
   * same file replaced each run; `nuevo`, a new one each run; `por_caso`, one per case, all kept.
   * The flow proposes it; the person may change it on the card.
   */
  escritura: z.enum(['mismo', 'nuevo', 'por_caso']).optional(),
  red: network.optional(),
});
/** A tool of a connector, as find_tools names it: the connector's name, `__` and the tool's. */
export const CONNECTOR_TOOL = /^[a-z][a-z0-9-]{0,40}__[A-Za-z0-9_.-]{1,120}$/;
const connectorTool = z.string().regex(CONNECTOR_TOOL, 'connector__tool, as find_tools names it (odoo__search_read)');
const aiTool = z.union([z.literal(READ_WEB), connectorTool]);
const read = z.strictObject({
  id, explica: explain, tipo: z.literal('ia'), modo: z.literal('leer'), instrucciones: flowFile,
  esquema: flowFile, si_vacio: z.record(z.string(), z.unknown()).optional(), modelo: model.optional(), si: condition.optional(), si_falla: whenFails,
});
const write = z.strictObject({
  id, explica: explain, tipo: z.literal('ia'), modo: z.literal('redactar'), instrucciones: flowFile,
  hechos: ref, modelo: model.optional(), si: condition.optional(), si_falla: whenFails,
});
/** What a general AI step is given: a field of an earlier case step, or `caso`, the data the split gave the case. */
const given = z.string().min(1).max(110).refine((x) => x === CASE_DATA || x === RUN_CASES || REF_PATTERN.test(x), '<paso>.<campo>, caso or casos');
/**
 * The general AI step: its instructions, the shape of its answer if it has one (`esquema`; without
 * it, a text, `{ texto }`), and what it is given: the case's document (`documento`) and fields of
 * earlier steps or the case's data (`datos`). `leer` and `redactar` are two forms of it.
 */
const general = z.strictObject({
  id, explica: explain, tipo: z.literal('ia'), modo: z.undefined().optional(), instrucciones: flowFile,
  esquema: flowFile.optional(), documento: z.boolean().optional(), datos: z.array(given).min(1).max(12).optional(),
  si_vacio: z.record(z.string(), z.unknown()).optional(), modelo: model.optional(), si: condition.optional(), si_falla: whenFails,
  /** `vuelta`: once at the end of the run, with the results of all its cases (`datos: ["casos"]`). */
  ambito: z.literal('vuelta').optional(),
  /**
   * What it may use before it answers (ai-tools.ts): `leer_web`, or a connector's tool. One that
   * changes something goes through the person's permissions, as in a `conector` step.
   */
  herramientas: z.array(aiTool).min(1).max(6).optional(),
  /** At most this many uses of its tools per case; without it, until it answers or its room is full. The card says it. */
  usos: z.number().int().min(1).max(100).optional(),
});
/**
 * The person's click. Its outputs are the flow's; one may let the person change a text (`edita`,
 * a field of an earlier step, shown filled in), which goes on to the steps after it as
 * `<paso>.texto`, with the output chosen as `<paso>.salida` and the comment as `<paso>.comentario`.
 */
const approval = z.strictObject({
  id, explica: explain, tipo: z.literal('visto_bueno'),
  campos: z.array(z.strictObject({ nombre: label, campo: ref })).min(1).max(12),
  salidas: z.array(z.strictObject({ id, texto: label, edita: ref.optional() })).min(1).max(8),
  si: condition.optional(),
});
/**
 * Leaves the case's own file in another place (spec 6, «Dejar el caso en otro sitio»): the folder
 * (and, if it says, the name) an earlier step gives, inside the folder the person chose for what the
 * flow leaves. Copied; moved only when the person chose it when creating the routine.
 */
const place = z.strictObject({ id, explica: explain, tipo: z.literal('dejar'), carpeta: ref, nombre: ref.optional(), si: condition.optional(), si_falla: whenFails });
/**
 * Calls a tool of one of the person's connectors (Odoo: search, create) with the case's data, no AI
 * (connector-step.ts): Battuta runs it with the connector's own keys, which no step ever sees.
 * `entrada` names the object an earlier step left for its arguments (or `caso`); none: `{}`.
 */
const connector = z.strictObject({ id, explica: explain, tipo: z.literal('conector'), herramienta: connectorTool, entrada: given.optional(), si: condition.optional(), si_falla: whenFails });
const step = z.discriminatedUnion('tipo', [python, z.discriminatedUnion('modo', [read, write, general]), approval, place, connector]);

/**
 * One thing the person points the flow at with the picker: a folder or a file, never a path the
 * session writes. `acepta` narrows a file to the extensions it takes (the orders file is a CSV);
 * the page filters the picker with it and Battuta checks it when the routine is created and on
 * every run. The choice is the routine's (kept when it is created), not the flow's.
 */
const entrada = z.strictObject({
  id,
  tipo: z.enum(['carpeta', 'fichero']),
  explica: explain,
  acepta: z.array(z.string().regex(/^\.[a-z0-9]{1,10}$/, 'an extension in lowercase, like .csv')).min(1).max(10).optional(),
});
/** At most this many things enter a flow: enough for a batch and the files it is compared with, never a list of folders. */
export const ENTRIES_MAX = 5;

const FlowFields = z.strictObject({
  version: z.literal(1),
  /** One thing enters (Battuta's first flows): the same as `entradas` with one entry called «entrada». */
  entrada: z.strictObject({ tipo: z.enum(['carpeta', 'fichero', 'nada']), explica: explain }).optional(),
  /** What the person points the flow at with the picker, one by one: a folder (a batch the split divides) or a file (something every case reads). */
  entradas: z.array(entrada).min(1).max(ENTRIES_MAX).optional(),
  /** The flow leaves files where the person chooses with the picker (the steps without `escribe`). */
  salida: z.strictObject({ explica: explain }).optional(),
  casos: z.strictObject({
    /** A folder of the project and a pattern: one case per file (the first form, without `entradas`). */
    carpeta: projectPath.optional(),
    patron: z.string().min(1).max(100).regex(/^[^/\\]+$/, 'a file name with * and ?, never a path').optional(),
    nombre: z.strictObject({ uno: label, varios: label }),
  }),
  pasos: z.array(step).min(1).max(20),
  resultado: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), ref).refine((r) => Object.keys(r).length > 0, 'at least one field'),
  /** The Python libraries its code steps use (libraries.ts): installed when a version is accepted, never when it runs. */
  librerias: LibrariesSchema.optional(),
});

const FlowSchema = FlowFields.superRefine((d, ctx) => {
  if (d.entrada && d.entradas) ctx.addIssue({ code: 'custom', path: ['entradas'], message: 'entrada or entradas, never both' });
  if (d.entrada?.tipo === 'nada' && d.entradas) ctx.addIssue({ code: 'custom', path: ['entradas'], message: 'this flow takes nothing from the person: no entradas' });
}).transform((d) => {
  const { entrada: one, ...rest } = d;
  // A flow from before the named entries (one `entrada`, `nada` included) is read as one entry called «entrada», or none.
  const entradas = d.entradas ?? (one && one.tipo !== 'nada' ? [{ id: 'entrada', tipo: one.tipo, explica: one.explica }] : []);
  // The open form says what enters (even «nada»); the first form says nothing and takes its cases from the project.
  return { ...rest, entradas, abierto: d.entrada !== undefined || d.entradas !== undefined };
});

export type FlowDefinition = z.infer<typeof FlowSchema>;
/** One thing that enters the flow, by its id, its kind and what it takes. */
export type Entrada = FlowDefinition['entradas'][number];
export type FlowStep = FlowDefinition['pasos'][number];
export type PythonStep = z.infer<typeof python>;
export type ReadStep = z.infer<typeof read>;
export type WriteStep = z.infer<typeof write>;
export type GeneralStep = z.infer<typeof general>;
export type AiStep = ReadStep | WriteStep | GeneralStep;
export type ApprovalStep = z.infer<typeof approval>;
export type PlaceStep = z.infer<typeof place>;
export type ConnectorStep = z.infer<typeof connector>;

export const isRunStep = (s: FlowStep): s is PythonStep | GeneralStep => (s.tipo === 'python' || (s.tipo === 'ia' && s.modo === undefined)) && s.ambito === 'vuelta';
/** The step that splits what the person chose into cases: the first, once per run. */
export const isSplitStep = (s: FlowStep): boolean => s.tipo === 'python' && s.ambito === 'reparto';
/** A step that runs once per case: not the split, not a run step. */
export const isCaseStep = (s: FlowStep): boolean => !isRunStep(s) && !isSplitStep(s);


/**
 * Why a path of the project is not acceptable as written, or null. Relative, with no `..`, no
 * empty part, no backslash or drive and no part that starts with a dot: that keeps out `.git`,
 * `.battuta-project` (where the flow itself lives) and hidden folders a script could use to leave
 * instructions for the next session. The real path is checked again on the disk (folder.ts).
 */
export function projectPathProblem(p: string): string | null {
  if (p.includes('\0') || p.includes('\\')) return 'no backslashes';
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) return 'a path relative to the project';
  const parts = p.split('/');
  if (parts.some((x) => x === '')) return 'no empty parts';
  if (parts.some((x) => x.startsWith('.'))) return 'no part starting with a dot (.git, .battuta-project, hidden folders, ..)';
  // A project can be synced to a Windows computer: a name it cannot keep is refused everywhere.
  for (const x of parts) {
    const bad = windowsNameProblem(x);
    if (bad) return `«${x}»: ${bad}`;
  }
  return null;
}

/** The same for a file of the flow, which also cannot be one of the examples. */
function flowFileProblem(p: string, ext: string, files: ReadonlyMap<string, string>): string | null {
  const bad = projectPathProblem(p);
  if (bad) return bad;
  if (p === 'ejemplos' || p.startsWith('ejemplos/')) return 'the examples are not part of the flow';
  if (!p.endsWith(ext)) return `a ${ext} file`;
  if (!files.has(p)) return `${p} is not in the flow folder`;
  return null;
}

/** The fields each object of flujo.json takes, for an answer that names an unknown one. */
const KEYS = {
  top: Object.keys(FlowFields.shape), casos: Object.keys(FlowFields.shape.casos.shape), nombre: ['uno', 'varios'],
  entrada: ['tipo', 'explica'], salida: ['explica'],
  python: Object.keys(python.shape), leer: Object.keys(read.shape), redactar: Object.keys(write.shape),
  ia: Object.keys(general.shape).filter((k) => k !== 'modo'), dejar: Object.keys(place.shape), conector: Object.keys(connector.shape),
  visto_bueno: Object.keys(approval.shape), campos: ['nombre', 'campo'], salidas: Object.keys(approval.shape.salidas.element.shape),
};

const valueAt = (raw: unknown, path: readonly PropertyKey[]): unknown =>
  path.reduce<unknown>((v, k) => (v !== null && typeof v === 'object' ? (v as Record<PropertyKey, unknown>)[k] : undefined), raw);

/** The fields the object at `path` takes, or null when it is not one of flujo.json's objects. */
function keysAt(raw: unknown, path: readonly PropertyKey[]): string[] | null {
  const p = path.map(String).join('.');
  if (p === '') return KEYS.top;
  if (p === 'casos') return KEYS.casos;
  if (p === 'casos.nombre') return KEYS.nombre;
  if (p === 'entrada' || p === 'salida') return KEYS[p];
  if (/^pasos\.\d+\.(campos|salidas)\.\d+$/.test(p)) return KEYS[path[2] as 'campos' | 'salidas'];
  if (!/^pasos\.\d+$/.test(p)) return null;
  const s = valueAt(raw, path) as { tipo?: unknown; modo?: unknown } | undefined;
  if (s?.tipo === 'python') return KEYS.python;
  if (s?.tipo === 'visto_bueno') return KEYS.visto_bueno;
  if (s?.tipo === 'dejar') return KEYS.dejar;
  if (s?.tipo === 'conector') return KEYS.conector;
  if (s?.tipo === 'ia') return s.modo === 'leer' ? KEYS.leer : s.modo === 'redactar' ? KEYS.redactar : KEYS.ia;
  return null;
}

/** A schema problem said so the session can write the fix: what is missing, what an object takes, how a field is named. */
function schemaMessage(i: z.core.$ZodIssue, raw: unknown): string {
  const value = valueAt(raw, i.path);
  if (i.code === 'unrecognized_keys') {
    if (i.keys.includes('si_falla') && /^pasos\.\d+$/.test(i.path.map(String).join('.'))) return 'si_falla is only for a python, ia, conector or dejar step of a case: the split, the steps at the end of the run and the visto_bueno stop when they fail';
    const takes = keysAt(raw, i.path);
    return `unknown field${i.keys.length > 1 ? 's' : ''} ${i.keys.map((k) => `«${k}»`).join(', ')}${takes ? `; this object takes only: ${takes.join(', ')}` : ''}`;
  }
  if (i.code === 'invalid_type' && value === undefined) return `missing: this field is required (${String(i.expected)})`;
  if (i.code === 'invalid_format' && i.message === '<paso>.<campo>') return `«${String(value)}» is not a field name: write <paso>.<campo>, the id of a step and a key of the JSON it leaves (comparar.estado)`;
  if (i.code === 'invalid_format' && typeof value === 'string') return `«${value}»: ${i.message}`;
  return i.message;
}

function schemaErrors(e: z.ZodError, raw: unknown): FlowError[] {
  return e.issues.map((i) => ({ rule: 'schema', at: i.path.join('.'), message: schemaMessage(i, raw) }));
}

/** Each problem of a step names it by its id too, as the session wrote it. */
function withStepNames(errors: FlowError[], raw: unknown): FlowError[] {
  return errors.map((e) => {
    const n = /^pasos\.(\d+)(\.|$)/.exec(e.at)?.[1];
    const id = n === undefined ? undefined : (valueAt(raw, ['pasos', Number(n)]) as { id?: unknown } | undefined)?.id;
    return typeof id === 'string' && id ? { ...e, message: `${e.message} (step «${id.slice(0, 40)}»)` } : e;
  });
}

/** The rules of the format that a schema cannot say (spec 6, «Las reglas que el formato comprueba»). */
export function checkRules(def: FlowDefinition, files: ReadonlyMap<string, string>): FlowError[] {
  const errors: FlowError[] = [];
  const err = (rule: string, at: string, message: string) => errors.push({ rule, at, message });

  // Where the cases come from: what the person chooses (`entradas`), or a folder of the project and a pattern.
  const choices = def.entradas;
  const legacy = def.casos.carpeta !== undefined || def.casos.patron !== undefined;
  if (def.abierto && legacy) err('input', 'casos', 'with entradas, the person chooses what enters: casos has no carpeta nor patron');
  if (!def.abierto && (def.casos.carpeta === undefined || def.casos.patron === undefined)) err('input', 'casos', 'without entradas, casos.carpeta and casos.patron say where the cases come from');
  // Each entry is one thing, with its own id and kind; a file may say the extensions it takes.
  const entryIds = new Set<string>();
  choices.forEach((e, i) => {
    if (entryIds.has(e.id)) err('duplicate-entry', `entradas.${i}.id`, `another entry is called «${e.id}»`);
    entryIds.add(e.id);
    if (e.acepta !== undefined && e.tipo !== 'fichero') err('entry-accept', `entradas.${i}.acepta`, 'only a file says the extensions it takes');
  });
  const projectPaths: [string, string][] = def.casos.carpeta !== undefined ? [['casos.carpeta', def.casos.carpeta]] : [];
  def.pasos.forEach((s, i) => {
    if (s.tipo !== 'python') return;
    (s.lee ?? []).forEach((p, j) => projectPaths.push([`pasos.${i}.lee.${j}`, p]));
    if (s.escribe !== undefined) projectPaths.push([`pasos.${i}.escribe`, s.escribe]);
  });
  for (const [at, p] of projectPaths) {
    const bad = projectPathProblem(p);
    if (bad) err('project-path', at, `«${p}»: ${bad}`);
  }

  const seen = new Map<string, FlowStep>();
  const caseSteps = new Set<string>();
  let approvalAt = -1;
  const refCheck = (at: string, text: string, earlier: Map<string, FlowStep>): FlowStep | null => {
    const r = parseRef(text);
    const target = r ? earlier.get(r.step) : undefined;
    if (!r || !target || !caseSteps.has(r.step)) {
      const steps = [...earlier.keys()].filter((k) => caseSteps.has(k));
      err('reference', at, `«${text}» does not name a field of an earlier case step (${steps.length ? `earlier case steps: ${steps.join(', ')}` : 'there is no earlier case step'})`);
      return null;
    }
    return target;
  };

  def.pasos.forEach((s, i) => {
    const at = `pasos.${i}`;
    if (seen.has(s.id)) err('duplicate-step', `${at}.id`, `another step is called «${s.id}»`);
    if (s.id === CASE_DATA || s.id === RUN_CASES) err('reserved-id', `${at}.id`, `«${s.id}» names the case's data or the run's cases: call the step otherwise`);
    // As plain booleans: the branches below look at the step's own fields.
    const run: boolean = (isRunStep as (x: FlowStep) => boolean)(s);
    const split = isSplitStep(s);
    // What a step does when it fails is a case's choice: the split or a run step that fails stops the run.
    if ('si_falla' in s && s.si_falla !== undefined && (run || split)) {
      err('si-falla', `${at}.si_falla`, 'si_falla is for a step of a case: the split and the steps at the end of the run stop the run when they fail');
    }
    if (split) {
      if (i !== 0) err('split-step', at, 'the split goes first: it makes the cases the other steps work on');
      if (!choices.length) err('split-step', at, 'a split divides what the person chooses (entradas) into cases');
      if (s.si !== undefined) err('split-step', `${at}.si`, 'the split runs once for the whole run and has no si');
    } else if (run) {
      if (def.pasos.slice(i + 1).some((x) => !isRunStep(x))) err('run-step', at, 'run steps go after every case step');
      if (s.si !== undefined) err('run-step', `${at}.si`, 'a run step runs once for the whole run and has no si');
    } else if (s.tipo === 'visto_bueno') {
      // Steps may follow the click (what the person approved or changed goes on), but a case asks once.
      if (approvalAt >= 0) err('approval-one', at, 'a case asks the person once: one visto_bueno');
      approvalAt = i;
    }
    if (s.si !== undefined && !run && !split) {
      const c = parseCondition(s.si);
      if ('error' in c) err('condition', `${at}.si`, c.error);
      else {
        const target = refCheck(`${at}.si`, `${c.step}.${c.field}`, seen);
        // `fallo` is Battuta's own: a step that did not fail leaves it null, whatever the model answered.
        if (target && c.field !== FAIL_FIELD && target.tipo !== 'python' && target.tipo !== 'visto_bueno') {
          err('si-not-python', `${at}.si`, 'an si names a field of a python step, .fallo (whether Battuta marked that step as failed) or what the person chose: whether a case reaches the person is decided by a code step, never by what the AI answered');
        }
      }
    }
    if (s.tipo === 'python' && s.escritura !== undefined && (!def.salida || s.escribe !== undefined || split)) {
      err('writing', `${at}.escritura`, 'escritura says how a step writes what it leaves in the folder the person chose: a step of a flow with salida, without escribe, never the split');
    }
    if (s.tipo === 'python') {
      (s.lee ?? []).forEach((p, j) => {
        const bad = projectPathProblem(p) ? null : workNameProblem(p, files.keys(), { input: choices.length > 0 });
        if (bad) err('work-name', `${at}.lee.${j}`, bad);
      });
    }
    if (s.tipo === 'ia' && s.modo === 'redactar') refCheck(`${at}.hechos`, s.hechos, seen);
    if (s.tipo === 'ia' && s.modo === undefined && run) {
      // At the end of the run: the run's cases, and what the run steps before it left; never a document.
      if (s.documento || s.si_vacio) err('ai-given', at, 'a step at the end of the run has no document of its own: it is given the run\'s cases (datos: ["casos"])');
      (s.datos ?? []).forEach((d, j) => {
        const r = parseRef(d);
        const target = r ? seen.get(r.step) : undefined;
        if (d !== RUN_CASES && !(target && isRunStep(target))) err('reference', `${at}.datos.${j}`, `«${d}» is not casos nor a field of an earlier run step`);
      });
      if (!s.datos) err('ai-given', at, 'a step at the end of the run is given the run\'s cases (datos: ["casos"])');
    } else if (s.tipo === 'ia' && s.modo === undefined) {
      (s.datos ?? []).forEach((d, j) => { if (d === RUN_CASES) err('reference', `${at}.datos.${j}`, '«casos» is for a step at the end of the run'); else if (d !== CASE_DATA) refCheck(`${at}.datos.${j}`, d, seen); });
      if (!s.documento && !s.datos) err('ai-given', at, 'an AI step is given the case\'s document (documento), data (datos) or both');
      if (s.si_vacio && !s.documento) err('ai-given', `${at}.si_vacio`, 'si_vacio is what the step gives when the document has no text: it needs documento');
    }
    if (s.tipo === 'visto_bueno') {
      s.campos.forEach((c, j) => refCheck(`${at}.campos.${j}.campo`, c.campo, seen));
      s.salidas.forEach((o, j) => { if (o.edita !== undefined) refCheck(`${at}.salidas.${j}.edita`, o.edita, seen); });
    }
    if (s.tipo === 'conector' && s.entrada !== undefined) {
      if (s.entrada === RUN_CASES) err('reference', `${at}.entrada`, '«casos» is for a step at the end of the run');
      else if (s.entrada !== CASE_DATA) refCheck(`${at}.entrada`, s.entrada, seen);
    }
    if (s.tipo === 'ia' && s.modo === undefined && s.herramientas && new Set(s.herramientas).size !== s.herramientas.length) err('ai-tools', `${at}.herramientas`, 'each tool once');
    if (s.tipo === 'ia' && s.modo === undefined && s.usos !== undefined && !s.herramientas) err('ai-tools', `${at}.usos`, 'usos counts the uses of herramientas, and the step has none');
    if (s.tipo === 'dejar') {
      if (!choices.length || !def.salida) err('place-step', at, 'a step that leaves the case elsewhere needs entradas (the case is a file the person chose) and salida (where it goes)');
      refCheck(`${at}.carpeta`, s.carpeta, seen);
      if (s.nombre !== undefined) refCheck(`${at}.nombre`, s.nombre, seen);
    }
    const fileChecks: [string, string, string][] = s.tipo === 'python'
      ? [['script', s.script, '.py']]
      : s.tipo === 'ia'
        ? [['instrucciones', s.instrucciones, '.md'], ...(s.modo !== 'redactar' && s.esquema !== undefined ? [['esquema', s.esquema, '.json'] as [string, string, string]] : [])]
        : [];
    for (const [key, p, ext] of fileChecks) {
      const bad = flowFileProblem(p, ext, files);
      if (bad) { err('flow-file', `${at}.${key}`, `«${p}»: ${bad}`); continue; }
      if (ext === '.json' && !isJsonObject(files.get(p)!)) { err('flow-file', `${at}.${key}`, `«${p}» is not a JSON object`); continue; }
      // The schema of a leer step is checked by Battuta, so it must be one Battuta checks (short-json.ts),
      // and its quotes in the one form Battuta compares with the document (ai-step.ts).
      const schema = ext === '.json' ? JSON.parse(files.get(p)!) as Record<string, unknown> : null;
      const schemaBad = schema ? jsonSchemaProblem(schema, { object: true }) ?? quotesSchemaProblem(schema) : null;
      if (schemaBad) err('schema-file', `${at}.${key}`, `«${p}»: ${schemaBad}`);
    }
    if (!seen.has(s.id)) seen.set(s.id, s);
    if (!run && !split) caseSteps.add(s.id);
  });
  if (!caseSteps.size) err('run-step', 'pasos', 'a flow needs at least one case step');
  const libs = def.librerias ? librariesProblem(def.librerias) : null;
  if (libs) err('libraries', `librerias.${libs.at}.nombre`, libs.message);
  for (const [name, text] of Object.entries(def.resultado)) refCheck(`resultado.${name}`, text, seen);
  return errors;
}

function isJsonObject(text: string): boolean {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === 'object' && v !== null && !Array.isArray(v);
  } catch { return false; }
}

/** flujo.json's text, checked against the schema and the rules, with the files of the flow. */
export function parseDefinition(text: string, files: ReadonlyMap<string, string>): FlowResult<{ definition: FlowDefinition }> {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) {
    return { ok: false, errors: [{ rule: 'json', at: 'flujo.json', message: (e as Error).message }] };
  }
  const parsed = FlowSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: withStepNames(schemaErrors(parsed.error, raw), raw) };
  const errors = checkRules(parsed.data, files);
  return errors.length ? { ok: false, errors: withStepNames(errors, raw) } : { ok: true, definition: parsed.data };
}

const sha256 = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');

function fingerprint(tag: string, files: ReadonlyMap<string, string | Buffer>, extra: [string, string][] = []): string {
  const h = createHash('sha256').update(`${tag}\n`);
  for (const p of [...files.keys()].sort()) h.update(`f\0${p}\0${sha256(files.get(p)!)}\n`);
  for (const [k, v] of [...extra].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) h.update(`m\0${k}\0${v}\n`);
  return h.digest('hex');
}

/**
 * The flow's fingerprint: every file of the flow (examples apart) and the resolved model of each
 * AI step, so a byte of a script or another model is another version. Data the steps read, the
 * schedule and what Battuta brings stay out on purpose (spec 6, «Las dos huellas»).
 */
export function flowFingerprint(files: ReadonlyMap<string, string>, models: ReadonlyMap<string, string | null>): string {
  return fingerprint('battuta-flow-v1', files, [...models].map(([k, v]) => [k, v ?? '']));
}

/** The examples' fingerprint: every file under ejemplos/, so cutting or changing one is seen. */
export function examplesFingerprint(files: ReadonlyMap<string, Buffer>): string {
  return fingerprint('battuta-flow-examples-v1', files);
}

export const caseKeyOf = (bytes: Buffer): string => sha256(bytes);

/**
 * Whether a file name is a case of `patron` (`*` and `?`, no paths). Without minding case: a
 * scanner that writes `.PDF` should not leave its invoices out of a flow written for `*.pdf`.
 */
export function matchesPattern(name: string, patron: string): boolean {
  const re = patron.split('').map((ch) => (ch === '*' ? '[^/]*' : ch === '?' ? '[^/]' : ch.replace(/[.+^${}()|[\]\\]/g, '\\$&'))).join('');
  return new RegExp(`^${re}$`, 'iu').test(name);
}
