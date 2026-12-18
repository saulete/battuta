import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { acceptEditsAllows } from '../src/core/accept-edits.ts';
import type { ToolCallView } from '../src/shared/events.ts';
import { tempDir } from './helpers.ts';

/**
 * «Aceptar ediciones» lets a terminal command through only when it plainly reads inside the
 * session's folder (spec 5): one command of a short list, its options from a list, no shell
 * metacharacter, every path checked as a read is. Anything else asks, as before.
 */
const run = (command: string, more: Record<string, unknown> = {}): [ToolCallView, Record<string, unknown>] => {
  const input = { command, description: 'Lists the folder', ...more };
  // The folder as the translator reads it (OpenCode sends `cwd`; others `workdir`).
  const folder = more.workdir ?? more.cwd;
  return [{ kind: 'execute', title: command, detail: { command, ...(typeof folder === 'string' ? { workdir: folder } : {}) } }, input];
};

const SHELLY = ['b.txt;pwd', 'b.txt&', 'b.txt|wc', 'b.txt>c', '$b', '`b`', 'b\\c', "b'c", 'b"c', 'b=c', '~b', 'b#c', 'b!c', 'b(c)', 'b%c%', 'b^c'];

async function place() {
  const { dir, cleanup } = await tempDir();
  const outside = await tempDir();
  await mkdir(join(dir, 'src'), { recursive: true });
  await mkdir(join(dir, '.git'), { recursive: true });
  await mkdir(join(dir, '.claude'), { recursive: true });
  await mkdir(join(dir, 'secret'), { recursive: true });
  await writeFile(join(dir, 'src', 'a.txt'), 'a\n');
  await writeFile(join(dir, 'notas reunión.txt'), 'x\n');
  await writeFile(join(dir, 'reunión.txt'), 'x\n');
  await writeFile(join(dir, 'b.txt'), 'b\n');
  await writeFile(join(dir, 'LEEME.txt'), 'b\n');
  await writeFile(join(dir, '.env'), 'K=1\n');
  await writeFile(join(dir, '.env.local'), 'K=1\n');
  await writeFile(join(dir, 'src', '.env'), 'K=1\n');
  await writeFile(join(dir, '.npmrc'), 'x\n');
  await writeFile(join(dir, 'AGENTS.md'), 'x\n');
  await writeFile(join(dir, 'opencode.json'), '{}\n');
  await writeFile(join(dir, '.git', 'config'), 'x\n');
  await writeFile(join(dir, '.claude', 'settings.json'), '{}\n');
  await writeFile(join(dir, 'secret', 'k'), 'x\n');
  await writeFile(join(outside.dir, 'x.txt'), 'x\n');
  await symlink(outside.dir, join(dir, 'out'));
  await symlink(join(outside.dir, 'x.txt'), join(dir, 'link.txt'));
  await symlink(join(dir, 'src', 'a.txt'), join(dir, 'inner.txt'));
  // Names a shell reads as more than a name: each word would pass the path check, the shell must never get them.
  if (process.platform !== 'win32') for (const name of SHELLY) await writeFile(join(dir, name), 'x\n');
  return { dir, outside: outside.dir, forbidden: [join(dir, 'secret')], cleanup: async () => { await cleanup(); await outside.cleanup(); } };
}

test('the few commands that only read inside the folder pass', async () => {
  const p = await place();
  try {
    const rows: [string, Record<string, unknown>?][] = [
      ['ls'], ['ls -la'], ['ls -lah'], ['ls -l -a'], ['ls -A1'], ['ls  -la  src'], ['ls src'], ['ls .'], ['ls ./src'],
      ['pwd'],
      ['cat src/a.txt'], ['cat -n b.txt'], ['cat src/a.txt b.txt'], ['cat reunión.txt'], ['cat inner.txt'],
      ['head b.txt'], ['head -n 20 b.txt'], ['head -n20 b.txt'], ['head -20 b.txt'], ['tail -n 5 b.txt'],
      ['wc -l b.txt'], ['wc -lw b.txt src/a.txt'],
      ['file b.txt'],
      ['ls', { workdir: 'src' }], ['cat a.txt', { workdir: 'src' }],
      // OpenCode adds `cwd`, the session's folder, when the model gives no `workdir`.
      ['ls -la', { cwd: p.dir }], ['cat LEEME.txt', { cwd: p.dir }], ['cat a.txt', { workdir: 'src', cwd: p.dir }],
      // Absolute paths inside (a Windows path is never plain: there it asks).
      ...(process.platform === 'win32' ? [] : [[`ls -la ${p.dir}`], [`cat ${join(p.dir, 'b.txt')}`], ['cat a.txt', { workdir: join(p.dir, 'src') }], ['ls', { workdir: p.dir, timeout: 120000 }]] as [string, Record<string, unknown>?][]),
    ];
    for (const [command, more] of rows) {
      const [view, input] = run(command, more);
      assert.equal(await acceptEditsAllows(view, p.dir, p.forbidden, input), true, command);
    }
  } finally { await p.cleanup(); }
});

test('anything else asks: injections, paths out, secrets, wildcards, other commands and options', async () => {
  const p = await place();
  try {
    const rows: [string, Record<string, unknown>?][] = [
      // More than one command, or the shell doing something on its own.
      ['ls; rm -rf src'], ['ls && rm b.txt'], ['ls || rm b.txt'], ['ls | sh'], ['ls &'], ['ls\nrm b.txt'], ['ls\rrm b.txt'], ['ls\trm'],
      ['cat b.txt > c.txt'], ['cat < b.txt'], ['cat b.txt >> c.txt'], ['ls `rm b.txt`'], ['ls $(rm b.txt)'], ['ls $HOME'], ['cat ${HOME}/x'],
      ['ls !x'], ['ls #x'], ['X=1 ls'], ['ls %PATH%'], ['ls ^x'], ['(ls)'], ['ls\\ x'],
      // Wildcards and expansions.
      ['ls *'], ['cat *.txt'], ['ls ?.txt'], ['ls [ab].txt'], ['ls {a,b}.txt'], ['ls ~'], ['ls ~/'], ['cat ~/.ssh/id_rsa'], ['ls ~root'],
      // Quotes: asked rather than parsed.
      ['cat "notas reunión.txt"'], ["cat 'b.txt'"],
      // Paths out of the folder.
      ['ls ..'], ['ls ../'], ['cat src/../../x.txt'], ['ls /'], ['ls /etc'], ['cat /etc/passwd'], [`cat ${join(p.outside, 'x.txt')}`],
      ['ls out'], ['cat out/x.txt'], ['cat link.txt'], ['cat missing.txt'],
      // Secrets, git, an assistant's configuration, a forbidden place.
      ['cat .env'], ['cat .env.local'], ['cat src/.env'], ['cat .npmrc'], ['ls .git'], ['cat .git/config'], ['ls .claude'], ['cat .claude/settings.json'],
      ['cat AGENTS.md'], ['cat opencode.json'], ['ls secret'], ['cat secret/k'], ['cat b.txt .env'],
      // Other commands, or a command named by its path.
      ['rm b.txt'], ['find .'], ['find . -delete'], ['echo hi'], ['grep -r x .'], ['sed -n 1p b.txt'], ['/bin/ls'], ['LS'], ['./ls'], ['cd src'], ['less b.txt'], ['ls-x'],
      // Options outside the list, or a command missing what it needs.
      ['ls -R'], ['ls -L out'], ['ls --color'], ['ls -- b.txt'], ['ls -'], ['tail -f b.txt'], ['tail -F b.txt'], ['head -c 5 b.txt'], ['head -n'], ['head -n x b.txt'],
      ['head -n -5 b.txt'], ['cat -'], ['cat'], ['head'], ['wc'], ['file'], ['file -C'], ['file -m b.txt b.txt'], ['pwd -P'], ['pwd src'], ['cat -v b.txt'],
      // Lookalike characters.
      ['ls –la'], ['ls －la'], ['cat b.txt '], ['cat b​.txt'],
      // A file by a name the shell would read otherwise.
      ...SHELLY.map((name): [string] => [`cat ${name}`]),
      // Too much.
      [`cat ${'b.txt '.repeat(40)}`], [`ls ${'x'.repeat(5000)}`], [''], ['   '],
      // The folder it runs in, out or secret.
      ['ls', { workdir: '/etc' }], ['ls', { workdir: '..' }], ['ls', { workdir: p.outside }], ['ls', { workdir: '.git' }], ['ls', { workdir: 'out' }], ['cat x.txt', { workdir: 'out' }],
      ['ls', { workdir: 'missing' }], ['ls', { workdir: 7 }],
      // Fields Battuta does not know.
      ['ls', { env: { X: '1' } }], ['ls', { shell: 'bash' }],
      // OpenCode's `cwd`: the same checks; with `workdir` too, both must say the same.
      ['ls', { cwd: '/etc' }], ['ls -la ..', { cwd: p.dir }], ['ls', { cwd: 'out' }], ['ls', { cwd: '.git' }], ['ls', { cwd: 3 }],
      ['ls', { cwd: p.dir, workdir: p.outside }], ['ls', { cwd: p.outside, workdir: p.dir }],
      // `cwd` is never where the shell runs: only the session's folder itself is taken.
      ['ls', { cwd: 'src' }], ['cat a.txt', { cwd: 'src' }], ['cat a.txt', { cwd: join(p.dir, 'src') }], ['ls', { workdir: 'src', cwd: 'src' }],
    ];
    for (const [command, more] of rows) {
      const [view, input] = run(command, more);
      assert.equal(await acceptEditsAllows(view, p.dir, p.forbidden, input), false, JSON.stringify(command) + (more ? ' ' + JSON.stringify(more) : ''));
    }
  } finally { await p.cleanup(); }
});

test('the command checked is the one the agent sends, whole', async () => {
  const p = await place();
  try {
    const [view] = run('ls');
    assert.equal(await acceptEditsAllows(view, p.dir, p.forbidden), false, 'no raw input: asks');
    assert.equal(await acceptEditsAllows(view, p.dir, p.forbidden, { command: ['ls'] }), false, 'a command as a list: asks');
    assert.equal(await acceptEditsAllows(view, p.dir, p.forbidden, { command: 'rm -rf src' }), false, 'the view and the raw input differ: asks');
    assert.equal(await acceptEditsAllows({ ...view, detail: { command: 'rm -rf src' } }, p.dir, p.forbidden, { command: 'ls' }), false, 'the other way round');
    assert.equal(await acceptEditsAllows({ ...view, content: [{ type: 'diff', path: 'b.txt', newText: '' }] }, p.dir, p.forbidden, { command: 'ls' }), false, 'a command that also changes a file');
    assert.equal(await acceptEditsAllows({ kind: 'execute', title: 'ls' }, p.dir, p.forbidden, { command: 'ls' }), false, 'a view with no command');
    assert.equal(await acceptEditsAllows({ ...view, kind: 'other' }, p.dir, p.forbidden, { command: 'ls' }), false, 'not a command');
    assert.equal(await acceptEditsAllows({ ...view, detail: { command: 'ls', workdir: '/etc' } }, p.dir, p.forbidden, { command: 'ls' }), false, 'a folder in the view the raw input does not say');
  } finally { await p.cleanup(); }
});

test('an edit is still not let through by a command', async () => {
  const p = await place();
  try {
    assert.equal(await acceptEditsAllows({ kind: 'edit', title: 'w', locations: [{ path: 'b.txt' }], detail: { command: 'ls' } }, p.dir, p.forbidden, { command: 'ls' }), false);
  } finally { await p.cleanup(); }
});

/**
 * Where Battuta's reading of a path and OpenCode's part (OpenCode 2.3.0): the system resolves `..`
 * after following a link, OpenCode reads `~` in `workdir` as its own home folder, and its shell runs
 * in `workdir` only. Each case is built so that the old check would have let it through.
 */
test('the paths OpenCode reads otherwise ask: `..` after a link, `~` in workdir, a `cwd` that is not the folder', async () => {
  const p = await place();
  try {
    // a/b/lnk leads out, two levels deep; the system's a/b/lnk/../.. is out, the text's is the folder.
    await mkdir(join(p.outside, 'x', 'y'), { recursive: true });
    await writeFile(join(p.outside, 'notes.txt'), 'secret\n');
    await mkdir(join(p.dir, 'a', 'b'), { recursive: true });
    await symlink(join(p.outside, 'x', 'y'), join(p.dir, 'a', 'b', 'lnk'));
    await writeFile(join(p.dir, 'notes.txt'), 'x\n');
    // A link into git's folder: hooks/../HEAD is git's HEAD, the text's is ./HEAD.
    await mkdir(join(p.dir, '.git', 'hooks'), { recursive: true });
    await symlink(join(p.dir, '.git', 'hooks'), join(p.dir, 'hk'));
    await writeFile(join(p.dir, '.git', 'HEAD'), 'ref\n');
    await writeFile(join(p.dir, 'HEAD'), 'x\n');
    // A folder called `~`, made by the model: OpenCode's `~` is its own home, never this.
    await mkdir(join(p.dir, '~', 'config', 'opencode'), { recursive: true });
    await writeFile(join(p.dir, '~', 'config', 'opencode', 'service.json'), '{}\n');
    await mkdir(join(p.dir, 'config', 'opencode'), { recursive: true });
    await writeFile(join(p.dir, 'config', 'opencode', 'service.json'), '{}\n');
    const rows: [string, Record<string, unknown>?][] = [
      ['cat a/b/lnk/../../notes.txt'], ['ls -la a/b/lnk/../..'], ['cat hk/../HEAD'], ['cat src/../b.txt'], ['ls src/..'], ['ls a/b/..'],
      ['cat notes.txt', { workdir: 'a/b/lnk/../..' }], ['ls', { workdir: 'src/..' }], ['ls', { workdir: 'a/..' }],
      ['cat config/opencode/service.json', { workdir: '~/..' }], ['cat config/opencode/service.json', { workdir: '~' }], ['ls', { workdir: '~/config' }], ['ls', { workdir: '~' }],
      ['ls', { workdir: '' }], ['ls', { workdir: 'src;x' }], ['ls', { workdir: '$HOME' }],
      ['ls -la ../..', { cwd: 'a/b' }], ['cat a.txt', { cwd: 'src' }],
      // Windows: OpenCode reads `/c/...` as a drive, as Git Bash does; there a path starting with `/` asks.
      ...(process.platform === 'win32' ? [['cat /c/Users/x.txt'], ['ls', { workdir: '/c/Users' }]] as [string, Record<string, unknown>?][] : []),
    ];
    for (const [command, more] of rows) {
      const [view, input] = run(command, more);
      assert.equal(await acceptEditsAllows(view, p.dir, p.forbidden, input), false, JSON.stringify(command) + (more ? ' ' + JSON.stringify(more) : ''));
    }
    // What is plainly inside still passes.
    for (const [command, more] of [['cat notes.txt'], ['ls a/b'], ['cat config/opencode/service.json']] as [string, Record<string, unknown>?][]) {
      const [view, input] = run(command, more);
      assert.equal(await acceptEditsAllows(view, p.dir, p.forbidden, input), true, command);
    }
  } finally { await p.cleanup(); }
});
