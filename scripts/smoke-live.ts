/**
 * Live smoke test of the basic session engine with the real Agent SDK (spec 10). Run by hand, never in CI:
 *   node scripts/smoke-live.ts <empty scratch folder>
 * It creates a throwaway git repo there and a Battuta home next to it, uses haiku with low effort,
 * and never touches anything outside that folder.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { SessionManager } from '../src/core/sessions.ts';
import { SdkEngine } from '../src/engine/sdk-engine.ts';
import { resolveClaude } from '../src/system/claude-cli.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';

const root = process.argv[2];
if (!root) throw new Error('usage: node scripts/smoke-live.ts <scratch folder>');
const repo = join(root, 'repo');
const home = join(root, 'home');
await mkdir(repo, { recursive: true });
await writeFile(join(repo, 'README.md'), '# Throwaway repo\n');
await writeFile(join(repo, 'notes.txt'), 'hello\n');
execFileSync('git', ['init', '-q'], { cwd: repo });

const t0 = Date.now();
const log = (...a: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}]`, ...a);
const events: { type: string; data: any }[] = [];
type Published = { sessionId: string; event: { type: string } };
const mgr = new SessionManager({
  engine: new SdkEngine(), home, rules: new PermissionRules(home), notify: (n) => log('NOTIFY', n.body), env: process.env, claudePath: (await resolveClaude(process.env)).path ?? undefined, appVersion: 'smoke',
  publish: (type, raw) => {
    const data = raw as Published;
    events.push({ type, data });
    if (type === 'chat' && data.event.type !== 'text-delta') log('chat', data.event.type, JSON.stringify(data.event).slice(0, 140));
  },
  // The session is created in bypass mode: do not let the setting downgrade it to Manual.
  newId: randomUUID, t: makeT('en'), allowBypass: () => true,
});
await mgr.load();

const results = (id: string) => mgr.view(id)!.items.filter((i) => i.kind === 'turn').length;
async function waitFor(pred: () => boolean, ms: number, what: string) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return; await new Promise((r) => setTimeout(r, 250)); }
  throw new Error(`timeout: ${what}`);
}

const id = await mgr.create({ cwd: repo, permissionMode: 'bypassPermissions', model: 'haiku', effort: 'low', text: 'Use the Bash tool to run `ls`, then reply with just the file names, comma separated.' });
await waitFor(() => results(id) >= 1, 120_000, 'first turn');
log('TURN 1 ok:', mgr.view(id)!.summary.lastText, 'cost', mgr.view(id)!.summary.lastTurnCostUsd);
assertTrue(events.some((e) => e.type === 'chat' && e.data.event.type === 'text-delta'), 'streamed text deltas');
assertTrue(mgr.view(id)!.items.some((i) => i.kind === 'tool' && i.name === 'Bash' && !i.running && i.result), 'Bash card with result');

await mgr.send(id, 'Use Bash to run `python3 -c "import time; time.sleep(8)"`, then reply DONE.', 'now');
await waitFor(() => mgr.view(id)!.items.some((i) => i.kind === 'tool' && i.running), 60_000, 'sleep tool running');
await mgr.send(id, 'Also add the word BANANA at the end of your reply.', 'now');
// The CLI may fold it into the running turn (SDK test 3) or answer it in the next one; either way it must arrive.
const banana = () => mgr.view(id)!.items.some((i) => i.kind === 'assistant' && /BANANA/i.test(i.text));
await waitFor(banana, 120_000, 'answer to the mid-turn message');
await waitFor(() => mgr.view(id)!.summary.state === 'idle', 60_000, 'idle after the mid-turn message');
log('TURN 2 (mid-turn message):', mgr.view(id)!.summary.lastText, '· turns so far', results(id));
assertTrue(banana(), 'the message written mid-turn reached Claude');
const before = results(id);

await mgr.send(id, 'Use Bash to run `python3 -c "import time; time.sleep(30)"`, then reply LATE.', 'now');
await waitFor(() => mgr.view(id)!.items.some((i) => i.kind === 'tool' && i.running), 60_000, 'long tool running');
await mgr.send(id, 'This waits until the end.', 'after');
await mgr.interrupt(id);
await waitFor(() => results(id) > before, 60_000, 'interrupted turn');
await new Promise((r) => setTimeout(r, 1500));
const q = mgr.view(id)!.summary.queue;
log('AFTER STOP queue:', JSON.stringify(q));
assertTrue(q.length === 1 && q[0]!.held, 'queue held after stopping');
await mgr.discardQueued(id, q[0]!.id);

await mgr.setModel(id, 'haiku');
await mgr.close(id);
await mgr.flush();
const s = mgr.view(id)!.summary;
log('CLOSED. state', s.state, 'total cost (list price)', s.totalCostUsd.toFixed(4));
console.log('SMOKE OK');

function assertTrue(ok: boolean, what: string) {
  if (!ok) { console.error('FAIL:', what); process.exit(1); }
  log('✓', what);
}
