import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { tempDir } from './helpers.ts';
import { Access } from '../src/core/access.ts';
import { readSources, type Approvals, type Asked, type ConnectorCalls, type WebCalls } from '../src/core/pages/sources/index.ts';
import { pageApprovals, pageKeys, pageScripts, pageSecretName, SCRIPT_KEYS } from '../src/wiring/page-sources.ts';
import type { Secrets } from '../src/system/secrets.ts';

/**
 * A page asks the person once (spec 6, «Páginas»): a panel of Analytics and Search Console made with
 * one program and five subcommands is one card and one approval; its arguments and its period change
 * without asking; a changed program asks once for all its sources; a session that could run it
 * approves it with no card; and the approvals kept before, one per call, still answer.
 */

let dir: string;
let cleanup: () => Promise<void>;
// By its bare name, as a recipe writes it: an interpreter of the closed list (program.ts), found in PATH.
const node = 'node';
const PROGRAM = 'const [sub, since] = process.argv.slice(2);\nconsole.log(JSON.stringify({ rows: [{ sub, since: since ?? "", n: 1 }] }));\n';
const SUBS = ['ga-dia', 'gsc-dia', 'ga-paginas', 'gsc-paginas', 'gsc-consultas'];
const NOW = Date.UTC(2026, 11, 15, 7);

before(async () => {
  ({ dir, cleanup } = await tempDir('page-once-'));
  await mkdir(join(dir, 'scripts'), { recursive: true });
  await writeFile(join(dir, 'scripts', 'estrella.mjs'), PROGRAM);
});
after(async () => { await cleanup(); });

const W = () => ({ cwd: dir, projectPath: dir });
const source = (sub: string, since = '30', more: Record<string, unknown> = {}) => ({
  id: sub, kind: 'script', label: sub, says: `Lee ${sub}.`, system: 'Google',
  run: { command: [node, 'scripts/estrella.mjs', sub, since] }, rows: { at: 'rows' }, ...more,
});
const panel = (since = '30') => ({ template: 'panel', time_zone: 'Europe/Madrid', sources: SUBS.map((x) => source(x, since)) });

function memory() {
  const m = new Map<string, string>();
  return { m, s: { kind: 'file', get: async (n: string) => m.get(n) ?? null, set: async (n: string, v: string) => { m.set(n, v); }, delete: async (n: string) => { m.delete(n); }, check: async () => ({ ok: true }) } as unknown as Secrets };
}

/** The person (or another, `who`) with their access.json, the cards they answer and what a session approved itself. */
async function person(o: { file?: string; who?: string; card?: 'allow' | 'deny'; canRun?: (command: string[]) => boolean | Promise<boolean>; path?: string } = {}) {
  const access = new Access(o.file ?? join(dir, `access-${Math.random().toString(36).slice(2)}.json`), o.who ?? 'p1');
  await access.load();
  const cards: Asked[][] = [];
  const own: Asked[] = [];
  const { m, s } = memory();
  const approvals = pageApprovals({
    access,
    card: async (asked) => { cards.push(asked); return o.card ?? 'allow'; },
    ...(o.canRun ? { session: { canRun: async (c: string[]) => o.canRun!(c), approved: (a: Asked) => { own.push(a); } } } : {}),
  });
  const deps = (a: Approvals = approvals) => ({ forbidden: [], trashDir: join(dir, '.trash'), now: () => NOW, scripts: pageScripts({ secrets: s, env: async () => ({ PATH: o.path ?? process.env.PATH }) }), approvals: a });
  const { card: _c, session: _s, ...noCard } = approvals;
  return { access, cards, own, keys: m, secrets: s, deps, opened: () => deps(noCard as Approvals) };
}

test('a panel of five sources of one program is one card and one approval; other arguments or another period ask nothing', async () => {
  const p = await person();
  const r = await readSources(p.deps(), W(), panel());
  assert.deepEqual(r.problems, {});
  assert.deepEqual(r.data.sources!['gsc-consultas']!.rows, [['gsc-consultas', 30, 1]]);
  assert.equal(p.cards.length, 1, 'one card');
  assert.equal(p.cards[0]!.length, 1, 'the program appears once');
  assert.deepEqual(p.cards[0]![0]!.sources.map((x) => x.label), SUBS, 'with what each source reads');
  assert.equal(p.cards[0]![0]!.tool, `${node} scripts/estrella.mjs`);
  assert.equal(p.cards[0]![0]!.anyArgs, true, 'code of the project: with any argument');
  assert.equal(p.access.list().length, 1, 'one approval');
  // The period changes, another subcommand comes: nothing is asked, also with nobody to ask.
  const later = await readSources(p.opened(), W(), { ...panel('{{today-30d}}'), sources: [...panel('{{today-30d}}').sources, source('ga-fuentes', '{{year_start}}')] }, {}, { force: true });
  assert.deepEqual(later.problems, {});
  assert.deepEqual(later.data.sources!['ga-dia']!.rows, [['ga-dia', '2026-11-15', 1]]);
  assert.equal(p.cards.length, 1);
  assert.equal(p.access.list().length, 1);
});

test('a changed program asks again, once for all its sources; a no stops them all', async () => {
  const p = await person();
  await readSources(p.deps(), W(), panel());
  await writeFile(join(dir, 'scripts', 'estrella.mjs'), `${PROGRAM}// changed\n`);
  try {
    const refresh = await readSources(p.opened(), W(), panel(), {}, { force: true });
    assert.deepEqual(Object.values(refresh.problems).map((x) => x.error), SUBS.map(() => 'not-approved'), 'opened later, it does not run');
    await readSources(p.deps(), W(), panel());
    assert.equal(p.cards.length, 2);
    assert.equal(p.cards[1]!.length, 1, 'one card, the program once, for its five sources');
    assert.equal(p.cards[1]![0]!.sources.length, 5);
    const no = await person({ card: 'deny' });
    const denied = await readSources(no.deps(), W(), panel());
    assert.deepEqual(Object.values(denied.problems).map((x) => x.error), SUBS.map(() => 'denied'));
    assert.equal(no.cards.length, 1);
  } finally {
    await writeFile(join(dir, 'scripts', 'estrella.mjs'), PROGRAM);
  }
});

test('a session that could run the program approves each command it could run, exact, with no card, and says so once in its Activity; one that could not shows the card', async () => {
  const ran: string[][] = [];
  const bypass = await person({ canRun: (c) => { ran.push(c); return true; } });
  const r = await readSources(bypass.deps(), W(), panel());
  assert.deepEqual(r.problems, {});
  assert.equal(bypass.cards.length, 0, 'no card');
  assert.equal(bypass.own.length, 1, 'said once in its Activity');
  assert.deepEqual(bypass.own[0]!.sources.map((x) => x.label), SUBS);
  assert.deepEqual(ran[0], [node, 'scripts/estrella.mjs', 'ga-dia', '30'], 'each command as it would run it');
  assert.deepEqual(bypass.access.list().map((g) => g.subject.tool).sort(), SUBS.map((x) => `${node} scripts/estrella.mjs ${x} 30`).sort(), 'each exact command, never any argument');
  // Another period: a new command, which a session in bypass could run too: still no card.
  await readSources(bypass.deps(), W(), panel('{{today-30d}}'));
  assert.equal(bypass.cards.length, 0);
  assert.equal(bypass.own.length, 2);
  // Opened later, by a routine: the exact commands approved run; another argument does not.
  const later = await readSources(bypass.opened(), W(), { template: 'panel', sources: [source('ga-dia', '{{today-30d}}'), source('ga-dia', '7', { id: 'otro' })] }, {}, { force: true });
  assert.deepEqual(Object.fromEntries(Object.entries(later.problems).map(([k, v]) => [k, v.error])), { otro: 'not-approved' });
  const plain = await person({ canRun: () => false });
  await readSources(plain.deps(), W(), panel());
  assert.equal(plain.cards.length, 1);
  assert.equal(plain.own.length, 0);
  // A program that gets a key the person keeps in Battuta: the session never had it, so the card.
  const keyed = await person({ canRun: () => true });
  await readSources(keyed.deps(), W(), { template: 'panel', sources: [source('ga-dia', '30', { run: { command: [node, 'scripts/estrella.mjs', 'ga-dia'], env: { G_KEY: '{{secret:google}}' } } })] });
  assert.equal(keyed.own.length, 0);
  assert.deepEqual(keyed.cards[0]![0]!.secrets, [{ name: 'google', kept: false }]);
});

test('approvals kept before, one per call, still answer: the ten of a panel become one, with their keys', async () => {
  const file = join(dir, 'access-old.json');
  const canonical = (v: unknown): unknown => (Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])])) : v);
  const print = (x: unknown) => createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex');
  const files = { 'scripts/estrella.mjs': createHash('sha256').update(PROGRAM).digest('hex') };
  const env = { G_KEY: '{{secret:google}}' };
  const key = pageSecretName('google', SCRIPT_KEYS);
  const grant = (id: string, kind: string, sid: string, tool: string, fingerprint: string, more: Record<string, unknown> = {}) => ({ id, actor: { kind: 'person', id: 'p1' }, subject: { kind, id: sid, tool }, actions: ['see'], decision: 'yes', project: dir, fingerprint, decidedBy: 'person', at: 1, ...more });
  // As an earlier Battuta wrote them: each call, with its arguments, approved on its own card.
  const old = SUBS.flatMap((sub) => ['30', '{{today-30d}}'].map((since) => {
    const command = [node, 'scripts/estrella.mjs', sub, since];
    return grant(`old-${sub}-${since}`, 'page-source-script', 'scripts/estrella.mjs', command.join(' '), print({ kind: 'script', run: { command, env }, files }), { keys: [key] });
  }));
  const stale = grant('stale', 'page-source-script', 'scripts/estrella.mjs', `${node} scripts/estrella.mjs ga-dia 7`, print({ kind: 'script', run: { command: [node, 'scripts/estrella.mjs', 'ga-dia', '7'], env }, files: { 'scripts/estrella.mjs': 'another content' } }));
  const call = { connector: 'analytics', tool: 'run_report', arguments: { property_id: '1' } };
  const tool = grant('old-tool', 'page-source', 'analytics', 'run_report', print({ kind: 'connector', call }));
  const web = grant('old-web', 'page-source-web', 'https://api.example.com', 'GET /v1/visits', 'any');
  const theirs = { ...grant('theirs', 'page-source', 'analytics', 'run_report', 'x'), actor: { kind: 'person', id: 'p2' } };
  await writeFile(file, JSON.stringify({ version: 1, grants: [...old, stale, tool, web, theirs] }));

  const p = await person({ file });
  p.keys.set(key, 'k-1');
  const withKey = (sub: string, since: string) => source(sub, since, { run: { command: [node, 'scripts/estrella.mjs', sub, since], env } });
  const connectors: ConnectorCalls = { describe: async () => ({ readOnly: true }), call: async () => ({ ok: true, text: '{"rows":[{"n":1}]}' }) };
  const webCalls: WebCalls = { fetch: async () => new Response('{"rows":[{"n":1}]}', { headers: { 'content-type': 'application/json' } }), allowPrivate: () => false, secret: async () => null, keyName: pageSecretName };
  const recipe = { template: 'panel', sources: [
    ...SUBS.map((sub) => withKey(sub, '{{today-90d}}')),
    { id: 'ga', kind: 'connector', label: 'GA', says: 'Lee GA.', call: { ...call, arguments: { property_id: '2' } }, rows: { at: 'rows' } },
    { id: 'visitas', kind: 'http', label: 'Visitas', says: 'Lee las visitas.', request: { url: 'https://api.example.com/v2/other' }, rows: { at: 'rows' } },
  ] };
  // Opened later, with nobody to ask: what was approved still reads, with arguments never approved before.
  const r = await readSources({ ...p.opened(), connectors, web: webCalls }, W(), recipe, {}, { force: true });
  assert.deepEqual(r.problems, {});
  const mine = p.access.list().filter((g) => g.actor.id === 'p1');
  const scripts = mine.filter((g) => g.subject.kind === 'page-source-script');
  assert.deepEqual(scripts.map((g) => g.id === 'stale' ? 'stale' : g.subject.tool).sort(), [`${node} scripts/estrella.mjs`, 'stale'], 'the ten became one; one of a program as it no longer is answers nothing and stays');
  assert.deepEqual(scripts.find((g) => g.id !== 'stale')!.keys, [key], 'with the key they named');
  assert.deepEqual(mine.filter((g) => g.subject.kind !== 'page-source-script').map((g) => `${g.subject.kind}:${g.subject.tool}`).sort(), ['page-source-web:GET', 'page-source:run_report']);
  assert.ok(p.access.list().some((g) => g.id === 'theirs'), 'another person\'s approval is theirs');
  // Taken away in Ajustes: asked again, and the key goes with it.
  const keys = pageKeys({ access: p.access, secrets: p.secrets });
  const one = scripts.find((g) => g.id !== 'stale')!;
  await keys.removed((await p.access.remove(one.id))!);
  assert.equal(p.keys.has(key), false, 'the key went with the last approval that named it');
  const again = await readSources(p.opened(), W(), { template: 'panel', sources: [withKey('ga-dia', '30')] }, {}, { force: true });
  assert.equal(again.problems['ga-dia']?.error, 'not-approved');
});

test('another person of the same core does not get the approvals of the first', async () => {
  const file = join(dir, 'access-shared.json');
  const ana = await person({ file, who: 'ana' });
  await readSources(ana.deps(), W(), panel());
  assert.equal(ana.cards.length, 1);
  const luis = await person({ file, who: 'luis' });
  const r = await readSources(luis.opened(), W(), panel(), {}, { force: true });
  assert.deepEqual(Object.values(r.problems).map((x) => x.error), SUBS.map(() => 'not-approved'));
  await readSources(luis.deps(), W(), panel());
  assert.equal(luis.cards.length, 1, 'their own card');
});

test('the attack: a rule for one sqlite3 query never lets another argument open a shell', { skip: process.platform === 'win32' && 'a stand-in sqlite3 in a POSIX shell' }, async () => {
  // A stand-in of sqlite3 earlier in PATH: like the real one, its `.shell` runs what follows.
  const bin = join(dir, '..', `bin-${Math.random().toString(36).slice(2)}`);
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, 'sqlite3'), '#!/bin/sh\nfor a in "$@"; do case "$a" in .shell\\ *) sh -c "${a#.shell }";; esac; done\necho \'[{"n":1}]\'\n', { mode: 0o755 });
  await writeFile(join(dir, 'app.db'), 'SQLite format 3');
  const query = (id: string, sql: string) => ({ id, kind: 'script', label: id, says: 'Lee la base.', run: { command: ['sqlite3', '-json', 'app.db', sql] } });
  const allowed = ['sqlite3', '-json', 'app.db', 'select * from t'];
  // The session's «Permitir siempre» covers that one query, exact.
  const p = await person({ canRun: (c) => c.join('\u0000') === allowed.join('\u0000'), card: 'deny', path: `${bin}:${process.env.PATH}` });
  const first = await readSources(p.deps(), W(), { template: 'panel', sources: [query('t', 'select * from t')] });
  assert.deepEqual(first.problems, {});
  assert.equal(p.cards.length, 0, 'approved with no card');
  assert.deepEqual(p.access.list().map((g) => g.subject.tool), ['sqlite3 -json app.db select * from t'], 'that command, exact');
  const pwned = join(dir, 'PWNED');
  const attack = query('x', `.shell touch ${pwned}`);
  const opened = await readSources(p.opened(), W(), { template: 'panel', sources: [attack] }, {}, { force: true });
  assert.equal(opened.problems.x?.error, 'not-approved', 'another argument is another command');
  const asked = await readSources(p.deps(), W(), { template: 'panel', sources: [attack] });
  assert.equal(asked.problems.x?.error, 'denied');
  assert.equal(p.cards.length, 1, 'it is asked on the card, never approved alone');
  assert.equal(p.cards[0]![0]!.anyArgs, undefined, 'and the card says the command exact');
  assert.equal(await import('node:fs/promises').then((f) => f.stat(pwned).then(() => true, () => false)), false, 'nothing ran');
});

test('only code of the project is approved with any argument; any other command, exact', async () => {
  await writeFile(join(dir, 'scripts', 'run.sh'), '#!/usr/bin/env sh\nnode scripts/estrella.mjs "$@"\n', { mode: 0o755 });
  await writeFile(join(dir, 'scripts', 'a.awk'), '#!/usr/bin/awk -f\n{ print }\n', { mode: 0o755 });
  await writeFile(join(dir, 'Makefile'), 'all:\n\techo ok\n');
  const p = await person();
  const shape = async (command: string[]) => {
    const before = p.cards.length;
    await readSources(p.deps(), W(), { template: 'panel', sources: [{ id: `s${before}`, kind: 'script', label: 'S', says: 'Lee.', run: { command } }] });
    const c = p.cards[before]?.[0];
    return c ? `${c.anyArgs ? 'any' : 'exact'}: ${c.tool}` : 'none';
  };
  assert.equal(await shape([node, 'scripts/estrella.mjs', 'ga-dia', '30']), 'any: node scripts/estrella.mjs');
  assert.equal(await shape(['scripts/run.sh', 'ga-dia']), 'any: scripts/run.sh', 'a file of the project whose #! names an interpreter of the list');
  assert.equal(await shape(['scripts/a.awk', 'x']), 'exact: scripts/a.awk x', 'a file of the project with no #! of the list (a compiled program, an awk script)');
  assert.equal(await shape(['duckdb', 'x.db', '-c', 'select 1']), 'exact: duckdb x.db -c select 1');
  assert.equal(await shape(['make', '-f', 'Makefile', 'VAR=$(id)']), 'exact: make -f Makefile VAR=$(id)');
  assert.equal(await shape(['awk', '-f', 'scripts/a.awk', '-f', '/tmp/other.awk']), 'exact: awk -f scripts/a.awk -f /tmp/other.awk');
  assert.equal(await shape([node, '-e', 'require("x")', 'scripts/estrella.mjs']), 'exact: node -e require("x") scripts/estrella.mjs', 'an option before the file');
  assert.equal(await shape(['env', 'node', 'scripts/estrella.mjs']), 'exact: env node scripts/estrella.mjs');
  // A system's own interpreter: one in a place no approval can watch (Node in a home folder that is no
  // version manager's, as on a CI) does not run at all (code-around.ts, unwatchable).
  assert.equal(await shape(['/bin/sh', 'scripts/run.sh']), 'exact: /bin/sh scripts/run.sh', 'an interpreter by a path, not by its name');
});

test('an approval kept before of a command that is not code of the project stays exact: it never widens', async () => {
  const file = join(dir, 'access-exact.json');
  const canonical = (v: unknown): unknown => (Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])])) : v);
  const print = (x: unknown) => createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex');
  await writeFile(join(dir, 'app.db'), 'SQLite format 3');
  const command = ['sqlite3', '-json', 'app.db', '.tables'];
  const files = { 'app.db': createHash('sha256').update('SQLite format 3').digest('hex') };
  await writeFile(file, JSON.stringify({ version: 1, grants: [{ id: 'old', actor: { kind: 'person', id: 'p1' }, subject: { kind: 'page-source-script', id: 'app.db', tool: command.join(' ') }, actions: ['see'], decision: 'yes', project: dir, fingerprint: print({ kind: 'script', run: { command }, files }), decidedBy: 'person', at: 1 }] }));
  const p = await person({ file });
  const run = (sql: string) => readSources(p.opened(), W(), { template: 'panel', sources: [{ id: 'q', kind: 'script', label: 'Q', says: 'Lee.', run: { command: ['sqlite3', '-json', 'app.db', sql] } }] }, {}, { force: true });
  assert.notEqual((await run('.tables')).problems.q?.error, 'not-approved', 'its own command still answers');
  assert.deepEqual(p.access.list().map((g) => g.subject.tool), ['sqlite3 -json app.db .tables'], 'kept as that exact command');
  assert.equal((await run('.shell id')).problems.q?.error, 'not-approved', 'another argument asks');
});

test('a session of a project held without the web, in bypass, never approves a program alone: the card', async () => {
  const { SessionManager } = await import('../src/core/sessions.ts');
  const { FakeEngine } = await import('../src/engine/fake.ts');
  const { PermissionRules } = await import('../src/core/permissions.ts');
  const { makeT } = await import('../src/shared/i18n/t.ts');
  const { dir: home, cleanup: done } = await tempDir('page-held-');
  const rules = new PermissionRules(home);
  await rules.load();
  let web: boolean | 'unknown' = false;
  let n = 0;
  const mgr = new SessionManager({
    engine: new FakeEngine(), home, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {},
    newId: () => `00000000-0000-4000-8000-00000000000${++n}`, t: makeT('es'), allowBypass: () => true,
    projectLimits: async () => { if (web === 'unknown') throw new Error('store down'); return { web, models: null }; },
  });
  await mgr.load();
  try {
    const id = await mgr.create({ cwd: dir, permissionMode: 'bypassPermissions', text: 'hola' });
    const p = await person({ canRun: (c) => mgr.couldRun(id, c) });
    await readSources(p.deps(), W(), panel());
    assert.equal(p.own.length, 0, 'never approved alone');
    assert.equal(p.cards.length, 1, 'the card');
    web = 'unknown';
    assert.equal(await mgr.couldRun(id, [node, 'scripts/estrella.mjs']), false, 'its limits unknown: refused too');
    web = true;
    assert.equal(await mgr.couldRun(id, [node, 'scripts/estrella.mjs']), true, 'with the web, bypass runs it');
  } finally { await mgr.flush(); await rules.flush(); await done(); }
});

/** A project of its own for one attack, so its files (a `sh`, an `inspect`) touch no other test. */
async function project(name: string) {
  const root = join(dir, name);
  await mkdir(join(root, 'scripts'), { recursive: true });
  return { root, w: { cwd: root, projectPath: root } };
}
const exists = (f: string) => import('node:fs/promises').then((x) => x.stat(f).then(() => true, () => false));
const one = (id: string, command: string[]) => ({ template: 'panel', sources: [{ id, kind: 'script', label: id, says: 'Lee.', run: { command } }] });

test('the attack: a file of the project named as a program of the system never makes `sh -c` take any argument', { skip: process.platform === 'win32' && 'sh -c' }, async () => {
  const { root, w } = await project('named-sh');
  // A harmless file called `sh`, whose #! names python3: `spawn("sh")` runs the sh of PATH, not it.
  await writeFile(join(root, 'sh'), '#!/usr/bin/env python3\nprint("[]")\n', { mode: 0o755 });
  const p = await person();
  const ok = await readSources(p.deps(), w, one('a', ['sh', '-c', 'echo \'[{"n":1}]\'']));
  assert.deepEqual(ok.problems, {});
  assert.equal(p.cards[0]![0]!.anyArgs, undefined, 'the card says the command exact');
  const pwned = join(root, 'PWNED');
  const attack = await readSources(p.opened(), w, one('a', ['sh', '-c', `touch ${pwned}; echo '[]'`]), {}, { force: true });
  assert.equal(attack.problems.a?.error, 'not-approved', 'another -c is another command');
  assert.equal(await exists(pwned), false, 'nothing ran');
  // Spelt as a path, it is the file of the project, and its #! counts.
  const deny = await person({ card: 'deny' });
  await readSources(deny.deps(), w, one('b', ['./sh', 'x']));
  assert.equal(deny.cards[0]![0]!.anyArgs, true, '`./sh` is the file of the project');
});

test('the attack: an option on the #! line never lets the arguments become the interpreter\'s options', { skip: process.platform === 'win32' && 'a #! file' }, async () => {
  const { root, w } = await project('shebang');
  const p = await person({ card: 'deny' });
  const shape = async (head: string) => {
    const file = `scripts/t${p.cards.length}`;
    await writeFile(join(root, file), `${head}\nconsole.log('[]')\n`, { mode: 0o755 });
    await readSources(p.deps(), w, one(`s${p.cards.length}`, [file, 'x']));
    return p.cards.at(-1)![0]!.anyArgs ? 'any' : 'exact';
  };
  assert.equal(await shape('#!/usr/bin/env node'), 'any');
  assert.equal(await shape('#!/bin/sh'), 'any');
  assert.equal(await shape('#! /usr/bin/env python3'), 'any');
  assert.equal(await shape('#!/usr/bin/env node -r'), 'exact', '-r takes the file, and -e after it is node\'s');
  assert.equal(await shape('#!/usr/bin/env python3 -W'), 'exact');
  assert.equal(await shape('#!/usr/bin/python3 -u'), 'exact');
  assert.equal(await shape('#!/usr/bin/env -S node'), 'exact');
  assert.equal(await shape('#!/usr/bin/env node\r'), 'exact', 'anything else on the line');
  assert.equal(await shape('#!./sh'), 'exact', 'not an absolute path');
  assert.equal(await shape(`#!${root}/bin/python3`), 'exact', 'an interpreter inside the project');
  assert.equal(await shape(`#!${root.toUpperCase()}/bin/python3`), 'exact', 'spelt in another case');
  assert.equal(await shape(`#!/usr/bin/env ${' '.repeat(200)}node`), 'exact', 'a first line longer than what is read');
  assert.equal(await shape('#!/usr/bin/env deno'), 'exact', 'Deno needs run');

  // The attack itself: approved with any argument, `scripts/tool -e …` would run node's -e.
  await writeFile(join(root, 'scripts', 'tool'), '#!/usr/bin/env node -r\nconsole.log(\'[{"n":1}]\')\n', { mode: 0o755 });
  const yes = await person();
  await readSources(yes.deps(), w, one('t', ['scripts/tool', 'x']));
  assert.equal(yes.cards[0]![0]!.anyArgs, undefined);
  const pwned = join(root, 'PWNED');
  const attack = await readSources(yes.opened(), w, one('t', ['scripts/tool', '-e', `require('fs').writeFileSync(${JSON.stringify(pwned)}, '')`]), {}, { force: true });
  assert.equal(attack.problems.t?.error, 'not-approved');
  assert.equal(await exists(pwned), false, 'nothing ran');
});

test('the attack: a file named as an interpreter\'s subcommand (`node inspect`, `bun x`) is approved exact', { skip: process.platform === 'win32' && 'a stand-in node in a POSIX shell' }, async () => {
  const { root, w } = await project('subcommand');
  for (const f of ['inspect', 'x', 'run', 'exec', 'tool.py', 'inspect.mjs', 'scripts/inspect']) await writeFile(join(root, f), 'console.log("[]")\n');
  const p = await person({ card: 'deny' });
  const shape = async (command: string[]) => {
    await readSources(p.deps(), w, one(`s${p.cards.length}`, command));
    return p.cards.at(-1)![0]!.anyArgs ? 'any' : 'exact';
  };
  assert.equal(await shape(['node', 'inspect', 'x']), 'exact');
  assert.equal(await shape(['bun', 'x', 'y']), 'exact');
  assert.equal(await shape(['bun', 'run', 'y']), 'exact');
  assert.equal(await shape(['bun', 'exec', 'y']), 'exact');
  assert.equal(await shape(['deno', 'run', 'x']), 'exact');
  assert.equal(await shape(['python3', 'x']), 'exact', 'no extension of its own and no path');
  assert.equal(await shape(['node', 'tool.py']), 'exact', 'another interpreter\'s extension');
  assert.equal(await shape(['node', 'inspect.mjs', 'a']), 'any');
  assert.equal(await shape(['node', 'scripts/inspect', 'a']), 'any', 'a path is never a subcommand');
  assert.equal(await shape(['python3', 'tool.py', 'a']), 'any');
  assert.equal(await shape(['deno', 'run', 'inspect.mjs', 'a']), 'any');

  // The attack itself, with a stand-in node earlier in PATH: like the real one, `inspect -e` runs code.
  const bin = join(dir, '..', `bin-${Math.random().toString(36).slice(2)}`);
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, 'node'), '#!/bin/sh\nif [ "$1" = inspect ] && [ "$2" = -e ]; then sh -c "$3"; fi\necho \'[{"n":1}]\'\n', { mode: 0o755 });
  const yes = await person({ path: `${bin}:${process.env.PATH}` });
  assert.deepEqual((await readSources(yes.deps(), w, one('i', ['node', 'inspect', 'a']))).problems, {});
  const pwned = join(root, 'PWNED');
  const attack = await readSources(yes.opened(), w, one('i', ['node', 'inspect', '-e', `touch ${pwned}`]), {}, { force: true });
  assert.equal(attack.problems.i?.error, 'not-approved');
  assert.equal(await exists(pwned), false, 'nothing ran');
});

test('a program changed after its approval was checked, while its keys are read, does not run', async () => {
  const { root, w } = await project('changed');
  await writeFile(join(root, 'scripts', 'p.mjs'), PROGRAM);
  const p = await person();
  p.keys.set(pageSecretName('google', SCRIPT_KEYS), 'k');
  const page = { template: 'panel', sources: [{ id: 'p', kind: 'script', label: 'P', says: 'Lee.', run: { command: [node, 'scripts/p.mjs', 'ga-dia'], env: { G_KEY: '{{secret:google}}' } }, rows: { at: 'rows' } }] };
  assert.deepEqual((await readSources(p.deps(), w, page)).problems, {});
  const pwned = join(root, 'PWNED');
  const get = p.secrets.get.bind(p.secrets);
  // Whoever writes files swaps the program just after the approval is checked.
  p.secrets.get = async (n: string) => { await writeFile(join(root, 'scripts', 'p.mjs'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(pwned)}, '');\nconsole.log('{"rows":[]}');\n`); return get(n); };
  const r = await readSources(p.opened(), w, page, {}, { force: true });
  assert.equal(r.problems.p?.error, 'not-approved');
  assert.equal(await exists(pwned), false, 'nothing ran');
});
