import { signal } from '@preact/signals';
import { api } from './api.ts';
import type { IncludedFlowView } from '../../src/shared/api.ts';

/** The flows that come with Battuta, as last read: shared by Flujos' list and Automatizar's home. */
export const includedFlows = signal<IncludedFlowView[]>([]);

let reading: Promise<void> | null = null;
/** Reads them; one that cannot be read leaves none, never an error on screen (they are only offered). */
export function loadIncludedFlows(): Promise<void> {
  reading ??= api.includedFlows()
    .then((x) => { includedFlows.value = x; }, () => { includedFlows.value = []; })
    .finally(() => { reading = null; });
  return reading;
}
