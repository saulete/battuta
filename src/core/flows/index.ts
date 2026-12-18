/**
 * Flows (spec 6, «Rutinas con pasos (flujos): el formato»): the one door. A flow is read from the
 * project, checked against the format, fingerprinted, and run case by case by the engine; a trial
 * runs its examples. The python and AI steps are ports the caller gives. A real run keeps its state
 * in the data store (store-state.ts), goes on after a restart (runner.ts) and leaves its cards for
 * the person (cards.ts).
 */
export { parseDefinition, flowFingerprint, examplesFingerprint, matchesPattern, ENTRIES_MAX, FAIL_FIELD } from './definition.ts';
export type { FlowDefinition, Entrada, FlowStep, PythonStep, AiStep, ReadStep, WriteStep, GeneralStep, ApprovalStep, PlaceStep, ConnectorStep, FlowError, FlowResult } from './definition.ts';
export { loadFlow, loadExamples, readCase, readCaseOnce, FLOW_LIMITS, EXAMPLE_LIMITS, CASE_MAX_BYTES, projectPathErrors } from './folder.ts';
export type { LoadedFlow, LoadedExamples, FlowCase } from './folder.ts';
export { runFlow } from './engine.ts';
export type { RunOptions, RunReport, PythonRequest, PythonOutcome, PythonRunner, AiRequest, AiOutcome, AiRunner, PlaceRequest, PlaceRunner, ConnectorRequest, ConnectorRunner } from './engine.ts';
export { connectorStep, answerOutput, splitTool } from './connector-step.ts';
export type { FlowTools, ToolAnswer, ToolInfo } from './connector-step.ts';
export { bodyUpTo, readWebPage, webAddressProblem, WEB_READ_LIMITS } from './web-read.ts';
export { AI_TOOL_LIMITS, NEEDS_CONFIRMATION } from './ai-tools.ts';
export { stepReach, reachAdded, codeOnline } from './reach.ts';
export { runTrial, compareResult } from './examples.ts';
export type { TrialReport, TrialFailure, Mismatch, Expected } from './examples.ts';
export { MemoryFlowState } from './state.ts';
export type { FlowState, CaseRecord, CaseStatus, Card, Decision, StepRecord, StepUsage, PreviousRow } from './state.ts';
export { PREVIOUS_LIMIT, OUTPUT_MAX_BYTES, fixedCaseName } from './python-step.ts';
export type { PythonInput, RunInfo } from './python-step.ts';
export { createAiStep, stepModel, quotesProblem, quotesSchemaProblem, aiStepText, stoppedText, FLOW_BUDGET, QUOTES_FIELD } from './ai-step.ts';
export type { AiStepDeps, AiStepCode } from './ai-step.ts';
export { documentReader, DOCUMENT_MAX_BYTES } from './document-text.ts';
export type { DocumentReader, DocumentText, DocumentCode } from './document-text.ts';
export { FlowRecords, FlowStoreError, StoreFlowState, storedFlow, acceptanceOf, acceptanceId, FLOW_SPACES, MAX_ATTEMPTS, MAX_FAILED_RUNS, KEEP_STEP_RUNS } from './store-state.ts';
export type { StoredVersion, VersionExamples, FlowStoreCode } from './store-state.ts';
export { FlowRunner, RECENT_MS, runDate, runTime } from './runner.ts';
export type { FlowRoutine, FlowRunnerDeps, Ports, RunPorts, RunSummary, RunCounts } from './runner.ts';
export { FlowMemory, MEMORY_KEPT } from './memory.ts';
export { FlowCards } from './cards.ts';
export type { CardView, DecisionView, FlowAudit, FlowCardsDeps } from './cards.ts';
export { tryFlowTool, TRY_FLOW_MAX_TOKENS } from './try-flow.ts';
export { flowBeyondLimits } from './limits.ts';
export { flowErrorsText } from './try-flow-text.ts';
export { FLOWS_NOTE, flowGuide, flowGuideTool } from './guide.ts';
export type { GuidePart } from './guide.ts';
export type { CardTrial, TryFlowDeps, TrySession, FlowSteps, TryAnswer } from './try-flow.ts';
export { FlowTrials, FLOW_TRIALS_SPACE, FLOW_TRIALS_SPEC } from './trials.ts';
export type { TrialRecord } from './trials.ts';
export { neutralizeCsv, outputPathProblem, outputsProblem, workNameProblem, stepCover, MemoryLedger, OUTPUT_EXTENSIONS, OUTPUT_LIMITS } from './step-files.ts';
export type { OutputEntry, OutputLedger, StepAcceptance, StepCoverage } from './step-files.ts';
export { codeStepRunner, proveEnclosure, systemCoverage, STEP_LIMITS, FAILED_PROOF_MS } from './code-step.ts';
export type { CodeStepOptions, StepLimits } from './code-step.ts';
export { FlowRegister, leftFiles, REGISTER_TEXT_MAX, REGISTER_CASES_MAX } from './register.ts';
export type { FlowRegisterDecisionRow } from './register.ts';
export { stepsMessage, flowMessage, neutral as neutralRunText, FAILED_CASES_MAX } from './session-text.ts';
export { flowsNow, writingFlow, flowText, flowFilesNow, sketchOf } from './sketch.ts';
export type { PastRun, StepsAsk, FlowAsk, FlowAskRoutine, FlowRunAsk, FlowRunLine, FailedCase } from './session-text.ts';
export { repeatedFailure, REPEATED_MIN_RUNS } from './repeated-failure.ts';
export type { RepeatedFailure, RunFailures } from './repeated-failure.ts';
export { readDraft, draftSteps, proposalCard, publishFlow, confirmFlow, routineCard, acceptanceHere, runsHere, examplesSummary, resolvedModels, checkChoice, FlowPublishError } from './publish.ts';
export type { Draft, PlaceNow, PublishDeps, PublishCode, ChoiceSent, ChoiceCode, FlowAllow } from './publish.ts';
export { withStepModel } from './step-model.ts';
export { stepPart } from './session-text.ts';
export { pickProblem, readInput, readInputs, exampleInput, fixedInputName, fixedEntryName, INPUT_LIMITS } from './input.ts';
export type { FlowInput, EntryInput, InputFile, InputKind, InputChoice, InputChoices, PickCode } from './input.ts';
export { casesFromSplit, singleCase, SPLIT_MAX } from './split.ts';
export { packageProblem, xmlPartProblem } from './output-content.ts';
export { RUNS_ON_OPEN, OPEN_LIMITS, OPEN_CEILINGS, NO_TOPS, outputLimits, limitsInForce, openOutputsProblem, formulaProblem, zipPartsProblem, oleMacroProblem, datedName, numberedName, placeTarget } from './output-rules.ts';
export type { OutputAllow, OutputChoice, OutputLimits, OpenEntry, TrialBrakes } from './output-rules.ts';
export { leaveOpen, placeCase, casePlacer } from './open-output.ts';
export { StoreLedger, OUTPUT_CLAIMS_KEPT } from './outputs.ts';
export { KeptVersions, MemoryKept, keptRoutines } from './kept.ts';
export type { KeptBytes, KeptPort, KeptVersion, KeptWhy } from './kept.ts';
export { restoreKept, trimSeries, writeSame } from './open-writing.ts';
export type { RestoreResult } from './open-writing.ts';
export { WRITING_MODES, KEEP_DEFAULT, VERSIONS_PER_FILE, VERSION_DAYS, writingSteps, proposedWriting, writingOf, checkWriting } from './writing.ts';
export type { Writing, WritingMode, WritingSent } from './writing.ts';
export { LIBRARY_PLATFORMS, indexProblem, libraryIndexes, librariesView, normalName, trialSpace, versionSpace, wheelFor } from './libraries.ts';
export type { FlowLibraries, InstalledLibraries, Library } from './libraries.ts';
export {
  KIT_FLOWS, IncludedFlowError, includedFlowOr, readIncludedFiles, resolveIncluded, includedPrint, kitExamplesOf,
} from './included.ts';
export type { IncludedCode } from './included.ts';
