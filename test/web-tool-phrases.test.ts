import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { claudeTool } from './claude-tool.ts';

/**
 * The sentences that say what a tool call does read the neutral view (spec 3) and say what
 * they said when they read Claude Code's names: «Trabajando», the ask cards and the tool rows.
 */
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { doingText } = await import('../web/src/doing.ts');
const { askPhrase } = await import('../web/src/components/AskCard.tsx');
const { toolLine } = await import('../web/src/format.ts');
const viewHelpers = await import('../src/shared/tool-view.ts');
const cwd = '/w/p';

for (const lang of ['es', 'en'] as const) {
  test(`«Trabajando»: one sentence per kind, as before (${lang})`, () => {
    appState.value = stateOf({ lang });
    const tr = t.value;
    const doing = (name: string, input: Record<string, unknown>) => {
      const c = claudeTool(name, input);
      return doingText({ cwd, state: 'running', activity: { name: c.name, toolCall: c.toolCall } });
    };
    assert.equal(doing('Edit', { file_path: '/w/p/a.ts', old_string: 'a', new_string: 'b' }), tr('doing.edit', { path: 'a.ts' }));
    assert.equal(doing('MultiEdit', { file_path: '/w/p/a.ts', edits: [] }), tr('doing.edit', { path: 'a.ts' }));
    assert.equal(doing('NotebookEdit', { notebook_path: '/w/p/n.ipynb' }), tr('doing.edit', { path: 'n.ipynb' }));
    assert.equal(doing('Write', { file_path: '/w/p/n.md', content: 'x' }), tr('doing.write', { path: 'n.md' }));
    assert.equal(doing('Read', { file_path: '/w/p/a.ts' }), tr('doing.read', { path: 'a.ts' }));
    assert.equal(doing('Bash', { command: 'npm test' }), tr('doing.bash', { command: 'npm test' }));
    assert.equal(doing('Bash', { command: 'npm test', description: 'Pruebas' }), 'Pruebas');
    assert.equal(doing('Grep', { pattern: 'todo' }), tr('doing.search', { pattern: 'todo' }));
    assert.equal(doing('WebFetch', { url: 'https://x.test' }), tr('doing.fetch', { url: 'https://x.test' }));
    assert.equal(doing('WebSearch', { query: 'acp' }), tr('doing.webSearch', { query: 'acp' }));
    assert.equal(doing('Task', { description: 'mirar', subagent_type: 'explore' }), tr('doing.agent', { what: 'mirar' }));
    assert.equal(doing('mcp__github__create_issue', {}), tr('doing.tool', { tool: 'github · create_issue' }));
    assert.equal(doing('TodoWrite', { todos: [] }), tr('doing.tool', { tool: 'TodoWrite' }));
    assert.equal(doingText({ cwd, state: 'running', activity: null }), tr('doing.thinking'));
  });

  test(`the ask card's phrase, as before (${lang})`, () => {
    appState.value = stateOf({ lang });
    const tr = t.value;
    const ask = (name: string, input: Record<string, unknown>) => askPhrase({ ask: 'permission', toolName: name, input, toolCall: claudeTool(name, input).toolCall }, cwd);
    assert.equal(ask('Bash', { command: 'rm -rf build' }), tr('ask.wants.bash'));
    assert.equal(ask('Bash', { command: 'x', description: 'Borra build' }), 'Borra build');
    assert.equal(ask('Edit', { file_path: '/w/p/a.ts', old_string: 'a', new_string: 'b' }), tr('ask.wants.edit', { path: 'a.ts' }));
    assert.equal(ask('MultiEdit', { file_path: '/w/p/a.ts', edits: [] }), tr('ask.wants.edit', { path: 'a.ts' }));
    assert.equal(ask('NotebookEdit', { notebook_path: '/w/p/n.ipynb' }), tr('ask.wants.edit', { path: 'n.ipynb' }));
    assert.equal(ask('Write', { file_path: '/w/p/n.md', content: 'x' }), tr('ask.wants.write', { path: 'n.md' }));
    assert.equal(ask('Read', { file_path: '/w/p/a.ts' }), tr('ask.wants.read', { path: 'a.ts' }));
    assert.equal(ask('WebFetch', { url: 'https://x.test' }), tr('ask.wants.fetch', { url: 'https://x.test' }));
    assert.equal(ask('WebSearch', { query: 'acp' }), tr('ask.wants.search', { query: 'acp' }));
    assert.equal(ask('mcp__battuta__delete_everything', {}), tr('ask.wants.tool', { tool: 'battuta · delete_everything' }));
    assert.equal(askPhrase({ ask: 'permission', toolName: 'Bash', input: { command: 'ls' } }, cwd), tr('ask.wants.tool', { tool: 'Bash' }), 'a view an older Battuta made: its name');
  });
}

test('a tool row\'s line, as before', () => {
  const line = (name: string, input: Record<string, unknown>) => toolLine(claudeTool(name, input), cwd);
  assert.equal(line('Bash', { command: 'ls -la' }), 'ls -la');
  assert.equal(line('Read', { file_path: '/w/p/README.md' }), 'README.md');
  assert.equal(line('Write', { file_path: '/w/p/n.md', content: 'x' }), 'n.md');
  assert.equal(line('NotebookEdit', { notebook_path: '/w/p/n.ipynb' }), 'n.ipynb');
  assert.equal(line('Grep', { pattern: 'todo', path: '/w/p/src' }), 'todo · src');
  assert.equal(line('Glob', { pattern: '*.ts' }), '*.ts');
  assert.equal(line('WebFetch', { url: 'https://x.test' }), 'https://x.test');
  assert.equal(line('WebSearch', { query: 'acp' }), 'acp');
  assert.equal(line('Agent', { description: 'mirar', subagent_type: 'explore' }), 'mirar');
  assert.equal(line('mcp__x__y', { a: 1, b: 'primero' }), 'primero', 'another tool: its first text');
  assert.equal(line('MultiEdit', { file_path: '/w/p/a.ts', edits: [] }), 'a.ts', 'now relative, like Edit (it was the absolute path)');
});

test('the edges, written down: what changes from reading names to reading the view', () => {
  appState.value = stateOf({ lang: 'es' });
  const tr = t.value;
  const doing = (name: string, input: Record<string, unknown>) => { const c = claudeTool(name, input); return doingText({ cwd, state: 'running', activity: { name: c.name, toolCall: c.toolCall } }); };
  // A Write without a path has no file to show: it reads as a change, with no path (was «Escribe »).
  assert.equal(doing('Write', { content: 'x' }), tr('doing.edit', { path: '' }));
  // An Edit without its texts has no change to draw: a plain row instead of an edit card.
  const { showsEdit } = viewHelpers;
  assert.equal(showsEdit(claudeTool('Edit', { file_path: '/w/p/a.ts' }).toolCall), false);
  assert.equal(showsEdit(claudeTool('Edit', { file_path: '/w/p/a.ts', old_string: 'a', new_string: 'b' }).toolCall), true);
});
