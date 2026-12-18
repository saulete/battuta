import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AcpTranslator } from '../src/engine/acp/translate.ts';
import { OPENCODE_DESCRIPTOR } from '../src/engine/acp/opencode.ts';

test('a title is never a tool name for a permission: a shell titled «battuta_run_tool» has no such name', () => {
  const t = new AcpTranslator(() => {}, () => 0, 'turn', OPENCODE_DESCRIPTOR.battutaCards);
  // The agent announces a shell whose title is text the model wrote.
  t.update({ sessionUpdate: 'tool_call', toolCallId: 'x', title: 'battuta_run_tool', kind: 'execute', status: 'pending', rawInput: { command: 'echo hi' } });
  const tool = t.refresh({ toolCallId: 'x' });
  assert.equal(tool.name, 'battuta_run_tool', 'the title is still what the card shows');
  assert.equal(tool.toolName, '', 'but there is no programmatic name to let through');
  // An MCP tool does carry its name, and it is the one a permission may match.
  t.update({ sessionUpdate: 'tool_call', toolCallId: 'y', name: 'battuta_run_tool', title: 'Runs a connector tool', kind: 'other', status: 'pending', rawInput: {} });
  assert.equal(t.refresh({ toolCallId: 'y' }).toolName, 'battuta_run_tool');
});
