/**
 * A routine's step of code on the disk (plan of Flujos, §3 and §2): its work folder, running Battuta's
 * Python in it under this system's enclosure, the probe that proves the enclosure with that Python,
 * and writing what it left into the project. The only door to this folder; the rules of what enters
 * and leaves are the core's (core/flows/step-files.ts, code-step.ts).
 */
export { runStep, probeStepEnclosure, enclosureGap, type RunLimits, type RunResult } from './run.ts';
export { defaultWorkBase, newWorkFolder, removeWorkFolder, sweepWorkFolders, fillWorkFolder, readSalida, listEntries, readLeft, logTail, type WorkContents, type EntryKind } from './work-folder.ts';
export { projectFolder, presentFile, presentBytes, placeFile, removeFile } from './project-write.ts';
export { KeptBytesFolder } from './kept-bytes.ts';
export { startStepProxy, siteAllowed, addressProblem, canonicalAddress, type ProxyRules, type StepProxy } from './net-proxy.ts';
