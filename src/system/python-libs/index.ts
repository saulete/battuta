/**
 * The Python libraries a flow declares (plan of Flujos, second part, A2): found on PyPI by the
 * sha256 of each wheel, checked, taken out with the rules of the tree of Python into a read-only
 * space of the version (or of a trial), and checked whole before each use. The only door to this
 * folder; the declaration and the port are the core's (core/flows/libraries.ts).
 */
export { PythonLibraries, type PythonLibrariesOptions } from './space.ts';
export { PYPI_INDEX, WHEEL_MAX_BYTES } from './pypi.ts';
export { indexNet } from './simple-index.ts';
