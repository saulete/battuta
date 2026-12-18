import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeToolCall } from '../src/engine/claude-tools.ts';

/**
 * Claude Code's tool names and inputs become one neutral view with ACP v1's names (spec 3):
 * the kind the page draws by, the files touched, the change to each, and Battuta's own details.
 */
test('each Claude tool gets its ACP kind', () => {
  const kinds: [string, unknown, string][] = [
    ['Bash', { command: 'ls' }, 'execute'],
    ['Edit', { file_path: '/p/a.ts', old_string: 'a', new_string: 'b' }, 'edit'],
    ['MultiEdit', { file_path: '/p/a.ts', edits: [] }, 'edit'],
    ['Write', { file_path: '/p/a.ts', content: 'x' }, 'edit'],
    ['NotebookEdit', { notebook_path: '/p/n.ipynb', new_source: 'x' }, 'edit'],
    ['Read', { file_path: '/p/a.ts' }, 'read'],
    ['Grep', { pattern: 'foo', path: '/p' }, 'search'],
    ['Glob', { pattern: '*.ts' }, 'search'],
    ['WebFetch', { url: 'https://x.test', prompt: 'p' }, 'fetch'],
    ['WebSearch', { query: 'acp' }, 'fetch'],
    ['ExitPlanMode', { plan: '1. a' }, 'switch_mode'],
    ['Agent', { subagent_type: 'explore', description: 'look', prompt: 'p' }, 'think'],
    ['Task', { subagent_type: 'general', description: 'look', prompt: 'p' }, 'think'],
    ['LS', { path: '/p' }, 'other'],
    ['TodoWrite', { todos: [] }, 'other'],
    ['AskUserQuestion', { questions: [] }, 'other'],
    ['EnterPlanMode', {}, 'other'],
    ['Skill', { skill: 'x' }, 'other'],
    ['ToolSearch', { query: 'x' }, 'other'],
    ['BashOutput', { bash_id: '1' }, 'other'],
    ['KillShell', { shell_id: '1' }, 'other'],
    ['ListMcpResourcesTool', {}, 'other'],
    ['mcp__battuta__show_file', { path: 'a.png' }, 'other'],
    ['SomethingNew', { a: 1 }, 'other'],
  ];
  for (const [name, input, kind] of kinds) assert.equal(claudeToolCall(name, input).kind, kind, name);
});

test('the title is the tool\'s name, cleaned of Claude\'s MCP prefix', () => {
  assert.equal(claudeToolCall('Bash', {}).title, 'Bash');
  assert.equal(claudeToolCall('mcp__battuta__show_file', {}).title, 'battuta · show_file');
  assert.equal(claudeToolCall('mcp__github__create_issue', {}).title, 'github · create_issue');
  assert.equal(claudeToolCall('plugin__thing', {}).title, 'plugin · thing', 'as the page shows it today');
});

test('file changes come as ACP diffs, one per edit; a new file has a null oldText', () => {
  assert.deepEqual(claudeToolCall('Edit', { file_path: '/p/a.ts', old_string: 'a', new_string: 'b' }), {
    kind: 'edit', title: 'Edit', locations: [{ path: '/p/a.ts' }], content: [{ type: 'diff', path: '/p/a.ts', oldText: 'a', newText: 'b' }],
  });
  assert.deepEqual(claudeToolCall('Write', { file_path: '/p/n.ts', content: 'x\ny' }).content, [{ type: 'diff', path: '/p/n.ts', oldText: null, newText: 'x\ny' }]);
  assert.deepEqual(claudeToolCall('MultiEdit', { file_path: '/p/a.ts', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] }).content, [
    { type: 'diff', path: '/p/a.ts', oldText: 'a', newText: 'b' },
    { type: 'diff', path: '/p/a.ts', oldText: 'c', newText: 'd' },
  ]);
  const nb = claudeToolCall('NotebookEdit', { notebook_path: '/p/n.ipynb', new_source: 'x' });
  assert.deepEqual(nb.locations, [{ path: '/p/n.ipynb' }]);
  assert.equal(nb.content, undefined, 'a notebook cell has no text diff');
});

test('locations are files only; a search keeps its folder apart', () => {
  assert.deepEqual(claudeToolCall('Read', { file_path: '/p/a.ts', offset: 10 }).locations, [{ path: '/p/a.ts' }]);
  const g = claudeToolCall('Grep', { pattern: 'foo', path: '/p/src' });
  assert.equal(g.locations, undefined);
  assert.deepEqual(g.detail, { pattern: 'foo', searchPath: '/p/src' });
  assert.equal(claudeToolCall('LS', { path: '/p' }).locations, undefined);
});

test('Battuta\'s own details: command, url, query, the subagent', () => {
  assert.deepEqual(claudeToolCall('Bash', { command: 'npm test', description: 'Run the tests', timeout: 5 }).detail, { command: 'npm test', description: 'Run the tests' });
  assert.deepEqual(claudeToolCall('WebFetch', { url: 'https://x.test', prompt: 'p' }).detail, { url: 'https://x.test' });
  assert.deepEqual(claudeToolCall('WebSearch', { query: 'acp' }).detail, { query: 'acp' });
  assert.deepEqual(claudeToolCall('Task', { subagent_type: 'explore', description: 'look around', prompt: 'p' }).detail, { description: 'look around', agent: 'explore' });
  assert.deepEqual(claudeToolCall('SomethingNew', { file_path: '/p/x', description: 'd', other: 1 }), { kind: 'other', title: 'SomethingNew', locations: [{ path: '/p/x' }], detail: { description: 'd' } });
});

test('odd inputs never throw and leave out what is not there', () => {
  for (const input of [null, undefined, 'text', 42, [], { file_path: 3 }, { edits: 'no' }]) {
    for (const name of ['Edit', 'MultiEdit', 'Write', 'Bash', 'Grep', 'Task', 'X']) assert.doesNotThrow(() => claudeToolCall(name, input), `${name} ${JSON.stringify(input)}`);
  }
  assert.deepEqual(claudeToolCall('Edit', {}), { kind: 'edit', title: 'Edit' });
  assert.deepEqual(claudeToolCall('Write', { file_path: '/p/n' }).content, [{ type: 'diff', path: '/p/n', oldText: null, newText: '' }], 'still a new file');
  assert.deepEqual(claudeToolCall('WebFetch', {}).detail, { url: '' }, 'still told apart from a search');
  assert.deepEqual(claudeToolCall('WebSearch', {}).detail, { query: '' });
  assert.deepEqual(claudeToolCall('Task', { prompt: 'p' }).detail, { agent: '' }, 'still a subagent');
  assert.deepEqual(claudeToolCall('Read', { file_path: '/p/a', description: 'the config' }).detail, { description: 'the config' }, 'any tool keeps its description');
  assert.equal(claudeToolCall('MultiEdit', { file_path: '/p/a', edits: [{ old_string: 1 }, null] }).content, undefined, 'only well-formed edits, none here');
});
