import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Builders, BuilderKeySchema, BuilderLinkSchema, pieceKey, type BuilderLink } from '../src/core/builders.ts';
import { packagesFolder, tempDir } from './helpers.ts';

/**
 * Recipes and skills in «Automatizar» (spec 6, phases 2 and 3): a draft has a kind, a saved piece
 * is a creation `l-<name>`, and a version that only knows routines sets those sessions aside whole.
 * Coming back, they are read again from where it set them; one that still does not fit stays there,
 * in its place, and never makes the cleanup throw anything away.
 */
const draftKey = (n: string) => `d-00000000-0000-4000-8000-${n.padStart(12, '0')}`;
const sid = (n: string) => `00000000-0000-4000-8000-${n.padStart(12, '0')}`;
const link = (over: Partial<BuilderLink> = {}): BuilderLink => ({
  key: 'r-r1', kind: 'routine', projectPath: '/w/x', createdAt: 1000, messages: 0, trials: [], ...over,
});
const record = (sessionId: string, draft: unknown, creations: unknown[] = []) => ({
  sessionId, projectPath: '/w/x', createdAt: 1, updatedAt: 1, ...(draft ? { draft } : {}), creations,
});
const recipeDraft = (sessionId: string, n = '1') => link({
  key: draftKey(n), kind: 'recipe', sessionId, createdAt: 10,
  form: { piece: 'recipe', name: 'revisar-contrato', description: 'Revisa un contrato', instructions: 'Lee y resume' },
  piece: { name: 'revisar-contrato', etag: 'e1' },
});

/**
 * The last main that only knew routines: its real `Builders`, taken from git with the `src` of that
 * commit, is what a person going back runs. Without that commit (a shallow clone) the test says so
 * and is skipped.
 */
const ROUTINES_ONLY = '08e0207a';
type OldBuilders = { load(): Promise<boolean>; automationFor(id: string): { draft: Record<string, unknown> | null; creations: { key: string }[] } | null };
async function routinesOnlyReader(into: string): Promise<(home: string) => OldBuilders> {
  const repo = fileURLToPath(new URL('..', import.meta.url));
  const tar = execFileSync('git', ['archive', '--format=tar', ROUTINES_ONLY, 'src'], { cwd: repo, maxBuffer: 256 * 1024 * 1024 });
  await mkdir(into, { recursive: true });
  execFileSync('tar', ['-x', '-C', into], { input: tar });
  // Its imports (zod and the rest) resolve through the packages this checkout uses, wherever Node finds
  // them: its own node_modules, or one above it (a git worktree inside the main checkout has none).
  await symlink(packagesFolder(), join(into, 'node_modules'));
  const mod = (await import(pathToFileURL(join(into, 'src', 'core', 'builders.ts')).href)) as { Builders: new (home: string) => OldBuilders };
  return (home) => new mod.Builders(home);
}
const hasRoutinesOnly = (() => {
  try { execFileSync('git', ['cat-file', '-e', `${ROUTINES_ONLY}^{commit}`], { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: 'ignore' }); return true; } catch { return false; }
})();

test('a piece is keyed by its Library name: the same rule as «Tuya», nothing that leaves its folder', () => {
  for (const name of ['informe', 'revisar-contrato', 'a', 'a1-b2', 'x'.repeat(64)]) {
    assert.equal(pieceKey(name), `l-${name}`);
    assert.ok(BuilderKeySchema.safeParse(`l-${name}`).success, name);
  }
  // Upper case is never a Library name, so «Informe» and «informe» cannot be two keys for one folder
  // on a disk that does not tell them apart (macOS, Windows).
  const weird = ['', 'Informe', 'INFORME', '../x', '..', '.', 'a/b', 'a\\b', 'a b', 'a\u0000', 'a\n', 'ñandú', 'café', '-a', 'a-', 'a--b',
    'a_b', 'a.b', 'x'.repeat(65), '%2e%2e', 'a‮', 'C:', '/etc'];
  for (const name of weird) {
    assert.throws(() => pieceKey(name), /not a Library name/, JSON.stringify(name));
    assert.equal(BuilderKeySchema.safeParse(`l-${name}`).success, false, JSON.stringify(name));
  }
  assert.equal(BuilderLinkSchema.safeParse(link({ key: 'l-../x', kind: 'skill' })).success, false);
});

test('a recipe draft and a skill made in a session come back with their kinds; a gone routine never takes them', async () => {
  const t = await tempDir();
  try {
    const one = sid('1');
    const b = new Builders(t.dir);
    await b.load();
    await b.put(recipeDraft(one));
    await b.put(link({ key: 'l-resumen', kind: 'skill', sessionId: one, createdAt: 20 }));
    await b.put(link({ key: 'r-r1', sessionId: one, createdAt: 30 }));
    const again = new Builders(t.dir);
    assert.equal(await again.load(), true);
    const v = again.automationFor(one)!;
    assert.equal(v.draft?.kind, 'recipe');
    assert.deepEqual(v.draft?.piece, { name: 'revisar-contrato', etag: 'e1' });
    assert.deepEqual(v.creations.map((l) => [l.key, l.kind]), [['l-resumen', 'skill'], ['r-r1', 'routine']]);
    let evicted = 0;
    await again.cleanup({
      session: () => ({ status: 'open', state: 'idle', alsoOutside: false, assistant: 'claude-code', projectPath: '/w/x' }),
      sessions: () => [], unmark: async () => {}, evict: async () => { evicted++; },
    });
    assert.equal(evicted, 0);
    assert.ok(again.get('l-resumen'), 'a piece is never dropped for a routine that is not there');
    // Purging the session forgets what it made in Battuta's links; the piece itself stays in «Tuya».
    await again.purgeSession(one);
    assert.equal(again.automationFor(one), null);
  } finally { await t.cleanup(); }
});

test('going back to the routine-only main and coming back: recipe sessions set aside whole and read again, once', { skip: hasRoutinesOnly ? false : `commit ${ROUTINES_ONLY} is not in this clone` }, async () => {
  const t = await tempDir();
  try {
    const one = sid('1');
    const two = sid('2');
    const three = sid('3');
    const home = join(t.dir, 'home');
    await mkdir(home);
    const file = join(home, 'builders.json');
    const b = new Builders(home);
    await b.load();
    await b.put(recipeDraft(one));
    await b.put(link({ key: 'r-r1', sessionId: one, createdAt: 30 }));
    await b.put(link({ key: 'l-resumen', kind: 'skill', sessionId: two, createdAt: 40 }));
    // A routine draft that got a skill proposal it has not applied yet (it holds a routine form).
    await b.put(link({
      key: draftKey('3'), sessionId: three, createdAt: 50, form: { name: 'informe' },
      pieceProposal: { id: 'p1', kind: 'skill', draft: { name: 'resumen', description: 'd', instructions: 'i' }, at: 1 },
      piecesOffered: [{ name: 'resumen', etag: 'e', kind: 'skill' }],
    }));
    // The person goes back: the routine-only main reads the file (and writes it, since it set some aside).
    const old = (await routinesOnlyReader(join(t.dir, 'old')))(home);
    await old.load();
    assert.equal(old.automationFor(one), null, 'a session with a recipe is set aside, whole, with its routine');
    assert.equal(old.automationFor(two), null);
    const asOld = JSON.parse(await readFile(file, 'utf8')) as { sessions: { sessionId: string; draft?: Record<string, unknown> }[]; broken: { kind: string }[] };
    assert.deepEqual(asOld.broken.map((x) => x.kind), ['session', 'session']);
    // A routine draft fits it: it keeps the draft, but drops what it does not know on its first write.
    // The skill proposal waiting in it is lost (the assistant proposes it again), never the routine.
    assert.deepEqual(asOld.sessions.map((s) => s.sessionId), [three]);
    assert.equal(asOld.sessions[0]!.draft?.pieceProposal, undefined);
    assert.equal(asOld.sessions[0]!.draft?.piecesOffered, undefined);
    assert.deepEqual(asOld.sessions[0]!.draft?.form, { name: 'informe' });
    // Back on this version: what was set aside comes back whole.
    const back = new Builders(home);
    await back.load();
    assert.equal(back.automationFor(one)?.draft?.kind, 'recipe');
    assert.deepEqual(back.automationFor(one)?.draft?.piece, { name: 'revisar-contrato', etag: 'e1' });
    assert.deepEqual(back.automationFor(one)?.creations.map((l) => l.key), ['r-r1']);
    assert.deepEqual(back.automationFor(two)?.creations.map((l) => l.key), ['l-resumen']);
    assert.equal(back.automationFor(three)?.draft?.pieceProposal, undefined);
    const after = JSON.parse(await readFile(file, 'utf8')) as { sessions: { sessionId: string }[]; broken: unknown[] };
    assert.deepEqual(after.broken, [], 'nothing is left aside once it fits');
    assert.deepEqual(after.sessions.map((s) => s.sessionId).sort(), [one, three, two].sort());
    // A second start finds them where they are: never a second copy.
    const again = new Builders(home);
    await again.load();
    const final = JSON.parse(await readFile(file, 'utf8')) as { sessions: { sessionId: string }[]; broken: unknown[] };
    assert.deepEqual(final.sessions.map((s) => s.sessionId).sort(), [one, three, two].sort());
    assert.deepEqual(final.broken, []);
  } finally { await t.cleanup(); }
});

test('what still does not fit stays aside in its place, never doubled; a session already there keeps its own record', async () => {
  const t = await tempDir();
  try {
    const one = sid('1');
    const two = sid('2');
    const three = sid('3');
    const file = join(t.dir, 'builders.json');
    const bad = { kind: 'session', entry: record(three, { ...recipeDraft(three), kind: 'agenda' }) };
    const oddLink = { kind: 'link', entry: { key: 'x-1', kind: 'later' } };
    const ok = { kind: 'session', entry: record(two, null, [link({ key: 'l-resumen', kind: 'skill', sessionId: two })]) };
    // `one` has a record of its own now (written after going back): its old one stays aside.
    const clash = { kind: 'session', entry: record(one, recipeDraft(one, '9')) };
    await writeFile(file, JSON.stringify({
      version: 2,
      sessions: [record(one, link({ key: draftKey('1'), sessionId: one }))],
      legacy: [],
      broken: [bad, oddLink, ok, clash],
    }));
    for (let i = 0; i < 2; i++) {
      const b = new Builders(t.dir);
      await b.load();
      assert.equal(b.automationFor(one)?.draft?.key, draftKey('1'), 'the record written since is the one kept');
      assert.deepEqual(b.automationFor(two)?.creations.map((l) => l.key), ['l-resumen']);
      assert.equal(b.automationFor(three), null);
      const saved = JSON.parse(await readFile(file, 'utf8')) as { broken: unknown[]; sessions: { sessionId: string }[] };
      assert.deepEqual(saved.broken, [bad, oddLink, clash], 'same entries, same order, none doubled');
      assert.deepEqual(saved.sessions.map((s) => s.sessionId).sort(), [one, two]);
    }
  } finally { await t.cleanup(); }
});

test('a session named only by an entry still aside is never taken for an orphan by the cleanup', async () => {
  const t = await tempDir();
  try {
    const three = sid('3');
    const trial = sid('4');
    const entry = record(three, { ...recipeDraft(three), kind: 'agenda', trials: [{ id: 't1', sessionId: trial, kind: 'ai', startedAt: 1, cwd: '/w/x', status: 'running' }] });
    await writeFile(join(t.dir, 'builders.json'), JSON.stringify({ version: 2, sessions: [], legacy: [], broken: [{ kind: 'session', entry }] }));
    const b = new Builders(t.dir);
    await b.load();
    const evicted: string[] = [];
    await b.cleanup({
      session: () => ({ status: 'open', state: 'idle', alsoOutside: false, assistant: 'claude-code', projectPath: '/w/x' }),
      sessions: () => [{ id: trial, automation: { kind: 'routine', role: 'trial', sessionId: three, trialId: 't1' } }, { id: three }],
      unmark: async () => {}, evict: async (id) => { evicted.push(id); },
    });
    assert.deepEqual(evicted, [], 'its trial is still named, so it is not let go');
  } finally { await t.cleanup(); }
});
