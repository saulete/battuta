import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { DEMO_AUTHOR, DEMO_GH_REPOS, DEMO_GH_USER, DEMO_PROVIDER_KEYS, demoServerEnv, writeDemoHome, writeFakeGh } from '../scripts/demo-env.ts';
import { tempDir } from './helpers.ts';

/** What the person building the demo may have in their environment (made-up values). */
const CALLER_PATH = ['/h/someone/.local/bin', '/opt/homebrew/bin', '/usr/bin'].join(delimiter);
const CALLER = {
  PATH: CALLER_PATH, HOME: '/h/someone', USER: 'someone', LOGNAME: 'someone', SHELL: '/bin/zsh', LANG: 'es_ES.UTF-8', LC_CTYPE: 'UTF-8',
  TERM: 'xterm-256color', TMPDIR: '/var/tmp/x/', SSH_AUTH_SOCK: '/h/someone/.ssh/agent.sock', HISTFILE: '/h/someone/.zsh_history',
  GH_TOKEN: 'not-a-token', GITHUB_TOKEN: 'not-a-token', GH_CONFIG_DIR: '/h/someone/.config/gh', GH_HOST: 'github.com',
  GIT_CONFIG_GLOBAL: '/h/someone/.gitconfig', GIT_CONFIG_SYSTEM: '/h/someone/sys', GIT_SSH_COMMAND: 'ssh -i /h/someone/.ssh/k',
  XDG_CONFIG_HOME: '/h/someone/.config', XDG_DATA_HOME: '/h/someone/.local/share', ZDOTDIR: '/h/someone', EMAIL: 'someone@example.com',
  GIT_AUTHOR_NAME: 'Someone', GIT_AUTHOR_EMAIL: 'someone@example.com', GIT_COMMITTER_NAME: 'Someone',
  ANTHROPIC_API_KEY: 'not-a-key', OPENAI_API_KEY: 'not-a-key', AWS_PROFILE: 'work',
  BATTUTA_HOME: '/d/home', BATTUTA_ENGINE: 'fake', BATTUTA_SECRET_PROVIDER_ZAI: 'callers-not-a-key', CLAUDE_CONFIG_DIR: '/d/claude',
  BATTUTA_SECRETS: 'system',
  DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/user/1000', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
};

test('the demo’s environment: only what programs need and Battuta’s settings, a made-up home, none of the caller’s identity', () => {
  for (const fresh of [false, true]) {
    const env = demoServerEnv(CALLER, { userHome: '/d/user', fakeBin: fresh ? null : '/d/fake-bin', fresh });
    // The display and the session bus too: on Linux, «Abrir» (xdg-open) needs them.
    const kept = ['PATH', 'LANG', 'LC_CTYPE', 'TERM', 'TMPDIR', 'SHELL', 'BATTUTA_HOME', 'BATTUTA_ENGINE', 'CLAUDE_CONFIG_DIR', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'];
    const added = ['HOME', 'GIT_CONFIG_NOSYSTEM', 'BATTUTA_SECRETS', ...Object.keys(DEMO_PROVIDER_KEYS), ...(fresh ? ['BASH_SILENCE_DEPRECATION_WARNING'] : [])];
    assert.deepEqual(Object.keys(env).sort(), [...kept, ...added].sort(), `fresh: ${fresh}`);
    assert.deepEqual([env.HOME, env.GIT_CONFIG_NOSYSTEM, env.BATTUTA_SECRET_PROVIDER_OPENROUTER], ['/d/user', '1', DEMO_PROVIDER_KEYS.BATTUTA_SECRET_PROVIDER_OPENROUTER]);
    assert.equal(env.BATTUTA_SECRET_PROVIDER_ZAI, undefined, 'never a key of the caller');
    assert.equal(env.BATTUTA_SECRETS, 'env', 'the variables-only store, whatever the caller said');
    assert.deepEqual([env.DISPLAY, env.DBUS_SESSION_BUS_ADDRESS], [':0', 'unix:path=/run/user/1000/bus'], 'as the caller had them');
    // Only PATH may name a folder of the caller (their tools); nothing else points at their home.
    assert.deepEqual(Object.entries(env).filter(([k, v]) => k !== 'PATH' && v!.includes('/h/someone')), []);
    if (fresh) assert.deepEqual([env.PATH, env.SHELL], [CALLER_PATH, '/bin/bash'], 'fresh: no stand-in gh, plain bash');
    else assert.deepEqual([env.PATH, env.SHELL], [`/d/fake-bin${delimiter}${CALLER_PATH}`, '/bin/zsh'], 'the stand-in gh first');
  }
});

test('the made-up home folder: an invented author and no credential helper; with --fresh, git may not guess one', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await writeDemoHome(join(dir, 'user'), { fresh: false });
    const cfg = await readFile(join(dir, 'user', '.gitconfig'), 'utf8');
    assert.match(cfg, new RegExp(`name = ${DEMO_AUTHOR.name}\\n\\temail = ${DEMO_AUTHOR.email}`));
    assert.match(cfg, /\[credential\]\n\thelper =\n/);
    assert.match(await readFile(join(dir, 'user', '.zshrc'), 'utf8'), /PROMPT=/);
    await writeDemoHome(join(dir, 'fresh'), { fresh: true });
    const fresh = await readFile(join(dir, 'fresh', '.gitconfig'), 'utf8');
    assert.match(fresh, /\[user\]\n\tuseConfigOnly = true\n/);
    assert.doesNotMatch(fresh, /name =|email =/);
    assert.match(await readFile(join(dir, 'fresh', '.bash_profile'), 'utf8'), /PS1=/);
  } finally { await cleanup(); }
});

test('with --fresh, a commit fails for want of an author instead of guessing the computer’s', { skip: process.platform === 'win32' && 'the demo environment is a POSIX one (scripts/demo-env.ts): bash as its shell, its stand-ins sh scripts, and only POSIX variables kept' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const userHome = join(dir, 'user');
    await writeDemoHome(userHome, { fresh: true });
    const env = demoServerEnv(process.env, { userHome, fakeBin: null, fresh: true }) as NodeJS.ProcessEnv;
    const repo = join(dir, 'repo');
    execFileSync('git', ['init', '-q', repo], { env });
    assert.throws(() => execFileSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'x'], { env, stdio: 'pipe' }));
  } finally { await cleanup(); }
});

test('the stand-in gh answers what Battuta asks (checks.ts, clone.ts) with made-up data; gh api is not answered on purpose', { skip: process.platform === 'win32' && 'the stand-in gh is a #!/bin/sh script, which Windows cannot run' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const gh = join(await writeFakeGh(join(dir, 'a folder with spaces', 'bin')), 'gh');
    const run = (...a: string[]) => execFileSync(gh, a, { encoding: 'utf8', env: { PATH: '' } });
    assert.match(run('--version'), /^gh version \d+\.\d+\.\d+/);
    assert.match(run('auth', 'status'), new RegExp(`account ${DEMO_GH_USER}`));
    const repos = JSON.parse(run('repo', 'list', '--limit', '100', '--json', 'nameWithOwner,url')) as { nameWithOwner: string; url: string }[];
    assert.deepEqual(repos, DEMO_GH_REPOS);
    assert.ok(repos.every((r) => r.nameWithOwner.startsWith(`${DEMO_GH_USER}/`) && new URL(r.url).hostname.endsWith('.invalid')), 'nothing goes to github.com');
    assert.throws(() => run('api', '--method', 'GET', '/repos/x/y'), 'the protection of main shows as unknown');
  } finally { await cleanup(); }
});
