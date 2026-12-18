import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { TrialRules } from '../src/core/trial-rules.ts';
import { argsRuleOf, exactOfferable, shellCommandOf } from '../src/shared/command-rule.ts';
import { tempDir } from './helpers.ts';
import { trustProjectRepo } from './repo-trust-helper.ts';
import { until } from './until.ts';
import type { AutomationView, BuilderTrialView, SessionSummary } from '../src/shared/api.ts';

/**
 * A routine's trial offers, when it ends, each order it was allowed «once», to save as a rule.
 * Only what that trial allowed, only from its card's own rule (the server's, never the page's), for
 * the routine's project and assistant, and nothing is saved without the person's click. A compound
 * order, or one that runs another and deletes (`NEVER`), is not offered at all.
 */
type Row = Record<string, unknown>;

async function start(dir: string, engine: FakeEngine) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const a = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  return { a, engine, home, post, get };
}
type App = Awaited<ReturnType<typeof start>>;

const errorOf = async (r: Response) => ((await r.json()) as { error: string }).error;
const viewOf = (c: App, sid: string) => c.get<AutomationView>(`/api/sessions/${sid}/automation`);
const form = (projectPath: string, over: Row = {}): Row => ({ projectPath, name: 'copia', kind: 'text', prompt: 'Haz la copia', schedule: '0 9 * * *', notify: 'files', missed: 'once', where: 'main', ...over });
async function session(c: App, cwd: string): Promise<string> {
  await c.post('/api/projects', { path: cwd });
  const made = await c.post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default' });
  assert.equal(made.status, 201, await made.clone().text());
  const { id } = (await made.json()) as { id: string };
  await until(async () => (await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === id)?.state === 'idle', 'idle');
  // The tab's draft, which «Probar» works on.
  assert.equal((await c.post(`/api/sessions/${id}/automation/draft`, { kind: 'routine' })).status, 200);
  return id;
}
/** Whether a trial ended, read from its owner's draft. */
const ended = (t: BuilderTrialView | undefined) => !!t?.endedAt;

/** A trial that asks one permission and then answers; the card is allowed once. */
async function trialWithAsk(c: App, owner: string, cwd: string, command: string, over: Row = {}, choice: Row = {}): Promise<{ trialId: string; sessionId: string; view: AutomationView }> {
  const r = await c.post(`/api/sessions/${owner}/automation/try`, { form: form(cwd, over), choice });
  assert.equal(r.status, 200, await r.clone().text());
  const { trialId, sessionId } = (await r.json()) as { trialId: string; sessionId: string };
  const v = await until(async () => {
    const s = (await c.get<{ summary: { asks: { id: string }[] } }>(`/api/sessions/${sessionId}`)).summary;
    return s.asks[0]?.id ? s : null;
  }, 'the card of the trial');
  assert.equal((await c.post(`/api/sessions/${sessionId}/asks/${v.asks[0]!.id}`, { kind: 'permission', decision: 'allow' })).status, 200);
  let trial: BuilderTrialView | undefined;
  await until(async () => { trial = (await viewOf(c, owner)).draft?.trials.find((x) => x.id === trialId); return ended(trial); }, `trial ${trialId}`);
  return { trialId, sessionId, view: await viewOf(c, owner) };
}

test('a rule and its variant are read from the card\'s own text: compound, NEVER and one-word orders', () => {
  assert.equal(shellCommandOf('Bash(npm test)'), 'npm test');
  assert.equal(shellCommandOf('Shell(npm test)'), 'npm test');
  assert.equal(shellCommandOf('WebFetch(domain:example.com)'), null);
  assert.equal(argsRuleOf('Bash(npm test)')?.prefix, 'npm test');
  assert.equal(argsRuleOf('Bash(ls)'), null, 'one word has no variant');
  assert.equal(argsRuleOf('WebSearch'), null);
  assert.equal(exactOfferable('npm test'), true);
  assert.equal(exactOfferable('npm test && rm -rf build'), false, 'a compound order is never offered');
  assert.equal(exactOfferable('rm -rf build'), false, 'nor one of NEVER, even as exact');
  assert.equal(exactOfferable('ls'), true);
});

test('the trial keeps one entry per rule, in order, and forgets it when it goes', () => {
  const rules = new TrialRules();
  rules.note('t1', { id: 'a', rule: 'Bash(npm test)' });
  rules.note('t1', { id: 'b', rule: 'Bash(npm test)' });
  rules.note('t1', { id: 'c', rule: 'Bash(git status)' });
  assert.deepEqual(rules.list('t1').map((r) => r.rule), ['Bash(npm test)', 'Bash(git status)']);
  assert.equal(rules.markSaved('t1', 'a', 'exact', 'r-1')?.saved, 'exact');
  assert.equal(rules.list('t1')[0]!.ruleId, 'r-1');
  for (let i = 0; i < 30; i++) rules.note('t2', { id: `x${i}`, rule: `Bash(cmd${i})` });
  assert.equal(rules.list('t2').length, 20, 'its own cap');
  rules.forget('t1');
  assert.deepEqual(rules.list('t1'), []);
});

test('a trial that let an order through once offers it, and saving it makes the rule in the routine\'s project', async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const c = await start(t.dir, new FakeEngine({ turns: { 'Haz la copia': [{ permission: { toolName: 'Bash', input: { command: 'npm test' } } }, { text: 'Hecho.' }] } }));
    try {
      const owner = await session(c, dir);
      const { trialId, view } = await trialWithAsk(c, owner, dir, 'npm test');
      const trial = view.draft!.trials.find((x) => x.id === trialId)!;
      assert.deepEqual(trial.rules?.map((r) => r.rule), ['Bash(npm test)']);
      assert.equal(trial.rules![0]!.saved, undefined, 'still to decide');
      // The page says which one and how; the rule's text is the server's.
      const saved = await c.post(`/api/sessions/${owner}/automation/trials/${trialId}/rules`, { ruleId: trial.rules![0]!.id, kind: 'exact' });
      assert.equal(saved.status, 200, await saved.clone().text());
      const { ruleId } = (await saved.json()) as { ruleId: string };
      const rows = await c.get<{ id: string; rule: string; projectPath: string }[]>('/api/permissions');
      const row = rows.find((x) => x.id === ruleId)!;
      assert.equal(row.rule, 'Bash(npm test)');
      assert.equal(row.projectPath, dir, 'the routine\'s project, never the trial\'s own folder');
      assert.equal((await viewOf(c, owner)).draft!.trials.find((x) => x.id === trialId)!.rules![0]!.saved, 'exact');
      // Removing the rule (the toast's «Undo», or Settings › Permissions) offers the order again.
      assert.equal((await c.post(`/api/permissions/${ruleId}/remove`)).status, 200);
      const again = (await viewOf(c, owner)).draft!.trials.find((x) => x.id === trialId)!.rules![0]!;
      assert.equal(again.saved, undefined, 'no rule: whatever the mark said, it is offered again');
      const second = await c.post(`/api/sessions/${owner}/automation/trials/${trialId}/rules`, { ruleId: again.id, kind: 'args' });
      assert.equal(second.status, 200, await second.clone().text());
      assert.equal((await viewOf(c, owner)).draft!.trials.find((x) => x.id === trialId)!.rules![0]!.saved, 'args');
      // An unknown rule of the trial, or another trial's, is not found.
      assert.equal((await c.post(`/api/sessions/${owner}/automation/trials/${trialId}/rules`, { ruleId: 'nunca', kind: 'exact' })).status, 404);
      assert.equal((await c.post(`/api/sessions/${owner}/automation/trials/otro/rules`, { ruleId: 'x', kind: 'exact' })).status, 404);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a compound order and one that runs another are not offered, and the route refuses them', async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const c = await start(t.dir, new FakeEngine({
      turns: { 'Haz la copia': [{ permission: { toolName: 'Bash', input: { command: 'rm -rf build' } } }, { text: 'Hecho.' }] },
    }));
    try {
      const owner = await session(c, dir);
      const { trialId, view } = await trialWithAsk(c, owner, dir, 'rm -rf build');
      const trial = view.draft!.trials.find((x) => x.id === trialId)!;
      assert.equal(trial.rules, undefined, 'never even offered');
      assert.equal((await c.post(`/api/sessions/${owner}/automation/trials/${trialId}/rules`, { ruleId: 'x', kind: 'exact' })).status, 404);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a trial tried in a worktree saves its rule in the routine\'s project, not in the worktree', { skip: process.platform === 'win32' && 'Unix paths' }, async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const repo = join(dir, 'repo');
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: repo, stdio: 'pipe' }).toString();
    git('init', '-q', '-b', 'main');
    await writeFile(join(repo, 'a.txt'), 'a\n');
    git('add', '.'); git('commit', '-qm', 'a');
    const c = await start(t.dir, new FakeEngine({ turns: { 'Haz la copia': [{ permission: { toolName: 'Bash', input: { command: 'npm test' } } }, { text: 'Hecho.' }] } }));
    try {
      const owner = await session(c, repo);
      await trustProjectRepo(c.post, c.get, repo);
      const { trialId, sessionId, view } = await trialWithAsk(c, owner, repo, 'npm test', { where: 'worktree' }, { where: 'worktree' });
      const trial = view.draft!.trials.find((x) => x.id === trialId)!;
      assert.notEqual(trial.cwd, repo, 'the trial ran in a worktree');
      const trialSession = (await c.get<{ summary: SessionSummary }>(`/api/sessions/${sessionId}`)).summary;
      assert.notEqual(trialSession.projectPath, trial.cwd, 'a session of a worktree keeps the project as its project');
      const r = await c.post(`/api/sessions/${owner}/automation/trials/${trialId}/rules`, { ruleId: trial.rules![0]!.id, kind: 'exact' });
      assert.equal(r.status, 200, await r.clone().text());
      const { ruleId } = (await r.json()) as { ruleId: string };
      const row = (await c.get<{ id: string; rule: string; projectPath: string }[]>('/api/permissions')).find((x) => x.id === ruleId)!;
      assert.equal(row.rule, 'Bash(npm test)');
      assert.equal(row.projectPath, repo, 'the routine\'s project, never its trial\'s worktree');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});
