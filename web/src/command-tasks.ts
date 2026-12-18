import type { ChatItem } from '../../src/shared/chat.ts';
import { showsEdit, viewOf } from '../../src/shared/tool-view.ts';
import { shownFileOf } from '../../src/shared/show-file.ts';
import { proposalToolKind } from '../../src/shared/proposal-cards.ts';

type Tool = Extract<ChatItem, { kind: 'tool' }>;
export type TaskItem = Extract<ChatItem, { kind: 'task' }>;
export type CommandState = 'running' | 'completed' | 'failed' | 'stopped';

/** Which task goes on which call's row, and the tasks that therefore draw no line of their own. */
export interface TaskLinks { byTool: Map<string, TaskItem>; linked: Set<string> }

/**
 * A call whose own row (a command's or a subagent's card) says its task's state: not a step inside a
 * subagent, an edit's card, a shown file's card nor a call to one of Battuta's proposal tools.
 */
const saysTask = (x: Tool): boolean => !x.parentToolUseId && !showsEdit(viewOf(x)) && !shownFileOf(x) && !proposalToolKind(x.name);

/** What a task was called when it started: what its call's description says. */
const nameOf = (task: TaskItem): string => (task.startedAs ?? task.description).trim();

/**
 * A task the assistant reports apart (a command in the background, a subagent) belongs on the row of
 * the call that started it. By the call's id when the task names it; else by the description it
 * started with, only when exactly one call of the same turn, before it and not linked yet, has that
 * description. In doubt, it is not linked: a line said twice is better than a state on the wrong
 * command.
 */
export function linkTasks(items: readonly ChatItem[]): TaskLinks {
  const byTool = new Map<string, TaskItem>();
  const linked = new Set<string>();
  const rowed = new Set(items.filter((i): i is Tool => i.kind === 'tool' && saysTask(i)).map((i) => i.id));
  for (const it of items) {
    if (it.kind !== 'task' || !it.toolUseId || !rowed.has(it.toolUseId) || byTool.has(it.toolUseId)) continue;
    byTool.set(it.toolUseId, it);
    linked.add(it.id);
  }
  let turnStart = 0;
  items.forEach((it, i) => {
    if (it.kind === 'turn') { turnStart = i + 1; return; }
    if (it.kind !== 'task' || linked.has(it.id)) return;
    // Named a call that cannot say it: never guessed onto another one.
    if (it.toolUseId) return;
    const said = nameOf(it);
    if (!said) return;
    const fits: Tool[] = [];
    for (let j = turnStart; j < i; j++) {
      const x = items[j]!;
      if (x.kind === 'tool' && rowed.has(x.id) && !byTool.has(x.id) && viewOf(x).detail?.description?.trim() === said) fits.push(x);
    }
    if (fits.length !== 1) return;
    byTool.set(fits[0]!.id, it);
    linked.add(it.id);
  });
  return { byTool, linked };
}

const TASK_STATES: readonly string[] = ['running', 'completed', 'failed', 'stopped'];

/**
 * How a call ended, said on its row: failed when its task or its own answer says so; else its task's
 * state when it has one, else its own answer. Null when neither says (a call cut off with no answer).
 */
export function commandState(tool: Tool, task?: TaskItem): CommandState | null {
  if (tool.result?.isError) return 'failed';
  if (task) return (TASK_STATES.includes(task.status) ? task.status : 'running') as CommandState;
  if (tool.running) return 'running';
  if (tool.result) return 'completed';
  return null;
}

/** How the task ended in its own words, when they say more than the call's description. */
export function taskWords(tool: Tool, task?: TaskItem): string | null {
  if (!task || task.status === 'running') return null;
  const words = task.description.trim();
  return words && words !== viewOf(tool).detail?.description?.trim() ? words : null;
}
