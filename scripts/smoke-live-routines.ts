/**
 * Live smoke test of routines: a session proposes a routine with Battuta's tool (an MCP server inside
 * Battuta), the routine is created and run once as a session of its own; and a session's own
 * scheduled task (CronCreate) is read from the Stop hook. By hand only, with haiku:
 *   node scripts/smoke-live-routines.ts <empty scratch folder>
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { SessionManager } from '../src/core/sessions.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { Routines, DraftSchema } from '../src/core/routines.ts';
import { SdkEngine } from '../src/engine/sdk-engine.ts';
import { resolveClaude } from '../src/system/claude-cli.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { SessionSummary } from '../src/shared/api.ts';

const root = process.argv[2];
if (!root) throw new Error('usage: node scripts/smoke-live-routines.ts <scratch folder>');
const work = join(root, 'work');
const home = join(root, 'home');
await mkdir(work, { recursive: true });
await writeFile(join(work, 'README.md'), '# Throwaway folder\n');

const log = (...a: unknown[]) => console.log(...a);
function ok(c: boolean, what: string) { if (!c) { console.error('FAIL:', what); process.exit(1); } log('✓', what); }
const until = async (f: () => boolean, s = 120) => { for (let i = 0; i < s * 2 && !f(); i++) await new Promise((r) => setTimeout(r, 500)); return f(); };

let mgr: SessionManager;
const routines = new Routines({
  home, publish: () => {},
  runAi: (r) => mgr.create({ cwd: r.projectPath, text: r.prompt!, permissionMode: 'default', model: 'haiku', effort: 'low', routineId: r.id, name: `${r.name} run` }),
  runScript: async () => ({ exitCode: 0, logPath: '', durationMs: 0 }),
  send: (sid, text) => mgr.send(sid, text, 'now').then(() => {}),
});
await routines.load();
mgr = new SessionManager({
  engine: new SdkEngine(), home, rules: new PermissionRules(home), notify: () => {}, env: process.env, claudePath: (await resolveClaude(process.env)).path ?? undefined, appVersion: 'smoke',
  newId: randomUUID, t: makeT('en'),
  publish: (type, data) => {
    if (type !== 'session') return;
    const s = data as SessionSummary;
    if (s.routineId) void routines.onSession(s.id, { asks: s.asks.length, finished: (s.state === 'idle' || s.state === 'dormant') && s.lastTurnOk !== null, ok: s.lastTurnOk, unseen: s.unseen });
  },
  tools: (sessionId) => [{
    name: 'propose_routine', description: 'Proposes a routine to the user in Battuta; nothing is created by this call. `schedule` is a five-field cron in local time.',
    shape: DraftSchema.shape,
    run: async (args) => { const p = await routines.propose(sessionId, work, args); return typeof p === 'string' ? `Invalid: ${p}` : 'The proposal is in front of the user.'; },
  }],
});
await mgr.load();

const a = await mgr.create({ cwd: work, permissionMode: 'default', model: 'haiku', effort: 'low', text: 'Call the propose_routine tool (Battuta MCP server) exactly once with: name "smoke-check", kind "ai", schedule "0 9 * * *", prompt "Reply with only the word OK". Then answer "proposed" and nothing else.' });
ok(await until(() => mgr.view(a)!.items.some((x) => x.kind === 'turn')), 'the proposing session finished its turn');
const v = routines.view();
ok(v.proposals.length === 1 && v.proposals[0]!.draft.schedule === '0 9 * * *', `the proposal arrived through the tool (${JSON.stringify(v.proposals[0]?.draft)})`);
ok(mgr.view(a)!.summary.asks.length === 0, 'Battuta’s own tool needed no permission');
const r = await routines.accept(v.proposals[0]!.id);
ok(routines.view().routines.length === 1, 'accepted: one routine');
const run = await routines.runNow(r.id);
ok(!!run.sessionId, 'the run is a session');
ok(await until(() => routines.view().routines[0]!.runs.at(-1)!.status !== 'running'), 'the run finished');
ok(routines.view().routines[0]!.runs.at(-1)!.status === 'ok', `the run went fine (${routines.view().routines[0]!.runs.at(-1)!.status})`);
ok(mgr.view(run.sessionId!)!.summary.origin === 'routine', 'its session hangs from the routine');

const c = await mgr.create({ cwd: work, permissionMode: 'default', model: 'haiku', effort: 'low', text: 'Use the CronCreate tool to schedule a recurring task with cron "*/30 * * * *" and prompt "say hi". Then answer "scheduled".' });
await until(() => mgr.view(c)!.items.some((x) => x.kind === 'turn'));
const s = mgr.view(c)!.summary;
if (s.crons.length) log('✓ in-session task read from the Stop hook:', JSON.stringify(s.crons));
else log('· no in-session task reported (the model may not have used CronCreate):', s.asks.map((x) => x.toolName).join(',') || 'no asks');
for (const id of [a, run.sessionId!, c]) await mgr.close(id).catch(() => {});
await mgr.flush();
await routines.flush();
console.log('SMOKE ROUTINES OK');
process.exit(0);
