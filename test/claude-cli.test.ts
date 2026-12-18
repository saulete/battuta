import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { olderThan } from '../src/shared/version.ts';
import { CLAUDE_MIN, noClaudeOnPath, childEnv, resolveClaude, sessionClaudePath, authStatus, findOtherEngines, invalidateClaude, type ClaudeIo, type ClaudeRun } from '../src/system/claude-cli.ts';

/** A fake probe: no real binaries, no real clock. */
function probe(o: {
  platform?: NodeJS.Platform;
  which?: string | null;
  pathVersion?: string | null;
  /** Several installs on the PATH, in PATH order, each with its own version (null: it does not answer). */
  candidates?: { path: string; version: string | null; name?: string }[];
  bundled?: string | null;
  bundledVersion?: string | null;
  auth?: { code: number | null; stdout: string };
}): ClaudeIo & { calls: { file: string; args: string[]; env?: Record<string, string | undefined>; shell?: boolean }[] } {
  const calls: { file: string; args: string[]; env?: Record<string, string | undefined>; shell?: boolean }[] = [];
  return {
    platform: o.platform ?? 'darwin',
    env: {},
    calls,
    whichAll: async () => o.candidates?.map((c) => c.path) ?? (o.which ? [o.which] : []),
    bundled: async () => {
      calls.push({ file: '<bundled>', args: [] });
      return o.bundled === undefined ? '/sdk/claude' : o.bundled;
    },
    run: async (file, args, opts): Promise<ClaudeRun> => {
      calls.push({ file, args, env: opts.env, shell: opts.shell });
      if (args[0] === '--version') {
        if (file === '/sdk/claude') {
          const v = o.bundledVersion === undefined ? '2.1.316' : o.bundledVersion;
          return v === null ? { code: 1, stdout: '' } : { code: 0, stdout: `${v} (Claude Code)` };
        }
        const c = o.candidates?.find((x) => x.path === file);
        const v = c ? c.version : o.pathVersion === undefined ? '2.1.309' : o.pathVersion;
        return v === null ? { code: 1, stdout: '' } : { code: 0, stdout: `${v} (${c?.name ?? 'Claude Code'})` };
      }
      if (args[0] === 'auth') return o.auth ?? { code: 1, stdout: '{"loggedIn":false}' };
      return { code: 1, stdout: '' };
    },
  };
}

test('the child environment drops inherited Claude, IDE, tmux and provider variables', () => {
  const env = childEnv({
    PATH: '/bin', HOME: '/h', LANG: 'es_ES.UTF-8',
    CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'claude-vscode', CLAUDE_CODE_MESSAGING_SOCKET: '/s',
    VSCODE_PID: '1', TMUX: '/t', TMUX_PANE: '%1', TERM_PROGRAM: 'vscode', TERM_PROGRAM_VERSION: '1',
    MCP_TOKEN: 'x', ANTHROPIC_API_KEY: 'k', OTEL_EXPORTER: 'y', CLAUDE_CONFIG_DIR: '/cfg',
  }, '0.0.1');
  assert.deepEqual(env, { PATH: '/bin', HOME: '/h', LANG: 'es_ES.UTF-8', CLAUDE_CONFIG_DIR: '/cfg', CLAUDE_AGENT_SDK_CLIENT_APP: 'battuta/0.0.1' });
});

test('Battuta’s keys never reach a child; its own settings do', () => {
  const env = childEnv({
    PATH: '/bin', BATTUTA_HOME: '/b', BATTUTA_ENGINE: 'fake', BATTUTA_CLONE_DIR: '/w',
    BATTUTA_SECRET_PROVIDER_OPENROUTER: 'demo-not-a-key', BATTUTA_SECRET_KEY: 'demo-not-a-key-either',
  }, '0.0.1');
  assert.deepEqual(env, { PATH: '/bin', BATTUTA_HOME: '/b', BATTUTA_ENGINE: 'fake', BATTUTA_CLONE_DIR: '/w', CLAUDE_AGENT_SDK_CLIENT_APP: 'battuta/0.0.1' });
});

test('the forced path wins, is marked forced and gives its version', async () => {
  invalidateClaude();
  const io = probe({ which: '/path/claude', pathVersion: '2.1.320' });
  const r = await resolveClaude({ BATTUTA_CLAUDE_PATH: '/forced/claude', PATH: '/bin' }, io);
  assert.equal(r.source, 'forced');
  assert.equal(r.path, '/forced/claude');
  assert.equal(r.version, '2.1.320');
  assert.equal(r.forced, true);
  assert.equal(r.ok, true);
});

test('a broken forced path never falls back to the bundled copy', async () => {
  invalidateClaude();
  const io = probe({ which: '/path/claude', pathVersion: null });
  const r = await resolveClaude({ BATTUTA_CLAUDE_PATH: '/forced/claude', PATH: '/bin' }, io);
  assert.equal(r.source, 'forced');
  assert.equal(r.ok, false);
  assert.equal(r.pathFailed, 'broken');
});

test('the minimum Claude Code is one that reads the MCP servers over stdin: the one SDK 0.3.329 ships', () => {
  // 2.1.322 and 2.1.323 cannot (measured): their sessions with the gateway end at start.
  // That the SDK's own copy meets it is checked below, with the SDK installed.
  assert.equal(CLAUDE_MIN, '2.1.329');
});

test('a PATH install at the minimum is used as is, and the bundled copy is not even asked', async () => {
  invalidateClaude();
  const io = probe({ which: '/path/claude', pathVersion: '2.1.329', bundledVersion: '2.1.330' });
  const r = await resolveClaude({ PATH: '/bin' }, io);
  assert.equal(r.source, 'path');
  assert.equal(r.path, '/path/claude');
  assert.equal(r.pathFailed, null);
  assert.ok(!io.calls.some((c) => c.file === '/sdk/claude' || c.file === '<bundled>'), 'the copy is not even looked for');
});

test('a PATH install above the minimum is used, even with no bundled copy at all', async () => {
  invalidateClaude();
  const io = probe({ which: '/path/claude', pathVersion: '2.1.400', bundled: null });
  const r = await resolveClaude({ PATH: '/bin' }, io);
  assert.equal(r.source, 'path');
  assert.equal(r.version, '2.1.400');
  assert.equal(r.pathFailed, null);
  assert.equal(r.ok, true);
});

test('a PATH install below the minimum gives way to a bundled copy that meets it, and says so', async () => {
  invalidateClaude();
  const io = probe({ which: '/path/claude', pathVersion: '2.1.328', bundledVersion: '2.1.329' });
  const r = await resolveClaude({ PATH: '/bin' }, io);
  assert.equal(r.source, 'bundled');
  assert.equal(r.path, '/sdk/claude');
  assert.equal(r.version, '2.1.329');
  assert.equal(r.pathFailed, 'old');
  assert.equal(r.pathVersion, '2.1.328');
  assert.equal(r.ok, true);
});

test('below the minimum and without a usable copy, the old install is still used and warned about', async () => {
  for (const copy of [{ bundled: null }, { bundledVersion: null }, { bundledVersion: '2.1.300' }]) {
    invalidateClaude();
    const io = probe({ which: '/path/claude', pathVersion: '2.1.310', ...copy });
    const r = await resolveClaude({ PATH: '/bin' }, io);
    assert.equal(r.source, 'path', JSON.stringify(copy));
    assert.equal(r.path, '/path/claude');
    assert.equal(r.version, '2.1.310');
    assert.equal(r.pathFailed, 'old');
    assert.equal(r.ok, true);
  }
});

test('a forced path below the minimum is respected and only warned about', async () => {
  invalidateClaude();
  const io = probe({ which: '/path/claude', pathVersion: '2.1.300', bundledVersion: '2.1.329' });
  const r = await resolveClaude({ BATTUTA_CLAUDE_PATH: '/forced/claude', PATH: '/bin' }, io);
  assert.equal(r.source, 'forced');
  assert.equal(r.path, '/forced/claude');
  assert.equal(r.pathFailed, 'old');
  assert.equal(r.ok, true);
});

test('a forced path at the minimum carries no warning', async () => {
  invalidateClaude();
  const io = probe({ which: '/path/claude', pathVersion: '2.1.329', bundledVersion: '2.1.330' });
  const r = await resolveClaude({ BATTUTA_CLAUDE_PATH: '/forced/claude', PATH: '/bin' }, io);
  assert.equal(r.pathFailed, null);
});

test('a broken PATH falls back to the bundled copy and says so', async () => {
  invalidateClaude();
  const io = probe({ which: '/path/claude', pathVersion: null, bundledVersion: '2.1.316' });
  const r = await resolveClaude({ PATH: '/bin' }, io);
  assert.equal(r.source, 'bundled');
  assert.equal(r.path, '/sdk/claude');
  assert.equal(r.version, '2.1.316');
  assert.equal(r.pathFailed, 'broken');
  assert.equal(r.ok, true);
});

test('no PATH and a working bundled copy is a usable engine', async () => {
  invalidateClaude();
  const io = probe({ which: null, bundledVersion: '2.1.316' });
  const r = await resolveClaude({ PATH: '' }, io);
  assert.equal(r.source, 'bundled');
  assert.equal(r.path, '/sdk/claude');
  assert.equal(r.ok, true);
  assert.equal(r.pathFailed, 'missing');
});

test('no PATH and no bundled copy is no engine', async () => {
  invalidateClaude();
  const io = probe({ which: null, bundled: null });
  const r = await resolveClaude({ PATH: '' }, io);
  assert.equal(r.source, null);
  assert.equal(r.path, null);
  assert.equal(r.ok, false);
  assert.equal(r.pathFailed, 'missing');
});

test('Windows prefers a real .exe; a .cmd shim is not passed to sessions', async () => {
  invalidateClaude();
  const io = probe({ platform: 'win32', which: 'C:\\npm\\claude.cmd', bundledVersion: '2.1.316' });
  const r = await resolveClaude({ PATH: 'C:\\bin' }, io);
  assert.equal(r.source, 'bundled');
  assert.equal(r.path, '/sdk/claude');
  assert.equal(r.pathFailed, 'shim');
  assert.equal(r.ok, true);
  assert.equal(r.needsShell, false);
});

test('Windows accepts a real .exe without a shell', async () => {
  invalidateClaude();
  const io = probe({ platform: 'win32', which: 'C:\\bin\\claude.exe', pathVersion: '2.1.320' });
  const r = await resolveClaude({ PATH: 'C:\\bin' }, io);
  assert.equal(r.source, 'path');
  assert.equal(r.path, 'C:\\bin\\claude.exe');
  assert.equal(r.needsShell, false);
});

test('with several installs on the PATH, the newest one is used, wherever it is', async () => {
  invalidateClaude();
  const io = probe({ candidates: [{ path: '/opt/homebrew/bin/claude', version: '2.1.300' }, { path: '/home/u/.local/bin/claude', version: '2.1.329' }] });
  const r = await resolveClaude({ PATH: '/bin' }, io);
  assert.equal(r.source, 'path');
  assert.equal(r.path, '/home/u/.local/bin/claude');
  assert.equal(r.version, '2.1.329');
  assert.equal(r.pathVersion, '2.1.329');
  assert.equal(r.pathFailed, null);
});

test('every install found is listed with its version, or as not answering; another program called claude is not', async () => {
  invalidateClaude();
  const io = probe({ candidates: [
    { path: '/opt/homebrew/bin/claude', version: '2.1.300' }, { path: '/a/claude', version: null },
    { path: '/b/claude', version: '9.9.9', name: 'something else' }, { path: '/home/u/.local/bin/claude', version: '2.1.330' },
  ] });
  const r = await resolveClaude({ PATH: '/bin' }, io);
  assert.equal(r.path, '/home/u/.local/bin/claude');
  assert.deepEqual(r.installs, [
    { path: '/opt/homebrew/bin/claude', version: '2.1.300' }, { path: '/a/claude', version: null }, { path: '/home/u/.local/bin/claude', version: '2.1.330' },
  ]);
});

test('a forced path lists no other install: it is the one, as chosen', async () => {
  invalidateClaude();
  const io = probe({ which: '/path/claude', pathVersion: '2.1.330' });
  const r = await resolveClaude({ PATH: '/bin', BATTUTA_CLAUDE_PATH: '/forced/claude' }, io);
  assert.deepEqual(r.installs ?? [], []);
});

test('installs with the same version keep the PATH order', async () => {
  invalidateClaude();
  const io = probe({ candidates: [{ path: '/a/claude', version: '2.1.329' }, { path: '/b/claude', version: '2.1.329' }] });
  const r = await resolveClaude({ PATH: '/bin' }, io);
  assert.equal(r.path, '/a/claude');
});

test('a broken install is skipped when another one on the PATH answers', async () => {
  invalidateClaude();
  const io = probe({ candidates: [{ path: '/a/claude', version: null }, { path: '/b/claude', version: '2.1.330' }] });
  const r = await resolveClaude({ PATH: '/bin' }, io);
  assert.equal(r.source, 'path');
  assert.equal(r.path, '/b/claude');
  assert.equal(r.pathFailed, null);
});

test('when every install is below the minimum, the newest is the one compared and kept when there is no copy', async () => {
  invalidateClaude();
  const io = probe({ candidates: [{ path: '/a/claude', version: '2.1.128' }, { path: '/b/claude', version: '2.1.300' }], bundled: null });
  const r = await resolveClaude({ PATH: '/bin' }, io);
  assert.equal(r.path, '/b/claude');
  assert.equal(r.version, '2.1.300');
  assert.equal(r.pathFailed, 'old');
});

test('another program called claude never beats Claude Code, whatever its number', async () => {
  invalidateClaude();
  const io = probe({ candidates: [{ path: '/a/claude', version: '2.1.329' }, { path: '/b/claude', version: '3.0.0', name: 'something else' }] });
  const r = await resolveClaude({ PATH: '/bin' }, io);
  assert.equal(r.path, '/a/claude');
  assert.equal(r.version, '2.1.329');
});

test('Windows: with only a shim usable and a broken .exe, the reason given is the shim', async () => {
  invalidateClaude();
  const io = probe({ platform: 'win32', candidates: [{ path: 'C:\\npm\\claude.cmd', version: '2.1.330' }, { path: 'C:\\old\\claude.exe', version: null }], bundledVersion: '2.1.316' });
  const r = await resolveClaude({ PATH: 'C:\\bin' }, io);
  assert.equal(r.source, 'bundled');
  assert.equal(r.pathFailed, 'shim');
});

test('Windows skips an npm .cmd shim and uses a real .exe further down the PATH', async () => {
  invalidateClaude();
  const io = probe({ platform: 'win32', candidates: [{ path: 'C:\\npm\\claude.cmd', version: '2.1.330' }, { path: 'C:\\Users\\u\\.local\\bin\\claude.exe', version: '2.1.329' }] });
  const r = await resolveClaude({ PATH: 'C:\\bin' }, io);
  assert.equal(r.source, 'path');
  assert.equal(r.path, 'C:\\Users\\u\\.local\\bin\\claude.exe');
  assert.equal(r.needsShell, false);
  assert.ok(!io.calls.some((c) => c.file.endsWith('.cmd')), 'a shim is never run');
});

test('auth status keeps stdout with exit 1 and says the truth: not signed in', async () => {
  invalidateClaude();
  const io = probe({ which: '/path/claude', auth: { code: 1, stdout: '{"loggedIn":false,"authMethod":"none"}' } });
  const resolved = await resolveClaude({ PATH: '/bin' }, io);
  const a = await authStatus(resolved, childEnv({ PATH: '/bin', ANTHROPIC_API_KEY: 'secret' }, '0.0.1'), io);
  assert.deepEqual(a, { known: true, loggedIn: false, method: 'none', provider: null });
  const call = io.calls.find((c) => c.args[0] === 'auth');
  assert.deepEqual(call?.args, ['auth', 'status', '--json']);
  assert.equal(call?.env?.ANTHROPIC_API_KEY, undefined, 'the inherited key never reaches the probe');
  assert.equal(call?.env?.CLAUDE_AGENT_SDK_CLIENT_APP, 'battuta/0.0.1');
});

test('auth status reads OAuth, a key and a company provider; never identity fields', async () => {
  invalidateClaude();
  const io = probe({ which: '/path/claude', auth: { code: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'oauth_token', apiProvider: 'firstParty', email: 'a@b.c', organization: 'Acme' }) } });
  const resolved = await resolveClaude({ PATH: '/bin' }, io);
  const account = await authStatus(resolved, {}, io);
  assert.deepEqual(account, { known: true, loggedIn: true, method: 'oauth', provider: 'firstParty' });
  assert.equal('email' in account, false);
  assert.equal('organization' in account, false);

  const keyIo = probe({ which: '/path/claude', auth: { code: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'api_key' }) } });
  const key = await authStatus(await resolveClaude({ PATH: '/bin' }, keyIo), {}, keyIo);
  assert.deepEqual(key, { known: true, loggedIn: true, method: 'key', provider: null });

  const cloudIo = probe({ which: '/path/claude', auth: { code: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'oauth_token', apiProvider: 'bedrock' }) } });
  const cloud = await authStatus(await resolveClaude({ PATH: '/bin' }, cloudIo), {}, cloudIo);
  assert.deepEqual(cloud, { known: true, loggedIn: true, method: 'cloud', provider: 'bedrock' });
});

test('auth status is unknown only on timeout or unreadable JSON', async () => {
  invalidateClaude();
  const timeoutIo = probe({ which: '/path/claude', auth: { code: null, stdout: '' } });
  const timeout = await authStatus(await resolveClaude({ PATH: '/bin' }, timeoutIo), {}, timeoutIo);
  assert.deepEqual(timeout, { known: false, loggedIn: false, method: 'none', provider: null });

  const badIo = probe({ which: '/path/claude', auth: { code: 1, stdout: 'not json' } });
  const bad = await authStatus(await resolveClaude({ PATH: '/bin' }, badIo), {}, badIo);
  assert.deepEqual(bad, { known: false, loggedIn: false, method: 'none', provider: null });
});

test('other engines are only looked for when there is no claude on PATH', async () => {
  const found: string[] = [];
  const which = async (name: string) => { found.push(name); return name === 'codex' ? '/bin/codex' : null; };
  assert.deepEqual(await findOtherEngines({ PATH: '/bin' }, which), ['codex']);
  assert.deepEqual(found, ['opencode', 'codex', 'gemini']);
});

test('a session never gets a Windows .cmd; a forced broken path is still passed to respect it', () => {
  const base = { source: 'path' as const, path: '/bin/claude', version: '2.1.320', ok: true, forced: false, needsShell: false, pathFailed: null, pathVersion: '2.1.320', bundledVersion: '2.1.316' };
  assert.equal(sessionClaudePath(base), '/bin/claude');
  assert.equal(sessionClaudePath({ ...base, source: 'forced', needsShell: true, path: 'C:\\npm\\claude.cmd' }), undefined);
  assert.equal(sessionClaudePath({ ...base, source: 'forced', ok: false, pathFailed: 'broken', path: '/forced/claude' }), '/forced/claude');
  assert.equal(sessionClaudePath({ ...base, source: null, ok: false, path: null, pathFailed: 'missing' }), undefined);
});

test('several installs all below the minimum give way to the copy, and the newest one is the one named', async () => {
  invalidateClaude();
  const io = probe({ candidates: [{ path: '/a/claude', version: '2.1.128' }, { path: '/b/claude', version: '2.1.300' }], bundledVersion: '2.1.329' });
  const r = await resolveClaude({ PATH: '/bin' }, io);
  assert.equal(r.source, 'bundled');
  assert.equal(r.pathVersion, '2.1.300');
  assert.equal(r.pathFailed, 'old');
});

test('Windows: a .cmd shim and an old .exe give way to the copy, said as old', async () => {
  invalidateClaude();
  const io = probe({ platform: 'win32', candidates: [{ path: 'C:\\npm\\claude.cmd', version: '2.1.330' }, { path: 'C:\\old\\claude.exe', version: '2.1.300' }], bundledVersion: '2.1.329' });
  const r = await resolveClaude({ PATH: 'C:\\bin' }, io);
  assert.equal(r.source, 'bundled');
  assert.equal(r.pathFailed, 'old');
  assert.equal(r.needsShell, false);
});

test('the Claude Code the pinned SDK is built for meets the minimum: CLAUDE_MIN rises only with the SDK', async () => {
  let main: string;
  try { main = createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk'); } catch { return; } // installed without it
  const pkg = JSON.parse(await readFile(join(dirname(main), 'package.json'), 'utf8')) as { claudeCodeVersion?: string };
  assert.ok(pkg.claudeCodeVersion, 'the SDK says which Claude Code it ships');
  assert.ok(!olderThan(pkg.claudeCodeVersion, CLAUDE_MIN), `the SDK ships ${pkg.claudeCodeVersion}, below ${CLAUDE_MIN}`);
});

test('an old install that gave way to the copy is not «no Claude Code on the PATH»', () => {
  const copy = { source: 'bundled' as const, path: '/sdk/claude', version: '2.1.329', ok: true, forced: false, needsShell: false, pathVersion: null, bundledVersion: '2.1.329' };
  assert.equal(noClaudeOnPath({ ...copy, pathFailed: 'missing' }), true);
  assert.equal(noClaudeOnPath({ ...copy, pathFailed: 'old', pathVersion: '2.1.300' }), false);
});
