import { computed, signal } from '@preact/signals';
import type { FlowCardView, FlowCardsView } from '../../src/shared/api.ts';
import { api } from './api.ts';

/**
 * The cards flows leave in «Te toca» (spec 6, «El estado guardado de un flujo»), as one row per
 * routine: the row says how many cases wait and the sheet opens them one by one. The server keeps
 * the rule; this file holds what the page has read and lets a decision take its card out at once.
 */

export const flowCardsView = signal<FlowCardsView | null>(null);

let reading: Promise<void> | null = null;
/** Reads the waiting cards again; one read at a time, and a failure keeps what was shown. */
export function loadFlowCards(): Promise<void> {
  reading ??= api.cards().then(
    (v) => { flowCardsView.value = v; },
    () => { /* the next read tries again; Te toca keeps what it had */ },
  ).finally(() => { reading = null; });
  return reading;
}

/** One card was decided: it leaves the list now, before the next read confirms it. */
export function dropFlowCard(id: string): void {
  const v = flowCardsView.value;
  if (!v) return;
  flowCardsView.value = { cards: v.cards.filter((c) => c.id !== id), total: Math.max(0, v.total - 1) };
}

/** A routine's waiting cards as one row: the oldest moment, its name and the noun its flow uses. */
export interface FlowWaitingGroup {
  routine: string;
  name: string | null;
  projectPath: string | null;
  noun: { one: string; many: string } | null;
  count: number;
  at: number;
  cards: FlowCardView[];
}

export const flowWaitingGroups = computed<FlowWaitingGroup[]>(() => {
  const byRoutine = new Map<string, FlowCardView[]>();
  for (const card of flowCardsView.value?.cards ?? []) {
    byRoutine.set(card.routine, [...(byRoutine.get(card.routine) ?? []), card]);
  }
  return [...byRoutine.values()]
    .map((cards) => {
      const first = cards[0]!;
      return {
        routine: first.routine,
        name: first.routineName ?? null,
        projectPath: first.projectPath ?? null,
        noun: first.noun,
        count: cards.length,
        at: Math.min(...cards.map((c) => c.createdAt)),
        cards,
      };
    })
    .sort((a, b) => a.at - b.at);
});
