import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { AcpTranslator, battutaAnswersIn } from '../src/engine/acp/translate.ts';
import { OPENCODE_DESCRIPTOR } from '../src/engine/acp/opencode.ts';
import { reduceChat, type ChatItem } from '../src/shared/chat.ts';
import { shownFileOf } from '../src/shared/show-file.ts';
import type { EngineEvent } from '../src/shared/events.ts';

/**
 * OpenCode 2.3's code mode showing two files in one `execute`, recorded from a test Battuta with
 * OpenCode itself (its folder's path replaced by /w/project): once returning `Promise.allSettled`
 * (its content is the JSON of what the code returned, Battuta's answers as strings inside), once
 * writing each answer with `console.log` (its content is «null», then «Logs:» and the answers). In
 * both, `rawOutput.metadata.toolCalls` lists each call it made, with its path and caption. Each
 * answer is a card of its own, with the caption it was given.
 */
const updates = (await readFile(new URL('./fixtures/opencode-2.3-execute-show-file.jsonl', import.meta.url), 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as { toolCallId: string });
const calls = [...new Set(updates.map((u) => u.toolCallId))];

function play(id: string, cards: typeof OPENCODE_DESCRIPTOR.battutaCards | null = OPENCODE_DESCRIPTOR.battutaCards): ChatItem[] {
  const events: EngineEvent[] = [];
  const t = new AcpTranslator((e) => events.push(e), () => 0, 'rec', cards ?? undefined);
  t.startTurn();
  for (const u of updates.filter((x) => x.toolCallId === id)) t.update(u as never);
  t.endTurn('end_turn');
  return events.reduce((acc, e) => reduceChat(acc, e), [] as ChatItem[]);
}

test('two files shown in one `execute` that returns Promise.allSettled: two cards, each with its copy and its caption', () => {
  const chat = play(calls[0]!);
  const cards = chat.map(shownFileOf).filter((c) => c !== null);
  assert.deepEqual(cards.map((c) => [c.path, c.caption, c.copyId, c.wrapped]), [
    ['.battuta-tmp/a.md', 'Fichero a.md', 'c7714604-2e49-4af7-a605-9324ff7c3d24', true],
    ['.battuta-tmp/b.md', 'Fichero b.md', 'afec711b-4580-451c-8cf0-06641c4cdad3', true],
  ]);
  assert.ok(cards.every((c) => c.where === undefined), 'a wrapped card never takes its where line');
  // The call itself stays a call: what the code did, apart from its cards.
  assert.ok(chat.some((i) => i.kind === 'tool' && i.name === 'execute'));
});

test('two files shown in one `execute` that writes them with console.log: two cards', () => {
  const cards = play(calls[1]!).map(shownFileOf).filter((c) => c !== null);
  assert.deepEqual(cards.map((c) => [c.path, c.caption, c.copyId]), [
    ['.battuta-tmp/a.md', 'a.md', '4ca1f2ff-5323-4154-840d-f0f9dcc252e2'],
    ['.battuta-tmp/b.md', 'b.md', 'd01f7f97-62d6-415e-abfe-c278a347a572'],
  ]);
});

test('without the traits that say `execute` carries Battuta\'s tool, no card from it', () => {
  for (const id of calls) assert.deepEqual(play(id, null).map(shownFileOf).filter(Boolean), [], id);
});

test('the other ways a real session of OpenCode wrote its answers in «Logs:»: a JSON string or a JSON object per line', () => {
  // As two real sessions wrote them (their paths replaced): `console.log(await show_file(…))` and `console.log(JSON.stringify(result))`.
  const answer = (path: string, copy: string) => `shown: v2 session file 20454 ${encodeURIComponent(path)}\ncopy: ${copy}\nShown to the user in Battuta's chat as a file card: ${path}. No need to give its path again. Battuta kept a copy in Entregables.`;
  const asString = `null\n\nLogs:\n${JSON.stringify(answer('plan.md', '0b3bc709-89a0-4a86-9d84-7debcc5d9c2c'))}`;
  assert.deepEqual(battutaAnswersIn(asString), [answer('plan.md', '0b3bc709-89a0-4a86-9d84-7debcc5d9c2c')]);
  const asObjects = `null\n\nLogs:\n${JSON.stringify({ status: 'fulfilled', value: answer('web/plan.md', '0755692c-d35a-4825-abb8-01d7b643962e') })}\n${JSON.stringify({ status: 'fulfilled', value: answer('web/mapa.md', '1755692c-d35a-4825-abb8-01d7b643962e') })}`;
  assert.deepEqual(battutaAnswersIn(asObjects).map((a) => a.split('\n')[1]), ['copy: 0755692c-d35a-4825-abb8-01d7b643962e', 'copy: 1755692c-d35a-4825-abb8-01d7b643962e']);
  // Text that only quotes one, inside other words: not an answer.
  assert.deepEqual(battutaAnswersIn(`? 1795106308609 {'text': 'shown: v2 session file 1 a.md'}`), []);
  // Never more than twenty from one call.
  assert.equal(battutaAnswersIn(JSON.stringify(Array.from({ length: 30 }, (_, i) => answer(`f${i}.md`, `id-${i}`)))).length, 20);
});

test('the end of the turn reads the same cards from an `execute` with two: each keeps its own copy line, so each link finds its card', async () => {
  const { TurnTexts } = await import('../src/core/linked-copies.ts');
  for (const [id, copies] of [[calls[0]!, ['c7714604-2e49-4af7-a605-9324ff7c3d24', 'afec711b-4580-451c-8cf0-06641c4cdad3']], [calls[1]!, ['4ca1f2ff-5323-4154-840d-f0f9dcc252e2', 'd01f7f97-62d6-415e-abfe-c278a347a572']]] as const) {
    const events: EngineEvent[] = [];
    const t = new AcpTranslator((e) => events.push(e), () => 0, 'rec', OPENCODE_DESCRIPTOR.battutaCards);
    t.startTurn();
    for (const u of updates.filter((x) => x.toolCallId === id)) t.update(u as never);
    t.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Mira [a](.battuta-tmp/a.md) y [b](.battuta-tmp/b.md).' } } as never);
    t.endTurn('end_turn');
    const texts = new TurnTexts();
    const ended = events.map((e) => texts.observe('s1', e)).filter((x) => x !== null);
    assert.equal(ended.length, 1, id);
    assert.deepEqual(ended[0]!.cards, [...copies], id);
    // As the chat reads them: the same copies, in the same order.
    assert.deepEqual(events.reduce((acc, e) => reduceChat(acc, e), [] as ChatItem[]).map(shownFileOf).flatMap((c) => (c?.copyId ? [c.copyId] : [])), [...copies], id);
  }
});
