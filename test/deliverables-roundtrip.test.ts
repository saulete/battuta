import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Deliverables } from '../src/core/deliverables.ts';
import { tempDir } from './helpers.ts';

/**
 * One document through the four responsibilities of Entregables, in one pass: its register row, the
 * copies and versions kept, the states and the trash, and its pieces with the automatic versions that
 * expire. The individual rules already have their tests (`deliverable-copies`, `deliverables-state`,
 * `deliverables-expire`, `copy-bundles`); this pins that they compose: an expired version keeps its
 * pieces while it waits in the trash, a whole document and an expired version come back with their
 * copy and picture, and the states of what was deleted do not flood Te toca again.
 */

const NOON = Date.UTC(2026, 11, 2, 12);
const DAY = 86_400_000;
const SVG = (n: string) => `<svg xmlns="http://www.w3.org/2000/svg"><text>${n}</text></svg>`;

/** A trash that moves what it is given into `trash/<id>/` and puts it back, one entry per call. */
function fakeTrash(dir: string) {
  const entries = new Map<string, { from: string; to: string }[]>();
  let n = 0;
  return {
    entries,
    toTrashAll: async (abs: string[]) => {
      const id = `t${++n}`;
      await mkdir(join(dir, id), { recursive: true });
      const moved: { from: string; to: string }[] = [];
      for (const [i, from] of abs.entries()) {
        const to = join(dir, id, `${i}-${basename(from)}`);
        await rename(from, to);
        moved.push({ from, to });
      }
      entries.set(id, moved);
      return id;
    },
    restore: async (id: string) => {
      for (const m of entries.get(id) ?? []) { await mkdir(join(m.from, '..'), { recursive: true }); await rename(m.to, m.from); }
      entries.delete(id);
    },
  };
}

test('one document: register, copies and versions, states and trash, pieces and expiry, all back', async () => {
  const t = await tempDir();
  try {
    const home = join(t.dir, 'home');
    const proj = await realpath(await mkdir(join(t.dir, 'work', 'informe', 'img'), { recursive: true }).then(() => join(t.dir, 'work', 'informe')));
    let now = NOON;
    const trash = fakeTrash(join(t.dir, 'trash'));
    const d = new Deliverables({ home, now: () => now, assets: { forbidden: [] }, toTrashAll: (abs) => trash.toTrashAll(abs) });
    await d.load();

    const text = (n: number) => `# Informe\n\nVersión ${n}.\n\n![Media](img/media.svg)\n`;
    const show = async (n: number) => {
      await writeFile(join(proj, 'informe.md'), text(n));
      await writeFile(join(proj, 'img', 'media.svg'), SVG(`media ${n}`));
      return (await d.keep({ path: join(proj, 'informe.md'), sessionId: 's1', cwd: proj, projectPath: proj, caption: 'el informe' })).record;
    };

    // 1. The register: a shown document with its copy and its picture.
    const first = await show(1);
    assert.equal(d.marked().length, 1);
    assert.ok(d.copyPath(first));
    assert.deepEqual((await d.bundleView(first.id))?.items, ['img/media.svg']);

    // 2. Copies and versions: a changed text and picture is a version of its own, and a state.
    const second = await show(2);
    assert.equal(d.marked().length, 2);
    await d.act({ ids: [second.id] }, 'later');
    assert.equal(d.stateOf(d.marked().find((r) => r.id === second.id)!), 'later');

    // An automatic version, then a shown one after it: the automatic one can expire, the newest cannot.
    await writeFile(join(proj, 'informe.md'), text(3));
    await writeFile(join(proj, 'img', 'media.svg'), SVG('media 3'));
    const captured = await d.capture(second.id, { by: 's1' });
    assert.ok(captured.record, `capture: ${JSON.stringify(captured.kept)}`);
    const third = captured.record;
    assert.equal(third.auto, true);
    const expiredPicture = (await d.assetOf(third.id, 'img/media.svg'))!.abs;
    const fourth = await show(4);
    now += 91 * DAY;
    assert.equal((await d.expireAuto({ days: 90 })).expired, 1);
    assert.deepEqual(d.marked().map((r) => r.id).sort(), [first.id, second.id, fourth.id].sort(), 'only the automatic, old version went');

    // 3. Bundles with expiry: its picture stays while the row waits in the trash, so it comes back whole.
    await d.sweep();
    assert.ok(await stat(expiredPicture), 'the picture of the expired version stays while it waits in the trash');
    const expiredTrash = [...trash.entries.keys()][0]!;
    await d.restored(expiredTrash);
    assert.ok(d.marked().some((r) => r.id === third.id), 'the expired version is back, shown for good');
    assert.equal((await d.assetOf(third.id, 'img/media.svg'))?.abs, expiredPicture, 'with the picture it kept');

    // 4. States and the trash: the whole document goes in one entry; restoring brings its versions
    // and copies back, and the state of what was deleted does not come back.
    const removed = await d.removeDocument(fourth.id);
    assert.ok(removed?.trashId);
    assert.equal(d.marked().some((r) => r.copy?.file === fourth.copy!.file), false);
    assert.equal(d.stateOf(second), null, 'the state of a deleted content goes');
    await trash.restore(removed!.trashId!);
    await d.restored(removed!.trashId!);
    assert.deepEqual(d.marked().map((r) => r.id).sort(), [first.id, second.id, fourth.id, third.id].sort());
    assert.ok(d.copyPath(first) && d.copyPath(fourth), 'the copies are back');
    assert.ok(await d.assetOf(fourth.id, 'img/media.svg'), 'and the picture of the newest version');
    assert.equal(await readFile(join(proj, 'informe.md'), 'utf8'), text(4), 'the original was never touched');
  } finally { await t.cleanup(); }
});
