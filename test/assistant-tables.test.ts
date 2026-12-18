import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSISTANTS, ASSISTANT_MODE_NAMES, ASSISTANT_NAMES, ASSISTANT_MODEL_SOURCE, ASSISTANT_PRICING, CAPABILITIES, KNOWN_ASSISTANTS, PAGE_CAPABILITIES, SERVER_CAPABILITIES,
  pageCapabilities,
} from '../src/shared/assistants.ts';
import { ASSISTANT_COMMANDS } from '../src/engine/assistant-commands.ts';
import { INSTRUCTIONS_FILE, INSTRUCTIONS_LINKS_READ } from '../src/shared/instructions.ts';
import { PRESETS } from '../src/core/providers/index.ts';

/**
 * What adding an assistant takes (spec 5): every table kept as `Record<AssistantId, …>` has its
 * entry for each known one. The compiler already refuses a table missing an assistant; this walks
 * `KNOWN_ASSISTANTS` so the same gap fails the tests too, and so the list in `docs/spec.md` has a
 * check to point at.
 */
const capabilities = [...PAGE_CAPABILITIES, ...SERVER_CAPABILITIES];

test('every known assistant has its name, capabilities and pricing', () => {
  for (const a of KNOWN_ASSISTANTS) {
    assert.ok(ASSISTANT_NAMES[a]?.trim(), `${a}: no name`);
    const pricing = ASSISTANT_PRICING[a];
    assert.ok(pricing, `${a}: no pricing`);
    assert.equal(typeof pricing.zeroMayBeUnknown, 'boolean', `${a}: zeroMayBeUnknown`);
    assert.equal(typeof pricing.tokensAlways, 'boolean', `${a}: tokensAlways`);
    assert.ok(pricing.ownProvider === null || typeof pricing.ownProvider === 'string', `${a}: ownProvider`);
    const caps = CAPABILITIES[a];
    assert.ok(caps, `${a}: no capabilities`);
    assert.deepEqual(Object.keys(caps).sort(), [...capabilities].sort(), `${a}: capabilities`);
    for (const c of capabilities) assert.equal(typeof caps[c], 'boolean', `${a}: ${c}`);
  }
  const names = KNOWN_ASSISTANTS.map((a) => ASSISTANT_NAMES[a]);
  assert.equal(new Set(names).size, names.length, 'two assistants shown with the same name');
  for (const a of ASSISTANTS) assert.ok((KNOWN_ASSISTANTS as readonly string[]).includes(a), `${a}: selectable but not known`);
  assert.deepEqual(Object.keys(pageCapabilities()).sort(), [...KNOWN_ASSISTANTS].sort(), 'the page is sent a capability table without every known assistant');
});

test('every known assistant has its own provider and mode names', () => {
  for (const a of KNOWN_ASSISTANTS) {
    const own = ASSISTANT_MODEL_SOURCE[a];
    assert.ok(own === null || (typeof own.provider === 'string' && (own.source === 'catalog' || own.source === 'free')), `${a}: own provider`);
    const modes = ASSISTANT_MODE_NAMES[a];
    assert.ok(modes === null || (typeof modes === 'object' && Object.values(modes).every((v) => typeof v === 'string')), `${a}: mode names`);
  }
  // The page's own-model data never claims one provider for two assistants.
  const providers = KNOWN_ASSISTANTS.flatMap((a) => (ASSISTANT_MODEL_SOURCE[a] ? [ASSISTANT_MODEL_SOURCE[a]!.provider] : []));
  assert.equal(new Set(providers).size, providers.length, 'two assistants with the same own provider');
});

test('every known assistant has its own commands and instruction files', () => {
  for (const a of KNOWN_ASSISTANTS) {
    const commands = ASSISTANT_COMMANDS[a];
    assert.ok(commands, `${a}: no commands`);
    assert.ok(Array.isArray(commands.builtins), `${a}: builtins`);
    assert.equal(typeof commands.readsClaudeFolders, 'boolean', `${a}: readsClaudeFolders`);
    assert.equal(typeof commands.battutaCommands, 'boolean', `${a}: battutaCommands`);
    for (const b of commands.builtins) {
      assert.ok(b.name, `${a}: a command without a name`);
      assert.ok(b.descriptionKey, `${a}: ${b.name} without a text`);
    }
    assert.ok(INSTRUCTIONS_FILE[a]?.length, `${a}: no instruction files`);
    assert.equal(typeof INSTRUCTIONS_LINKS_READ[a], 'boolean', `${a}: reads links`);
  }
});

test('every provider preset names only known assistants', () => {
  for (const [id, preset] of Object.entries(PRESETS)) {
    assert.ok(preset.assistants.length, `${id}: serves nobody`);
    for (const a of preset.assistants) assert.ok((KNOWN_ASSISTANTS as readonly string[]).includes(a), `${id}: ${a} is not a known assistant`);
  }
});
