import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { SessionManager } from '../src/core/sessions.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { opencodeLaunch } from '../src/core/opencode-launch.ts';
import { agentEnv, spawnAgent } from '../src/system/agent-process.ts';
import { AcpEngine, pipesLink } from '../src/engine/acp/acp-engine.ts';
import { OPENCODE_DESCRIPTOR } from '../src/engine/acp/opencode.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import { tempDir } from './helpers.ts';

/**
 * OpenCode's own `question` tool, with the real program as Battuta starts it and a fake model on
 * this computer. Before, OpenCode answered the model «The question couldn't be shown to the user in this
 * client»: Battuta did not say it shows forms. Now the question is a card in the chat, with its options,
 * and the person's answer reaches the model. Only with BATTUTA_TEST_OPENCODE_BIN and only on macOS,
 * inside sandbox-exec with no network but localhost.
 */
const BIN = process.env.BATTUTA_TEST_OPENCODE_BIN;
const skip = !BIN || process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec') ? 'needs BATTUTA_TEST_OPENCODE_BIN on macOS' : false;
const SANDBOX = '(version 1)\n(allow default)\n(deny network-outbound)\n(allow network-outbound (remote ip "localhost:*"))\n(allow network-outbound (remote unix-socket))\n';
const until = async (ok: () => boolean, ms = 90_000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); return ok(); };
type Req = { tools?: unknown[]; messages?: { role: string; content?: unknown }[] };

test('OpenCode\'s question to the person is a card in Battuta, and the answer reaches the model', { skip, timeout: 180_000 }, async () => {
  const t = await tempDir();
  const dir = await realpath(t.dir);
  const work = join(dir, 'proj');
  await mkdir(work);
  const seen: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push(body);
      const r = JSON.parse(body || '{}') as Req;
      const done = (r.messages ?? []).filter((m) => m.role === 'tool').length;
      res.setHeader('content-type', 'text/event-stream');
      const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm1', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      if (r.tools?.length && done === 0) {
        const args = { questions: [{ question: '¿Qué color prefieres?', header: 'Color', options: [{ label: 'Rojo', description: 'cálido' }, { label: 'Azul', description: 'frío' }] }] };
        res.write(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_q', type: 'function', function: { name: 'question', arguments: JSON.stringify(args) } }] }));
        res.write(chunk({}, 'tool_calls'));
      } else {
        res.write(chunk({ role: 'assistant', content: 'listo' }));
        res.write(chunk({}, 'stop'));
      }
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  const person = join(dir, 'person');
  await mkdir(person, { mode: 0o700 });
  await writeFile(join(dir, 'sandbox.sb'), SANDBOX);
  const engine = new AcpEngine({
    descriptor: OPENCODE_DESCRIPTOR, version: '0',
    connect: async (o) => pipesLink(await spawnAgent({ command: '/usr/bin/sandbox-exec', args: ['-f', join(dir, 'sandbox.sb'), BIN!, 'acp'], cwd: o.cwd, env: agentEnv({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: join(dir, 'home') }, o.agentEnv), registry: join(dir, 'agents.json'), label: o.sessionId })),
  });
  const rules = new PermissionRules(dir);
  await rules.load();
  let n = 0;
  const mgr = new SessionManager({
    engine: new FakeEngine(), engines: { opencode: engine }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, t: makeT('es'),
    assistantServes: (assistant, provider) => assistant === 'opencode' && provider === 'fake',
    assistantLaunch: async (_assistant, session) => opencodeLaunch({
      personHome: person,
      providerConfig: async () => ({ provider: 'fake', config: { provider: { fake: { npm: '@ai-sdk/openai-compatible', name: 'Fake', options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'not-a-key' }, models: { m1: { name: 'M1', tool_call: true } } } }, enabled_providers: ['fake'] } }),
      freeModels: () => ({ on: false, allowed: true, why: 'allowed' }),
      librarySkills: async () => null,
      forbidden: [],
    }, session),
  });
  await mgr.load();
  let id = '';
  try {
    id = await mgr.create({ cwd: work, permissionMode: 'default', text: 'pregúntame', assistant: 'opencode', model: 'fake/m1' });
    const items = () => (mgr.view(id)?.items ?? []) as ChatItem[];
    const card = () => items().find((i) => i.kind === 'ask' && (i as { ask: string }).ask === 'question') as (ChatItem & { id: string; input: { questions: { question: string; options: { label: string }[] }[] } }) | undefined;
    assert.ok(await until(() => !!card() || seen.some((b) => b.includes("couldn't be shown"))), 'a card, or OpenCode giving up');
    assert.ok(!seen.some((b) => b.includes("couldn't be shown")), 'OpenCode did not give up on showing it');
    const q = card()!.input.questions[0]!;
    assert.equal(q.question, '¿Qué color prefieres?');
    assert.deepEqual(q.options.map((o) => o.label), ['Rojo', 'Azul']);
    await mgr.answer(id, card()!.id, { kind: 'question', answers: { [q.question]: ['Azul'] } });
    assert.ok(await until(() => seen.some((b) => (JSON.parse(b) as Req).messages?.some((m) => m.role === 'tool' && JSON.stringify(m.content).includes('Azul')) ?? false)), 'the answer reached the model');
  } finally {
    if (id) await mgr.close(id).catch(() => {});
    await mgr.flush();
    await rules.flush();
    server.close();
    await t.cleanup();
  }
});
