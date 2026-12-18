import type { T } from './i18n/t.ts';
import type { FlowCardStep, FlowStepReach } from './api.ts';

/**
 * What a step reaches beyond this computer, in the person's words (spec 6, «Pasos que salen a
 * internet»): «Sale a internet: a cualquier sitio», «Consulta en odoo: search_read», «Puede cambiar
 * en odoo: create», «Busca en la web con brave-search». The card, «Qué hace» and a trial's question
 * say it before anything runs. A tool is said to only look up only when it is marked so.
 */
export function reachLines(r: FlowStepReach, tr: T): string[] {
  const out: string[] = [];
  if (r.internet === 'any') out.push(tr(r.local ? 'flows.reach.internetAnyLocal' : 'flows.reach.internetAny'));
  else if (r.internet?.length) {
    const sites = { sites: r.internet.join(', ') };
    out.push(r.local ? `${tr('flows.reach.internetSitesLocal', sites)}. ${tr('flows.reach.sitesNotHeld')}` : tr('flows.reach.internetSites', sites));
  }
  if (r.privateNetwork) out.push(tr('flows.reach.privateNetwork'));
  for (const t of r.tools ?? []) {
    const named = { connector: t.connector, tool: t.tool };
    if (t.search && !r.call) out.push(tr('flows.reach.search', { connector: t.connector }));
    else if (t.reads) out.push(tr('flows.reach.consults', named));
    else out.push(tr(r.call ? 'flows.reach.changes' : 'flows.reach.changesAi', named));
  }
  if (r.readsWeb) out.push(tr('flows.reach.readsWeb'));
  if (r.uses) out.push(tr('flows.reach.uses', { n: r.uses }));
  return out;
}

/** Every step that reaches beyond this computer, by its number: «Paso 2: Busca en la web con brave-search · Lee páginas web». */
export function reachByStep(steps: Pick<FlowCardStep, 'id' | 'reach'>[], tr: T, only?: { step: string; reach: FlowStepReach }[]): string[] {
  const n = new Map(steps.map((s, i) => [s.id, i + 1]));
  const list = only ?? steps.flatMap((s) => (s.reach ? [{ step: s.id, reach: s.reach }] : []));
  return list.map((x) => tr('flows.flowCard.reachStep', { n: n.get(x.step) ?? '?', what: reachLines(x.reach, tr).join(' · ') }));
}
