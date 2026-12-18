import { flowBeyondLimits, type FlowDefinition } from '../flows/index.ts';
import { modelAllowed, type HeldLimits } from '../../shared/session-limits.ts';

/**
 * A routine of a project with limits (spec 6, «Los límites de un proyecto»), proposed by its session or
 * run by the clock, whoever made it: a script runs a program with the network, so not without the
 * web; a flow keeps the limits on its steps (flowBeyondLimits); an AI routine runs on a model the
 * project allows (its session is held again when it launches). Why it would go beyond them, or null.
 */
export interface HeldRoutine {
  kind: 'ai' | 'script' | 'flow';
  model?: string | null | undefined;
  /** A flow's definition, read before it is judged; null when it cannot be read (refused). */
  flow?: FlowDefinition | null;
}

export function routineBeyond(r: HeldRoutine, limits: HeldLimits, o: { canon?: (ref: string) => string; codeLoose?: boolean } = {}): string | null {
  const said = (why: string) => `This project has limits on what leaves it: ${why}. Nothing was proposed or run.`;
  if (r.kind === 'script') return limits.web ? null : said('a script routine runs a program that would have the web, which this project does not allow');
  if (r.kind === 'flow') {
    if (!r.flow) return said('its flow cannot be read to check its steps');
    return flowBeyondLimits(r.flow, limits, r.model ?? null, o);
  }
  if (r.model && !modelAllowed(r.model, limits.models, o.canon)) return said(`its model ${r.model} is not one this project allows (${(limits.models ?? []).join(', ')})`);
  return null;
}
