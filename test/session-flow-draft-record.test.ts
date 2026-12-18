import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionRecordSchema } from '../src/core/sessions-file.ts';

const record = {
  id: '00000000-0000-4000-8000-000000000001', projectPath: '/p', cwd: '/p', name: 'Arreglar el flujo', nameSource: 'user', permissionMode: 'default',
  status: 'open', origin: 'battuta', totalCostUsd: 0, createdAt: 1, updatedAt: 1,
};

test('a session record whose flow draft mark does not validate keeps the session and drops only the mark', () => {
  // An earlier build wrote the flow's whole flujo.json as its name.
  const r = SessionRecordSchema.safeParse({ ...record, flowDraft: { name: `{\n  "version": 1,${' '.repeat(200)}\n}` } });
  assert.ok(r.success, 'not set aside');
  assert.equal(r.data.flowDraft, undefined, 'without the mark it asks for permissions like any other session');
  assert.deepEqual(SessionRecordSchema.parse({ ...record, flowDraft: { name: 'facturas' } }).flowDraft, { name: 'facturas' });
  assert.deepEqual(SessionRecordSchema.parse({ ...record, flowDraft: {} }).flowDraft, {});
});
