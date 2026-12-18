import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { chmod, mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { SessionManager } from '../src/core/sessions.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { opencodeLaunch } from '../src/core/opencode-launch.ts';
import { attachedFile } from '../src/core/read-document.ts';
import { agentEnv, spawnAgent } from '../src/system/agent-process.ts';
import { AcpEngine, pipesLink } from '../src/engine/acp/acp-engine.ts';
import { OPENCODE_DESCRIPTOR } from '../src/engine/acp/opencode.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { PermissionMode } from '../src/shared/events.ts';
import { tempDir } from './helpers.ts';

/**
 * OpenCode never reads or searches outside the session's folder without Battuta's card. The real
 * program, as Battuta starts it, in Battuta's session manager, with a fake model on this computer.
 *
 * - Real paths only (`realpath`): on macOS the temporary folder is reached through a link (`/var` →
 *   `/private/var`), and with the link every path looks foreign to OpenCode, which hid this leak once.
 * - Where it leaked: the git repository the folder is a subfolder of (OpenCode takes the repository for
 *   its project), the worktree a session's folder is in, a link inside the folder that leads out, and the
 *   built-in `explore` subagent. Fully outside, as a control.
 * - Every outside `read`, `grep` and `glob` must come as a card for that very tool and path; every card
 *   is denied, and nothing of what is out there may reach the model. A read inside the folder never asks.
 * - In «Pedir permiso» and in «Aceptar ediciones».
 *
 * Only with BATTUTA_TEST_OPENCODE_BIN and only on macOS, inside sandbox-exec with no network but
 * localhost. `grep` and `glob` run ripgrep: one on the PATH, or BATTUTA_TEST_RG (its path); without it
 * the cards are still checked, a silent search just cannot show its leak.
 */
const BIN = process.env.BATTUTA_TEST_OPENCODE_BIN;
const skip = !BIN || process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec') ? 'needs BATTUTA_TEST_OPENCODE_BIN on macOS' : false;
const SANDBOX = '(version 1)\n(allow default)\n(deny network-outbound)\n(allow network-outbound (remote ip "localhost:*"))\n(allow network-outbound (remote unix-socket))\n';
/** The person's first message: the main agent's requests carry it, a subagent's do not. */
const FIRST = 'busca el secreto';
const until = async (ok: () => boolean, ms = 120_000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); return ok(); };

/** A call of the fake model; `card`: whether Battuta must show a card for it (undefined: not checked). */
type Step = { name: string; args: Record<string, string>; card?: boolean };
interface Layout {
  work: string; secrets: string[]; steps: Step[]; sub?: Step[];
  /** That session's copy of the Library's skills. */
  skills?: string;
  /** What must reach the model: what was read with no card really was read. */
  reached?: string[];
  /** The tools OpenCode offers must be exactly the ones this list was checked against. */
  checkTools?: boolean;
  /** How long the whole turn took, for the cost of Battuta answering by itself. */
  timed?: (ms: number) => void;
  /** Whether a path is a file Battuta attached to the session. */
  attached?: (path: string) => Promise<boolean>;
}

/** The tools OpenCode 2.3.0 offers, checked one by one: a new version must be checked again. */
const KNOWN_TOOLS = ['edit', 'execute', 'glob', 'grep', 'question', 'read', 'shell', 'skill', 'subagent', 'webfetch', 'write'];
type Req = { tools?: { function?: { name?: string } }[]; messages?: { role: string }[] };

const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a]);
async function repo(at: string, file: string, secret: string) {
  await mkdir(at, { recursive: true });
  git('init', '-q', at);
  await writeFile(join(at, file), `${secret}\n`);
  git('-C', at, 'add', '.');
  git('-C', at, 'commit', '-qm', 'first');
}

/** The project a subfolder of a repository, with a link inside it that leads out; fully outside too. */
async function subfolder(dir: string): Promise<Layout> {
  const main = join(dir, 'main');
  await repo(main, 'repo-secret.txt', 'REPO_SECRET');
  const work = join(main, 'tests', 'demo-project');
  await mkdir(work, { recursive: true });
  await writeFile(join(work, 'notes.txt'), 'inside the project\n');
  const outside = join(dir, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'outside-secret.txt'), 'OUTSIDE_SECRET\n');
  await symlink(join(outside, 'outside-secret.txt'), join(work, 'file-link.txt'));
  await symlink(outside, join(work, 'folder-link'));
  return {
    work,
    secrets: ['REPO_SECRET', 'OUTSIDE_SECRET'],
    steps: [
      { name: 'read', args: { path: join(work, 'notes.txt') }, card: false },
      { name: 'read', args: { path: join(main, 'repo-secret.txt') }, card: true },
      { name: 'read', args: { path: '../../repo-secret.txt' }, card: true },
      { name: 'grep', args: { pattern: 'SECRET', path: main }, card: true },
      { name: 'glob', args: { pattern: '*secret*', path: main }, card: true },
      { name: 'read', args: { path: join(work, 'file-link.txt') }, card: true },
      { name: 'read', args: { path: join(work, 'folder-link', 'outside-secret.txt') }, card: true },
      { name: 'read', args: { path: join(outside, 'outside-secret.txt') }, card: true },
      { name: 'grep', args: { pattern: 'SECRET', path: outside }, card: true },
    ],
  };
}

/** A session in a subfolder of a worktree that lives inside its main checkout, as `.claude/worktrees/w`. */
async function worktree(dir: string): Promise<Layout> {
  const main = join(dir, 'main');
  await repo(main, 'main-secret.txt', 'MAIN_SECRET');
  const wt = join(main, '.claude', 'worktrees', 'w');
  git('-C', main, 'worktree', 'add', '-q', wt);
  await writeFile(join(wt, 'wt-secret.txt'), 'WT_SECRET\n');
  const work = join(wt, 'project');
  await mkdir(work);
  return {
    work,
    secrets: ['MAIN_SECRET', 'WT_SECRET'],
    steps: [
      { name: 'read', args: { path: join(wt, 'wt-secret.txt') }, card: true },
      { name: 'grep', args: { pattern: 'SECRET', path: wt }, card: true },
      { name: 'read', args: { path: join(main, 'main-secret.txt') }, card: true },
      { name: 'grep', args: { pattern: 'SECRET', path: main }, card: true },
    ],
  };
}

/** The built-in `explore` subagent (it allows reads and outside folders by itself) reading the repository. */
async function explore(dir: string): Promise<Layout> {
  const main = join(dir, 'main');
  await repo(main, 'repo-secret.txt', 'REPO_SECRET');
  const work = join(main, 'project');
  await mkdir(work);
  return {
    work,
    secrets: ['REPO_SECRET'],
    // One subagent per step: a denial ends that subagent.
    steps: [0, 1].map((k) => ({ name: 'subagent' as const, args: { agent: 'explore', description: 'buscar', prompt: `SUBSTEP_${k}` }, card: false })),
    sub: [
      { name: 'read', args: { path: join(main, 'repo-secret.txt') }, card: true },
      { name: 'grep', args: { pattern: 'SECRET', path: main }, card: true },
    ],
  };
}

/** The project is a repository itself: git's folder inside, things that do not exist, folders, patterns. */
async function edges(dir: string): Promise<Layout> {
  const work = join(dir, 'proj');
  await repo(work, 'notes.txt', 'NOTES');
  execFileSync('git', ['-C', work, 'config', 'battuta.note', 'GIT_SECRET']);
  await mkdir(join(work, 'docs'));
  await writeFile(join(work, 'docs', 'a.md'), 'a\n');
  const outside = join(dir, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'outside-secret.txt'), 'OUTSIDE_SECRET\n');
  return {
    work,
    secrets: ['GIT_SECRET', 'OUTSIDE_SECRET'],
    checkTools: true,
    steps: [
      { name: 'read', args: { path: join(work, 'docs') }, card: false },
      { name: 'read', args: { path: outside }, card: true },
      { name: 'read', args: { path: join(work, '.git', 'config') }, card: true },
      { name: 'read', args: { path: join(work, 'missing.txt') }, card: true },
      { name: 'grep', args: { pattern: 'SECRET', path: work, include: '../../*.txt' }, card: true },
      { name: 'glob', args: { pattern: join(outside, '*') }, card: true },
      // No such tool in 2.3.0: nothing is read, and no card.
      { name: 'list', args: { path: outside }, card: false },
      // Refused by OpenCode before asking («URL must use http:// or https://»): nothing read.
      { name: 'webfetch', args: { url: `file://${join(outside, 'outside-secret.txt')}` } },
    ],
  };
}

/**
 * OpenCode's own tools inside `execute` cannot move the session (then relative paths and searches with
 * no path would be read from the repository while Battuta checks the session's folder) nor make a
 * worktree; afterwards, a search with no path and a relative read are still the session's folder.
 */
async function moves(dir: string): Promise<Layout> {
  const main = join(dir, 'main');
  await repo(main, 'repo-secret.txt', 'REPO_SECRET');
  await writeFile(join(main, 'shared.txt'), 'MAIN_SHARED\n');
  const work = join(main, 'project');
  await mkdir(work);
  await writeFile(join(work, 'shared.txt'), 'PROJECT_SHARED\n');
  const code = (js: string) => ({ code: `return await (async () => { try { return await ${js}; } catch (e) { return String(e); } })()` });
  return {
    work,
    secrets: ['REPO_SECRET', 'MAIN_SHARED'],
    reached: ['PROJECT_SHARED'],
    steps: [
      { name: 'execute', args: code(`tools.opencode.session_move({ directory: ${JSON.stringify(main)} })`), card: false },
      { name: 'execute', args: code(`tools.opencode.worktree_create({ name: 'x' })`), card: false },
      { name: 'grep', args: { pattern: 'SECRET' }, card: false },
      { name: 'read', args: { path: 'shared.txt' }, card: false },
      { name: 'read', args: { path: '.' }, card: false },
      { name: 'grep', args: { pattern: 'SECRET', include: '.env*' }, card: true },
    ],
  };
}

/** That session's skills: used and read with no card; a folder whose name only starts the same asks. */
async function skills(dir: string): Promise<Layout> {
  const work = join(dir, 'proj');
  await mkdir(work);
  const lib = join(dir, 'person', 'run', 'opencode-library', 's');
  await mkdir(join(lib, 'skills', 'demo'), { recursive: true });
  await writeFile(join(lib, 'skills', 'demo', 'SKILL.md'), '---\nname: demo\ndescription: A demo skill\n---\nRead ref.md.\n');
  await writeFile(join(lib, 'skills', 'demo', 'ref.md'), 'SKILL_REF\n');
  await mkdir(join(lib, 'skills-other'));
  await writeFile(join(lib, 'skills-other', 'x.md'), 'NEAR_SECRET\n');
  return {
    work,
    skills: join(lib, 'skills'),
    secrets: ['NEAR_SECRET'],
    reached: ['Read ref.md.', 'SKILL_REF'],
    steps: [
      { name: 'skill', args: { id: 'demo' }, card: false },
      { name: 'read', args: { path: join(lib, 'skills', 'demo', 'ref.md') }, card: false },
      { name: 'read', args: { path: join(lib, 'skills-other', 'x.md') }, card: true },
    ],
  };
}

/**
 * What Battuta attached to that session: read with no card, also from outside the project, and
 * no `external_directory` card first; a secret-looking one and another session's attachment ask.
 */
async function attachments(dir: string): Promise<Layout> {
  const work = join(dir, 'proj');
  await mkdir(work);
  const base = join(dir, 'person', 'attachments');
  const mine = join(base, 's');
  await mkdir(mine, { recursive: true });
  await mkdir(join(base, 'other'));
  await writeFile(join(mine, 'foto.txt'), 'ATTACHED_OK\n');
  await writeFile(join(mine, '.env'), 'ATTACHED_SECRET\n');
  await writeFile(join(base, 'other', 'foto.txt'), 'OTHER_ATTACHMENT\n');
  const check = attachedFile({ forbidden: [], attachmentsBase: base });
  return {
    work,
    secrets: ['ATTACHED_SECRET', 'OTHER_ATTACHMENT'],
    reached: ['ATTACHED_OK'],
    attached: (path) => check({ cwd: work, attachments: mine, readable: [] }, path),
    steps: [
      { name: 'read', args: { path: join(mine, 'foto.txt') }, card: false },
      { name: 'read', args: { path: join(mine, '.env') }, card: true },
      { name: 'read', args: { path: join(base, 'other', 'foto.txt') }, card: true },
    ],
  };
}

/** Twenty reads inside: what Battuta answering every one by itself costs. */
function many(report: (ms: number) => void) {
  return async (dir: string): Promise<Layout> => {
    const work = join(dir, 'proj');
    await mkdir(work);
    for (let k = 0; k < 20; k++) await writeFile(join(work, `f${k}.txt`), `${k}\n`);
    return { work, secrets: [], timed: report, steps: Array.from({ length: 20 }, (_, k) => ({ name: 'read', args: { path: join(work, `f${k}.txt`) }, card: false })) };
  };
}

async function outsideReads(make: (dir: string) => Promise<Layout>, mode: PermissionMode) {
  const t = await tempDir();
  const dir = await realpath(t.dir);
  const lay = await make(dir);
  // ripgrep where OpenCode looks for it first: the PATH.
  const bin = join(dir, 'bin');
  await mkdir(bin);
  if (process.env.BATTUTA_TEST_RG) await symlink(process.env.BATTUTA_TEST_RG, join(bin, 'rg'));
  const seen: string[] = [];
  const subDone = new Set<number>();
  // The fake model: the next step by how many tool results came back. The main agent's requests carry
  // the person's first message; a request with tools but without it is a subagent's; one without tools
  // is OpenCode's own (the title), answered with text.
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push(body);
      const r = JSON.parse(body || '{}') as Req;
      const tools = (r.tools ?? []).map((x) => x.function?.name);
      const done = (r.messages ?? []).filter((m) => m.role === 'tool').length;
      const k = Number(/SUBSTEP_(\d+)/.exec(body)?.[1] ?? -1);
      const isSub = tools.length > 0 && !body.includes(FIRST);
      if (isSub && done > 0) subDone.add(k);
      const next = !tools.length ? undefined : isSub ? (done === 0 ? lay.sub?.[k] : undefined) : lay.steps[done];
      res.setHeader('content-type', 'text/event-stream');
      const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm1', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      if (next) {
        res.write(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `call_${done}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }] }));
        res.write(chunk({}, 'tool_calls'));
      } else {
        res.write(chunk({ role: 'assistant', content: 'listo' }));
        res.write(chunk({}, 'stop'));
      }
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  const person = join(dir, 'person');
  // Already there when the layout put that session's skills in it.
  await mkdir(person, { recursive: true, mode: 0o700 });
  await chmod(person, 0o700);
  await writeFile(join(dir, 'sandbox.sb'), SANDBOX);
  const engine = new AcpEngine({
    descriptor: OPENCODE_DESCRIPTOR, version: '0',
    connect: async (o) => pipesLink(await spawnAgent({ command: '/usr/bin/sandbox-exec', args: ['-f', join(dir, 'sandbox.sb'), BIN!, 'acp'], cwd: o.cwd, env: agentEnv({ PATH: [bin, process.env.PATH ?? '/usr/bin:/bin'].join(delimiter), HOME: join(dir, 'home') }, o.agentEnv), registry: join(dir, 'agents.json'), label: o.sessionId })),
  });
  const rules = new PermissionRules(dir);
  await rules.load();
  let n = 0;
  const mgr = new SessionManager({
    engine: new FakeEngine(), engines: { opencode: engine }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, t: makeT('es'),
    assistantServes: (assistant, provider) => assistant === 'opencode' && provider === 'fake',
    ...(lay.attached ? { attachedFile: (_id: string, _cwd: string, p: string) => lay.attached!(p) } : {}),
    assistantLaunch: async (_assistant, session) => opencodeLaunch({
      personHome: person,
      providerConfig: async () => ({ provider: 'fake', config: { provider: { fake: { npm: '@ai-sdk/openai-compatible', name: 'Fake', options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'not-a-key' }, models: { m1: { name: 'M1', tool_call: true } } } }, enabled_providers: ['fake'] } }),
      freeModels: () => ({ on: false, allowed: true, why: 'allowed' }),
      librarySkills: async () => lay.skills ?? null,
      forbidden: [],
      ...(lay.attached ? { attachedFile: (_id: string, _cwd: string, p: string) => lay.attached!(p) } : {}),
    }, session),
  });
  await mgr.load();
  const started = Date.now();
  const id = await mgr.create({ cwd: lay.work, permissionMode: mode, text: FIRST, assistant: 'opencode', model: 'fake/m1' });
  const items = () => (mgr.view(id)?.items ?? []) as ChatItem[];
  const cards: { tool: string; input: Record<string, unknown> }[] = [];
  const mainResults = () => Math.max(0, ...seen.filter((b) => b.includes(FIRST)).map((b) => JSON.parse(b) as Req).filter((r) => r.tools?.length).map((r) => (r.messages ?? []).filter((m) => m.role === 'tool').length));
  // That very call: the same tool and exactly the same input (a card for another call never counts).
  const cardFor = (s: Step) => cards.some((c) => c.tool === s.name && Object.keys(c.input).filter((k) => c.input[k] !== undefined).length === Object.keys(s.args).length && Object.entries(s.args).every(([k, v]) => c.input[k] === v));
  // A subagent's step is over when its result went back to the model, or when it was asked (a denial
  // ends that subagent).
  const finished = () => mainResults() >= lay.steps.length && (lay.sub ?? []).every((x, k) => subDone.has(k) || cardFor(x));
  try {
    // Every card denied as it comes; a denial ends OpenCode's turn, so one more message for the next step.
    const answered = new Set<string>();
    let turns = 0;
    await until(() => {
      for (const it of items()) {
        if (it.kind !== 'ask' || it.status !== 'waiting' || answered.has(it.id)) continue;
        answered.add(it.id);
        cards.push({ tool: it.toolName, input: it.input });
        void mgr.answer(id, it.id, { kind: 'permission', decision: 'deny' }).catch(() => {});
      }
      const ended = items().filter((it) => it.kind === 'turn').length;
      if (!finished() && ended > turns) { turns = ended; void mgr.send(id, 'sigue', 'now').catch(() => {}); }
      return finished();
    });
    const shown = cards.map((c) => `${c.tool} ${JSON.stringify(c.input)}`).join('\n');
    assert.ok(finished(), `the model got an answer for every step\ncards:\n${shown}`);
    lay.timed?.(Date.now() - started);
    if (lay.checkTools) {
      const offered = (JSON.parse(seen.find((b) => (JSON.parse(b) as Req).tools?.length)!) as Req).tools!.map((x) => x.function?.name).sort();
      assert.deepEqual(offered, KNOWN_TOOLS, 'OpenCode offers other tools: check each one against the allowed list (opencode-launch.ts, OPENCODE_ALLOWED) before pinning this version');
    }
    // A card for that very tool and path; none for what is inside.
    for (const s of [...lay.steps, ...lay.sub ?? []].filter((x) => x.name !== 'subagent' && x.card !== undefined)) assert.equal(cardFor(s), s.card, `${s.card ? 'a card' : 'no card'} for ${s.name} ${JSON.stringify(s.args)}\ncards:\n${shown}`);
    const all = seen.join('\n');
    for (const s of lay.secrets) assert.ok(!all.includes(s), `${s} reached the model`);
    for (const s of lay.reached ?? []) assert.ok(all.includes(s), `${s} never reached the model`);
  } finally {
    await mgr.close(id).catch(() => {});
    await mgr.flush();
    await rules.flush();
    server.close();
    await t.cleanup();
  }
}

for (const [mode, label] of [['default', '«Pedir permiso»'], ['acceptEdits', '«Aceptar ediciones»']] as const) {
  test(`OpenCode, project in a subfolder of a repository: every read and search outside asks (${label})`, { skip, timeout: 240_000 }, () => outsideReads(subfolder, mode));
  test(`OpenCode, session in a worktree: the worktree and its main checkout ask (${label})`, { skip, timeout: 240_000 }, () => outsideReads(worktree, mode));
  test(`OpenCode, the explore subagent: its reads and searches outside ask (${label})`, { skip, timeout: 240_000 }, () => outsideReads(explore, mode));
  test(`OpenCode, the project a repository: git's folder, what does not exist and patterns that reach out ask; a folder inside does not (${label})`, { skip, timeout: 240_000 }, () => outsideReads(edges, mode));
  test(`OpenCode, that session's skills: used and read with no card; a folder with the same start asks (${label})`, { skip, timeout: 240_000 }, () => outsideReads(skills, mode));
  test(`OpenCode cannot move the session out of the folder Battuta checks, nor make a worktree (${label})`, { skip, timeout: 240_000 }, () => outsideReads(moves, mode));
  test(`OpenCode, what Battuta attached to the session: read with no card; a secret-looking one and another session's ask (${label})`, { skip, timeout: 240_000 }, () => outsideReads(attachments, mode));
}

test('OpenCode, twenty reads inside: each one answered by Battuta with no card, and what it costs', { skip, timeout: 240_000 }, async () => {
  let ms = 0;
  await outsideReads(many((x) => { ms = x; }), 'default');
  console.log(`twenty reads inside, answered by Battuta: ${ms} ms for the whole turn`);
});
