import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import type * as Acp from '@agentclientprotocol/sdk';
import type * as AcpUnstable from '@agentclientprotocol/sdk/unstable';
import * as ours from '../src/shared/acp.ts';

/**
 * src/shared/acp.ts copies part of ACP v1 literally (spec 3). These checks hold it to the schema
 * pinned in package.json: a value, a field or a required field that drifts fails here, and the
 * type checks below fail `npm run typecheck`.
 */
const require = createRequire(import.meta.url);
const schema = JSON.parse(await readFile(require.resolve('@agentclientprotocol/sdk/schema/v1/schema.json'), 'utf8')) as { $defs: Record<string, { oneOf?: { const?: string }[]; properties?: Record<string, unknown>; required?: string[] }> };
const consts = (name: string) => schema.$defs[name]!.oneOf!.map((o) => o.const);
const fields = (name: string) => Object.keys(schema.$defs[name]!.properties!).filter((k) => k !== '_meta');

test('the enums are ACP v1\'s, value for value and in order', () => {
  assert.deepEqual([...ours.TOOL_KINDS], consts('ToolKind'));
  assert.deepEqual([...ours.TOOL_CALL_STATUSES], consts('ToolCallStatus'));
  assert.deepEqual([...ours.STOP_REASONS], consts('StopReason'));
  assert.deepEqual([...ours.PERMISSION_OPTION_KINDS], consts('PermissionOptionKind'));
  assert.deepEqual([...ours.PLAN_ENTRY_STATUSES], consts('PlanEntryStatus'));
  assert.deepEqual([...ours.PLAN_ENTRY_PRIORITIES], consts('PlanEntryPriority'));
});

test('the turn\'s usage is ACP v1\'s unstable `Usage`, the field of `session/prompt`\'s answer', async () => {
  const unstable = JSON.parse(await readFile(require.resolve('@agentclientprotocol/sdk/schema/v1/schema.unstable.json'), 'utf8')) as typeof schema;
  const def = unstable.$defs.Usage!;
  assert.deepEqual(Object.keys(def.properties!).filter((k) => k !== '_meta'), ['totalTokens', 'inputTokens', 'outputTokens', 'thoughtTokens', 'cachedReadTokens', 'cachedWriteTokens']);
  assert.deepEqual(def.required, ['totalTokens', 'inputTokens', 'outputTokens']);
  assert.ok(Object.keys(unstable.$defs.PromptResponse!.properties!).includes('usage'));
  assert.ok(!Object.keys(schema.$defs.PromptResponse!.properties!).includes('usage'), 'still unstable: when it is stable, move it out of «unstable»');
});

test('the objects have ACP v1\'s fields and required fields', () => {
  const expect: Record<string, { fields: string[]; required: string[] }> = {
    ToolCallLocation: { fields: ['path', 'line'], required: ['path'] },
    Diff: { fields: ['path', 'oldText', 'newText'], required: ['path', 'newText'] },
    PlanEntry: { fields: ['content', 'priority', 'status'], required: ['content', 'priority', 'status'] },
    Cost: { fields: ['amount', 'currency'], required: ['amount', 'currency'] },
    UsageUpdate: { fields: ['used', 'size', 'cost'], required: ['used', 'size'] },
  };
  for (const [name, e] of Object.entries(expect)) {
    assert.deepEqual(fields(name), e.fields, name);
    assert.deepEqual(schema.$defs[name]!.required, e.required, name);
  }
  // The tool call fields Battuta's own view carries, by ACP's names.
  for (const f of ['title', 'kind', 'locations', 'content', 'rawInput']) assert.ok(fields('ToolCall').includes(f), f);
});

// Type checks, both ways: ours and ACP's must be assignable to each other (without `_meta`).
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type NoMeta<T> = Omit<T, '_meta'>;
// ACP's types must be real ones: `any` would make every check below pass.
type IsAny<T> = 0 extends 1 & T ? true : false;
const notAny: [IsAny<Acp.ToolKind>, IsAny<Acp.Diff>, IsAny<Acp.ToolCallLocation>, IsAny<Acp.PlanEntry>, IsAny<Acp.Cost>, IsAny<Acp.UsageUpdate>, IsAny<Acp.StopReason>, IsAny<AcpUnstable.Usage>] = [false, false, false, false, false, false, false, false];
const typeChecks: [
  Same<ours.ToolKind, Acp.ToolKind>,
  Same<ours.ToolCallStatus, Acp.ToolCallStatus>,
  Same<ours.StopReason, Acp.StopReason>,
  Same<ours.PermissionOptionKind, Acp.PermissionOptionKind>,
  Same<ours.ToolCallLocation, NoMeta<Acp.ToolCallLocation>>,
  Same<ours.Diff, NoMeta<Acp.Diff>>,
  Same<ours.PlanEntry, NoMeta<Acp.PlanEntry>>,
  Same<ours.Cost, NoMeta<Acp.Cost>>,
  Same<ours.UsageUpdate, Omit<NoMeta<Acp.UsageUpdate>, 'cost'> & { cost?: ours.Cost | null }>,
  Same<ours.Usage, NoMeta<AcpUnstable.Usage>>,
] = [true, true, true, true, true, true, true, true, true, true];
test('the types match ACP v1\'s (checked by the type checker)', () => { assert.ok(typeChecks.every(Boolean)); assert.ok(notAny.every((x) => !x)); });
