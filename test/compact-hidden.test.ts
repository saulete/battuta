import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createNormalizer } from '../src/engine/normalize.ts';
import { transcriptToEvents, appendedToEvents } from '../src/engine/transcript.ts';
import type { EngineEvent } from '../src/shared/events.ts';

/**
 * A summary in Claude Code's chat (spec 6): only the notice «Conversación resumida…» shows; the
 * summary it writes, its «Compacted» and the «/compact» line do not, live or when the chat is read
 * again, whoever asked for it (Battuta's «Tamaño máximo» or the person from the menu).
 */

const users = (events: EngineEvent[]) => events.filter((e) => e.type === 'user').map((e) => (e.type === 'user' ? e.text.slice(0, 30) : ''));

test('live, as recorded: the compact notice with the context before it, and neither the summary nor «Compacted»', async () => {
  const lines = (await readFile(new URL('./fixtures/claude-sdk-compact.jsonl', import.meta.url), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as unknown);
  const norm = createNormalizer();
  const events = lines.flatMap((m) => norm(m));
  assert.deepEqual(events.filter((e) => e.type === 'compact'), [{ type: 'compact', preTokens: 23_164 }]);
  assert.deepEqual(users(events), [], 'no summary, no «Compacted»');
  assert.equal(events.filter((e) => e.type === 'result').length, 2, 'both turns still end');
});

test('live: another local command keeps its output without its tags, as an automatic notice, and a synthetic message with no summary before it stays', () => {
  const norm = createNormalizer();
  const out = norm({ type: 'user', uuid: 'u1', message: { role: 'user', content: '<local-command-stdout>Context: 12K</local-command-stdout>' }, local_command_run: { command: 'context', args: '' }, isReplay: true });
  assert.deepEqual(out, [{ type: 'user', messageId: 'u1', text: 'Context: 12K', origin: 'system', replay: true, localCommand: 'context' }]);
  const synthetic = norm({ type: 'user', uuid: 'u2', message: { role: 'user', content: 'A background task finished.' }, isSynthetic: true });
  assert.equal(users(synthetic).length, 1);
  // Claude Code's note about the command is not for the chat.
  assert.deepEqual(norm({ type: 'user', uuid: 'u3', message: { role: 'user', content: '<local-command-caveat>The command below was run directly.</local-command-caveat>' } }), []);
});

test('live: the «Compacted» without its boundary field is one clean notice, never raw text', () => {
  const norm = createNormalizer();
  assert.deepEqual(norm({ type: 'system', subtype: 'compact_boundary', compact_metadata: { pre_tokens: 9000 } }), [{ type: 'compact', preTokens: 9000 }]);
  assert.deepEqual(norm({ type: 'user', uuid: 'u1', isSynthetic: true, message: { role: 'user', content: 'This session is being continued from a previous conversation.' } }), []);
  // Claude Code 2.1.332 sent it with no `local_command_run`: the text alone says it is the summary's output.
  assert.deepEqual(norm({ type: 'user', uuid: 'u2', isReplay: true, message: { role: 'user', content: '<local-command-stdout>Compacted </local-command-stdout>' } }), []);
  assert.deepEqual(users(norm({ type: 'user', uuid: 'u3', message: { role: 'user', content: 'sigue' } })), ['sigue']);
});

test('live: a «Compacted» with no boundary before it says the notice by itself; the boundary then adds no second one', () => {
  const norm = createNormalizer();
  assert.deepEqual(norm({ type: 'user', uuid: 'u1', isReplay: true, message: { role: 'user', content: '<local-command-stdout>Compacted </local-command-stdout>' } }), [{ type: 'compact' }]);
  assert.deepEqual(norm({ type: 'system', subtype: 'compact_boundary', compact_metadata: { pre_tokens: 9000 } }), []);
});

/** How Claude Code writes a /compact in its transcript: the boundary, the summary, its caveat, the command and its output. */
const compacted = [
  { type: 'user', uuid: 'a1', parentUuid: null, message: { role: 'user', content: 'hola' }, timestamp: '2026-12-07T10:00:00.000Z' },
  { type: 'assistant', uuid: 'a2', parentUuid: 'a1', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Hola' }] }, timestamp: '2026-12-07T10:00:01.000Z' },
  { type: 'system', subtype: 'compact_boundary', uuid: 'b1', parentUuid: null, logicalParentUuid: 'a2', compactMetadata: { trigger: 'manual', preTokens: 23_164 }, timestamp: '2026-12-07T10:00:02.000Z' },
  { type: 'user', uuid: 'b2', parentUuid: 'b1', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'This session is being continued from a previous conversation.' }, timestamp: '2026-12-07T10:00:03.000Z' },
  { type: 'user', uuid: 'b3', parentUuid: 'b2', isMeta: true, message: { role: 'user', content: '<local-command-caveat>The command below was run directly.</local-command-caveat>' }, timestamp: '2026-12-07T10:00:03.000Z' },
  { type: 'user', uuid: 'b4', parentUuid: 'b3', message: { role: 'user', content: '<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>' }, timestamp: '2026-12-07T10:00:03.000Z' },
  { type: 'user', uuid: 'b5', parentUuid: 'b4', message: { role: 'user', content: '<local-command-stdout>Compacted </local-command-stdout>' }, timestamp: '2026-12-07T10:00:03.000Z' },
  { type: 'user', uuid: 'c1', parentUuid: 'b5', message: { role: 'user', content: 'sigue' }, timestamp: '2026-12-07T10:00:04.000Z' },
  { type: 'assistant', uuid: 'c2', parentUuid: 'c1', message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'Sigo' }] }, timestamp: '2026-12-07T10:00:05.000Z' },
].map((l) => JSON.stringify(l));

test('read again: the notice stays; the summary, the «/compact» line and its «Compacted» do not', () => {
  for (const events of [transcriptToEvents(compacted), appendedToEvents(compacted)]) {
    assert.deepEqual(users(events), ['hola', 'sigue']);
    assert.deepEqual(events.filter((e) => e.type === 'compact'), [{ type: 'compact', preTokens: 23_164 }]);
  }
});

test('read again: the «Compacted» is hidden after a summary with no «/compact» line too, and its notice comes once', () => {
  const withoutCommand = compacted.filter((l) => !l.includes('<command-name>/compact</command-name>')).map((l) => {
    const e = JSON.parse(l) as { uuid?: string; parentUuid?: string };
    // The «Compacted» now follows the caveat: the chain still reaches the first message.
    return e.uuid === 'b5' ? JSON.stringify({ ...e, parentUuid: 'b3' }) : l;
  });
  for (const events of [transcriptToEvents(withoutCommand), appendedToEvents(withoutCommand)]) {
    assert.deepEqual(users(events), ['hola', 'sigue']);
    assert.deepEqual(events.filter((e) => e.type === 'compact'), [{ type: 'compact', preTokens: 23_164 }], 'one notice');
  }
});

test('read again: a «/compact» the person typed with no summary after it (it failed) still shows, as does a later /compact-looking message', () => {
  const lone = [
    { type: 'user', uuid: 'a1', parentUuid: null, message: { role: 'user', content: '<command-name>/compact</command-name>\n<command-message>compact</command-message>' }, timestamp: '2026-12-07T10:00:00.000Z' },
    { type: 'user', uuid: 'a2', parentUuid: 'a1', message: { role: 'user', content: '<local-command-stdout>Error: nothing to compact</local-command-stdout>' }, timestamp: '2026-12-07T10:00:01.000Z' },
  ].map((l) => JSON.stringify(l));
  assert.equal(users(transcriptToEvents(lone)).length, 2);
});

/** The real 2.1.332 shapes: the transcript's own lines, and the live stream as the CLI sends them. */
const fixtureLines = async (name: string) =>
  (await readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')).split('\n').filter(Boolean);
const fixture = async (name: string) => (await fixtureLines(name)).map((l) => JSON.parse(l) as unknown);

test('live, Claude Code 2.1.332: the boundary, the summary, the /compact echo and its Compacted leave only the notice', async () => {
  const lines = await fixture('claude-sdk-compact-2.1.332.jsonl');
  const norm = createNormalizer();
  const events = lines.flatMap((m) => norm(m));
  assert.deepEqual(events.filter((e) => e.type === 'compact'), [{ type: 'compact', preTokens: 119_640 }]);
  assert.deepEqual(users(events), [], 'no summary, no /compact, no «Compacted»');
  assert.equal(events.filter((e) => e.type === 'result').length, 1, 'the turn still ends');
});

test('read again, Claude Code 2.1.332: the notice stays; the summary, the /compact line and its Compacted do not', async () => {
  const lines = await fixtureLines('claude-transcript-compact-2.1.332.jsonl');
  for (const events of [transcriptToEvents(lines), appendedToEvents(lines)]) {
    assert.deepEqual(users(events), ['Prepara el informe', 'sigue']);
    assert.deepEqual(events.filter((e) => e.type === 'compact'), [{ type: 'compact', preTokens: 119_640 }]);
  }
});

test('read again, a window that starts after the summary: never its tags, and its Compacted is a notice', async () => {
  const lines = await fixtureLines('claude-transcript-compact-2.1.332.jsonl');
  const at = (needle: string) => lines.findIndex((l) => l.includes(needle));
  // Every window that still holds the compact block: the raw tags never reach the chat.
  for (let i = at('<command-name>/compact</command-name>'); i < lines.length; i++) {
    const raw = users(appendedToEvents(lines.slice(i))).filter((t) => t.includes('<local-command'));
    assert.deepEqual(raw, [], `window from line ${i + 1}`);
  }
  const lone = appendedToEvents(lines.slice(at('<local-command-stdout>')));
  assert.deepEqual(users(lone), ['sigue'], 'the «Compacted» line says no text of its own');
  assert.deepEqual(lone.filter((e) => e.type === 'compact'), [{ type: 'compact' }], 'and its one notice');
});
