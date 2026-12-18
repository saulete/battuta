import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { SessionManager } from '../src/core/sessions.ts';
import { ChatLog } from '../src/system/chat-log.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { proposalMark } from '../src/shared/proposal-cards.ts';
import type { Engine } from '../src/engine/engine.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import { tempDir } from './helpers.ts';

/**
 * Proposals that survive a restart, with an OpenCode session: its chat comes back from Battuta's own record, with the tool
 * call that made the proposal. After a restart the chat never holds two cards for it.
 */
const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const ID = '00000000-0000-4000-8000-0000000002f4';
const PID = 'oc-proposal-1';

/** An ACP-like engine whose turn calls Battuta's propose_session under `toolName`, answered with its mark. */
function acp(toolName: string): Engine {
  return {
    traits: { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: false },
    launch: async (opts, cb) => {
      let alive = true;
      queueMicrotask(() => {
        cb.onEvent({ type: 'init', sessionId: 'oc-1', model: 'opencode/big-pickle', cwd: opts.cwd, permissionMode: opts.permissionMode });
        cb.onEvent({ type: 'state', state: 'idle' });
      });
      return {
        send: (text) => queueMicrotask(() => {
          cb.onEvent({ type: 'user', messageId: null, text, origin: 'human', replay: false });
          cb.onEvent({ type: 'state', state: 'running' });
          cb.onEvent({ type: 'assistant', messageId: 'a-1', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 't-1', name: toolName, input: { prompt: 'Escribe las pruebas', name: 'pruebas' } }] });
          cb.onEvent({ type: 'tool-result', toolUseId: 't-1', text: `The proposal is in front of the user. ${proposalMark(PID)}`, isError: false });
          cb.onEvent({ type: 'result', ok: true, subtype: 'end_turn', text: 'Te la he propuesto.', durationMs: 1, turnCostUsd: 0, usage: null, costSource: 'provider' });
          cb.onEvent({ type: 'state', state: 'idle' });
        }),
        interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, stopTask: async () => {},
        close: async () => { alive = false; cb.onEvent({ type: 'closed', code: 0 } as never); },
        get alive() { return alive; },
      };
    },
    rename: async () => {},
  };
}

for (const toolName of ['battuta_propose_session', 'mcp__battuta__propose_session']) {
  test(`an OpenCode session's proposal comes back as one card, still waiting (its tool named ${toolName})`, async () => {
    const { dir, cleanup } = await tempDir();
    const rules = new PermissionRules(dir);
    await rules.load();
    const oc = acp(toolName);
    const claude = new FakeEngine();
    const make = () => new SessionManager({
      engine: claude, engines: { 'claude-code': claude, opencode: oc }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
      publish: () => {}, newId: () => ID, t: makeT('es'),
      assistantLaunch: async () => ({ env: {} }), assistantServes: () => true,
      chatLog: new ChatLog({ dir: join(dir, 'chats') }),
    });
    try {
      const mgr = make();
      await mgr.load();
      const id = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'coordina', assistant: 'opencode' });
      await settle();
      // What Battuta's tool does when it is called: the card in the session's own chat.
      mgr.note(id, { type: 'session-proposal', id: PID, draft: { prompt: 'Escribe las pruebas', name: 'pruebas' } });
      await settle();
      await mgr.close(id);
      await mgr.flush();
      const again = make();
      await again.load();
      const items = (await again.viewWithHistory(id))!.items;
      const cards = items.filter((i): i is Extract<ChatItem, { kind: 'session-proposal' }> => i.kind === 'session-proposal');
      // Never two. Under OpenCode's own name the call draws no card: the page draws the one the list
      // brought back after the last message (web-proposals-restart); under Battuta's, the chat has it.
      assert.ok(cards.length <= 1, 'not two');
      if (toolName.startsWith('mcp__')) assert.deepEqual(cards.map((c) => [c.id, c.status]), [[PID, 'waiting']]);
      else assert.equal(cards.length, 0);
      await again.flush();
    } finally { await rules.flush(); await cleanup(); }
  });
}
