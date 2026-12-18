/**
 * Live smoke test of Remote Control and the cloud routines, by hand only, with haiku in a throwaway folder:
 *   node scripts/smoke-live-remote-cloud.ts <empty scratch folder>
 * 1. Remote Control: turned on for a throwaway session (a link to claude.ai comes back), then off.
 * 2. Cloud routines: the hidden service session lists them (read only; nothing is changed).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { SessionManager } from '../src/core/sessions.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { CloudRoutines } from '../src/core/cloud.ts';
import { SdkEngine } from '../src/engine/sdk-engine.ts';
import { resolveClaude, childEnv } from '../src/system/claude-cli.ts';
import { makeT } from '../src/shared/i18n/t.ts';

const root = process.argv[2];
if (!root) throw new Error('usage: node scripts/smoke-live-remote-cloud.ts <scratch folder>');
const work = join(root, 'work');
const home = join(root, 'home');
await mkdir(work, { recursive: true });
await writeFile(join(work, 'README.md'), '# Throwaway folder\n');
function ok(c: boolean, what: string) { if (!c) { console.error('FAIL:', what); process.exit(1); } console.log('✓', what); }
const until = async (f: () => boolean, s = 120) => { for (let i = 0; i < s * 2 && !f(); i++) await new Promise((r) => setTimeout(r, 500)); return f(); };
const engine = new SdkEngine();
const claudePath = (await resolveClaude(process.env)).path ?? undefined;

const mgr = new SessionManager({
  engine, home, rules: new PermissionRules(home), notify: () => {}, env: process.env, claudePath, appVersion: 'smoke',
  newId: randomUUID, t: makeT('en'), publish: () => {},
});
await mgr.load();
const id = await mgr.create({ cwd: work, permissionMode: 'default', model: 'haiku', effort: 'low', text: 'Reply only with the word ready.' });
ok(await until(() => mgr.view(id)!.items.some((x) => x.kind === 'turn')), 'the session answered');
const url = await mgr.remoteControl(id, true);
ok(typeof url === 'string' && url.startsWith('https://claude.ai/'), `Remote Control on: ${url}`);
ok(mgr.view(id)!.summary.remoteUrl === url, 'the summary carries the link');
ok((await mgr.remoteControl(id, false)) === null && mgr.view(id)!.summary.remoteUrl === null, 'Remote Control off');
await mgr.close(id);

const cloud = new CloudRoutines({ engine, home, env: childEnv(process.env, 'smoke'), claudePath: claudePath ?? undefined, newId: randomUUID, publish: () => {} });
await cloud.load();
await cloud.refresh();
const v = cloud.view();
ok(v.at !== null, `the service session listed the cloud routines (${v.routines.length})`);
ok(cloud.lastGuarded === 1, `the call went through Battuta's permission check, once (${cloud.lastGuarded})`);
await mgr.flush();
console.log('SMOKE REMOTE+CLOUD OK');
process.exit(0);
