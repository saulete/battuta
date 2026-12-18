import type { AssistantId } from '../../../../src/shared/assistants.ts';
import type { FlowRoutineView } from '../../../../src/shared/api.ts';

/**
 * What the card of a step can do on a routine that runs (plan of Flujos, tanda 3), the one door of
 * this folder: the model of an AI step, the model menu the person already has, and «Cambiar este
 * paso», a session about that step only. A proposal's card has no routine yet, so it passes nothing.
 */
export { StepModel } from './StepModel.tsx';
export { StepAsk } from './StepAsk.tsx';
import './flow-step.css';

export interface FlowStepEdit {
  routineId: string;
  /** Whose models the menu offers, as «Nueva sesión» does. */
  assistant: AssistantId;
  /** The routine's own model: what «Por defecto» on a step means, and what it names. */
  defaultModel: string | null;
  /** The new version, as the server kept it, for «Qué hace» to paint it again. */
  onSaved: (v: FlowRoutineView) => void;
}
