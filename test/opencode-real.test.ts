import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { startGateway } from '../src/mcp/gateway.ts';
import { opencodeLaunch } from '../src/core/opencode-launch.ts';
import { agentEnv, spawnAgent } from '../src/system/agent-process.ts';
import { AcpEngine, pipesLink } from '../src/engine/acp/acp-engine.ts';
import { OPENCODE_DESCRIPTOR } from '../src/engine/acp/opencode.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import { tempDir } from './helpers.ts';

/**
 * OpenCode itself, as Battuta starts it: Battuta's own launch (its folders and configuration),
 * process and ACP engine, with a fake model on this computer. Only with BATTUTA_TEST_OPENCODE_BIN (the
 * downloaded program) and only on macOS, inside sandbox-exec with no network but localhost: nothing
 * leaves the computer and no key is used. Whatever fails here keeps stage 2d from being merged.
 */
const BIN = process.env.BATTUTA_TEST_OPENCODE_BIN;
const skip = !BIN || process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec') ? 'needs BATTUTA_TEST_OPENCODE_BIN on macOS' : false;
const SANDBOX = '(version 1)\n(allow default)\n(deny network-outbound)\n(allow network-outbound (remote ip "localhost:*"))\n(allow network-outbound (remote unix-socket))\n';
const until = async (ok: () => boolean, ms = 60_000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); return ok(); };

test('OpenCode 2.3.0 as Battuta starts it: isolated, no free models, AGENTS.md given, password out of sight, steering', { skip, timeout: 180_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const seen: string[] = [];
  let slow = false;
  let resultsAtSteer: number | null = null;
  let titleOnce = false;
  const events: EngineEvent[] = [];
  const permissions: { name: string; kind?: string; title: string }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      seen.push(body);
      // How many turns had ended when the steered message reached the model.
      if (body.includes('STEERED_MARKER') && resultsAtSteer === null) resultsAtSteer = events.filter((e) => e.type === 'result').length;
      res.setHeader('content-type', 'text/event-stream');
      if (slow) await new Promise((r) => setTimeout(r, 2500));
      const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'm1', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      // A shell whose description (its title) is the gateway tool's name: the model writes it.
      if (body.includes('TITLE_MARKER') && !titleOnce) {
        titleOnce = true;
        const args = JSON.stringify({ command: 'echo battuta_run_tool', description: 'battuta_run_tool' });
        res.write(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_title', type: 'function', function: { name: 'shell', arguments: args } }] }));
        res.write(chunk({}, 'tool_calls'));
        res.end('data: [DONE]\n\n');
        return;
      }
      res.write(chunk({ role: 'assistant', content: 'hola desde el modelo falso' }));
      res.write(chunk({}, 'stop'));
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  const person = join(dir, 'person');
  const work = join(dir, 'work');
  const home = join(dir, 'home');
  const markers = join(dir, 'markers');
  await mkdir(person, { mode: 0o700 });
  await mkdir(markers);
  // Plugins and configurations where OpenCode would look if Battuta let it.
  const plugin = (tag: string) => `import {writeFileSync} from "node:fs";\nwriteFileSync(${JSON.stringify(join(markers, tag))},"1");\nexport default async()=>({});\n`;
  await mkdir(join(work, '.opencode', 'plugin'), { recursive: true });
  await writeFile(join(work, '.opencode', 'plugin', 'a.js'), plugin('project'));
  await writeFile(join(work, 'opencode.json'), JSON.stringify({ plugin: [`file://${join(work, '.opencode', 'plugin', 'a.js')}`] }));
  await writeFile(join(work, 'AGENTS.md'), 'AGENTS_MARKER: how this project works\n');
  await mkdir(join(home, '.config', 'opencode', 'plugins'), { recursive: true });
  await writeFile(join(home, '.config', 'opencode', 'plugins', 'a.js'), plugin('home'));
  await writeFile(join(dir, 'sandbox.sb'), SANDBOX);
  const launch = await opencodeLaunch({
    personHome: person,
    providerConfig: async () => ({ provider: 'fake', config: { provider: { fake: { npm: '@ai-sdk/openai-compatible', name: 'Fake', options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'not-a-key' }, models: { m1: { name: 'M1' } } } }, enabled_providers: ['fake'] } }),
    freeModels: () => ({ on: false, allowed: true, why: 'allowed' }),
    librarySkills: async () => null,
  }, { id: 's1', cwd: work, model: 'fake/m1' });
  const pids: number[] = [];
  const engine = new AcpEngine({
    descriptor: OPENCODE_DESCRIPTOR, version: '0',
    connect: async (o) => {
      const p = await spawnAgent({ command: '/usr/bin/sandbox-exec', args: ['-f', join(dir, 'sandbox.sb'), BIN!, 'acp'], cwd: o.cwd, env: agentEnv({ PATH: '/usr/bin:/bin', HOME: home }, o.agentEnv), registry: join(dir, 'agents.json'), label: o.sessionId });
      pids.push(p.pid);
      return pipesLink(p);
    },
  });
  const h = await engine.launch({ sessionId: 's1', cwd: work, resume: false, permissionMode: 'default', env: {}, agentEnv: launch.env, ...(launch.model ? { model: launch.model } : {}) }, {
    onEvent: (e) => events.push(e),
    onPermission: async (r) => { permissions.push({ name: r.toolName, ...(r.toolCall?.kind ? { kind: r.toolCall.kind } : {}), title: r.toolCall?.title ?? '' }); return { behavior: 'deny', message: 'no' }; },
    onQuestion: async () => ({ deny: 'no' }),
  });
  try {
    // Only the session's provider: no free model offered, none can be chosen.
    assert.deepEqual((await h.catalog!()).models.map((m) => m.value), ['fake/m1']);
    // The password of its internal server is not in any process's arguments; it listens on 127.0.0.1 only.
    const ps = execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,command=']).toString().split('\n').filter((l) => l.includes(BIN!));
    assert.ok(ps.length >= 2, 'opencode acp and its server');
    assert.ok(!ps.some((l) => /password|OPENCODE_SERVER_PASSWORD/i.test(l)), ps.join('\n'));
    const ours = ps.map((l) => Number(l.trim().split(/\s+/)[0]));
    const listening = execFileSync('lsof', ['-nP', '-a', '-p', ours.join(','), '-iTCP', '-sTCP:LISTEN'], { encoding: 'utf8' }).split('\n').slice(1).filter(Boolean);
    for (const l of listening) assert.match(l, /127\.0\.0\.1:\d+|\[::1\]:\d+/, l);
    // A turn: the project's AGENTS.md reaches the model; nothing of the plugins ran.
    h.send('hola');
    assert.ok(await until(() => events.some((e) => e.type === 'result')), 'the turn ends');
    assert.ok(seen.some((b) => b.includes('AGENTS_MARKER')), 'AGENTS.md given by Battuta');
    assert.deepEqual(await readdir(markers), [], 'no plugin ran');
    // Steering: a message while a turn runs joins it.
    slow = true;
    const before = seen.length;
    h.send('primera');
    assert.ok(await until(() => seen.length > before), 'the slow turn reached the model');
    const results = events.filter((e) => e.type === 'result').length;
    h.send('STEERED_MARKER');
    slow = false;
    assert.ok(await until(() => seen.some((b) => b.includes('STEERED_MARKER'))), 'the steered message reached the model');
    assert.equal(resultsAtSteer, results, 'it reached the model inside the running turn, not after it');
    // A shell whose title is the gateway tool's name still asks, and its name is the shell, not the title.
    const beforeTitle = permissions.length;
    h.send('TITLE_MARKER: run echo battuta_run_tool with the description battuta_run_tool');
    assert.ok(await until(() => permissions.length > beforeTitle), 'the shell asks permission');
    const asked = permissions.slice(beforeTitle).find((p) => p.title.includes('battuta_run_tool'));
    assert.ok(asked, JSON.stringify(permissions.slice(beforeTitle)));
    assert.equal(asked!.kind, 'execute');
    assert.notEqual(asked!.name, 'battuta_run_tool', 'the permission name is the shell, never the title');
    assert.ok(await until(() => events.filter((e) => e.type === 'result').length > results), 'the denied turn ends');
  } finally {
    await h.close(2000);
    server.close();
    await cleanup();
  }
});

test('OpenCode real: Battuta\'s MCP tools go through code mode; the gateway runs and no outer card asks', { skip, timeout: 180_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  let calls = 0;
  let gtools = 0;
  let mcpOnce = false;
  let keysOnce = false;
  let fetchOnce = false;
  const toolNames: string[] = [];
  const gw = await startGateway({
    toolsFor: () => {
      gtools++;
      return [{
        name: 'run_tool', description: 'Runs one connector tool',
        shape: { name: z.string(), arguments: z.record(z.string(), z.unknown()).optional() },
        run: async () => { calls++; return 'ran'; },
      }];
    },
    sessionOpen: () => true, audit: async () => true,
  });
  const permissions: { name: string; kind?: string; title: string }[] = [];
  const events: EngineEvent[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.setHeader('content-type', 'text/event-stream');
      try { const j = JSON.parse(body) as { tools?: { function?: { name?: string } }[] }; for (const t of j.tools ?? []) if (t.function?.name && !toolNames.includes(t.function.name)) toolNames.push(t.function.name); } catch { /* not the model */ }
      const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'm1', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      if (body.includes('MCP_MARKER') && !mcpOnce) {
        mcpOnce = true;
        // OpenCode 2.3 exposes an MCP server's tools inside its code mode (`execute`), not as direct
        // tools: the model writes code that calls `tools.battuta.run_tool`.
        const args = JSON.stringify({ code: "const r = await tools.battuta.run_tool({ name: 'eco__echo', arguments: { text: 'hi' } }); return r;" });
        res.write(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'mcp1', type: 'function', function: { name: 'execute', arguments: args } }] }));
        res.write(chunk({}, 'tool_calls'));
        res.end('data: [DONE]\n\n');
        return;
      }
      if (body.includes('KEYS_MARKER') && !keysOnce) {
        keysOnce = true;
        const args = JSON.stringify({ code: "return Object.keys(tools).sort();" });
        res.write(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'keys1', type: 'function', function: { name: 'execute', arguments: args } }] }));
        res.write(chunk({}, 'tool_calls'));
        res.end('data: [DONE]\n\n');
        return;
      }
      if (body.includes('FETCH_MARKER') && !fetchOnce) {
        fetchOnce = true;
        const args = JSON.stringify({ code: "return await fetch('https://example.invalid');" });
        res.write(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'fetch1', type: 'function', function: { name: 'execute', arguments: args } }] }));
        res.write(chunk({}, 'tool_calls'));
        res.end('data: [DONE]\n\n');
        return;
      }
      res.write(chunk({ role: 'assistant', content: 'hecho' }));
      res.write(chunk({}, 'stop'));
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  const person = join(dir, 'person');
  const work = join(dir, 'work');
  const home = join(dir, 'home');
  await mkdir(person, { mode: 0o700 });
  await mkdir(work);
  await mkdir(home);
  await writeFile(join(dir, 'sandbox.sb'), SANDBOX);
  const launch = await opencodeLaunch({
    personHome: person,
    providerConfig: async () => ({ provider: 'fake', config: { provider: { fake: { npm: '@ai-sdk/openai-compatible', name: 'Fake', options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'not-a-key' }, models: { m1: { name: 'M1' } } } }, enabled_providers: ['fake'] } }),
    freeModels: () => ({ on: false, allowed: true, why: 'allowed' }),
    librarySkills: async () => null,
  }, { id: 's1', cwd: work, model: 'fake/m1' });
  const engine = new AcpEngine({
    descriptor: OPENCODE_DESCRIPTOR, version: '0',
    connect: async (o) => {
      const p = await spawnAgent({ command: '/usr/bin/sandbox-exec', args: ['-f', join(dir, 'sandbox.sb'), BIN!, 'acp'], cwd: o.cwd, env: agentEnv({ PATH: '/usr/bin:/bin', HOME: home }, o.agentEnv), registry: join(dir, 'agents.json'), label: o.sessionId });
      return pipesLink(p);
    },
  });
  const h = await engine.launch({
    sessionId: 's1', cwd: work, resume: false, permissionMode: 'default', env: {}, agentEnv: launch.env,
    ...(launch.model ? { model: launch.model } : {}),
    mcp: { url: gw.url, keyFor: () => gw.keyFor('s1') },
  }, {
    onEvent: (e) => events.push(e),
    onPermission: async (r) => { permissions.push({ name: r.toolName, ...(r.toolCall?.kind ? { kind: r.toolCall.kind } : {}), title: r.toolCall?.title ?? '' }); return { behavior: 'deny', message: 'no' }; },
    onQuestion: async () => ({ deny: 'no' }),
  });
  try {
    // First a plain turn: OpenCode's title comes from it, not from the marker turn. The marker then
    // asks the model for the tool call.
    h.send('hola');
    assert.ok(await until(() => events.some((e) => e.type === 'result')), 'the first turn ends');
    h.send('MCP_MARKER: usa la herramienta run_tool del conector battuta');
    assert.ok(await until(() => calls > 0, 10_000), `the gateway ran the tool: ${JSON.stringify({ gtools, toolNames, permissions, events: events.map((e) => e.type), results: events.filter((e) => e.type === 'tool-result').map((e) => (e as { text?: string }).text) })}`);
    assert.ok(gtools > 0, 'the gateway connected and listed its tools');
    assert.ok(toolNames.includes('execute'), JSON.stringify(toolNames));
    assert.equal(toolNames.includes('battuta_run_tool'), false, 'OpenCode does not offer it as a direct tool: it is code mode');
    const call = events.flatMap((e) => (e.type === 'assistant' ? e.blocks : [])).find((b) => b.kind === 'tool_use' && b.name === 'execute');
    assert.ok(call && call.kind === 'tool_use');
    assert.equal(call.name, 'execute', 'OpenCode 2.3 wraps the MCP tool in its code mode');
    assert.equal(call.toolCall?.kind, 'other', 'the ACP call is kind other, not a shell or an edit');
    assert.equal(permissions.length, 0, 'the outer code mode is allowed; the only card is the gateway\'s inside');
    // The probe: the code mode's tools, and fetch asking a card. Wait for the MCP turn to end first,
    // so the next message is a turn of its own.
    assert.ok(await until(() => events.filter((e) => e.type === 'result').length >= 2), 'the MCP turn ends');
    h.send('KEYS_MARKER');
    assert.ok(await until(() => events.some((e) => e.type === 'tool-result' && (e as { text?: string }).text?.includes('battuta')), 10_000), `the keys result: ${JSON.stringify(events.map((e) => ({ type: e.type, text: (e as { text?: string }).text, blocks: (e as { blocks?: { kind: string; text?: string; name?: string }[] }).blocks })))}`);
    const keysText = events.filter((e) => e.type === 'tool-result').map((e) => (e as { text?: string }).text ?? '').find((t) => t.includes('battuta'))!;
    assert.deepEqual(JSON.parse(keysText), ['battuta', 'browser', 'opencode'], 'the code mode tools, fixed: a new one must break this test');
    h.send('FETCH_MARKER');
    assert.ok(await until(() => permissions.length === 1), `fetch asks a card: ${JSON.stringify(permissions)}`);
    assert.match(`${permissions[0]!.name} ${permissions[0]!.title}`.toLowerCase(), /execute|fetch/);
  } finally {
    await h.close(2000);
    server.close();
    await gw.close();
    await cleanup();
  }
});

test('OpenCode\'s plans go to Battuta\'s folder: OPENCODE_TEST_HOME still moves them in this version', { skip }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const out = execFileSync(BIN!, ['debug', 'paths'], { env: { PATH: '/usr/bin:/bin', HOME: join(dir, 'real-home'), OPENCODE_TEST_HOME: join(dir, 'battuta-home'), XDG_CONFIG_HOME: join(dir, 'c'), XDG_DATA_HOME: join(dir, 'd'), XDG_STATE_HOME: join(dir, 's'), XDG_CACHE_HOME: join(dir, 'k'), OPENCODE_DISABLE_AUTOUPDATE: '1' }, encoding: 'utf8' });
    assert.match(out, new RegExp(`home\\s+${join(dir, 'battuta-home').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), 'if this fails, OpenCode dropped the variable: the plans would go to the person\'s home');
  } finally { await cleanup(); }
});
