import { join } from 'node:path';
import type { FlowCardStep, FlowSketchView } from '../../shared/api/flow-proposal.ts';
import { entryKind, namesIn, readPlain, readTree, writtenAt } from '../../system/flow-files.ts';
import { realPathNow } from '../../system/fsinfo.ts';
import { parseCondition } from './condition.ts';
import { FLOW_LIMITS, FLOW_NAME } from './folder.ts';

/**
 * «Nuevo flujo» (tanda 2, «Dibujo junto al chat»): the flow a session is writing, drawn beside its
 * chat while it writes it. Which flow of `.battuta-project/flujos/` it is, and what of its flujo.json
 * can be drawn before it passes the format. It only reads, never through a link and never more
 * than a flow's file may weigh; nothing of the flow runs. A flow that passes the format is drawn
 * from the format's own reading (publish.ts, `draftSteps`), never from this one.
 */

/** How many folders of `flujos/` are looked at, and how many steps of a half-written flow are drawn. */
const FOLDERS_MAX = 200;
const STEPS_MAX = 60;
/** The format's own lengths: a sentence of a step and a label. */
const EXPLAIN_MAX = 400;
const LABEL_MAX = 60;

/** `.battuta-project/flujos/` of `cwd`, when each level is a real folder, never a link. */
async function flowsFolder(cwd: string): Promise<string | null> {
  const root = await realPathNow(cwd);
  if (!root) return null;
  let dir = root;
  for (const part of ['.battuta-project', 'flujos']) {
    dir = join(dir, part);
    if (await entryKind(dir) !== 'folder') return null;
  }
  return dir;
}

/** Each flow folder of `flujos/` and when it was last written (itself or its flujo.json); at most FOLDERS_MAX, never a link. */
export async function flowsNow(cwd: string): Promise<Record<string, number>> {
  const dir = await flowsFolder(cwd);
  const out: Record<string, number> = {};
  if (!dir) return out;
  const names = await namesIn(dir).catch(() => []);
  for (const name of names.filter((n) => FLOW_NAME.test(n)).sort().slice(0, FOLDERS_MAX)) {
    const folder = join(dir, name);
    if (await entryKind(folder) !== 'folder') continue;
    out[name] = Math.max(await writtenAt(folder) ?? 0, await writtenAt(join(folder, 'flujo.json')) ?? 0);
  }
  return out;
}

/**
 * The flow the session is writing: of the folders of `flujos/` it created or changed, the one
 * written last. `before` is what `flowsNow` saw when its folder was ready, before its first turn
 * (a new worktree brings the project's flows with new dates, never taken for its own): a folder
 * that was not there, or written since. A session without that listing (from before it was kept)
 * counts what was written at `before` or later.
 */
export async function writingFlow(cwd: string, before: Record<string, number> | number): Promise<string | null> {
  const mine = ([name, at]: [string, number]) => typeof before === 'number' ? at >= before : !Object.hasOwn(before, name) || at > before[name]!;
  let best: { name: string; at: number } | null = null;
  for (const [name, at] of Object.entries(await flowsNow(cwd))) {
    if (mine([name, at]) && (!best || at > best.at)) best = { name, at };
  }
  return best?.name ?? null;
}

/** The flujo.json of the flow `name` as text, read once without a link; null when it is not there yet or cannot be read. */
export async function flowText(cwd: string, name: string): Promise<string | null> {
  if (!FLOW_NAME.test(name)) return null;
  const dir = await flowsFolder(cwd);
  if (!dir || await entryKind(join(dir, name)) !== 'folder') return null;
  const got = await readPlain(join(dir, name, 'flujo.json'), FLOW_LIMITS.fileBytes).catch(() => null);
  return got && 'bytes' in got && got.bytes ? got.bytes.toString('utf8') : null;
}

/**
 * The files of the flow folder (its examples apart), to say which steps still have theirs to write;
 * empty when it cannot be listed as a flow folder, so every step with a file shows as pending.
 */
export async function flowFilesNow(cwd: string, name: string): Promise<ReadonlySet<string>> {
  if (!FLOW_NAME.test(name)) return new Set();
  const dir = await flowsFolder(cwd);
  if (!dir || await entryKind(join(dir, name)) !== 'folder') return new Set();
  const tree = await readTree(join(dir, name), FLOW_LIMITS, { skipTop: 'ejemplos', text: false }).catch(() => null);
  return new Set(tree?.ok ? tree.files.keys() : []);
}

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

/** The files a step names and that have to be in the flow folder; none for a step that writes nothing. */
function stepFiles(p: Record<string, unknown>): string[] {
  if (p.tipo === 'python') return [text(p.script, 200) ?? ''];
  if (p.tipo !== 'ia') return [];
  const own = [text(p.instrucciones, 200) ?? ''];
  if (p.modo === 'leer' || (p.modo === undefined && p.esquema !== undefined)) own.push(text(p.esquema, 200) ?? '');
  return own;
}

/** One step as far as it is written: its id, who does it and its sentence; null when it does not say who yet. */
function stepOf(raw: unknown, files?: ReadonlySet<string>): FlowCardStep | null {
  const p = record(raw);
  const id = text(p?.id, 40);
  if (!p || !id) return null;
  const siFalla: { si_falla?: 'parar' | 'seguir' } = p.si_falla === 'parar' || p.si_falla === 'seguir' ? { si_falla: p.si_falla } : {};
  const when = typeof p.si === 'string' && !('error' in parseCondition(p.si)) ? { when: p.si } : {};
  // A step whose script or instructions are not there yet: the drawing says «por escribir».
  const pending = files && stepFiles(p).some((f) => !f || !files.has(f)) ? { pending: true as const } : {};
  const base = { id, explica: text(p.explica, EXPLAIN_MAX) ?? '', ...when, ...siFalla, ...pending };
  if (p.tipo === 'python') return { ...base, kind: 'code', ...(p.ambito === 'reparto' ? { split: true } : {}), ...(p.ambito === 'vuelta' ? { perRun: true } : {}) };
  if (p.tipo === 'dejar') return { ...base, kind: 'code', place: true };
  if (p.tipo === 'ia') {
    const reads = p.modo === 'leer' || (p.modo === undefined && p.documento === true);
    return { ...base, kind: 'ai', ...(p.modo === undefined && p.ambito === 'vuelta' ? { perRun: true } : {}), ai: { mode: reads ? 'read' : 'write', model: text(p.modelo, 200), service: null } };
  }
  if (p.tipo === 'visto_bueno') {
    const fields = (Array.isArray(p.campos) ? p.campos : []).map((c) => text(record(c)?.nombre, LABEL_MAX)).filter((x): x is string => !!x);
    const outputs = (Array.isArray(p.salidas) ? p.salidas : []).flatMap((s) => {
      const o = record(s);
      const oid = text(o?.id, 40);
      const label = text(o?.texto, LABEL_MAX);
      return oid && label ? [{ id: oid, text: label }] : [];
    });
    return { ...base, kind: 'approval', fields, outputs };
  }
  return null;
}

/**
 * What of a flujo.json that does not pass the format yet can be drawn: the steps that already say
 * who does them, in their order. Its conditions are drawn only when they can be read. With the flow
 * folder's `files`, a step whose script or instructions are not there yet is marked `pending`
 * («por escribir»), so a design waiting for its code is drawn instead of failing.
 */
export function sketchOf(flow: string, json: string | null, files?: ReadonlySet<string>): FlowSketchView {
  let raw: unknown = null;
  try { raw = json === null ? null : JSON.parse(json); } catch { raw = null; }
  const def = record(raw);
  const seen = new Set<string>();
  const steps: FlowCardStep[] = [];
  for (const s of (Array.isArray(def?.pasos) ? def.pasos : []).slice(0, STEPS_MAX)) {
    const step = stepOf(s, files);
    if (!step || seen.has(step.id)) continue;
    seen.add(step.id);
    steps.push(step);
  }
  const name = record(record(def?.casos)?.nombre);
  const one = text(name?.uno, LABEL_MAX);
  const many = text(name?.varios, LABEL_MAX);
  return { flow, ready: false, steps, noun: one && many ? { one, many } : null };
}
