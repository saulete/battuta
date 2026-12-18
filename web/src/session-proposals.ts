import { signal } from '@preact/signals';
import { api } from './api.ts';
import type { SessionProposalView } from '../../src/shared/api.ts';

/** The sessions sessions proposed that still wait for the user (spec 6); null until loaded. */
export const sessionProposals = signal<SessionProposalView[] | null>(null);

export async function loadSessionProposals(): Promise<void> {
  sessionProposals.value = await api.sessionProposals.list();
}
