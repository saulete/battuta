/**
 * Live smoke test of what waits for the user (permissions, questions, plan) with the real Agent SDK. By hand only:
 *   node scripts/smoke-live-asks.ts <empty scratch folder>
 * Throwaway repo, haiku, low effort, permission mode "default" so Battuta is asked.
 */
import { mkdir, writeFile, access } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { SessionManager } from '../src/core/sessions.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { SdkEngine } from '../src/engine/sdk-engine.ts';
import { resolveClaude } from '../src/system/claude-cli.ts';
import { makeT } from '../src/shared/i18n/t.ts';

const root = process.argv[2];
if (!root) throw new Error('usage: node scripts/smoke-live-asks.ts <scratch folder>');
const repo = join(root, 'repo');
const home = join(root, 'home');
await mkdir(repo, { recursive: true });
await writeFile(join(repo, 'README.md'), '# Throwaway repo\n');
execFileSync('git', ['init', '-q'], { cwd: repo });

const t0 = Date.now();
const log = (...a: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}]`, ...a);
const rules = new PermissionRules(home);
await rules.load();
const mgr = new SessionManager({
  engine: new SdkEngine(), home, rules, notify: (n) => log('NOTIFY', n.body), env: process.env, claudePath: (await resolveClaude(process.env)).path ?? undefined,
  appVersion: 'smoke', publish: () => {}, newId: randomUUID, t: makeT('en'),
});
await mgr.load();
const turns = (id: string) => mgr.view(id)!.items.filter((i) => i.kind === 'turn').length;
async function waitFor<T>(get: () => T | undefined | false, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = get(); if (v) return v; await new Promise((r) => setTimeout(r, 250)); }
  throw new Error(`timeout: ${what}`);
}
const nextAsk = (id: string, kind: string) => waitFor(() => mgr.view(id)!.summary.asks.find((a) => a.ask === kind), 120_000, `a ${kind}`);
function ok(cond: boolean, what: string) { if (!cond) { console.error('FAIL:', what); process.exit(1); } log('✓', what); }

const id = await mgr.create({ cwd: repo, permissionMode: 'default', model: 'haiku', effort: 'low', text: 'Use the Bash tool to run exactly `touch created.txt`, then reply OK.' });
const perm = await nextAsk(id, 'permission');
log('permission asked:', perm.toolName, JSON.stringify(perm.input), 'rule', perm.rule);
ok(perm.toolName === 'Bash' && perm.rule === 'Bash(touch created.txt)', 'permission card with the exact rule');
ok(perm.toolCall?.kind === 'execute' && perm.toolCall.detail?.command === 'touch created.txt', 'its neutral view: an execute call with its command');
await mgr.answer(id, perm.id, { kind: 'permission', decision: 'allow' });
await waitFor(() => turns(id) >= 1, 120_000, 'turn 1');
ok(await access(join(repo, 'created.txt')).then(() => true, () => false), 'the allowed command ran');
const ran = mgr.view(id)!.items.find((i) => i.kind === 'tool' && i.toolCall?.kind === 'execute');
ok(!!ran, 'the chat item of the command carries its neutral view');

await mgr.send(id, 'Use the AskUserQuestion tool to ask me exactly one question, "Which fruit?", with the options "Apple" and "Pear". After I answer, reply with only the fruit I chose.', 'now');
const q = await nextAsk(id, 'question');
ok(!!q.toolCall, 'the question carries its neutral view');
await mgr.answer(id, q.id, { kind: 'question', answers: { 'Which fruit?': ['Pear'] } });
await waitFor(() => turns(id) >= 2, 120_000, 'turn 2');
ok(/pear/i.test(mgr.view(id)!.summary.lastText ?? ''), `the answer reached Claude (${mgr.view(id)!.summary.lastText})`);

await mgr.send(id, 'Call the EnterPlanMode tool, write a one-line plan ("run echo hi"), then call ExitPlanMode to ask me to approve it. If approved, run `echo hi` with Bash and reply with its output.', 'now');
const plan = await nextAsk(id, 'plan');
log('plan:', JSON.stringify(plan.input).slice(0, 120));
ok(plan.toolCall?.kind === 'switch_mode' && plan.rule === null, 'the plan is told by its switch_mode kind, without a rule');
await mgr.answer(id, plan.id, { kind: 'plan', decision: 'build' });
const echo = await waitFor(() => mgr.view(id)!.summary.asks.find((a) => a.ask === 'permission') ?? (turns(id) >= 3 ? 'done' : undefined), 120_000, 'echo permission or end');
if (echo !== 'done') {
  await mgr.answer(id, echo.id, { kind: 'permission', decision: 'always' });
  ok(rules.list().some((r) => r.rule === 'Bash(echo hi)'), 'always saved the exact rule');
}
await waitFor(() => turns(id) >= 3, 120_000, 'turn 3');
ok(/hi/i.test(mgr.view(id)!.summary.lastText ?? ''), `the plan was built (${mgr.view(id)!.summary.lastText})`);

await mgr.send(id, 'Run `echo hi` with Bash again and reply with its output.', 'now');
await waitFor(() => turns(id) >= 4, 120_000, 'turn 4');
ok(!mgr.view(id)!.items.some((i) => i.kind === 'ask' && i.status === 'waiting'), 'the saved rule let the same command pass without asking');

await mgr.send(id, 'Call EnterPlanMode, plan one step ("create plan-ok.txt with the text ok"), then call ExitPlanMode. If approved, use the Write tool to create plan-ok.txt and reply DONE.', 'now');
const plan2 = await nextAsk(id, 'plan');
await mgr.answer(id, plan2.id, { kind: 'plan', decision: 'build-accept' });
await waitFor(() => turns(id) >= 5 || mgr.view(id)!.summary.asks.length > 0, 120_000, 'turn 5');
ok(mgr.view(id)!.summary.asks.length === 0, 'after «Construir y aceptar» the Write did not ask');
ok(await access(join(repo, 'plan-ok.txt')).then(() => true, () => false), 'the plan wrote its file');
ok(mgr.view(id)!.summary.permissionMode === 'acceptEdits', 'the mode stayed «accept edits»');

await mgr.close(id);
await mgr.flush();
await rules.flush();
log('total cost (list price)', mgr.view(id)!.summary.totalCostUsd.toFixed(4));
console.log('SMOKE ASKS OK');
