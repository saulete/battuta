import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { SessionProposals, proposeSessionTool } from '../src/core/session-proposals.ts';
import { proposalMark, markedProposalId, restoreProposalCards, MAX_OUTCOMES } from '../src/shared/proposal-cards.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import { tempDir } from './helpers.ts';

/**
 * Proposals across a restart: the chat rebuilt from the transcript draws each propose_* call
 * as its card, with the outcome Battuta wrote down (launched, saved, discarded) or, without one, as
 * lost; and the mark that ties a call to its proposal is read only from Battuta's own tools.
 */

const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

type Tool = Extract<ChatItem, { kind: 'tool' }>;
const tool = (name: string, input: unknown, text?: string, isError = false, id = 't1'): Tool =>
  ({ kind: 'tool', id, name, input, running: false, ...(text !== undefined ? { result: { text, isError } } : {}) });

test('the mark: written with the id, read only from the result of a propose_* tool of Battuta that worked', () => {
  const text = `The proposal is in front of the user. ${proposalMark('abc-1')}`;
  assert.equal(markedProposalId(tool('mcp__battuta__propose_session', {}, text)), 'abc-1');
  for (const n of ['mcp__battuta__propose_skill', 'mcp__battuta__propose_recipe', 'mcp__battuta__propose_routine']) assert.equal(markedProposalId(tool(n, {}, text)), 'abc-1', n);
  assert.equal(markedProposalId(tool('Bash', {}, text)), null, 'any other tool');
  assert.equal(markedProposalId(tool('mcp__other__propose_session', {}, text)), null, 'another server');
  assert.equal(markedProposalId(tool('mcp__battuta__propose_session', {}, text, true)), null, 'an error');
  assert.equal(markedProposalId(tool('mcp__battuta__propose_session', {})), null, 'still running');
  assert.equal(markedProposalId(tool('mcp__battuta__propose_session', {}, 'The proposal is in front of the user.')), null, 'an older Battuta');
});

test('the cards come back from the transcript: with the outcome written down, as lost without one, as gone without a mark', () => {
  const items: ChatItem[] = [
    { kind: 'user', id: 'u1', text: 'hazlo', origin: 'human', pending: false },
    tool('mcp__battuta__propose_session', { prompt: 'Revisa los textos', name: 'textos', why: 'en paralelo' }, `ok ${proposalMark('s1')}`, false, 't1'),
    tool('mcp__battuta__propose_session', { prompt: 'Otra' }, `ok ${proposalMark('s2')}`, false, 't2'),
    tool('mcp__battuta__propose_skill', { name: 'resumen', description: 'Resume', instructions: '# R' }, `ok ${proposalMark('k1')}`, false, 't3'),
    tool('mcp__battuta__propose_recipe', { name: 'contrato', description: 'Revisa', instructions: '# C', title: 'Revisar un contrato', fields: [{ id: 'cliente', title: 'Cliente' }, { nope: 1 }], needsFiles: true }, `ok ${proposalMark('r1')}`, false, 't4'),
    tool('mcp__battuta__propose_routine', { name: 'Diario', kind: 'ai', schedule: '0 9 * * *', prompt: 'Resume', model: 'claude/opus', where: 'worktree', notify: 'always', recipe: { name: 'contrato', values: { cliente: 'ACME' } }, effort: 'huge' }, `ok ${proposalMark('q1')}`, false, 't5'),
    tool('mcp__battuta__propose_session', { prompt: 'De antes' }, 'The proposal is in front of the user.', false, 't6'),
    tool('mcp__battuta__propose_session', { prompt: 'Mal' }, 'not valid', true, 't7'),
    // A routine's call from an older Battuta: its proposal may still wait on disk, so no card for it.
    tool('mcp__battuta__propose_routine', { name: 'Vieja', kind: 'ai', schedule: '0 9 * * *' }, 'The proposal is not valid.', false, 't8'),
  ];
  const out = restoreProposalCards(items, [
    { id: 's1', outcome: 'launched', sessionId: 'child-1' },
    { id: 'k1', outcome: 'saved' },
    { id: 'q1', outcome: 'discarded' },
  ]);
  const cards = out.filter((i) => i.kind.endsWith('proposal'));
  assert.deepEqual(cards.map((c) => [c.kind, c.id, (c as { status: string }).status, (c as { restored?: string }).restored]), [
    ['session-proposal', 's1', 'launched', 'transcript'],
    ['session-proposal', 's2', 'waiting', 'transcript'],
    ['skill-proposal', 'k1', 'saved', 'transcript'],
    ['skill-proposal', 'r1', 'waiting', 'transcript'],
    ['proposal', 'q1', 'discarded', 'transcript'],
    ['session-proposal', 'old:t6', 'waiting', 'old'],
  ]);
  // Each card right after its call; the call that failed stays alone.
  assert.equal(out[out.findIndex((i) => i.id === 't1') + 1]!.id, 's1');
  const s1 = cards[0] as Extract<ChatItem, { kind: 'session-proposal' }>;
  assert.deepEqual([s1.draft, s1.sessionId], [{ prompt: 'Revisa los textos', name: 'textos', why: 'en paralelo' }, 'child-1']);
  const r1 = cards[3] as Extract<ChatItem, { kind: 'skill-proposal' }>;
  assert.deepEqual(r1.skill.recipe, { title: 'Revisar un contrato', fields: [{ id: 'cliente', title: 'Cliente' }], needsFiles: true, modelMayUse: false });
  const q1 = cards[4] as Extract<ChatItem, { kind: 'proposal' }>;
  assert.deepEqual([q1.routine.name, q1.routine.kind, q1.routine.schedule, q1.routine.model, q1.routine.where, q1.routine.notify, q1.routine.recipe?.name, q1.routine.effort], ['Diario', 'ai', '0 9 * * *', 'claude/opus', 'worktree', 'always', 'contrato', undefined], 'what it showed, without a value it could not have');
  assert.equal(out.some((i) => i.id === 'old:t8'), false);
  // A card already in the chat (the same run of Battuta) is never added twice; an outcome of the wrong kind is ignored.
  const live: ChatItem[] = [items[1]!, { kind: 'session-proposal', id: 's1', draft: { prompt: 'Revisa los textos' }, status: 'waiting' }];
  assert.deepEqual(restoreProposalCards(live, [{ id: 's1', outcome: 'saved' }]), live);
  assert.equal((restoreProposalCards([items[1]!], [{ id: 's1', outcome: 'saved' }])[1] as { status: string }).status, 'waiting');
});

test('the tools answer with the mark of their proposal', async () => {
  let n = 0;
  const s = new SessionProposals({ newId: () => `p${++n}` });
  const t = proposeSessionTool(s, 'coord', () => ({ projectPath: '/p', open: true, routine: false }), () => {});
  const out = await t.run({ prompt: 'Escribe las pruebas' });
  assert.equal(typeof out, 'string');
  assert.ok((out as string).includes(proposalMark('p1')));
});

async function managers() {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const all: SessionManager[] = [];
  let n = 100;
  const make = async (history?: (id: string) => Promise<EngineEvent[]>) => {
    const mgr = new SessionManager({
      engine: new FakeEngine(), home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {},
      newId: () => `00000000-0000-4000-8000-000000000${++n}`, t: makeT('es'), ...(history ? { history } : {}),
    });
    await mgr.load();
    all.push(mgr);
    return mgr;
  };
  return { dir, make, cleanup: async () => { for (const m of all) await m.flush(); await rules.flush(); await cleanup(); } };
}

test('a restart: one launched before it says so, without a button; one never answered comes back as lost', async () => {
  const m = await managers();
  try {
    const one = await m.make();
    const coord = await one.create({ cwd: m.dir, permissionMode: 'default', text: 'coordina' });
    await settle(40);
    one.note(coord, { type: 'session-proposal', id: 'p-launched', draft: { prompt: 'Uno' } });
    one.note(coord, { type: 'session-proposal-done', id: 'p-launched', outcome: 'launched', sessionId: 'child-1' });
    one.note(coord, { type: 'session-proposal', id: 'p-lost', draft: { prompt: 'Dos' } });
    one.note(coord, { type: 'skill-proposal-done', id: 'k-discarded', outcome: 'discarded' });
    await one.shutdown(500);
    const saved = JSON.parse(await readFile(join(m.dir, 'sessions.json'), 'utf8')) as { sessions: { id: string; proposalOutcomes?: unknown }[] };
    assert.deepEqual(saved.sessions.find((s) => s.id === coord)!.proposalOutcomes, [
      { id: 'p-launched', outcome: 'launched', sessionId: 'child-1' },
      { id: 'k-discarded', outcome: 'discarded' },
    ], 'only ids and outcomes, no text');

    // The transcript has the calls; Battuta's cards are gone with the process.
    const call = (id: string, name: string, input: unknown, pid: string): EngineEvent[] => [
      { type: 'assistant', messageId: `m-${id}`, parentToolUseId: null, blocks: [{ kind: 'tool_use', id, name, input }] },
      { type: 'tool-result', toolUseId: id, text: `The proposal is in front of the user. ${proposalMark(pid)}`, isError: false },
    ];
    const two = await m.make(async () => [
      ...call('t1', 'mcp__battuta__propose_session', { prompt: 'Uno' }, 'p-launched'),
      ...call('t2', 'mcp__battuta__propose_session', { prompt: 'Dos' }, 'p-lost'),
      ...call('t3', 'mcp__battuta__propose_skill', { name: 'x', description: 'X', instructions: 'x' }, 'k-discarded'),
    ]);
    const v = await two.viewWithHistory(coord);
    const cards = v!.items.filter((i) => i.kind.endsWith('proposal')) as { id: string; status: string; sessionId?: string; restored?: string }[];
    assert.deepEqual(cards.map((c) => [c.id, c.status, c.sessionId ?? null, c.restored]), [
      ['p-launched', 'launched', 'child-1', 'transcript'],
      ['p-lost', 'waiting', null, 'transcript'],
      ['k-discarded', 'discarded', null, 'transcript'],
    ]);
  } finally { await m.cleanup(); }
});

test('the outcomes written down are capped, the newest kept', async () => {
  const m = await managers();
  try {
    const one = await m.make();
    const coord = await one.create({ cwd: m.dir, permissionMode: 'default', text: 'coordina' });
    await settle(40);
    for (let i = 0; i < MAX_OUTCOMES + 5; i++) one.note(coord, { type: 'proposal-done', id: `r${i}`, outcome: 'created' });
    one.note(coord, { type: 'proposal-done', id: `r${MAX_OUTCOMES + 4}`, outcome: 'discarded' });
    await one.flush();
    const read = async () => (JSON.parse(await readFile(join(m.dir, 'sessions.json'), 'utf8')) as { sessions: { id: string; proposalOutcomes?: { id: string; outcome: string }[] }[] }).sessions.find((s) => s.id === coord);
    const kept = (await read())!.proposalOutcomes!;
    assert.equal(kept.length, MAX_OUTCOMES);
    assert.equal(kept[0]!.id, 'r5', 'the oldest went');
    assert.deepEqual(kept.at(-1), { id: `r${MAX_OUTCOMES + 4}`, outcome: 'discarded' }, 'the same id once, with its last outcome');
  } finally { await m.cleanup(); }
});
