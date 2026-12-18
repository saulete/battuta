/**
 * Live smoke test of the lifecycle (close, resume, hibernate, orderly shutdown, a real orphan). By hand:
 *   node scripts/smoke-live-lifecycle.ts <empty scratch folder>
 * Throwaway repo, haiku, low effort, bypass mode inside that repo only.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { SessionManager } from '../src/core/sessions.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { SdkEngine } from '../src/engine/sdk-engine.ts';
import { resolveClaude } from '../src/system/claude-cli.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { terminate } from '../src/system/process.ts';
import { resolvePaths } from '../src/system/paths.ts';
import { makeT } from '../src/shared/i18n/t.ts';

const [root, mode] = process.argv.slice(2);
if (!root) throw new Error('usage: node scripts/smoke-live-lifecycle.ts <scratch folder>');
const repo = join(root, 'repo');
const home = join(root, 'home');
const reader = localConversationReader(resolvePaths(process.env).claudeHome);
const t0 = Date.now();
const log = (...a: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}]`, ...a);
const make = async () => {
  const rules = new PermissionRules(home);
  await rules.load();
  const m = new SessionManager({
    engine: new SdkEngine(), home, rules, notify: () => {}, env: process.env, claudePath: (await resolveClaude(process.env)).path ?? undefined, appVersion: 'smoke',
    // The session is created in bypass mode: do not let the setting downgrade it to Manual.
    publish: () => {}, newId: randomUUID, t: makeT('en'), allowBypass: () => true, registry: () => reader.registry(), terminate, hibernate: { idleMs: 0, maxLive: 8 },
  });
  await m.load();
  return m;
};
async function waitFor<T>(get: () => T | undefined | false | Promise<T | undefined | false>, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await get(); if (v) return v; await new Promise((r) => setTimeout(r, 300)); }
  throw new Error(`timeout: ${what}`);
}
function ok(cond: boolean, what: string) { if (!cond) { console.error('FAIL:', what); process.exit(1); } log('✓', what); }
const turns = (m: SessionManager, id: string) => m.view(id)!.items.filter((i) => i.kind === 'turn').length;

if (mode === 'child') {
  // Starts a long turn and is then killed without closing anything: its claude becomes an orphan.
  const m = await make();
  const id = await m.create({ cwd: repo, permissionMode: 'bypassPermissions', model: 'haiku', effort: 'low', text: 'Run `python3 -c "import time; time.sleep(25)"` with Bash, then reply ORPHAN-DONE.' });
  await waitFor(() => m.view(id)!.items.some((i) => i.kind === 'tool' && i.running), 120_000, 'tool running');
  await m.flush();
  console.log(`READY ${id}`);
  await new Promise(() => {});
}

await mkdir(repo, { recursive: true });
await writeFile(join(repo, 'README.md'), '# Throwaway repo\n');
execFileSync('git', ['init', '-q'], { cwd: repo });

let m = await make();
const id = await m.create({ cwd: repo, permissionMode: 'bypassPermissions', model: 'haiku', effort: 'low', text: 'Remember the word KIWI. Reply only OK.' });
await waitFor(() => turns(m, id) >= 1, 120_000, 'turn 1');
await m.close(id);
ok(m.view(id)!.summary.status === 'closed', 'closed');
await m.send(id, 'Which word did I ask you to remember? Reply with only that word.', 'now');
await waitFor(() => turns(m, id) >= 2, 120_000, 'turn 2');
ok(/kiwi/i.test(m.view(id)!.summary.lastText ?? ''), `writing to a closed session resumed it with its memory (${m.view(id)!.summary.lastText})`);

await m.hibernateIdle();
ok(m.view(id)!.summary.state === 'dormant', 'hibernated when idle');
await m.send(id, 'Reply with the word again.', 'now');
await waitFor(() => turns(m, id) >= 3, 120_000, 'turn 3');
ok(/kiwi/i.test(m.view(id)!.summary.lastText ?? ''), 'resumed from hibernation with its memory');

await m.send(id, 'Run `python3 -c "import time; time.sleep(30)"` with Bash, then reply LATE.', 'now');
await waitFor(() => m.view(id)!.items.some((i) => i.kind === 'tool' && i.running), 60_000, 'long tool');
await m.shutdown(8000);
await new Promise((r) => setTimeout(r, 1500));
const left = (await reader.registry()).filter((r) => r.alive && r.sessionId === id);
ok(left.length === 0, 'an orderly shutdown leaves no process behind');
m = await make();
ok(m.view(id)!.summary.interrupted?.includes('sleep(30)') === true, 'the cut turn is offered for «Reenviar»');

// A real orphan: kill a Battuta mid-turn with SIGKILL, so it cannot close its session.
const child = spawn(process.execPath, [process.argv[1]!, root, 'child'], { stdio: ['ignore', 'pipe', 'inherit'] });
const orphanId = await new Promise<string>((resolve, reject) => {
  let out = '';
  child.stdout.on('data', (d) => { out += d; const mm = out.match(/READY (\S+)/); if (mm) resolve(mm[1]!); });
  child.on('exit', () => reject(new Error('child ended early')));
});
child.kill('SIGKILL');
await new Promise((r) => setTimeout(r, 1500));
m = await make();
ok(m.view(orphanId)!.summary.state === 'orphan', `the surviving process is detected as an orphan (pid ${m.view(orphanId)!.summary.orphanPid})`);
let refused = false;
await m.send(orphanId, 'hello', 'now').catch((e) => { refused = /orphan/.test(String(e)); });
ok(refused, 'writing to it is refused while the orphan runs (one conversation, one process)');
await m.stopOrphan(orphanId);
await waitFor(async () => { await m.checkOrphans(); return m.view(orphanId)!.summary.state !== 'orphan'; }, 20_000, 'orphan gone');
ok(true, '«Pararlo» ended the orphan');
await m.send(orphanId, 'Reply only RESUMED.', 'now');
await waitFor(() => turns(m, orphanId) >= 1, 120_000, 'resumed turn');
ok(/resumed/i.test(m.view(orphanId)!.summary.lastText ?? ''), 'resumed after the orphan, same id');

await m.close(id);
await m.close(orphanId);
await m.flush();
const cost = m.view(id)!.summary.totalCostUsd + m.view(orphanId)!.summary.totalCostUsd;
log('total cost (list price, partial)', cost.toFixed(4));
console.log('SMOKE LIFECYCLE OK');
process.exit(0);
