/**
 * Live smoke test of worktrees: a session in a new worktree, then closing it. By hand only:
 *   node scripts/smoke-live-worktree.ts <empty scratch folder>
 */
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { SessionManager } from '../src/core/sessions.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { Worktrees } from '../src/core/worktrees.ts';
import { SdkEngine } from '../src/engine/sdk-engine.ts';
import { resolveClaude } from '../src/system/claude-cli.ts';
import * as wt from '../src/system/worktrees.ts';
import { makeT } from '../src/shared/i18n/t.ts';

const root = process.argv[2];
if (!root) throw new Error('usage: node scripts/smoke-live-worktree.ts <scratch folder>');
const repo = join(root, 'repo');
const home = join(root, 'home');
await mkdir(repo, { recursive: true });
await writeFile(join(repo, 'README.md'), '# Throwaway repo\n');
const g = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd: repo });
g('init', '-q', '-b', 'main'); g('add', '-A'); g('commit', '-q', '-m', 'init');

const log = (...a: unknown[]) => console.log(...a);
function ok(c: boolean, what: string) { if (!c) { console.error('FAIL:', what); process.exit(1); } log('✓', what); }
const worktrees = new Worktrees({ home, busy: () => false });
await worktrees.load();
let closedResult = '';
const rules = new PermissionRules(home);
const mgr = new SessionManager({
  engine: new SdkEngine(), home, rules, notify: () => {}, env: process.env, claudePath: (await resolveClaude(process.env)).path ?? undefined, appVersion: 'smoke',
  publish: () => {}, newId: randomUUID, t: makeT('en'),
  onClosed: (r) => { if (r.cwd !== r.projectPath) void worktrees.onSessionClosed(r.projectPath, r.cwd).then((x) => { closedResult = x; }); },
});
await mgr.load();
const id = await mgr.create({ cwd: repo, permissionMode: 'bypassPermissions', model: 'haiku', effort: 'low', text: 'Reply only with the current working directory, using pwd in Bash.', worktree: 'smoke-wt' });
for (let i = 0; i < 240 && !mgr.view(id)!.items.some((x) => x.kind === 'turn'); i++) await new Promise((r) => setTimeout(r, 500));
const cwd = mgr.view(id)!.summary.cwd;
ok(cwd.endsWith(join('.claude', 'worktrees', 'smoke-wt')), `the session works in its new worktree (${cwd})`);
ok((await wt.list(repo)).some((w) => w.path.endsWith('smoke-wt') && w.branch === 'worktree-smoke-wt'), 'git sees the worktree and its branch');
await mgr.close(id);
for (let i = 0; i < 40 && !closedResult; i++) await new Promise((r) => setTimeout(r, 250));
ok(closedResult === 'trashed', `closing it: clean and merged, so to the worktree trash (${closedResult})`);
ok((await wt.list(repo)).find((w) => w.path.endsWith('smoke-wt'))?.locked === false, 'its lock was removed');
ok(await stat(cwd).then(() => true, () => false), 'it stays in place until the 7 days pass');
await mgr.flush();
await worktrees.flush();
console.log('SMOKE WORKTREE OK');
process.exit(0);
