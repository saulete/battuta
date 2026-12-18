/**
 * The only door of the session limits on Battuta's own tools (spec 6, «Los límites de un proyecto»): a
 * session whose project holds it to limits keeps them on every tool call, the same for every assistant.
 */
export { TOOL_REACH, reachOf, type Reach } from './reach.ts';
export { holdTools, HELD_TEXT, type HeldCheck, type HeldNow } from './gate.ts';
export { heldPageCalls, recipeBeyond } from './pages.ts';
export { routineBeyond, type HeldRoutine } from './routines.ts';
