import { flowFingerprint, parseDefinition } from './definition.ts';
import { FlowPublishError, resolvedModels } from './publish.ts';
import { FlowStoreError, type StoredVersion } from './store-state.ts';

/**
 * The model of one AI step, chosen by the person on the step's card (plan of Flujos, tanda 3): the
 * version that runs, with `modelo` written on that step of its flujo.json — or taken out, which is
 * «Por defecto». Everything else stays byte for byte: the scripts, the examples, the acceptance and
 * the libraries. The model is part of the fingerprint, so what comes out is another version, kept
 * as any other; nothing runs until the routine's next run reads it.
 */

/** The new version of a flow routine with one step's own model set; `null` takes it out. */
export function withStepModel(v: StoredVersion, stepId: string, model: string | null, o: { routineModel: string | null; by: string; at: number }): StoredVersion {
  const files = new Map(Object.entries(v.files));
  const text = files.get('flujo.json');
  if (text === undefined) throw new FlowPublishError('invalid', 'the version has no flujo.json');
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new FlowPublishError('invalid', 'flujo.json is not JSON'); }
  const steps = (raw as { pasos?: unknown }).pasos;
  if (!Array.isArray(steps)) throw new FlowPublishError('invalid', 'flujo.json has no steps');
  const step = steps.find((s): s is Record<string, unknown> => !!s && typeof s === 'object' && (s as { id?: unknown }).id === stepId);
  if (!step) throw new FlowStoreError('not-found', `no step ${stepId}`);
  // Only an AI step has a model of its own: the code, a click and leaving the case have none.
  if (step.tipo !== 'ia') throw new FlowStoreError('not-found', `${stepId} is not an AI step`);
  if ((step.modelo ?? null) === model) return v;
  if (model === null) delete step.modelo;
  else step.modelo = model;
  files.set('flujo.json', `${JSON.stringify(raw, null, 2)}\n`);
  const parsed = parseDefinition(files.get('flujo.json')!, files);
  if (!parsed.ok) throw new FlowPublishError('invalid', 'the flow is not valid', parsed.errors);
  // «Por defecto» is no `modelo` on the step: it then runs the routine's model, as any step that says
  // none does (`stepModel`), which is what the run reads from the version's models.
  const models = resolvedModels(parsed.definition, o.routineModel);
  const fingerprint = flowFingerprint(files, new Map(Object.entries(models)));
  if (fingerprint === v.fingerprint) return v;
  return { ...v, fingerprint, files: Object.fromEntries(files), models, acceptedBy: o.by, acceptedAt: o.at };
}
