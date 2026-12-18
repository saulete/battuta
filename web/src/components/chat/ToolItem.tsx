import type { ChatItem } from '../../../../src/shared/chat.ts';
import { shownFileOf } from '../../../../src/shared/show-file.ts';
import { isSubagent, showsEdit, viewOf } from '../../../../src/shared/tool-view.ts';
import type { TaskItem } from '../../command-tasks.ts';
import { ShownFileCard } from '../ShownFileCard.tsx';
import type { Tool } from './chat-types.ts';
import { AgentCard } from './AgentCard.tsx';
import { EditCard } from './EditCard.tsx';
import { ToolRow } from './ToolRow.tsx';

export function ToolItem({ item, cwd, sessionId, children, projectPath, task }: { item: Tool; cwd: string; sessionId: string; children?: ChatItem[]; projectPath?: string; task?: TaskItem }) {
  if (shownFileOf(item)) return <ShownFileCard item={item} cwd={cwd} projectPath={projectPath ?? cwd} sessionId={sessionId} />;
  const v = viewOf(item);
  if (isSubagent(v)) return <AgentCard item={item} cwd={cwd} children={children} task={task} />;
  if (showsEdit(v)) return <EditCard item={item} cwd={cwd} sessionId={sessionId} />;
  return <ToolRow item={item} cwd={cwd} sessionId={sessionId} task={task} />;
}
