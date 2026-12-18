import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { findIssues, privateRules, publishedTexts } from '../scripts/check-public-text.ts';

/** The public-writing check (CONTRIBUTING, «Writing on GitHub») and its Claude Code hook. */
const SCRIPT = resolve(import.meta.dirname, '..', 'scripts', 'check-public-text.ts');
const rules = (issues: { rule: string }[]) => issues.map((i) => i.rule);
// Built at run time, so this file does not trip the checks it tests.
const HOME = ['', 'Users', 'ana', 'notes.md'].join('/');
const TOKEN = ['ghp', 'x'.repeat(36)].join('_');

test('built-in rules: a machine path, a personal email, a token and a missing document; neutral text passes', () => {
  const files = new Set(['docs/spec.md']);
  assert.deepEqual(findIssues('Arreglado en docs/spec.md, ver #12. Co-Authored-By: Claude <noreply@anthropic.com>', { files }), []);
  assert.deepEqual(findIssues('Escribe a ana@example.com o a 1+ana@users.noreply.github.com', { files }), []);
  // The project's own address (CODE_OF_CONDUCT, SECURITY, the CLA) is not a person's.
  assert.deepEqual(findIssues('Avisos a battuta@battuta.dev', { files }), []);
  assert.deepEqual(rules(findIssues('Escríbeme a ana@battuta.dev', { files })), ['personal email']);
  assert.deepEqual(rules(findIssues(`Está en ${HOME}`, { files })), ['path of a person’s machine']);
  assert.deepEqual(rules(findIssues('Escríbeme a persona@correo-real.es', { files })), ['personal email']);
  // A package pinned to a version (`name@1.2.3`) looks like an address; what follows the at sign is a version, not a domain.
  for (const v of ['claude-agent-sdk@0.3.322', 'left-pad@1.3.0-beta.1', 'typescript@5.0.0-beta', 'pkg@1.0.0-rc1', 'pkg@1.2.x', '@scope/pkg@1.2.3', 'pkg@v2.1.0', 'pkg@0.0.0-20240101-abc']) {
    assert.deepEqual(findIssues(`Sube ${v}`, { files }), [], v);
  }
  // A real address stays flagged, also with digits in the domain or a number glued after it.
  for (const a of ['ana@correo1.es', 'ana@163.com', 'ana@host.co.uk1', 'ana@correo.es.1', 'ana@gmail.com.2024', 'ana@correo.es.1.', 'ana@1.2.com', 'ana@1.2-mail.es']) {
    assert.deepEqual(rules(findIssues(`Escríbeme a ${a}`, { files })), ['personal email'], a);
  }
  // Accepted: an address at an IP has the shape of a version.
  assert.deepEqual(findIssues('Servidor en ana@192.168.1.10', { files }), []);
  assert.deepEqual(rules(findIssues(`token ${TOKEN}`, { files })), ['token or key']);
  assert.deepEqual(rules(findIssues('Ver docs/2026-11-04-debate.md', { files })), ['link to a document that is not in the repo']);
});

test('the private list adds the maintainer’s own patterns, read from a git-ignored file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'battuta-public-text-'));
  try {
    assert.deepEqual(privateRules(dir), [], 'no file, no extra rules');
    await writeFile(join(dir, '.public-text-deny'), '# internal names\nproyecto-secreto\n\n\\bplan interno\\b\n');
    const extra = privateRules(dir);
    assert.equal(extra.length, 2);
    assert.deepEqual(rules(findIssues('Lo pide el Proyecto-Secreto y el plan interno', { extra })), ['private list (.public-text-deny)', 'private list (.public-text-deny)']);
    await writeFile(join(dir, '.public-text-deny'), '(unclosed\n');
    assert.throws(() => privateRules(dir), /not a regular expression/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('only what a gh or git command publishes is read: titles, bodies, heredocs, messages and body files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'battuta-public-text-'));
  try {
    await writeFile(join(dir, 'body.md'), 'texto del fichero');
    assert.deepEqual(publishedTexts('ls -la /tmp'), [], 'not a publishing command');
    assert.deepEqual(publishedTexts(`cd ${HOME} && git status`), []);
    assert.deepEqual(publishedTexts(`cd /x && git commit -q -m "Fix the \\"thing\\"" -m 'second'`), ['Fix the "thing"', 'second']);
    assert.deepEqual(publishedTexts(`gh pr create --title "Un título" --body "$(cat <<'EOF'\nlínea uno\nlínea dos\nEOF\n)"`), ['línea uno\nlínea dos', 'Un título']);
    assert.deepEqual(publishedTexts('gh issue comment 3 --body-file body.md', dir), ['texto del fichero']);
    assert.deepEqual(publishedTexts('gh api repos/o/r/issues/3 -X PATCH -f title=Corto -F body=@body.md', dir), ['Corto', 'texto del fichero']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('as a hook it denies a publishing command that breaks a rule, and stays silent otherwise', () => {
  const hook = (command: string) => spawnSync(process.execPath, [SCRIPT, '--hook'], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8' });
  const bad = hook(`gh issue create --title "Bug" --body "Pasa en ${HOME}"`);
  assert.equal(bad.status, 0);
  const out = JSON.parse(bad.stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /path of a person’s machine/);
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /Writing on GitHub/);
  for (const ok of ['gh issue create --title "Bug" --body "Falla al abrir un PDF grande"', `cd ${HOME} && npm test`]) {
    const r = hook(ok);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '', ok);
  }
});

test('by hand it checks files or stdin and fails with what it found', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'battuta-public-text-'));
  try {
    await writeFile(join(dir, 'pr.md'), `Probado en ${HOME}\n`);
    const r = spawnSync(process.execPath, [SCRIPT, join(dir, 'pr.md')], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /path of a person’s machine/);
    const ok = spawnSync(process.execPath, [SCRIPT], { input: 'Texto neutro', encoding: 'utf8' });
    assert.equal(ok.status, 0);
    assert.match(ok.stdout, /clean/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
