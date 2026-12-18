/**
 * «Nuevo flujo» (tanda 2, «Dibujo junto al chat»): the flow's drawing beside the session that writes
 * it, read from the disk as it is written, and the proposal's card in it once proposed.
 */
export { FlowDraftColumn, FlowDraftEmpty, DRAFT_POLL_MS } from './FlowDraftColumn.tsx';
export { FlowCardPointer } from './FlowCardPointer.tsx';
export { FlowDrawingStrip } from './FlowDrawingStrip.tsx';
export { useFlowDraftCanvas } from './canvas.tsx';
export { askDrawing, drawnBeside, drawnProposal, drawnSession, type FlowProposalItem } from './state.ts';
