import type { FlowRegisterRunDetail, FlowRegisterRuns } from '../../../src/shared/api.ts';
import { post, request } from './http.ts';

/**
 * The register of a routine's runs (P9b): the page reads it from the flow's saved state, never from
 * the project. The CSV of decisions comes with the server's name, decoded from its header.
 */
export const flowRegisterApi = {
  async flowRuns(routineId: string, limit = 20): Promise<FlowRegisterRuns> {
    return (await request(`/api/flows/routines/${encodeURIComponent(routineId)}/runs?limit=${limit}`)).json();
  },
  async flowRun(routineId: string, runId: string): Promise<FlowRegisterRunDetail> {
    return (await request(`/api/flows/routines/${encodeURIComponent(routineId)}/runs/${encodeURIComponent(runId)}`)).json();
  },
  /** «Descargar la hoja»: every decision of the routine, with the ones each corrects. */
  async flowDecisions(routineId: string): Promise<{ blob: Blob; name: string }> {
    const res = await request(`/api/flows/routines/${encodeURIComponent(routineId)}/decisions.csv`);
    const header = res.headers.get('content-disposition') ?? '';
    const named = /filename\*=UTF-8''([^;]+)/i.exec(header);
    return { blob: await res.blob(), name: named ? decodeURIComponent(named[1]!) : 'decisiones.csv' };
  },
  /** Change the decision in force: a new row that names the one the person saw. */
  flowChangeDecision(cardId: string, body: { salida: string; comment?: string; replaces: string }): Promise<{ decision: { id: string } | null }> {
    return post(`/api/flows/cards/${encodeURIComponent(cardId)}/change`, body);
  },
};
