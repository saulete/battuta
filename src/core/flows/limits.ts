import { modelAllowed, type HeldLimits } from '../../shared/session-limits.ts';
import type { FlowDefinition } from './definition.ts';
import { stepModel } from './ai-step.ts';
import { stepReach } from './reach.ts';

/**
 * Why trying or running a flow would leave the limits of its project (spec 6, «Los límites de un proyecto»),
 * or null: an AI step on a model the project does not allow (its own, else the routine's, compared as
 * the reference that answers, `canon`), a step that reaches the web (code with `red`, an AI step that
 * reads pages) when the project does not allow it, or a connector it does not allow. `codeLoose`: this
 * computer does not enclose a step of code, so any one has the network, declared or not; without the
 * web, none runs. Pure: from flujo.json only, before anything runs or is asked.
 */
export function flowBeyondLimits(def: FlowDefinition, limits: HeldLimits, routineModel: string | null, o: { canon?: (ref: string) => string; codeLoose?: boolean } = {}): string | null {
  const why: string[] = [];
  for (const step of def.pasos) {
    if (step.tipo === 'ia') {
      const model = stepModel(step, routineModel);
      if (!modelAllowed(model, limits.models, o.canon)) why.push(`step «${step.id}» runs on ${model ?? 'no model it names'}, and this project allows only ${(limits.models ?? []).join(', ')}`);
    }
    if (step.tipo === 'python' && !limits.web && o.codeLoose) {
      why.push(`step «${step.id}» runs code this computer does not enclose, so it would have the web, which this project does not allow`);
      continue;
    }
    const reach = stepReach(step);
    if (!reach) continue;
    if (!limits.web && (reach.internet || reach.readsWeb)) why.push(`step «${step.id}» reaches the web, which this project does not allow`);
    const connectors = limits.connectors;
    for (const t of reach.tools ?? []) {
      if (connectors && !connectors.includes(t.connector)) why.push(`step «${step.id}» uses the connector «${t.connector}», which this project does not allow`);
    }
  }
  if (!why.length) return null;
  return `This session works in a project with limits on what leaves it, and this flow would go beyond them: ${why.join('; ')}. Nothing was tried. Give \`model\` one the project allows, or change the flow.`;
}
