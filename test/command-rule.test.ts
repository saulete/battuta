import { test } from 'node:test';
import assert from 'node:assert/strict';
import { argsRuleOf, commandParts, commandPrefix, sameCommandShape } from '../src/shared/command-rule.ts';

/**
 * «Permitir siempre … con otros argumentos» only for one simple command, by its first two
 * words and its options, and never for one that runs another command, deletes, or hides a
 * compound one.
 */
test('a plain command gives its two first words; extra arguments do not change them', () => {
  assert.equal(commandPrefix('npm test'), 'npm test');
  assert.equal(commandPrefix('  npm   test -- login '), 'npm test');
  assert.equal(commandPrefix('git log --oneline -n 5'), 'git log');
  assert.equal(commandPrefix('git push origin main'), 'git push');
  assert.equal(commandPrefix('./gradlew test'), './gradlew test');
  assert.equal(commandPrefix('node scripts/test.ts --run'), 'node scripts/test.ts', 'a relative file is a file, not a subcommand');
  assert.equal(commandPrefix('python3 scripts/test.py -q'), 'python3 scripts/test.py');
  assert.equal(commandPrefix('bun scripts/test.ts'), 'bun scripts/test.ts');
  assert.equal(commandPrefix('deno scripts/test.ts'), 'deno scripts/test.ts');
});

test('the options after the two words are kept, in order; loose arguments are not', () => {
  assert.deepEqual(commandParts('npm test'), { prefix: 'npm test', options: [] });
  assert.deepEqual(commandParts('git log --oneline -n 5'), { prefix: 'git log', options: ['--oneline', '-n'] });
  assert.deepEqual(commandParts('npm test -- --grep login'), { prefix: 'npm test', options: ['--'] }, '`--` is an option: what follows is loose');
  assert.deepEqual(commandParts('npm test login --watch'), { prefix: 'npm test', options: ['--watch'] }, 'a loose argument does not hide the option after it');
});

test('a second word that runs or configures another program is never offered', () => {
  for (const command of [
    'uv run sh -c "rm -rf ~"', 'npm exec x', 'npm run build', 'npm x y', 'pnpm dlx x', 'yarn dlx x',
    'git config core.fsmonitor ./x.sh', 'git rebase -x "rm -rf ." HEAD~3', 'git bisect run sh x', 'git submodule update', 'git alias x',
    'docker run -v /:/h alpine', 'docker exec x', 'kubectl exec pod -- sh', 'gh api repos',
    'docker compose up', 'npm compose x', 'npm tsx x', 'npm ts-node x',
    'ruby script.rb', 'perl script.pl', 'node -e x', 'python -c x', 'bun run x', 'deno eval x', 'deno task x',
  ]) {
    assert.equal(commandPrefix(command), null, command);
  }
});

test('package launchers are never offered with other arguments', () => {
  for (const command of ['npx tsx -e x', 'npx -y pkg x', 'pnpx pkg x', 'bunx pkg x', 'pnpm dlx pkg x', 'yarn dlx pkg x']) {
    assert.equal(commandPrefix(command), null, command);
  }
});


test('an installer is never offered with other arguments', () => {
  for (const command of [
    'npm install x', 'npm i x', 'npm add x', 'pnpm install', 'pnpm i x', 'yarn add x', 'bun add x',
    'pip install x', 'pip3 install x', 'uv add x', 'cargo install x', 'go install x', 'gem install x', 'brew install x',
    'poetry add x', 'composer require x', 'dotnet add package x', 'apt install x', 'winget install x',
  ]) {
    assert.equal(commandPrefix(command), null, command);
  }
  assert.equal(commandPrefix('git add .'), 'git add', 'not an installer: adding files to git is still a plain command');
  assert.equal(commandPrefix('npm test'), 'npm test', 'another npm subcommand is not an install');
});


test('a quoted option is not a loose argument', () => {
  const matches = (approved: string, variant: string) => {
    const a = commandParts(approved);
    const b = commandParts(variant);
    return a !== null && b !== null && sameCommandShape(a, b);
  };
  assert.equal(matches('go test ./...', 'go test "-exec" sh ./...'), false);
  assert.equal(matches('go test ./...', "go test '-exec' sh ./..."), false);
  assert.equal(matches('git grep foo', 'git grep "-O" sh foo'), false);
  for (const command of ['go test "-exec" sh ./...', "go test '-exec' sh ./...", 'git grep "-O" sh foo']) {
    assert.equal(commandParts(command), null, command);
  }
});

test('a loose argument cannot be a path outside the folder or an assignment, and grouping is not a command', () => {
  for (const command of [
    'cp a ~/.zshrc', 'cp a ../x', 'cp a /etc/x', 'cp a "~/x"', 'cp a "a/../x"',
    'make test SHELL=/tmp/evil', 'make test SHELL=./x.sh', 'make test "SHELL=/tmp/evil"',
    'echo (x)', 'echo {x}', 'echo x > /tmp/y',
  ]) {
    assert.equal(commandPrefix(command), null, command);
  }
  assert.equal(commandPrefix('npm test -- --grep login'), 'npm test', 'a loose argument after -- is still a plain one');
  assert.equal(commandPrefix('npm test -- --grep=login'), null, 'a loose assignment is never one');
  assert.equal(commandPrefix('git log --output=/tmp/x'), 'git log', 'an option is part of the approved command, not a loose argument');
});

test('one word, a flag as the name, or an assignment: no rule', () => {
  assert.equal(commandPrefix('ls'), null);
  assert.equal(commandPrefix(''), null);
  assert.equal(commandPrefix('npm --prefix web test'), null, 'the second word is a flag');
  assert.equal(commandPrefix('git -c core.sshCommand=x status'), null);
  assert.equal(commandPrefix('FOO=1 npm test'), null, 'an assignment is not a command name');
  assert.equal(commandPrefix('../evil run'), null, 'a path that climbs');
});

test('a compound command never matches a prefix', () => {
  for (const command of [
    'npm test; rm -rf x',
    'npm test && rm -rf x',
    'npm test || true',
    'npm test | tee out.txt',
    'npm test &',
    'npm test `id`',
    'npm test $(id)',
    'npm test > out.txt',
    'npm test < in.txt',
    'npm test\nrm -rf x',
    'npm test\rrm -rf x',
  ]) {
    assert.equal(commandPrefix(command), null, command);
  }
});

test('commands that run another one, interpreters and deletions are never offered', () => {
  for (const command of [
    'sh -c true', 'bash -c true', 'zsh -c true', 'dash -c true', 'fish -c true',
    'ruby script.rb', 'perl script.pl', 'deno run x.ts', 'bun run x.ts',
    'env FOO=1 npm test', 'sudo npm test', 'doas npm test', 'xargs rm', 'find . -exec rm {} ;',
    'exec npm test', 'eval npm test', 'command npm test', 'nohup npm test', 'timeout 5 npm test',
    'time npm test', 'nice npm test', 'watch npm test', 'ssh host ls', 'rm -rf x', 'mv a b',
    'dd if=a of=b', 'chmod 777 x', 'chown me x', 'cmd /c dir', 'powershell -c dir', 'pwsh -c dir',
  ]) {
    assert.equal(commandPrefix(command), null, command);
  }
});

test('two commands match with other arguments only when their options are exactly the same', () => {
  const shape = (command: string) => commandParts(command)!;
  assert.equal(sameCommandShape(shape('npm test'), shape('npm test login')), true, 'only a loose argument changes');
  assert.equal(sameCommandShape(shape('npm test -- --grep login'), shape('npm test -- --grep signup')), true);
  assert.equal(sameCommandShape(shape('git log -n 5'), shape('git log -n 10')), true, 'the value of an option is loose in this heuristic');
  assert.equal(sameCommandShape(shape('npm test'), shape('npm test --watch')), false, 'a new option asks');
  assert.equal(sameCommandShape(shape('npm test -- --grep login'), shape('npm test --grep=login')), false);
  assert.equal(sameCommandShape(shape('npm test --watch -n 1'), shape('npm test -n 1 --watch')), false, 'the same options in another order ask');
});

test('a new option never rides on a rule: the cases that slipped through', () => {
  const matches = (approved: string, variant: string) => {
    const a = commandParts(approved);
    const b = commandParts(variant);
    return a !== null && b !== null && sameCommandShape(a, b);
  };
  for (const [approved, variant] of [
    ['go test ./...', 'go test -exec sh ./...'],
    ['rsync a b', 'rsync -e sh a b'],
    ['git grep x', 'git grep -O sh x'],
    ['git fetch', 'git fetch --upload-pack=sh'],
    ['git clone url', 'git clone --config=core.sshCommand=sh url'],
    ['tar cf a.tar .', 'tar cf a.tar --use-compress-program=sh .'],
    ['npm test', 'npm test --login'],
  ] as const) {
    assert.equal(matches(approved, variant), false, variant);
  }
  assert.equal(commandParts('npx tsx -e x'), null, 'a launcher is never offered');
  assert.equal(matches('git log --output=/tmp/x', 'git log --output=/tmp/y a'), false, 'another option value is another option');
  assert.equal(matches('git log --output=/tmp/x', 'git log --output=/tmp/x a'), true, 'what the person approved stays approved');
});

test('a saved rule says its prefix only for an exact command rule that may have one', () => {
  assert.deepEqual(argsRuleOf('Bash(npm test)'), { prefix: 'npm test', options: [], tool: 'Bash' });
  assert.deepEqual(argsRuleOf('Bash(git log --oneline)'), { prefix: 'git log', options: ['--oneline'], tool: 'Bash' });
  assert.deepEqual(argsRuleOf('Shell(git log)'), { prefix: 'git log', options: [], tool: 'Shell' });
  assert.equal(argsRuleOf('Bash(ls)'), null, 'one word');
  assert.equal(argsRuleOf('Bash(find .)'), null, 'never for find');
  assert.equal(argsRuleOf('Bash(npx tsx -e)'), null, 'never for a launcher');
  assert.equal(argsRuleOf('Bash(npm test:*)'), null, 'not a command: the record says it in its own field');
  assert.equal(argsRuleOf('WebFetch(domain:example.com)'), null);
  assert.equal(argsRuleOf(null), null);
});
