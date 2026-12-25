import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectorTools } from '../src/wiring/connector-tools.ts';

/**
 * The sources a project allows (spec 6, «Los límites de un proyecto»), the same for every assistant through
 * Battuta's gateway: find_tools shows only those, so the session never plans on another; run_tool
 * refuses any other before a connector runs.
 */

const found = [
  { name: 'borme__buscar', description: 'BORME', readOnly: true, decision: 'yes', schema: '{}' },
  { name: 'catastro__buscar', description: 'Catastro', readOnly: true, decision: 'yes', schema: '{}' },
];
const connectors = { find: async () => found, run: async () => 'ok', offIn: () => [] } as never;

test('find_tools lists only the connectors the limits allow; without a list, all that are on', async () => {
  const limited = connectorTools({ getConnectors: () => connectors, sessionId: 's1', where: {}, allowed: async () => ['borme'] });
  const text = JSON.stringify(await limited.find((t) => t.name === 'find_tools')!.run({ query: 'buscar' }));
  assert.match(text, /borme__buscar/);
  assert.doesNotMatch(text, /catastro/);
  const none = connectorTools({ getConnectors: () => connectors, sessionId: 's1', where: {}, allowed: async () => [] });
  assert.match(JSON.stringify(await none.find((t) => t.name === 'find_tools')!.run({ query: 'buscar' })), /This project allows no connector/);
  const free = connectorTools({ getConnectors: () => connectors, sessionId: 's2', where: {}, allowed: async () => null });
  assert.match(JSON.stringify(await free.find((t) => t.name === 'find_tools')!.run({ query: 'buscar' })), /catastro__buscar/);
});
