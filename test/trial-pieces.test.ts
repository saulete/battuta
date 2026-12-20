import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TrialPieces, TRIAL_PIECES_DIR } from '../src/core/trial-pieces.ts';
import type { Merged } from '../src/core/library.ts';
import { tempDir } from './helpers.ts';

/**
 * «Probar» a recipe or skill without saving it (spec 6, phases 2 and 3): the draft's piece is written
 * for one trial only, in `<home>/run/trial-pieces/<trial>/skills/<name>/`, never through a link and
 * never outside that folder; only the trial's session sees it, over a piece of the same name.
 */
const TRIAL = '11111111-2222-4333-8444-555555555555';
const OTHER = '66666666-7777-4888-9999-aaaaaaaaaaaa';
const skill = { name: 'resumen', description: 'Resume un texto', instructions: 'Resume en tres líneas.' };
const recipe = { ...skill, name: 'revisar', recipe: { title: 'Revisar', fields: [{ id: 'f', title: 'Fichero' }], needsFiles: false, modelMayUse: false } };
/** The trial each session runs, as its mark says: only `trial-session` is one. */
const marks = (sessionId: string) => (sessionId === 'trial-session' ? TRIAL : sessionId === 'routine-trial' ? OTHER : undefined);
const pieces = (run: string) => new TrialPieces(run, marks);
const winner = (name: string, from: string): Merged['winners'][number] => ({
  kind: 'skill', name, description: 'la de Tuya', problems: [], recipe: false, modelMayUse: true, enabled: true, from, layer: 'user-local', replaces: [],
});

test('the draft\'s piece is written with the Library\'s own text, only under its trial\'s folder, private', async () => {
  const t = await tempDir();
  try {
    const run = join(t.dir, 'run');
    const p = pieces(run);
    const dir = await p.write(TRIAL, recipe);
    assert.equal(dir, join(run, TRIAL_PIECES_DIR, TRIAL, 'skills', 'revisar'));
    const md = await readFile(join(dir, 'SKILL.md'), 'utf8');
    assert.match(md, /^---\nname: revisar\n/);
    assert.match(md, /Resume en tres líneas/);
    assert.match(md, /battuta-kind/, 'a recipe carries its marks, as a save writes them');
    const schema = JSON.parse(await readFile(join(dir, 'inputs.schema.json'), 'utf8')) as { properties: Record<string, unknown> };
    assert.ok(schema.properties.f);
    if (process.platform !== 'win32') {
      assert.equal((await stat(join(run, TRIAL_PIECES_DIR, TRIAL))).mode & 0o777, 0o700);
      assert.equal((await stat(join(dir, 'SKILL.md'))).mode & 0o777, 0o600);
    }
    // A plain skill has no form file.
    const plain = await p.write(OTHER, skill);
    assert.deepEqual((await readdir(plain)).sort(), ['SKILL.md']);
  } finally { await t.cleanup(); }
});

test('a trial id the server did not make, or a name the Library would not take, writes nothing', async () => {
  const t = await tempDir();
  try {
    const run = join(t.dir, 'run');
    const p = pieces(run);
    for (const id of ['', '../x', 'abc', `${TRIAL}/..`, OTHER.toUpperCase(), '..', `x/${TRIAL}`]) {
      await assert.rejects(p.write(id, skill), /trial id/, id);
    }
    for (const name of ['../x', 'a/b', 'Resumen', 'a b', '.', '..', 'a\u0000']) {
      await assert.rejects(p.write(TRIAL, { ...skill, name }), /Library name/, name);
    }
    assert.deepEqual(await readdir(t.dir).catch(() => []), [], 'nothing was made at all');
  } finally { await t.cleanup(); }
});

test('a link anywhere on the way is never followed: the write is refused and nothing lands where it points', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const t = await tempDir();
  try {
    const outside = join(t.dir, 'outside');
    await mkdir(outside);
    // The trials' folder itself a link.
    const run1 = join(t.dir, 'run1');
    await mkdir(run1);
    await symlink(outside, join(run1, TRIAL_PIECES_DIR));
    await assert.rejects(pieces(run1).write(TRIAL, skill));
    // The trial's own folder already there as a link (it is never reused).
    const run2 = join(t.dir, 'run2');
    await mkdir(join(run2, TRIAL_PIECES_DIR), { recursive: true });
    await symlink(outside, join(run2, TRIAL_PIECES_DIR, TRIAL));
    await assert.rejects(pieces(run2).write(TRIAL, skill));
    // The run folder a link.
    await symlink(outside, join(t.dir, 'run3'));
    await assert.rejects(pieces(join(t.dir, 'run3')).write(TRIAL, skill));
    assert.deepEqual(await readdir(outside), [], 'nothing was written where the links point');
    // A file already where SKILL.md would go is never written through.
    const run4 = join(t.dir, 'run4');
    await mkdir(join(run4, TRIAL_PIECES_DIR), { recursive: true });
    await writeFile(join(outside, 'target'), 'keep');
    const p4 = pieces(run4);
    await assert.rejects(p4.write(TRIAL, { ...skill, name: 'a' }).then(() => p4.write(TRIAL, { ...skill, name: 'a' })));
    assert.equal(await readFile(join(outside, 'target'), 'utf8'), 'keep');
  } finally { await t.cleanup(); }
});

test('only the trial\'s session sees the piece, over one of the same name; released, it is gone', async () => {
  const t = await tempDir();
  try {
    const run = join(t.dir, 'run');
    const p = pieces(run);
    const dir = await p.write(TRIAL, skill);
    const tuya = [winner('resumen', '/lib/resumen'), winner('otra', '/lib/otra')];
    const seen = p.overlay('trial-session', tuya);
    assert.deepEqual(seen.map((w) => [w.name, w.from]), [['resumen', dir], ['otra', '/lib/otra']]);
    assert.equal(seen.find((w) => w.name === 'resumen')!.description, 'Resume un texto');
    assert.equal(p.trialOfSession('trial-session'), TRIAL);
    assert.equal(p.overlay('normal-session', tuya), tuya, 'a normal session gets the Library as it is');
    // A routine's trial (its mark names a trial with no piece written) gets the Library as it is too.
    assert.equal(p.overlay('routine-trial', tuya), tuya);
    assert.equal(p.trialOfSession('routine-trial'), undefined);
    assert.deepEqual(p.overlay('trial-session', []).map((w) => w.name), ['resumen'], 'also a new piece');
    assert.equal(p.recipeFor('trial-session', 'resumen'), 'skill');
    assert.equal(p.recipeFor('normal-session', 'resumen'), null);
    assert.deepEqual(await p.onDisk(), [TRIAL]);
    await p.release(TRIAL);
    assert.equal(p.overlay('trial-session', tuya), tuya);
    assert.deepEqual(await p.onDisk(), []);
    await assert.rejects(stat(dir));
  } finally { await t.cleanup(); }
});

test('sweeping and removing never follow a link: the trials\' folder as a link is removed itself, and what it points to stays', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const t = await tempDir();
  try {
    const outside = join(t.dir, 'outside');
    await mkdir(join(outside, TRIAL), { recursive: true });
    await writeFile(join(outside, 'otra-cosa'), 'keep');
    await writeFile(join(outside, TRIAL, 'SKILL.md'), 'keep');
    const run = join(t.dir, 'run');
    await mkdir(run);
    await symlink(outside, join(run, TRIAL_PIECES_DIR));
    const p = pieces(run);
    await p.sweepStrays();
    assert.deepEqual((await readdir(outside)).sort(), [TRIAL, 'otra-cosa'].sort(), 'the sweep emptied nothing through the link');
    assert.deepEqual(await readdir(run), [], 'the link itself is gone');
    // Again a link, now for listing and removing one trial.
    await symlink(outside, join(run, TRIAL_PIECES_DIR));
    assert.deepEqual(await p.onDisk(), [], 'nothing listed through it');
    await symlink(outside, join(run, TRIAL_PIECES_DIR));
    await p.release(TRIAL);
    assert.equal(await readFile(join(outside, TRIAL, 'SKILL.md'), 'utf8'), 'keep', 'a release never removes through it');
    // The run folder itself a link: nothing under it is walked nor removed.
    const runLink = join(t.dir, 'run-link');
    await symlink(outside, runLink);
    const q = pieces(runLink);
    await q.sweepStrays();
    await q.release(TRIAL);
    assert.deepEqual(await q.onDisk(), []);
    assert.deepEqual((await readdir(outside)).sort(), [TRIAL, 'otra-cosa'].sort());
  } finally { await t.cleanup(); }
});

test('a recipe\'s body is given to an assistant without its own `/battuta:` only in its trial', async () => {
  const t = await tempDir();
  try {
    const p = pieces(join(t.dir, 'run'));
    await p.write(TRIAL, recipe);
    assert.deepEqual(p.recipeFor('trial-session', 'revisar'), { name: 'revisar', title: 'Revisar', body: 'Resume en tres líneas.', otherFiles: [] });
    assert.equal(p.recipeFor('trial-session', 'otra'), null);
    assert.equal(p.recipeFor('normal-session', 'revisar'), null);
  } finally { await t.cleanup(); }
});
