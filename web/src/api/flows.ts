import type { FlowAcceptChoice, FlowCardView, FlowDraftView, FlowCardsView, FlowDecisionView, FlowMemoryView, FlowProposalView, FlowRoutineView, IncludedFlowCardView, IncludedFlowChoice, IncludedFlowDemoView, IncludedFlowUse, IncludedFlowView } from '../../../src/shared/api.ts';
import { post, request } from './http.ts';

export const flowsApi = {
  /** «Incluidos en Battuta»: the kit's flows, their demo while it is there and this computer's enclosure. */
  async includedFlows(): Promise<IncludedFlowView[]> {
    return ((await (await request('/api/flows/included')).json()) as { flows: IncludedFlowView[] }).flows;
  },
  /** The card of an included flow with the places the person chose: what «Crear» sends back. */
  includedCard: (id: string, choice: IncludedFlowChoice): Promise<IncludedFlowCardView> =>
    post<IncludedFlowCardView>(`/api/flows/included/${encodeURIComponent(id)}/card`, choice),
  /** «Crear»: the routine in the person's project, with the places they chose. */
  includedUse: (id: string, body: IncludedFlowUse): Promise<{ routineId: string; projectId: string }> =>
    post(`/api/flows/included/${encodeURIComponent(id)}/use`, body),
  /** «Ver cómo funciona»: the demo project and a real run over invented examples. */
  includedDemo: (id: string, confirm: boolean): Promise<IncludedFlowDemoView> =>
    post<IncludedFlowDemoView>(`/api/flows/included/${encodeURIComponent(id)}/demo`, { confirm }),
  /** «Borrar el ejemplo»: its routine and its folder, to the trash. */
  includedRemoveDemo: (id: string): Promise<void> => post(`/api/flows/included/${encodeURIComponent(id)}/demo/remove`, {}),
  /** «Nuevo flujo»: the flow the session is writing, as it is on the disk now, to draw it beside the chat. */
  async sessionFlowDraft(sessionId: string): Promise<FlowDraftView> {
    return (await request(`/api/routines/session-flow/${encodeURIComponent(sessionId)}`)).json();
  },
  /** The card of a routine with steps that a session proposed, built by the server (P8a). */
  async flowProposal(proposalId: string): Promise<FlowProposalView> {
    return (await request(`/api/routines/proposals/${encodeURIComponent(proposalId)}/flow`)).json();
  },
  /** «Probar» on that card, with the brakes and tops it has now: it goes on in the proposal's session; the card is read again for the trial. */
  tryFlowProposal: (proposalId: string, brakes: Pick<FlowAcceptChoice, 'flowLimits' | 'flowAllow'> = {}): Promise<void> => post(`/api/routines/proposals/${encodeURIComponent(proposalId)}/flow/try`, brakes),
  /** «Qué hace» of a routine with steps: its stored copy, how it was accepted and whether it runs here. */
  async flowRoutine(routineId: string): Promise<FlowRoutineView> {
    return (await request(`/api/routines/${encodeURIComponent(routineId)}/flow`)).json();
  },
  /** The box again, for this computer: the version the answer names. */
  confirmFlowRoutine: (routineId: string, print: string): Promise<void> =>
    post(`/api/routines/${encodeURIComponent(routineId)}/flow/confirm`, { print, confirm: true }),
  /** «Cambiar» in «Qué hace»: what the person chose again with the picker, checked as «Crear»; «Qué hace» with it. */
  chooseFlowRoutine: (routineId: string, choice: Pick<FlowAcceptChoice, 'flowInputs' | 'flowOutput' | 'flowLimits' | 'flowMove' | 'flowWriting'>): Promise<FlowRoutineView> =>
    post<FlowRoutineView>(`/api/routines/${encodeURIComponent(routineId)}/flow/chosen`, choice),
  /** The model of one AI step, on its card: the reference, or null for «Por defecto»; «Qué hace» with the new version. */
  setFlowStepModel: (routineId: string, stepId: string, model: string | null): Promise<FlowRoutineView> =>
    post<FlowRoutineView>(`/api/routines/${encodeURIComponent(routineId)}/flow/steps/${encodeURIComponent(stepId)}/model`, { model }),
  /** «Volver a esta versión»: a file the routine replaced, back as a run (or the person) left it; the one there now is kept first (`kept`). */
  restoreFlowVersion: (routineId: string, versionId: string): Promise<{ path: string; same?: true; kept?: string }> =>
    post(`/api/routines/${encodeURIComponent(routineId)}/flow/versions/${encodeURIComponent(versionId)}/restore`, {}),
  /** «Memoria del flujo» in Ajustes: what the flow keeps between runs now. */
  async flowMemory(routineId: string): Promise<FlowMemoryView> {
    return (await request(`/api/routines/${encodeURIComponent(routineId)}/flow/memory`)).json();
  },
  /** «Empezar de cero»: the empty memory as one more version, so «Volver a la anterior» brings the old one back. */
  resetFlowMemory: (routineId: string): Promise<FlowMemoryView> =>
    post<FlowMemoryView>(`/api/routines/${encodeURIComponent(routineId)}/flow/memory/reset`, {}),
  /** «Volver a la anterior»: drops the version in force; 409 `no-memory` when there is none before it. */
  backFlowMemory: (routineId: string): Promise<FlowMemoryView> =>
    post<FlowMemoryView>(`/api/routines/${encodeURIComponent(routineId)}/flow/memory/back`, {}),
  /** A new session about a routine and its steps, with its context as the first message: «Pasarla a pasos», «Arreglarla», «Editar con IA», «Buscar mejoras». */
  routineSession: (routineId: string, o: { purpose: 'steps' | 'fix' | 'edit' | 'improve'; run?: string; step?: string; text?: string; folderTrust?: 'without' }): Promise<{ sessionId: string }> =>
    post<{ sessionId: string }>(`/api/routines/${encodeURIComponent(routineId)}/session`, o),
  /** The failure the latest runs of a routine with steps show repeated, or null. */
  async flowHint(routineId: string): Promise<{ hint: { step: string; label: string; error: string; runs: number; run: string } | null }> {
    return (await request(`/api/routines/${encodeURIComponent(routineId)}/flow/hint`)).json();
  },
  /** The cards waiting in «Te toca» (all, or one routine's) and how many wait in all. */
  async cards(routine?: string): Promise<FlowCardsView> {
    const q = routine ? `?routine=${encodeURIComponent(routine)}` : '';
    return (await request(`/api/flows/cards${q}`)).json();
  },
  /** One card with every decision taken on it, oldest first. */
  async card(id: string): Promise<FlowCardView & { decisions: FlowDecisionView[] }> {
    return (await request(`/api/flows/cards/${encodeURIComponent(id)}`)).json();
  },
  /** The document as it was reviewed; 409 `file-changed` when it is no longer the same file. */
  cardFile: (id: string, signal?: AbortSignal): Promise<Blob> =>
    // Always a PDF to the page, whatever a proxy says: its blob: URL has Battuta's origin.
    request(`/api/flows/cards/${encodeURIComponent(id)}/file`, { signal }).then(async (r) => new Blob([await r.arrayBuffer()], { type: 'application/pdf' })),
  /** `comment` is the person's, optional. A second answer to the same card is 409 `already-decided`. */
  decide: (id: string, o: { salida: string; comment?: string }): Promise<FlowCardView> =>
    post<FlowCardView>(`/api/flows/cards/${encodeURIComponent(id)}/answer`, o),
  /** A new decision that names the one it corrects; 409 `changed-elsewhere` if that one is no longer in force. */
  changeDecision: (id: string, o: { salida: string; comment?: string; replaces: string }): Promise<FlowCardView> =>
    post<FlowCardView>(`/api/flows/cards/${encodeURIComponent(id)}/change`, o),
};
