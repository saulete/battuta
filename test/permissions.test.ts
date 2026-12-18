import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { ruleFor, acpRuleFor, normalizeCommand, PermissionRules } from '../src/core/permissions.ts';
import { tempDir } from './helpers.ts';

test('rules: exact Bash command with spaces normalised, domains, MCP; none for file tools', () => {
  assert.equal(ruleFor('Bash', { command: '  git   status ' }), 'Bash(git status)');
  assert.equal(normalizeCommand('npm\ttest\n'), 'npm test');
  assert.equal(ruleFor('WebFetch', { url: 'https://Docs.Example.com/a?b=1' }), 'WebFetch(domain:docs.example.com)');
  assert.equal(ruleFor('WebFetch', { url: 'not a url' }), null);
  assert.equal(ruleFor('WebSearch', { query: 'x' }), 'WebSearch');
  assert.equal(ruleFor('mcp__github__create_issue', {}), 'mcp__github__create_issue');
  for (const tool of ['Read', 'Edit', 'Write', 'NotebookEdit', 'Glob', 'Grep', 'ExitPlanMode', 'AskUserQuestion']) assert.equal(ruleFor(tool, { file_path: '/x' }), null, tool);
  assert.equal(ruleFor('Bash', {}), null);
  assert.equal(ruleFor('Bash', { command: 'npm test', dangerouslyDisableSandbox: true }), null, 'never outside the sandbox');
  assert.equal(ruleFor('Bash', { command: 'echo hi\nrm -rf build' }), null, 'a line break separates commands');
  assert.equal(ruleFor('Bash', { command: 'npm test', description: 'x', timeout: 1000, run_in_background: false }), 'Bash(npm test)');
});

test('a rule matches its exact command only, within its project and that project only', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const rules = new PermissionRules(dir);
    await rules.load();
    const r = await rules.add('/w/shop', 'Bash(git status)');
    assert.equal(rules.allows('/w/shop', 'Bash', { command: 'git status' }), true);
    assert.equal(rules.allows('/w/shop', 'Bash', { command: 'git  status' }), true);
    assert.equal(rules.allows('/w/shop', 'Bash', { command: 'git status && rm -rf x' }), false);
    assert.equal(rules.allows('/w/shop', 'Bash', { command: 'git status; rm -rf x' }), false);
    assert.equal(rules.allows('/w/shop', 'Bash', { command: 'git status', dangerouslyDisableSandbox: true }), false);
    assert.equal(rules.allows('/w/shop', 'Bash', { command: 'git\nstatus' }), false);
    assert.equal(rules.allows('/w/other', 'Bash', { command: 'git status' }), false);
    assert.equal(rules.allows('/w/shop', 'Read', { file_path: '/etc/passwd' }), false);
    const again = new PermissionRules(dir);
    await again.load();
    assert.equal(again.allows('/w/shop', 'Bash', { command: 'git status' }), true, 'saved');
    await again.remove(r.id);
    assert.equal(again.allows('/w/shop', 'Bash', { command: 'git status' }), false);
    assert.equal(again.list().length, 0);
    assert.equal(await again.restore('made-up-id'), false, 'only removed rules come back');
    assert.equal(await again.restore(r.id), true);
    assert.equal(again.allows('/w/shop', 'Bash', { command: 'git status' }), true, 'undo puts it back');
    await again.flush();
  } finally { await cleanup(); }
});

test('rules are per assistant: another assistant\'s never applies; an unknown one\'s are kept in the file, never applied nor listed', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const rules = new PermissionRules(dir);
    await rules.load();
    await rules.add('/w/shop', 'Shell(git status)', 'opencode');
    await rules.add('/w/shop', 'Bash(git status)');
    assert.equal(rules.has('/w/shop', 'Shell(git status)', 'opencode'), true);
    assert.equal(rules.has('/w/shop', 'Shell(git status)', 'claude-code'), false, 'not for another assistant');
    assert.equal(rules.has('/w/shop', 'Bash(git status)', 'opencode'), false);
    assert.equal(rules.allows('/w/shop', 'Bash', { command: 'git status' }), true, 'Claude Code\'s, as before');
    await assert.rejects(rules.add('/w/shop', 'Shell(ls)', 'made-up'), /unknown assistant/, 'never for an assistant it does not know');
    await rules.flush();
    // A rule written by a later Battuta for an assistant this one does not know, and a field it does not know.
    const file = join(dir, 'permissions.json');
    const data = JSON.parse(await readFile(file, 'utf8')) as { rules: Record<string, unknown>[] };
    data.rules.push({ id: 'future', projectPath: '/w/shop', rule: 'Shell(ls)', createdAt: 1, assistant: 'some-later-one', scope: 'x' });
    data.rules[1]!.note = 'kept';
    await writeFile(file, JSON.stringify(data));
    const again = new PermissionRules(dir);
    await again.load();
    assert.ok(!again.list().some((r) => r.id === 'future'), 'not listed');
    assert.equal(again.has('/w/shop', 'Shell(ls)', 'some-later-one'), false, 'never applied');
    await again.add('/w/shop', 'Bash(ls)');
    await again.flush();
    const saved = JSON.parse(await readFile(file, 'utf8')) as { rules: Record<string, unknown>[] };
    assert.deepEqual(saved.rules.find((r) => r.id === 'future'), { id: 'future', projectPath: '/w/shop', rule: 'Shell(ls)', createdAt: 1, assistant: 'some-later-one', scope: 'x' }, 'written back as it was');
    assert.equal(saved.rules[1]!.note, 'kept', 'a field it does not know is kept');
    assert.equal(saved.rules.find((r) => r.rule === 'Bash(git status)')!.assistant, undefined, 'Claude Code\'s rules are written as before');
  } finally { await cleanup(); }
});

test('an ACP command\'s rule: the exact command, only in the session\'s folder, only with plain fields', () => {
  const run = (input: Record<string, unknown>, kind: 'execute' | 'edit' = 'execute') => acpRuleFor({ kind }, input, '/w/shop');
  assert.equal(run({ command: '  git   status ' }), 'Shell(git status)');
  assert.equal(run({ command: 'git status', workdir: '/w/shop' }), 'Shell(git status)');
  assert.equal(run({ command: 'git status', workdir: '/w/shop/' }), 'Shell(git status)');
  assert.equal(run({ command: 'git status', cwd: '/w/shop', description: 'x', timeout: 5 }), 'Shell(git status)');
  assert.equal(run({ command: 'git status', workdir: '/w/other' }), null, 'another folder asks every time');
  assert.equal(run({ command: 'git status', workdir: '/w/shop/sub' }), null, 'even inside: the rule says the folder');
  assert.equal(run({ command: 'git status', workdir: 'sub' }), null);
  assert.equal(run({ command: 'git status', env: { X: '1' } }), null, 'a field it does not know: no rule');
  assert.equal(run({ command: 'echo hi\nrm -rf x' }), null);
  assert.equal(run({}), null);
  assert.equal(run({ command: ['git', 'status'] }), null, 'only a plain string');
  assert.equal(run({ command: 'git status' }, 'edit'), null, 'only commands');
  assert.equal(acpRuleFor({ kind: 'execute', detail: { command: 'git status', workdir: '/w/other' } }, { command: 'git status' }, '/w/shop'), null, 'the folder the card shows counts, though this request does not say it');
});

test('a rule with other arguments: the same command and options, other loose arguments', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const rules = new PermissionRules(dir);
    await rules.load();
    await rules.addArgs('/w/shop', 'Bash(npm test)');
    const allows = (command: string) => rules.allows('/w/shop', 'Bash', { command });
    await rules.addArgs('/w/shop', 'Bash(make test)');
    assert.equal(allows('make test SHELL=/tmp/evil'), false, 'an assignment cannot change what runs');
    assert.equal(allows('make test SHELL=./x.sh'), false);
    assert.equal(allows('npm test'), true, 'the command it was born from too');
    assert.equal(allows('  npm   test  '), true);
    assert.equal(allows('npm test login'), true, 'a loose argument may change');
    assert.equal(allows('npm test --login'), false, 'a new option never rides on it');
    assert.equal(allows('npm test -- login'), false);
    assert.equal(allows('npm test; rm -rf x'), false, 'a compound one never rides on it');
    assert.equal(allows('npm test && rm -rf x'), false);
    assert.equal(allows('npm test | tee x'), false);
    assert.equal(allows('npm test `id`'), false);
    assert.equal(allows('npm test $(id)'), false);
    assert.equal(allows('npm test > x'), false);
    assert.equal(allows('npm test\nrm -rf x'), false);
    assert.equal(allows('npm test -- --grep=$X'), false, 'a variable is not a plain argument');
    assert.equal(allows('npm test --output=/tmp/x'), false, 'an option that writes outside the folder');
    assert.equal(allows('npm test --to-command=sh'), false, 'an option that runs another program');
    assert.equal(allows('npm test (x)'), false, 'PowerShell grouping');
    assert.equal(allows('npm test ~/x'), false, 'the home folder');
    assert.equal(allows('npm test ../x'), false, 'a path that climbs');
    assert.equal(allows('git log x'), false, 'another command');
    assert.equal(allows('npm t'), false, 'another second word');
    assert.equal(rules.has('/w/shop', 'Bash(npm test)'), false, 'the exact rule is not this one');
    assert.equal(rules.list()[0]!.match, 'args');

    await rules.addArgs('/w/shop', 'Bash(npm test -- --grep login)');
    assert.equal(allows('npm test -- --grep signup'), true, 'a loose argument may change');
    assert.equal(allows('npm test -- --grep login ~/x'), false, 'a loose path out');
    assert.equal(allows('npm test --grep=signup'), false, 'an option added before --');
    assert.deepEqual(rules.list().map((r) => r.rule), ['Bash(npm test)', 'Bash(make test)', 'Bash(npm test -- --grep login)'], 'the approved command stays whole');

    await assert.rejects(rules.addArgs('/w/shop', 'Bash(find .)'), /no rule with other arguments/);
    await rules.add('/w/shop', 'Bash(npm test)');
    assert.equal(rules.has('/w/shop', 'Bash(npm test)'), true, 'the exact one, once saved');
    assert.equal(rules.list().filter((r) => r.rule === 'Bash(npm test)').length, 2, 'both live together');
    await rules.flush();
  } finally { await cleanup(); }
});

test('an ACP rule with other arguments: only in the session\'s folder, with the same command and options', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const rules = new PermissionRules(dir);
    await rules.load();
    await rules.addArgs('/w/shop', 'Shell(npm test)', 'opencode');
    assert.equal(rules.hasArgsForRule('/w/shop', 'Shell(npm test)', 'opencode'), true);
    assert.equal(rules.hasArgsForRule('/w/shop', 'Shell(npm test)', 'claude-code'), false, 'its assistant only');
    assert.equal(rules.hasArgsForRule('/w/shop', 'Shell(npm test -- login)', 'opencode'), false, 'a new option asks');
    const acp = (command: string, workdir?: string) => acpRuleFor({ kind: 'execute' }, { command, ...(workdir ? { workdir } : {}) }, '/w/shop') ?? '';
    assert.equal(rules.hasArgsForRule('/w/shop', acp('npm test login'), 'opencode'), true);
    await rules.addArgs('/w/shop', 'Shell(npm test -- --grep login)', 'opencode');
    assert.equal(rules.hasArgsForRule('/w/shop', acp('npm test -- --grep signup'), 'opencode'), true, 'a loose argument may change');
    assert.equal(rules.hasArgsForRule('/w/shop', acp('npm test --grep=signup'), 'opencode'), false);
    assert.equal(rules.hasArgsForRule('/w/shop', acp('npm test; rm -rf x'), 'opencode'), false, 'a compound one never rides on it');
    assert.equal(rules.hasArgsForRule('/w/shop', acp('npm test -- --grep login', '/w/other'), 'opencode'), false, 'another folder asks every time');
    assert.equal(rules.hasArgsForRule('/w/shop', acp('git log'), 'opencode'), false);
  } finally { await cleanup(); }
});

test('the reads switch: inside by the real path, never a link out, a secret-looking name or git\'s folder', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const work = join(dir, 'shop');
    await mkdir(join(work, 'sub'), { recursive: true });
    await mkdir(join(work, '.git'), { recursive: true });
    await writeFile(join(work, 'sub', 'a.ts'), 'a\n');
    await writeFile(join(work, '.env'), 'x\n');
    await writeFile(join(work, '.git', 'config'), 'x\n');
    await mkdir(join(dir, 'outside'));
    await writeFile(join(dir, 'outside', 'o.ts'), 'o\n');
    await symlink(join(dir, 'outside', 'o.ts'), join(work, 'link.ts'));
    const rules = new PermissionRules(work);
    await rules.load();
    assert.equal(await rules.readsInside('s1', work, 'Read', { path: 'sub/a.ts' }), false, 'off: a card');
    await rules.setReads('s1', true);
    assert.equal(await rules.readsInside('s1', work, 'Read', { path: 'sub/a.ts' }), true);
    assert.equal(await rules.readsInside('s1', work, 'Grep', { pattern: 'a', path: 'sub' }), true);
    assert.equal(await rules.readsInside('s1', work, 'Grep', { pattern: 'a', path: 'sub', glob: '*.ts' }), false, 'a filter always asks, even with the switch on');
    assert.equal(await rules.readsInside('s1', work, 'Grep', { pattern: 'a', path: 'sub', include: '*.ts' }), false, 'OpenCode\'s include too');
    assert.equal(await rules.readsInside('s1', work, 'Glob', { pattern: '**/*.ts' }), true);
    assert.equal(await rules.readsInside('s1', work, 'Read', { path: 'link.ts' }), false, 'a link out');
    assert.equal(await rules.readsInside('s1', work, 'Read', { path: '.env' }), false, 'a secret-looking name');
    assert.equal(await rules.readsInside('s1', work, 'Read', { path: '.git/config' }), false, 'git\'s folder');
    assert.equal(await rules.readsInside('s1', work, 'Read', { path: join(dir, 'outside', 'o.ts') }), false, 'outside');
    assert.equal(await rules.readsInside('s1', work, 'Edit', { path: 'sub/a.ts' }), false, 'only reads and searches');
    await rules.setReads('s1', false);
    assert.equal(await rules.readsInside('s1', work, 'Read', { path: 'sub/a.ts' }), false, 'off again');
    const again = new PermissionRules(work);
    await again.load();
    assert.equal(again.readsOn('s1'), false, 'saved');
  } finally { await cleanup(); }
});
