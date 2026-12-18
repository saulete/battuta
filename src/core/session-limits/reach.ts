import type { BattutaTool } from '../../shared/mcp-tools.ts';

/**
 * How far each of Battuta's tools reaches from a session held to its project's limits (spec 6, «Los
 * límites de un proyecto»):
 * - `inside`: it reads, or writes only in the session's place, or acts only in its own project by
 *   construction (whatever it starts is held again by that project's limits when it launches);
 * - `held`: it could take the project's text out of it (another project, the web, a connector, another
 *   model), so it keeps the limits on every call, and is refused while they cannot be known;
 * - `refused`: it is not offered to a held session at all.
 *
 * A card for the person is weaker than a limit: a proposal follows the same rule as the act it
 * proposes. Every tool is in this list: one that is not is refused to a held session (the gate fails
 * closed), so a new tool never reaches outside by default.
 */
export type Reach = 'inside' | 'held' | 'refused';

export const TOOL_REACH: Readonly<Record<BattutaTool, Reach>> = {
  // To another session, a daughter's request, or closing one: only one of the same project (a session
  // that answers to this one may have been hooked from anywhere).
  send_to_session: 'held',
  answer_ask: 'held',
  close_session: 'held',
  archive_session: 'held',
  // A daughter and a proposed session are of this project (or one of its worktrees) by construction,
  // and each launch is held to its limits.
  create_session: 'inside',
  propose_session: 'inside',
  // A routine runs later, without a session to hold: a script needs the web, a flow its steps within
  // the limits, an AI routine an allowed model (core/session-limits/routines.ts); its run checks again.
  propose_routine: 'held',
  find_model: 'inside',
  // The person's skills and recipes are read, or proposed as text for their Library on a card the
  // person accepts: the session's text stays on this computer, in the person's own Library.
  propose_skill: 'inside',
  propose_recipe: 'inside',
  read_skill: 'inside',
  // A task written, proposed, started, taken, closed or delivered would carry the text to another
  // project: only this project's (core/tasks/held.ts).
  create_task: 'held',
  update_task: 'held',
  start_task: 'held',
  take_task: 'held',
  complete_task: 'held',
  reopen_task: 'held',
  discard_task: 'held',
  deliver_task: 'held',
  propose_task: 'held',
  propose_task_update: 'held',
  propose_task_removal: 'held',
  list_tasks: 'inside',
  get_task: 'inside',
  // Written only inside the session's folder (export_file from its own files and the rows it is
  // given), and kept in Entregables, which is the person's.
  show_file: 'inside',
  export_file: 'inside',
  read_document: 'inside',
  flow_guide: 'inside',
  ping: 'inside',
  // A page's web addresses, programs and connectors; a flow's models, web and connectors.
  create_page: 'held',
  try_flow: 'held',
  find_tools: 'held',
  run_tool: 'held',
  // A draft goes to the mail provider with the project's text: nothing to hold it to.
  mail_draft: 'refused',
};

export const reachOf = (name: string): Reach | undefined => (TOOL_REACH as Record<string, Reach>)[name];
