import type { FlowStepReach } from '../../shared/api/flow-proposal.ts';
import { CATALOG } from '../../mcp/catalog.ts';
import { ANY_SITE, type FlowDefinition, type FlowStep } from './definition.ts';
import { READ_WEB, splitTool, type FlowTools } from './connector-step.ts';

/**
 * What a flow reaches beyond the computer, step by step (spec 6, «Pasos que salen a internet»): the
 * card says it before «Crear», and a change that adds some says it as new. Pure: from flujo.json only.
 */

/** A connector the catalogue files under search (Brave Search): the card says «Busca en la web». */
const searches = (connector: string): boolean => CATALOG.some((e) => e.id === connector && e.category === 'search');

const tool = (name: string) => {
  const { connector, tool: t } = splitTool(name);
  return { connector, tool: t, ...(searches(connector) ? { search: true } : {}) };
};

/** What one step reaches; null: nothing beyond the computer. */
export function stepReach(s: FlowStep): FlowStepReach | null {
  if (s.tipo === 'python' && s.red !== undefined) return { internet: s.red === ANY_SITE ? 'any' : [...s.red] };
  if (s.tipo === 'conector') return { call: true, tools: [tool(s.herramienta)] };
  if (s.tipo === 'ia' && s.modo === undefined && s.herramientas?.length) {
    const tools = s.herramientas.filter((h) => h !== READ_WEB).map(tool);
    return { ...(s.herramientas.includes(READ_WEB) ? { readsWeb: true } : {}), ...(tools.length ? { tools } : {}), ...(s.usos ? { uses: s.usos } : {}) };
  }
  return null;
}

/** Each thing a step reaches, as a key: two versions are compared by these. */
function keys(r: FlowStepReach): string[] {
  const out: string[] = [];
  if (r.internet === 'any') out.push('internet:any');
  else for (const site of r.internet ?? []) out.push(`internet:${site}`);
  if (r.readsWeb) out.push('web');
  for (const t of r.tools ?? []) out.push(`${r.call ? 'call' : 'tool'}:${t.connector}__${t.tool}`);
  return out;
}

/**
 * What the new version reaches that the old one did not, by step: a step that goes out where none
 * did, another site, another tool. A site of a list is not new when the old version went anywhere.
 */
export function reachAdded(before: FlowDefinition, now: FlowDefinition): { step: string; reach: FlowStepReach }[] {
  const old = new Set(before.pasos.flatMap((s) => { const r = stepReach(s); return r ? keys(r) : []; }));
  const out: { step: string; reach: FlowStepReach }[] = [];
  for (const s of now.pasos) {
    const r = stepReach(s);
    if (!r) continue;
    const fresh = new Set(keys(r).filter((k) => !old.has(k) && !(k.startsWith('internet:') && old.has('internet:any'))));
    if (!fresh.size) continue;
    const internet = r.internet === 'any' ? (fresh.has('internet:any') ? 'any' as const : undefined) : r.internet?.filter((x) => fresh.has(`internet:${x}`));
    const tools = r.tools?.filter((t) => fresh.has(`${r.call ? 'call' : 'tool'}:${t.connector}__${t.tool}`));
    out.push({
      step: s.id,
      reach: {
        ...(internet && internet.length ? { internet } : {}), ...(r.readsWeb && fresh.has('web') ? { readsWeb: true } : {}),
        ...(tools?.length ? { tools } : {}), ...(r.call && tools?.length ? { call: true } : {}),
      },
    });
  }
  return out;
}

/** Whether a code step of the flow goes out to the internet: on a Mac, the card warns next to the enclosure's box. */
export const codeOnline = (def: FlowDefinition): boolean => def.pasos.some((s) => s.tipo === 'python' && s.red !== undefined);

/**
 * What a step reaches, said for this computer and the person's connectors now: a tool the
 * connector marks as only looking up (`reads`; unknown or unmarked: it may change things), a code
 * step that goes out running loose (`local`), or reaching the private network by the setting.
 */
export async function placedReach(r: FlowStepReach, o: { local: boolean; privateNetwork?: boolean; describe?: FlowTools['describe'] | undefined }): Promise<FlowStepReach> {
  const tools = r.tools && o.describe
    ? await Promise.all(r.tools.map(async (t) => ((await o.describe!(t.connector, t.tool).catch(() => null))?.readOnly ? { ...t, reads: true } : t)))
    : r.tools;
  return {
    ...r, ...(tools ? { tools } : {}), ...(r.internet && o.local ? { local: true } : {}),
    ...(r.internet && !o.local && o.privateNetwork ? { privateNetwork: true } : {}),
  };
}

/**
 * Whether a code step that goes out runs loose here, with the computer's own network (no enclosure:
 * the person confirmed it). Enclosed, fully or in part, it goes out only through Battuta's proxy.
 */
export const reachesLocal = (coverage: 'full' | 'partial' | 'none'): boolean => coverage === 'none';
