/**
 * The flows of the Office kit: each one is a flow folder in `src/kit/flows/<kit>/` and how it turns
 * into a routine. Data only: their titles and lines are in the language chunks
 * (`src/shared/i18n/messages/{es,en}/`, `flows.included.<id>`), and the flow's own words are the ones
 * its files carry, so the same folder works with every assistant.
 *
 * What enters and where it leaves are the flow's own `entradas` and `salida`: the person chooses
 * them with their picker when they press «Usar», inside or outside the project. «Ver cómo funciona»
 * copies the flow and a few invented examples into a demo project of Battuta's own, where its own
 * folders are what enters.
 */

export const INCLUDED_FLOW_IDS = ['invoices'] as const;
export type IncludedFlowId = (typeof INCLUDED_FLOW_IDS)[number];

export interface IncludedFlow {
  id: IncludedFlowId;
  /** Its folder under `src/kit/flows/`. */
  kit: string;
  /** The flow's folder in the project, `.battuta-project/flujos/<name>`. */
  name: string;
  /** The cron it starts with: weekdays, and the time the form shows. */
  days: '1-5';
  time: string;
}

export const INCLUDED_FLOWS: readonly IncludedFlow[] = [
  { id: 'invoices', kit: 'facturas', name: 'facturas-pedidos', days: '1-5', time: '08:00' },
];

export const includedFlowOf = (id: string): IncludedFlow | undefined => INCLUDED_FLOWS.find((f) => f.id === id);

/** A time of the form, `HH:MM` in 24 hours. */
export const FLOW_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** The schedule at `time`; null when the time is not one. */
export function flowSchedule(f: Pick<IncludedFlow, 'days'>, time: string): string | null {
  const m = FLOW_TIME.exec(time);
  if (!m) return null;
  return `${Number(m[2])} ${Number(m[1])} * * ${f.days}`;
}
