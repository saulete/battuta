import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp, type App } from '../src/wiring.ts';
import { PersonGit } from '../src/wiring/person-git.ts';
import { PERSON_GIT_NEUTRAL } from '../src/system/git-person.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Tenancy } from '../src/core/tenancy.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Several people on one server: the commit author is each person's, in their own data folder, and
 * every session keeps the rest of the global git configuration (aliases, credentials, signing).
 */

const tenancy = (id: string, name: string, dataRoot: string): Tenancy => ({
  identity: { current: () => ({ id, name }) },
  data: { forPrincipal: () => dataRoot },
  launcher: { launch: async () => ({ code: 0 }) },
  audit: { record: () => {} },
});

interface Person {
  app: App;
  engine: FakeEngine;
  get: (path: string) => Promise<Response>;
  post: (path: string, body: unknown) => Promise<Response>;
}

async function person(base: string, id: string, name: string, globalConfig: string): Promise<Person> {
  const env = {
    BATTUTA_HOME: join(base, 'server', id), HOME: join(base, 'home', id), CLAUDE_CONFIG_DIR: join(base, 'claude', id),
    PATH: process.env.PATH, LANG: 'C', GIT_CONFIG_GLOBAL: globalConfig,
    SSH_AUTH_SOCK: join(base, 'agent'), GIT_ASKPASS: join(base, 'askpass'), GIT_SSH_COMMAND: 'ssh -i /admin/key',
    GH_CONFIG_DIR: join(base, 'admin-gh'), GH_TOKEN: 'admin-gh-token', GITHUB_TOKEN: 'admin-github-token',
  };
  const engine = new FakeEngine();
  const app = await createApp({
    env, port: 0, webRoot: base, engine,
    tenancy: tenancy(id, name, join(base, 'people', id)),
  });
  const url = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const headers = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    app, engine,
    get: (path) => fetch(`${url}${path}`, { headers }),
    post: (path, body) => fetch(`${url}${path}`, { method: 'POST', headers, body: JSON.stringify(body) }),
  };
}

test('Battuta\'s own commits (Iniciar git and Versiones) sign with the person, for two people', async () => {
  const { dir, cleanup } = await tempDir();
  let a: Person | null = null;
  let b: Person | null = null;
  try {
    const globalConfig = join(dir, 'global.gitconfig');
    await writeFile(globalConfig, '[credential]\n\thelper = store\n[commit]\n\tgpgsign = true\n[tag]\n\tgpgSign = true\n');
    a = await person(dir, 'p1', 'Ana', globalConfig);
    b = await person(dir, 'p2', 'Bea', globalConfig);
    for (const [p, name, email] of [[a, 'Ana', 'ana@example.test'], [b, 'Bea', 'bea@example.test']] as const) {
      await p.post('/api/server/git-author', { name, email });
      const project = join(dir, 'versions', name);
      await mkdir(project, { recursive: true });
      const added = await (await p.post('/api/projects', { path: project })).json() as { id: string };
      const base = `/api/panel/project/${added.id}`;

      const init = await p.post(`${base}/git/init`, {});
      assert.equal(init.status, 200, 'Iniciar git uses the person\'s author');
      await writeFile(join(project, 'one.txt'), 'one\n');
      assert.equal((await p.post(`${base}/git/stage`, { paths: ['one.txt'] })).status, 200);
      assert.equal((await p.post(`${base}/git/commit`, { message: 'one' })).status, 200, 'Versiones commit uses the person\'s author');

      const env = { ...process.env };
      const log = execFileSync('git', ['-C', project, 'log', '--reverse', '--format=%an <%ae>'], { env, encoding: 'utf8' }).trim().split('\n');
      assert.equal(log[0], `${name} <${email}>`, 'the first commit of Iniciar git');
      assert.equal(log.at(-1), `${name} <${email}>`, 'the commit of Versiones');
    }
  } finally {
    await a?.app.close();
    await b?.app.close();
    await cleanup();
  }
});

// Two cores, one per person, as the multi-user layer runs them: this checks each core's author and
// that one does not see the other's data. Cross-request access inside a single core is another test's.
test('two people: each commits with their author, keeps the global alias, and sees only their data', async () => {
  const { dir, cleanup } = await tempDir();
  const globalConfig = join(dir, 'global.gitconfig');
  await writeFile(globalConfig, '[alias]\n\tco = checkout\n[credential]\n\thelper = store\n[commit]\n\tgpgsign = true\n[tag]\n\tgpgSign = true\n');
  // Ana has her own credential helper in her data folder; Bea has none.
  await mkdir(join(dir, 'people', 'p1'), { recursive: true });
  await writeFile(join(dir, 'people', 'p1', 'gitconfig'), '[credential]\n\thelper = person-helper\n');
  let a: Person | null = null;
  let b: Person | null = null;
  try {
    a = await person(dir, 'p1', 'Ana', globalConfig);
    b = await person(dir, 'p2', 'Bea', globalConfig);

    for (const [p, name, email] of [[a, 'Ana', 'ana@example.test'], [b, 'Bea', 'bea@example.test']] as const) {
      const saved = await p.post('/api/server/git-author', { name, email });
      assert.equal(saved.status, 200);
      assert.deepEqual(((await saved.json()) as { gitAuthor: unknown }).gitAuthor, { name, email });
    }

    const viewA = (await (await a.get('/api/server')).json()) as { gitAuthor: { name: string; email: string } | null };
    const viewB = (await (await b.get('/api/server')).json()) as { gitAuthor: { name: string; email: string } | null };
    assert.deepEqual(viewA.gitAuthor, { name: 'Ana', email: 'ana@example.test' });
    assert.deepEqual(viewB.gitAuthor, { name: 'Bea', email: 'bea@example.test' }, 'B does not see A');

    const checksA = (await (await a.get('/api/state')).json()) as { checks: { id: string; version: string | null }[] };
    const checksB = (await (await b.get('/api/state')).json()) as { checks: { id: string; version: string | null }[] };
    assert.equal(checksA.checks.find((c) => c.id === 'gitAuthor')?.version, 'Ana <ana@example.test>');
    assert.equal(checksB.checks.find((c) => c.id === 'gitAuthor')?.version, 'Bea <bea@example.test>');

    for (const p of [a, b]) {
      const others = (await (await p.get('/api/other-instances')).json()) as { state: string };
      assert.equal(others.state, 'hidden', 'the processes of the machine are not shown with several people');
    }

    for (const [p, name, email] of [[a, 'Ana', 'ana@example.test'], [b, 'Bea', 'bea@example.test']] as const) {
      const project = join(dir, 'project', name);
      await mkdir(project, { recursive: true });
      const id = await p.app.sessions.create({ cwd: project, text: 'hola', permissionMode: 'default' });
      await until(() => p.engine.sessions.some((s) => s.opts.sessionId === id), `${name}'s session starts`);
      const env = p.engine.sessions.find((s) => s.opts.sessionId === id)!.opts.env;
      const runEnv = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined)) as NodeJS.ProcessEnv;

      assert.equal(runEnv.GIT_AUTHOR_NAME, name);
      assert.equal(runEnv.GIT_AUTHOR_EMAIL, email);
      assert.equal(runEnv.GIT_COMMITTER_NAME, name);
      assert.equal(runEnv.GIT_COMMITTER_EMAIL, email);
      // Not replaced: the global config still drives aliases, safe.directory and the rest.
      assert.equal(runEnv.GIT_CONFIG_GLOBAL, globalConfig, 'the global git config is not replaced');
      assert.equal(execFileSync('git', ['config', '--get', 'alias.co'], { env: runEnv, encoding: 'utf8' }).trim(), 'checkout');
      // Credentials and signing are the person's: Ana's own helper, none for Bea, never the global one.
      // An empty credential.helper resets the list; what follows it is what git would use.
      const helpers = execFileSync('git', ['config', '--get-all', '-z', 'credential.helper'], { env: runEnv, encoding: 'utf8' }).split('\0').slice(0, -1);
      const reset = helpers.lastIndexOf('');
      assert.deepEqual(reset < 0 ? helpers : helpers.slice(reset + 1), name === 'Ana' ? ['person-helper'] : [], `${name}: own helper or none`);
      assert.equal(execFileSync('git', ['config', '--get', 'commit.gpgsign'], { env: runEnv, encoding: 'utf8' }).trim(), 'false', `${name}: the global commit signing is cleared`);
      assert.equal(execFileSync('git', ['config', '--get', 'tag.gpgsign'], { env: runEnv, encoding: 'utf8' }).trim(), 'false', `${name}: the global tag signing is cleared`);
      assert.equal(execFileSync('git', ['config', '--get', 'user.signingkey'], { env: runEnv, encoding: 'utf8' }).trim(), '', `${name}: no administrator signing key`);
      assert.equal(execFileSync('git', ['config', '--get', 'gpg.program'], { env: runEnv, encoding: 'utf8' }).trim(), 'false', `${name}: no administrator gpg program`);
      assert.equal(execFileSync('git', ['config', '--get', 'gpg.format'], { env: runEnv, encoding: 'utf8' }).trim(), 'openpgp', `${name}: the default gpg format`);
      assert.match(execFileSync('git', ['config', '--get', 'core.sshcommand'], { env: runEnv, encoding: 'utf8' }).trim(), /IdentitiesOnly=yes/, `${name}: ssh uses its own identities only`);
      for (const k of ['SSH_AUTH_SOCK', 'SSH_ASKPASS', 'GIT_SSH_COMMAND', 'GIT_SSH', 'GIT_ASKPASS']) assert.equal(runEnv[k], undefined, `${name}: ${k} is not the administrator's`);
      assert.equal(runEnv.GH_CONFIG_DIR, join(dir, 'people', name === 'Ana' ? 'p1' : 'p2', 'gh'), `${name}: their gh config`);
      for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) assert.equal(runEnv[k], undefined, `${name}: no administrator ${k}`);

      execFileSync('git', ['init', '-q'], { cwd: project, env: runEnv });
      execFileSync('git', ['commit', '--allow-empty', '-qm', 'one'], { cwd: project, env: runEnv });
      assert.equal(execFileSync('git', ['log', '-1', '--format=%an <%ae>'], { cwd: project, env: runEnv, encoding: 'utf8' }).trim(), `${name} <${email}>`);
    }
  } finally {
    await a?.app.close();
    await b?.app.close();
    await cleanup();
  }
});

test('with several people, a script routine gets the person\'s git env: author, credentials, signing and no agent', async () => {
  const { dir, cleanup } = await tempDir();
  let a: Person | null = null;
  let b: Person | null = null;
  try {
    const globalConfig = join(dir, 'global.gitconfig');
    await writeFile(globalConfig, '[credential]\n\thelper = store\n[commit]\n\tgpgsign = true\n[tag]\n\tgpgSign = true\n');
    await mkdir(join(dir, 'people', 'p1'), { recursive: true });
    await writeFile(join(dir, 'people', 'p1', 'gitconfig'), '[credential]\n\thelper = script-helper\n');
    a = await person(dir, 'p1', 'Ana', globalConfig);
    b = await person(dir, 'p2', 'Bea', globalConfig);
    for (const [p, name, email] of [[a, 'Ana', 'ana@example.test'], [b, 'Bea', 'bea@example.test']] as const) {
      await p.post('/api/server/git-author', { name, email });
      const project = join(dir, 'script', name);
      await mkdir(project, { recursive: true });
      await p.post('/api/projects', { path: project });
      const code = "require('fs').writeFileSync('env.json', JSON.stringify(process.env))";
      const routine = await p.app.routines.add({ name: 'env', kind: 'script', command: ['node', '-e', code], schedule: '0 0 * * *', projectPath: project, notify: 'problems', missed: 'skip' });
      await p.post(`/api/routines/${routine.id}/run`, {});
      await until(() => existsSync(join(project, 'env.json')), `${name}'s script writes its env`);
      const env = JSON.parse(await readFile(join(project, 'env.json'), 'utf8')) as Record<string, string | undefined>;
      assert.equal(env.GIT_AUTHOR_NAME, name);
      assert.equal(env.GIT_AUTHOR_EMAIL, email);
      assert.equal(env.SSH_AUTH_SOCK, undefined, 'no administrator ssh agent');
      assert.equal(env.GIT_SSH_COMMAND, undefined, 'no administrator ssh command');
      assert.equal(env.GH_CONFIG_DIR, join(dir, 'people', name === 'Ana' ? 'p1' : 'p2', 'gh'), 'their gh config');
      for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) assert.equal(env[k], undefined, `no administrator ${k}`);
      const count = Number(env.GIT_CONFIG_COUNT);
      const entries = Array.from({ length: count }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`], env[`GIT_CONFIG_VALUE_${i}`]]);
      const helpers = entries.filter(([k]) => k === 'credential.helper').map(([, v]) => v ?? '');
      const reset = helpers.lastIndexOf('');
      assert.deepEqual(reset < 0 ? helpers : helpers.slice(reset + 1), name === 'Ana' ? ['script-helper'] : [], `${name}: own helper or none`);
      assert.ok(entries.some(([k, v]) => k === 'commit.gpgsign' && v === 'false'), `${name}: the global signing is cleared`);
      assert.ok(entries.some(([k, v]) => k === 'user.useConfigOnly' && v === 'true'), `${name}: git does not guess an author`);
    }
  } finally {
    await a?.app.close();
    await b?.app.close();
    await cleanup();
  }
});

test('Estado: with several people, gh auth is the person\'s, not the administrator\'s', { skip: process.platform === 'win32' && 'the stand-in gh is a POSIX sh script' }, async () => {
  const { dir, cleanup } = await tempDir();
  const savedPath = process.env.PATH;
  let a: Person | null = null;
  let single: App | null = null;
  try {
    const bin = join(dir, 'bin');
    await mkdir(bin, { recursive: true });
    const gh = join(bin, 'gh');
    await writeFile(gh, ['#!/bin/sh', 'if [ "$1" = "--version" ]; then echo "gh version 2.0.0"; exit 0; fi', 'if [ "$1" = "auth" ] && [ "$2" = "status" ]; then if [ -n "$GH_TOKEN" ] || [ -f "${GH_CONFIG_DIR:-$HOME/.config/gh}/hosts.yml" ]; then exit 0; fi; exit 1; fi', 'exit 1', ''].join('\n'));
    await chmod(gh, 0o755);
    const adminGh = join(dir, 'admin-gh');
    await mkdir(adminGh, { recursive: true });
    await writeFile(join(adminGh, 'hosts.yml'), 'github.com:\n    user: admin\n');
    process.env.PATH = `${bin}:${savedPath ?? ''}`;
    a = await person(dir, 'p1', 'Ana', join(dir, 'global.gitconfig'));
    const multi = (await (await a.get('/api/state')).json()) as { checks: { id: string; detail: string | null }[] };
    assert.equal(multi.checks.find((c) => c.id === 'gh')?.detail, 'signed-out', 'the administrator gh is not the person\'s');
    single = await createApp({ env: { BATTUTA_HOME: join(dir, 'single-home'), HOME: join(dir, 'single-home'), CLAUDE_CONFIG_DIR: join(dir, 'single-claude'), PATH: process.env.PATH, GH_CONFIG_DIR: adminGh }, port: 0, webRoot: dir, engine: new FakeEngine() });
    const base = `http://127.0.0.1:${single.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': single.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const state = (await (await fetch(`${base}/api/state`, { headers: { 'x-battuta-session': session } })).json()) as { checks: { id: string; detail: string | null }[] };
    assert.equal(state.checks.find((c) => c.id === 'gh')?.detail, 'signed-in', 'one person keeps the administrator gh');
  } finally {
    if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
    await a?.app.close();
    await single?.close();
    await cleanup();
  }
});

test('with several people, the clone list and the GitHub author proposal do not use the administrator\'s gh', async () => {
  const { dir, cleanup } = await tempDir();
  let a: Person | null = null;
  try {
    a = await person(dir, 'p1', 'Ana', join(dir, 'global.gitconfig'));
    assert.deepEqual(await (await a.get('/api/clone/gh-repos')).json(), { repos: null }, 'no administrator repositories');
    assert.deepEqual(await (await a.get('/api/git-author/github')).json(), { author: null }, 'no administrator GitHub author');
  } finally {
    await a?.app.close();
    await cleanup();
  }
});

test('one person keeps the global git config; several apply their own gitconfig or none', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    assert.deepEqual((await PersonGit.load(null)).env, {}, 'one person: no variable, the global config as always');
    const home = join(dir, 'person');
    await mkdir(home, { recursive: true });
    const file = join(home, 'gitconfig');
    await writeFile(file, '[credential]\n\thelper = own\n[commit]\n\tgpgsign = true\n[tag]\n\tgpgSign = true\n[user]\n\tsigningkey = own-key\n[gpg]\n\tprogram = own-gpg\n\tformat = ssh\n[gpg "ssh"]\n\tprogram = own-ssh\n\tdefaultKeyCommand = own-cmd\n[core]\n\tsshCommand = ssh -o Person=own\n');
    const many = await PersonGit.load(join(home, 'git-author.json'));
    assert.equal(many.multiUser, true);
    const runEnv = () => ({ ...process.env, ...many.env });
    const all = (key: string) => execFileSync('git', ['config', '--get-all', '-z', key], { env: runEnv(), encoding: 'utf8' }).split('\0').slice(0, -1);
    const get = (key: string) => execFileSync('git', ['config', '--get', key], { env: runEnv(), encoding: 'utf8' }).trim();
    const helpers = all('credential.helper');
    const reset = helpers.lastIndexOf('');
    assert.deepEqual(reset < 0 ? helpers : helpers.slice(reset + 1), ['own'], 'their helper, never the global one');
    assert.equal(get('commit.gpgsign'), 'true', 'their signing');
    assert.equal(get('tag.gpgsign'), 'true', 'their tag signing');
    assert.equal(get('user.signingkey'), 'own-key', 'their signing key');
    assert.equal(get('gpg.program'), 'own-gpg', 'their gpg program');
    assert.equal(get('gpg.format'), 'ssh', 'their gpg format');
    assert.equal(get('gpg.ssh.program'), 'own-ssh', 'their ssh signing program');
    assert.equal(get('gpg.ssh.defaultkeycommand'), 'own-cmd', 'their ssh signing key command');
    assert.equal(get('core.sshcommand'), 'ssh -o Person=own', 'their ssh command');
    // Read when used: a new file is seen without a restart.
    await writeFile(file, '[credential]\n\thelper = changed\n');
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(all('credential.helper').slice(all('credential.helper').lastIndexOf('') + 1), ['changed'], 'the config is read again');
  } finally { await cleanup(); }
});

const hasSsh = (() => {
  try { execFileSync('ssh', ['-V'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

test('the neutral ssh command offers no identity file of the process', { skip: !hasSsh }, () => {
  const command = PERSON_GIT_NEUTRAL.find(([k]) => k === 'core.sshCommand')?.[1] ?? '';
  const out = execFileSync('ssh', [...command.split(/\s+/).slice(1), '-G', 'example.com'], { encoding: 'utf8' });
  assert.match(out, /^identityfile none$/m, 'only the literal «none»');
  assert.doesNotMatch(out, /^identityfile .*id_(rsa|ecdsa|ed25519)/m, 'no default key of the process');
  assert.match(out, /^batchmode yes$/m);
});

test('with several people, git commit -S never runs the administrator\'s gpg program', { skip: process.platform === 'win32' && 'the stand-in gpg program is a POSIX sh script' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'signing');
    await mkdir(home, { recursive: true });
    const marker = join(dir, 'admin-gpg-ran');
    const program = join(dir, 'admin-gpg.sh');
    await writeFile(program, `#!/bin/sh\necho ran > "${marker}"\nexit 1\n`);
    await chmod(program, 0o755);
    const global = join(dir, 'admin.gitconfig');
    await writeFile(global, `[user]\n\tsigningkey = admin-key\n[gpg]\n\tprogram = ${program}\n`);
    const person = await PersonGit.load(join(home, 'git-author.json'));
    const repo = join(dir, 'repo');
    await mkdir(repo);
    execFileSync('git', ['-C', repo, 'init', '-q']);
    execFileSync('git', ['-C', repo, 'config', 'user.name', 'T']);
    execFileSync('git', ['-C', repo, 'config', 'user.email', 't@example.test']);
    const env = { ...process.env, GIT_CONFIG_GLOBAL: global, GIT_CONFIG_NOSYSTEM: '1', ...person.env };
    assert.throws(() => execFileSync('git', ['-C', repo, 'commit', '--allow-empty', '-S', '-m', 'signed'], { env, stdio: 'pipe' }));
    assert.equal(existsSync(marker), false, 'the administrator gpg program never ran');
  } finally { await cleanup(); }
});
