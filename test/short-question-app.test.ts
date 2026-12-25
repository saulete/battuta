import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import type { Engine, EngineCallbacks, LaunchOptions, SessionHandle } from '../src/engine/engine.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * The short question through the whole app: its route (a default free OpenCode model is not chosen
 * by itself) and its sealed Claude Code session (one turn, no tools, its own folder, removed).
 */
class SealedEngine implements Engine {
  opts: LaunchOptions[] = [];
  closed = 0;
  fail = false;
  async rename(): Promise<void> {}
  async launch(opts: LaunchOptions, cb: EngineCallbacks): Promise<SessionHandle> {
    this.opts.push(opts);
    if (this.fail) throw Object.assign(new Error('busy'), { code: 'busy' });
    let alive = true;
    return {
      send: (text: string) => {
        const block = /<external-content-[^>]+>\n(\[[\s\S]*?\])\n<\/external-content-/.exec(text);
        const items = block ? JSON.parse(block[1]!) as { id: string }[] : [];
        const answer = JSON.stringify({ answers: items.map((i) => ({ id: i.id, value: 'yes' })) });
        cb.onEvent({ type: 'assistant', messageId: 'm', blocks: [{ kind: 'text', text: answer }], parentToolUseId: null });
        cb.onEvent({ type: 'result', ok: true, subtype: 'success', text: null, durationMs: 1, turnCostUsd: 0, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0 } });
      },
      interrupt: async () => {},
      setModel: async () => {},
      setPermissionMode: async () => {},
      setEffort: async () => {},
      stopTask: async () => {},
      close: async () => { if (alive) { alive = false; this.closed++; } },
      get alive() { return alive; },
    };
  }
}

const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const opencodeExe = Buffer.from('#!/bin/sh\nexit 0\n');
const opencodeRelease: BinaryRelease = {
  id: 'opencode', version: '9.9.9', base: 'https://example.com/opencode',
  assets: { 'test-os': { file: 'opencode-test.zip', size: 1, sha256: sha(Buffer.from('x')), member: 'opencode', binarySize: opencodeExe.length, binarySha256: sha(opencodeExe) } },
};

test('a provider only OpenCode serves goes through the OpenCode session; busy is its code', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const binary = join(home, 'assistants', 'opencode', opencodeRelease.version, 'opencode');
  for (const d of [join(home, 'assistants'), join(home, 'assistants', 'opencode'), dirname(binary)]) {
    await mkdir(d, { recursive: true });
    await chmod(d, 0o700);
  }
  await writeFile(binary, opencodeExe);
  await chmod(binary, 0o700);
  await writeFile(join(home, 'assistant-settings.json'), JSON.stringify({ version: 1, opencode: { on: true, freeModels: false } }));
  await writeFile(join(home, 'providers.json'), JSON.stringify({
    version: 1,
    providers: [
      { id: 'google-1', preset: 'google', name: 'Google', baseUrl: 'https://generativelanguage.googleapis.com', models: [] },
      { id: 'opencode-go', preset: 'opencode-go', name: 'OpenCode Go', baseUrl: 'http://127.0.0.1:1', models: [] },
    ],
  }));
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, defaults: { model: 'google-1/gemini' } }));
  const engine = new SealedEngine();
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine, secrets: {
      ...secrets,
      get: async (name) => name === 'provider.google-1' ? 'sk-google' : name === 'provider.opencode-go' ? 'sk-go' : null,
    },
    opencodeEngine: engine,
    opencodeDownload: { release: opencodeRelease, platform: 'test-os', fetch: async () => { throw new Error('not downloaded'); } },
  });
  try {
    let first: Awaited<ReturnType<typeof app.shortQuestions.ask>> | undefined;
    await until(async () => {
      try { first = await app.shortQuestions.ask('Hola', { instructions: 'Clasifica.', shape: { kind: 'choice', options: ['yes', 'no'] }, budget: { caller: 'mail', maxTokens: 10_000 } }); return true; }
      catch (e) { if ((e as { code?: string }).code === 'no-engine') return false; throw e; }
    }, 'the OpenCode test program to be ready');
    assert.deepEqual(first?.answers, [{ value: 'yes' }]);
    assert.equal(first?.assistant, 'opencode');
    assert.equal(first?.costSource, 'none', 'a charging provider with a 0 through OpenCode has no known price');
    assert.equal(engine.opts[0]?.model, 'google/gemini');
    assert.equal(engine.opts[0]?.service?.maxTurns, 1);

    // The app gives the question its providers' flat rates: even a call that fails is «plan».
    await assert.rejects(app.shortQuestions.ask('Hola', { model: 'opencode-go/deepseek', instructions: 'Clasifica.', shape: { kind: 'choice', options: ['yes', 'no'] }, budget: { caller: 'flat', maxTokens: 10_000 } }));
    const lines = (await readFile(join(home, 'usage.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as { caller?: string; costSource?: string });
    assert.equal(lines.find((l) => l.caller === 'flat')?.costSource, 'plan');

    engine.fail = true;
    await assert.rejects(app.shortQuestions.ask('Hola', { instructions: 'Clasifica.', shape: { kind: 'choice', options: ['yes', 'no'] }, budget: { caller: 'mail', maxTokens: 10_000 } }), (e: unknown) => (e as { code?: string }).code === 'busy');
    assert.deepEqual(await readdir(join(home, 'run', 'short')).catch(() => []), [], 'the busy sealed session leaves no folder');
  } finally {
    await app.close();
    await cleanup();
  }
});

test('a short question through createApp: a free default is not used; an explicit model gets a sealed session', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, defaults: { model: 'opencode/big-pickle' } }));
  const stale = join(home, 'run', 'short', 'stale', 'work');
  await mkdir(stale, { recursive: true });
  await writeFile(join(stale, 'outside.txt'), 'text from outside');
  const engine = new SealedEngine();
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine, secrets,
  });
  try {
    await assert.rejects(stat(join(home, 'run', 'short')), 'a cut short question leaves nothing on disk');
    await assert.rejects(
      app.shortQuestions.ask('Hola', { instructions: 'Clasifica.', shape: { kind: 'choice', options: ['yes', 'no'] }, budget: { caller: 'mail', maxTokens: 10_000 } }),
      (e: unknown) => (e as { code?: string }).code === 'no-model',
      'a default free model is never sent by itself',
    );
    assert.equal(engine.opts.length, 0);

    const r = await app.shortQuestions.ask('Hola', {
      model: 'claude/opus', instructions: 'Clasifica.', shape: { kind: 'choice', options: ['yes', 'no'] }, budget: { caller: 'mail', maxTokens: 10_000 },
    });
    assert.deepEqual(r.answers, [{ value: 'yes' }]);
    assert.equal(r.assistant, 'claude-code');
    const o = engine.opts[0]!;
    assert.deepEqual(Object.keys(o.service ?? {}).sort(), ['maxTurns', 'systemPrompt', 'tools']);
    assert.deepEqual(o.service?.tools, []);
    assert.equal(o.service?.maxTurns, 1);
    assert.ok((o.service?.systemPrompt?.length ?? 0) > 0);
    assert.ok(o.cwd.startsWith(join(home, 'run', 'short')), o.cwd);
    assert.equal(o.resume, false);
    await assert.rejects(stat(dirname(o.cwd)), 'the temporary folder is removed');
  } finally {
    await app.close();
    await cleanup();
  }
});
