import type { FlowCardEnclosure, FlowProposalView } from './flow-proposal.ts';

/**
 * The flows Battuta brings («Incluidos en Battuta», plan of Flujos, C4): one ready flow that becomes a
 * routine of the person's project with what enters and where it leaves chosen with their own picker,
 * and a real demo over invented files. The page only paints what the server says; the choices are
 * full paths the person picked, inside or outside the project, never a path written by Battuta or by a session.
 */

/** What the form of «Usar» sends to show the card: the project, the path of each entry and the output's. */
export interface IncludedFlowChoice {
  projectPath: string;
  /** The path chosen of each thing that enters, by its entry's id (a folder or a file). */
  inputs: Record<string, string>;
  /** The folder chosen for what the flow leaves. */
  output: string;
}

/** «Crear» on an included flow: the choices, the time, the fingerprints the card showed and the box. */
export interface IncludedFlowUse extends IncludedFlowChoice {
  time: string;
  /** The card's `print`. */
  flowPrint: string;
  /** The box, where this computer does not enclose the code steps fully. */
  confirm?: boolean;
}

/** One flow of «Incluidos en Battuta», as the list shows it. */
export interface IncludedFlowView {
  id: string;
  /** Its folder in the project (`.battuta-project/flujos/<name>`). */
  name: string;
  /** The time the form starts with, `HH:MM`. */
  time: string;
  /** The demo's routine and project, while the example is there; null when there is none. */
  demo: { routineId: string; projectId: string } | null;
  /** This computer, for the box the demo asks before running the code steps. */
  enclosure: FlowCardEnclosure;
}

/** The card of an included flow: what it does, what enters and where it leaves. */
export interface IncludedFlowCardView {
  card: FlowProposalView;
}

/** «Ver cómo funciona» started: the demo routine, its project and its first run. */
export interface IncludedFlowDemoView {
  routineId: string;
  projectId: string;
  runId: string;
}
