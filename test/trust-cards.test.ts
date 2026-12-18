import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { SessionManager } from '../src/core/sessions.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { Access } from '../src/core/access.ts';
import { FakeEngine, type FakeStep } from '../src/engine/fake.ts';
import type { EngineTraits } from '../src/engine/engine.ts';
import { readSources, type Approvals, type Asked } from '../src/core/pages/sources/index.ts';
import { pageApprovals, pageScripts } from '../src/wiring/page-sources.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Confiar en lo que hago en mi ordenador» on the real cards (spec 6): a page's new sources, a
 * session's permissions with Claude Code and with OpenCode, and what still asks: deleting outside
 * its folder, a push to the main branch, a key, a project held without the web. Off, everything asks as before.
 */

const OPENCODE_TRAITS: EngineTraits = { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: 'battuta_', modelRefs: true, projectSettings: false, providerEnv: false };

async function manager(dir: string, access: Access, engines: { claude: FakeEngine; opencode?: FakeEngine }, o: { heldNoWeb?: boolean } = {}) {
  const rules = new PermissionRules(dir);
  await rules.load();
  let n = 0;
  const m = new SessionManager({
    engine: engines.claude, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-0000000000${String(++n).padStart(2, '0')}`, t: makeT('es'), assistantOn: () => true,
    assistantLaunch: async () => ({ env: {} }), ...(engines.opencode ? { engines: { opencode: engines.opencode } } : {}),
    trusted: (id, what) => access.trusted({ kind: 'session', id, for: access.actor().id }, what),
    ...(o.heldNoWeb ? { projectLimits: async () => ({ web: false, models: null }) } : {}),
  });
  await m.load();
  return m;
}

const answered = (e: FakeEngine, id: string) => e.sessions.find((s) => s.opts.sessionId === id)?.answers ?? [];
const behaviors = (e: FakeEngine, id: string) => answered(e, id).map((a) => (a as { behavior?: string }).behavior);

test('on: a session in the normal mode writes and runs in its folder with no card, with Claude Code and OpenCode; deleting outside, a push to main and a send still ask', async () => {
  const { dir: raw, cleanup } = await tempDir();
  const dir = await realpath(raw);
  const access = new Access(join(dir, 'access.json'), 'ana');
  await access.load();
  await access.setTrust(true);
  const noted: string[] = [];
  access.onTrusted = (who, said) => noted.push(`${who.id} ${said}`);
  const steps: FakeStep[] = [
    { permission: { toolName: 'Write', input: { file_path: join(dir, 'notas.md'), content: 'hola' } } },
    { permission: { toolName: 'Bash', input: { command: 'npm test && rm -rf build' } } },
    { permission: { toolName: 'Bash', input: { command: 'rm -rf /tmp/fuera-de-la-carpeta' } } },
    { permission: { toolName: 'Bash', input: { command: 'git push origin main' } } },
    { permission: { toolName: 'Bash', input: { command: 'sendmail ana@example.com < carta.txt' } } },
    { permission: { toolName: 'Write', input: { file_path: '/etc/battuta-fuera.txt', content: 'x' } } },
  ];
  const claude = new FakeEngine({ turns: { go: steps } });
  const opencode = Object.assign(new FakeEngine({
    turns: {
      go: [
        { permission: { toolName: 'write', input: { filePath: join(dir, 'b.md') }, toolCall: { kind: 'edit', title: 'write', locations: [{ path: join(dir, 'b.md') }] } } },
        { permission: { toolName: 'bash', input: { command: 'gh pr merge 3' }, toolCall: { kind: 'execute', title: 'bash', detail: { command: 'gh pr merge 3' } } } },
      ],
    },
  }), { traits: OPENCODE_TRAITS });
  const m = await manager(dir, access, { claude, opencode });
  try {
    const id = await m.createWaiting({ cwd: dir, permissionMode: 'default', name: 'Claude' });
    await m.send(id, 'go', 'now');
    const asked: string[] = [];
    for (let i = 0; i < 4; i++) {
      await until(() => (m.view(id)?.summary.asks.length ?? 0) > 0, `card ${i + 1}`);
      const card = m.view(id)!.summary.asks[0]!;
      asked.push(String(card.toolCall?.detail?.command ?? card.toolCall?.locations?.[0]?.path));
      await m.answer(id, card.id, { kind: 'permission', decision: 'deny' });
    }
    await until(() => answered(claude, id).length === 6, 'every call answered');
    assert.deepEqual(asked, ['rm -rf /tmp/fuera-de-la-carpeta', 'git push origin main', 'sendmail ana@example.com < carta.txt', '/etc/battuta-fuera.txt']);
    assert.deepEqual(behaviors(claude, id), ['allow', 'allow', 'deny', 'deny', 'deny', 'deny']);
    assert.equal(noted.length, 2, 'what passed is written down');
    assert.match(noted[0]!, /notas\.md/);

    const oc = await m.createWaiting({ cwd: dir, permissionMode: 'default', assistant: 'opencode', name: 'OpenCode' });
    await m.send(oc, 'go', 'now');
    await until(() => (m.view(oc)?.summary.asks.length ?? 0) > 0, 'the merge asks');
    assert.equal(m.view(oc)!.summary.asks[0]!.toolCall?.detail?.command, 'gh pr merge 3', 'the write passed, the merge asks');
    await m.answer(oc, m.view(oc)!.summary.asks[0]!.id, { kind: 'permission', decision: 'deny' });
    await until(() => answered(opencode, oc).length === 2, 'both answered');
    assert.deepEqual(behaviors(opencode, oc), ['allow', 'deny']);
  } finally {
    await m.shutdown(0);
    await cleanup();
  }
});

test('off: the same write asks as today; plan mode never lets a change through; a project held without the web stays without it', async () => {
  const { dir: raw, cleanup } = await tempDir();
  const dir = await realpath(raw);
  const access = new Access(join(dir, 'access.json'), 'ana');
  await access.load();
  const claude = new FakeEngine({
    turns: {
      write: [{ permission: { toolName: 'Write', input: { file_path: join(dir, 'notas.md'), content: 'hola' } } }],
      fetch: [{ permission: { toolName: 'WebFetch', input: { url: 'https://example.com', prompt: 'lee' } } }],
    },
  });
  const m = await manager(dir, access, { claude });
  try {
    const off = await m.createWaiting({ cwd: dir, permissionMode: 'default', name: 'Apagado' });
    await m.send(off, 'write', 'now');
    await until(() => (m.view(off)?.summary.asks.length ?? 0) > 0, 'off: it asks');
    await m.answer(off, m.view(off)!.summary.asks[0]!.id, { kind: 'permission', decision: 'deny' });

    await access.setTrust(true);
    const plan = await m.createWaiting({ cwd: dir, permissionMode: 'plan', name: 'Plan' });
    await m.send(plan, 'write', 'now');
    await until(() => (m.view(plan)?.summary.asks.length ?? 0) > 0, 'plan mode: a change asks');
    await m.answer(plan, m.view(plan)!.summary.asks[0]!.id, { kind: 'permission', decision: 'deny' });
  } finally {
    await m.shutdown(0);
  }
  const heldManager = await manager(dir, access, { claude }, { heldNoWeb: true });
  try {
    const c = await heldManager.createWaiting({ cwd: dir, permissionMode: 'default', name: 'Proyecto retenido' });
    await heldManager.send(c, 'fetch', 'now');
    await until(() => answered(claude, c).length === 1, 'the fetch answered');
    assert.deepEqual(behaviors(claude, c), ['deny'], 'a project held without the web: refused, trust or not');
    assert.deepEqual(heldManager.view(c)!.summary.asks, []);
  } finally {
    await heldManager.shutdown(0);
    await cleanup();
  }
});

test('on: a page with five new sources shows no card and keeps no approval; a source that is given a key still asks', async () => {
  const { dir: raw, cleanup } = await tempDir('trust-page-');
  const dir = await realpath(raw);
  try {
    await mkdir(join(dir, 'scripts'), { recursive: true });
    const subs = ['visitas', 'clics', 'paginas', 'consultas', 'fuentes'];
    for (const s of subs) await writeFile(join(dir, 'scripts', `${s}.mjs`), `console.log(JSON.stringify({ rows: [{ n: ${s.length} }] }));\n`);
    const page = (more: Record<string, unknown>[] = []) => ({
      template: 'panel', sources: [...subs.map((s) => ({ id: s, kind: 'script', label: s, says: `Lee ${s}.`, run: { command: ['node', `scripts/${s}.mjs`] }, rows: { at: 'rows' } })), ...more],
    });
    const access = new Access(join(dir, 'access.json'), 'ana');
    await access.load();
    const cards: Asked[][] = [];
    const approvals = pageApprovals({ access, who: { kind: 'session', id: 's1', for: 'ana' }, card: async (asked) => { cards.push(asked); return 'deny'; } });
    const deps = (a: Approvals = approvals) => ({ forbidden: [], trashDir: join(dir, '.trash'), now: () => Date.UTC(2026, 11, 16), scripts: pageScripts({ secrets: null, env: async () => ({ PATH: process.env.PATH }) }), approvals: a });
    const W = { cwd: dir, projectPath: dir };

    // Off: one card for the five.
    await readSources(deps(), W, page());
    assert.equal(cards.length, 1);
    assert.equal(cards[0]!.length, 5);

    await access.setTrust(true);
    const r = await readSources(deps(), W, page(), {}, { force: true });
    assert.deepEqual(r.problems, {});
    assert.deepEqual(subs.map((s) => r.data.sources![s]!.rows), subs.map((s) => [[s.length]]));
    assert.equal(cards.length, 1, 'no new card');
    assert.equal(access.list().length, 0, 'trust is asked each time, never kept as an approval');

    const keyed = { id: 'clave', kind: 'script', label: 'Con clave', says: 'Lee con una clave.', run: { command: ['node', 'scripts/visitas.mjs'], env: { G_KEY: '{{secret:google}}' } }, rows: { at: 'rows' } };
    await readSources(deps(), W, page([keyed]), {}, { force: true });
    assert.equal(cards.length, 2, 'the source given a key asks');
    assert.deepEqual(cards[1]!.map((x) => x.id), ['scripts/visitas.mjs']);
  } finally { await cleanup(); }
});
