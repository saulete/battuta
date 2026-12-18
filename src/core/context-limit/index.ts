/**
 * «Tamaño máximo de conversación» (spec 6): at the end of a turn that leaves a session's context at
 * 80 % of the person's size or more, Battuta asks its assistant to summarise, before anything that
 * waits, and that summary is not an answer. One door: the session runtime calls it.
 */
export { nextStep, thresholdOf, type ContextStep } from './policy.ts';
export { afterTurn, afterSummary, hiddenInSummary, MEASURE_MS, type ContextIo, type ContextLimitDeps } from './runner.ts';
