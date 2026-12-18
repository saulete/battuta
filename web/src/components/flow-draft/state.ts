import { signal } from '@preact/signals';
import type { ChatItem } from '../../../../src/shared/chat.ts';
import { chats } from '../../sessions.ts';
import { routinesView } from '../../routines.ts';

/**
 * «Nuevo flujo»: which session has its flow's drawing beside the chat now, and a card of the chat
 * asking to see it. The chat's card of the proposal the drawing shows is only a pointer to it, so
 * the fichas and «Crear» are in one place.
 */
export type FlowProposalItem = Extract<ChatItem, { kind: 'proposal' }>;

/** The session whose drawing is on screen (beside the chat, or behind «Ver el dibujo» on a phone). */
export const drawnSession = signal<string | null>(null);

/** «Ver el dibujo» pressed in the chat: each press is a new number. */
export const drawingAsked = signal<{ sessionId: string; seq: number }>({ sessionId: '', seq: 0 });

export function askDrawing(sessionId: string): void {
  drawingAsked.value = { sessionId, seq: drawingAsked.value.seq + 1 };
}

/**
 * The flow proposal the drawing shows: the session's latest, from its chat, or one Battuta keeps
 * that the chat has not drawn (as the chat's tail shows it). Null while it has proposed none.
 */
export function drawnProposal(sessionId: string): FlowProposalItem | null {
  const items = chats.value[sessionId] ?? [];
  const inChat = items.filter((i): i is FlowProposalItem => i.kind === 'proposal' && i.routine.kind === 'flow');
  const kept = routinesView.value.proposals
    .filter((p) => p.sessionId === sessionId && p.draft.kind === 'flow' && !inChat.some((i) => i.id === p.id))
    .map((p): FlowProposalItem => ({ kind: 'proposal', id: p.id, routine: p.draft, status: 'waiting' }));
  return kept.at(-1) ?? inChat.at(-1) ?? null;
}

/** The chat's card of this proposal is a pointer: the drawing beside it carries the card itself. */
export const drawnBeside = (item: FlowProposalItem, sessionId: string | undefined): boolean =>
  !!sessionId && drawnSession.value === sessionId && item.status === 'waiting' && drawnProposal(sessionId)?.id === item.id;
