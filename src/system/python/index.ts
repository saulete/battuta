import { isMusl, platformKey } from '../download-place.ts';

/**
 * The Python Battuta brings, for the routines' steps of code (plan of Flujos, §3): its pinned release,
 * the runtime that downloads it, takes it out as a tree and checks it whole before each use. The only
 * door to this folder.
 */
export { PythonRuntime, type PythonRuntimeOptions, type PythonState } from './runtime.ts';
export { PYTHON_RELEASE, type PythonAsset, type PythonRelease } from './release.ts';
/** A folder taken out read-only (a tree, a step's work folder) removed whole, never through a link. */
export { removeTree } from './extract-tree.ts';
/** What a flow's libraries share with the tree (src/system/python-libs/): the rules of a path, the list and its check. */
export { checkedPath, treeText, type TreeEntry, type TreeRules } from './extract-tree.ts';
export { rulesFor } from './runtime.ts';
export { TreeCheck, TREE_LIST } from './tree-check.ts';

/** The release's name for this system (or the one given), or null when it has no package for it. */
export function pythonPlatform(platform: string = process.platform, arch: string = process.arch, musl: boolean = isMusl()): string | null {
  return platformKey(platform, arch, musl);
}
