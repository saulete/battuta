import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectorTools } from '../src/wiring/connector-tools.ts';
import type { Connectors } from '../src/core/connectors.ts';
import type { ToolCallMeta } from '../src/engine/engine.ts';

const runTool = (run: Connectors['run']) => {
  const connectors = { find: async () => [], run } as unknown as Connectors;
  return connectorTools({ getConnectors: () => connectors, sessionId: 's1', where: { project: '/p' } })
    .find((t) => t.name === 'run_tool')!;
};

/**
 * The name `run_tool` takes is free text of the model until the connector file finds that connector
 * and that tool. Only then may the trace see it; an invented one (with a path, with spaces) leaves
 * no text of its own, with the messages' text off or on.
 */
test('run_tool names the connector to the trace only when the connector file found it, never the free name', async () => {
  const asked: { name?: string; tool?: string }[] = [];
  const invented = runTool(async (o) => {
    asked.push({ name: o.name, tool: o.tool });
    return { text: `connector ${o.name}: not available in this project`, isError: true };
  });
  const meta: ToolCallMeta = {};
  const out = await invented.run({ name: '/Users/ana/clienta secreta__buscar', arguments: { q: 'dato privado' } }, undefined, meta) as { isError?: boolean };
  assert.equal(out.isError, true);
  assert.deepEqual(meta, {}, 'nothing of the invented name or the input reaches the trace');
  assert.deepEqual(asked, [{ name: '/Users/ana/clienta secreta', tool: 'buscar' }], 'the free text only goes to look it up');
  assert.ok(!JSON.stringify(meta).includes('ana') && !JSON.stringify(meta).includes('privado'));
});

test('run_tool names the connector file\'s own connector and tool once both were found', async () => {
  const found = runTool(async (o) => {
    // As `Connectors.run` does: only after its own list held that connector and that tool.
    o.timing?.({ connector: 'github', tool: 'search', callMs: 12, permissionMs: 0, transport: 'tcp' });
    return 'external answer';
  });
  const meta: ToolCallMeta = {};
  const out = await found.run({ name: 'otro_nombre__otra_cosa', arguments: { q: 'x' } }, undefined, meta);
  assert.equal(out, 'external answer');
  assert.deepEqual(meta.trace?.connector, { name: 'github', tool: 'search', callMs: 12, permissionMs: 0, transport: 'tcp' }, 'the file\'s names, not the free text');
});
