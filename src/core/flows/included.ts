import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { includedFlowOf, type IncludedFlow } from '../../kit/flows.ts';
import { readTree } from '../../system/flow-files.ts';
import { flowFingerprint, parseDefinition, type FlowDefinition, type FlowError, type FlowResult } from './definition.ts';
import { FLOW_LIMITS } from './folder.ts';

/**
 * The flows Battuta brings, as files (plan of Flujos, C4): the kit's folder is read once and checked
 * against the format as any other flow is. Its files are whole: what enters and where it leaves are
 * the person's choices at «Crear» (kept with the routine), never a path written here, so the same
 * scripts and instructions run in the person's project and in the demo.
 */

export const KIT_FLOWS = fileURLToPath(new URL('../../kit/flows/', import.meta.url));

export type IncludedCode = 'unknown' | 'invalid' | 'changed' | 'exists' | 'no-project' | 'no-assistant' | 'needs-confirmation' | 'not-demo' | 'flow-input' | 'flow-output' | 'flow-limits' | 'flow-writing' | 'flow-allow';

export class IncludedFlowError extends Error {
  readonly code: IncludedCode;
  readonly errors: FlowError[];
  /** Which thing that enters, or why the place is not one (the page names it). */
  readonly detail: { reason?: string; entry?: string } | null;
  constructor(code: IncludedCode, message: string, errors: FlowError[] = [], detail: { reason?: string; entry?: string } | null = null) {
    super(message);
    this.name = 'IncludedFlowError';
    this.code = code;
    this.errors = errors;
    this.detail = detail;
  }
}

/** The catalog entry of an included flow, or `unknown` (the route answers 404). */
export function includedFlowOr(id: string): IncludedFlow {
  const f = includedFlowOf(id);
  if (!f) throw new IncludedFlowError('unknown', `«${id}» is not an included flow`);
  return f;
}

/** The flow's folder of the kit by its path (`flujo.json`, a script…), examples apart. */
export async function readIncludedFiles(f: IncludedFlow): Promise<ReadonlyMap<string, string>> {
  const dir = join(KIT_FLOWS, f.kit);
  const tree = await readTree(dir, FLOW_LIMITS, { skipTop: 'ejemplos', text: true });
  if (!tree.ok) throw new IncludedFlowError('invalid', `the included flow could not be read: ${tree.problem.kind} ${tree.problem.path}`);
  return new Map([...tree.files].map(([p, b]) => [p, b.toString('utf8')]));
}

/** The kit's files, checked against the format as any flow is (its entries and its salida included). */
export function resolveIncluded(_f: IncludedFlow, source: ReadonlyMap<string, string>): FlowResult<{ files: ReadonlyMap<string, string>; definition: FlowDefinition }> {
  const json = source.get('flujo.json');
  if (json === undefined) return { ok: false, errors: [{ rule: 'missing', at: 'flujo.json', message: 'the included flow has no flujo.json' }] };
  const parsed = parseDefinition(json, source);
  if (!parsed.ok) return parsed;
  return { ok: true, files: source, definition: parsed.definition };
}

/** The fingerprint of a resolved flow with these models: what the card shows and «Crear» sends back. */
export const includedPrint = (files: ReadonlyMap<string, string>, models: ReadonlyMap<string, string | null>): string => flowFingerprint(files, models);

/** The examples the kit ships for the demo, to copy into its flow's folder. */
export const kitExamplesOf = (f: IncludedFlow): string => join(KIT_FLOWS, f.kit, 'ejemplos');
