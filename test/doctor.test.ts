import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { doctorReport, FIX_KEY } from '../src/system/doctor.ts';
import type { Check } from '../src/system/checks.ts';
import { GIT_MAC_TOOLS } from '../src/shared/api.ts';
import { which } from '../src/system/exec.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';

const t = makeT('en');
const check = (id: Check['id'], ok: boolean, required = false): Check => ({ id, ok, required, version: null, detail: null });

test('doctor: each check with its own fix (the commit author, not node-pty), then the autostart; only required ones fail it', () => {
  assert.equal(FIX_KEY.gitAuthor, 'status.fixGitAuthor');
  const r = doctorReport([check('git', true, true), check('gitAuthor', false), check('terminal', false)], false, t);
  assert.equal(r.ok, true, 'optional checks and the autostart never make it fail');
  assert.equal(r.lines[1], `✗ ${t('status.gitAuthor')} — ${t('status.fixGitAuthor')}`);
  assert.ok(!r.lines[1]!.includes('node-pty'));
  assert.equal(r.lines[2], `✗ ${t('status.terminal')} — ${t('status.fixTerminal')}`);
  assert.equal(r.lines.at(-1), `– ${t('status.autostart')} — ${t('status.autostartOff')}`, 'neutral, as in Estado: nothing is broken');
  assert.equal(doctorReport([], true, t).lines.at(-1), `✓ ${t('status.autostart')} — ${t('status.autostartOn')}`);
  assert.deepEqual(doctorReport([check('git', true, true)], null, t).lines, [`✓ ${t('status.git')}`], 'in a container, no autostart line');
  assert.equal(doctorReport([check('claude', false, true)], true, t).ok, false);
});

test('doctor: git on a Mac without Apple\'s tools says how to get it; with Control de versiones off it does not fail', () => {
  const macGit: Check = { id: 'git', ok: false, required: true, version: null, detail: GIT_MAC_TOOLS };
  assert.equal(doctorReport([macGit], null, t).lines[0], `✗ ${t('status.git')} — ${t('status.fixGitMac')}`);
  assert.equal(doctorReport([macGit], null, t).ok, false);
  assert.equal(doctorReport([macGit], null, t, null, null, true, { vcsOn: false }).ok, true);
  assert.equal(doctorReport([check('node', false, true)], null, t, null, null, true, { vcsOn: false }).ok, false, 'other checks keep their weight');
});

test('battuta doctor without a git author says so with its fix, and that it does not start with the session', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const bin = join(dir, 'bin');
    await mkdir(home, { recursive: true });
    await mkdir(bin);
    await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'en' }));
    // An empty global git config: no author. Only git on the PATH, so gh is not asked anything.
    const config = join(dir, 'gitconfig');
    await writeFile(config, '');
    const git = await which('git');
    assert.ok(git, 'git is needed for this test');
    let path = bin;
    if (process.platform === 'win32') path = dirname(git!);
    else await symlink(git!, join(bin, 'git'));
    const env = {
      PATH: path, HOME: home, USERPROFILE: home, BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'),
      GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1',
      // Stands in for claude --version: never the real one.
      BATTUTA_CLAUDE_PATH: process.execPath,
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    };
    const doctor = (extra: Record<string, string> = {}) => new Promise<{ code: number; text: string }>((resolve) => {
      execFile(process.execPath, ['src/main.ts', 'doctor'], { env: { ...env, ...extra }, cwd: process.cwd(), timeout: 30_000 }, (err, stdout, stderr) => resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, text: stdout + stderr }));
    });
    const out = await doctor();
    const author = out.text.split('\n').find((l) => l.includes(t('status.gitAuthor')));
    assert.equal(author, `✗ ${t('status.gitAuthor')} — ${t('status.fixGitAuthor')}`, out.text);
    assert.ok(out.text.includes(`– ${t('status.autostart')} — ${t('status.autostartOff')}`), out.text);
    assert.equal(out.code, 0, out.text);
    assert.ok(out.text.includes(t('cli.doctorOk')), out.text);
    // In a container the platform starts Battuta: the line does not apply.
    const container = await doctor({ BATTUTA_CONTAINER: '1' });
    assert.ok(!container.text.includes(t('status.autostart')), container.text);
    assert.ok(container.text.includes(t('cli.doctorOk')), container.text);
  } finally { await cleanup(); }
});
