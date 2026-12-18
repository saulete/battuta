/**
 * Folder trust (spec 6): the facade of the folder. `scan.ts` says what a folder brings and how it
 * is read; `trust.ts` keeps this person's answers. Only what callers outside use is exported, so
 * the pieces can change inside without reaching them.
 */
export { FolderTrust } from './trust.ts';
export {
  PROJECT_CONNECTORS,
  isFolder,
  linkedWorktreeMain,
  notLoaded,
  projectInstructions,
  readProjectConnectors,
  scanFolder,
  worktreeRoot,
  type Finding,
  type ProjectConnectors,
  type ProjectInstructions,
} from './scan.ts';
