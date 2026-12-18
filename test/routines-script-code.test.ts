import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Routines } from '../src/core/routines.ts';
import { commandPrint } from '../src/core/program-code.ts';
import type { CodeView } from '../src/core/routine-code.ts';
import { tempDir } from './helpers.ts';

/**
 * A «script» routine runs alone at its hour (spec 6, «Rutinas»): its approval is bound to what runs,
 * by the same rule as a page's program (program-code.ts): the code its command names and the code of
 * that file's folder. Changed since the person approved it, the run does not start: it fails, says
 * why, and waits in Te toca for the person to approve the code as it is now.
 */

const at = (s: string) => new Date(s).getTime();

async function setup(home?: string) {
  const t = home ? { dir: home, cleanup: async () => {} } : await tempDir();
  let now = at('2026-11-01T08:59:00');
  const scripts: string[] = [];
  /** The code each project holds now, as the rule would print it; an error when it cannot be watched. */
  const code: Record<string, CodeView | { error: string }> = {};
  const looked: string[] = [];
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {}, runAi: async () => 's', send: async () => {},
    runScript: async (x) => { scripts.push(x.name); return { exitCode: 0, logPath: '/log', durationMs: 5 }; },
    newWorktree: async (x) => `${x.projectPath}-copia`,
    codeOf: async (_x, cwd) => { looked.push(cwd); return code[cwd] ?? code[cwd.replace(/-copia$/, '')] ?? { print: 'vacío', files: [] }; },
  });
  await r.load();
  return { dir: t.dir, r, scripts, code, looked, set: (s: string) => { now = at(s); }, cleanup: async () => { await r.flush(); await t.cleanup(); } };
}

const script = (name: string, projectPath = '/w', where?: 'worktree') => ({ name, projectPath, kind: 'script' as const, command: ['python3', 'informe.py'], schedule: '0 9 * * *', missed: 'once' as const, notify: 'problems' as const, ...(where ? { where } : {}) });
const runsOf = (s: Awaited<ReturnType<typeof setup>>, name: string) => s.r.view().routines.find((x) => x.name === name)!.runs;

test('a script routine is bound to its code when it is made; changed, its run does not start and says so; approved again, it runs', async () => {
  const s = await setup();
  try {
    s.code['/w'] = { print: 'v1' };
    const made = await s.r.add(script('informe'));
    s.set('2026-11-01T09:00:10');
    await s.r.tick(); await s.r.delivered();
    assert.deepEqual(s.scripts, ['informe'], 'as approved: it runs');

    s.code['/w'] = { print: 'v2' };
    s.set('2026-11-02T09:00:10');
    await s.r.tick(); await s.r.delivered();
    assert.deepEqual(s.scripts, ['informe'], 'its code changed: it does not run');
    const refused = runsOf(s, 'informe').at(-1)!;
    assert.deepEqual([refused.status, refused.error, refused.seen], ['failed', 'code-changed', false], 'a failed run, unseen: it waits in Te toca');

    await assert.rejects(s.r.approveCode(made.id, 'v1'), /changed/, 'a card that showed other code approves nothing');
    await s.r.approveCode(made.id, 'v2');
    s.set('2026-11-03T09:00:10');
    await s.r.tick(); await s.r.delivered();
    assert.deepEqual(s.scripts, ['informe', 'informe']);

    // Its command changed by a proposal the person accepted: bound to the new code at once.
    s.code['/w'] = { print: 'v3' };
    await s.r.update(made.id, { command: ['python3', 'otro.py'] });
    s.set('2026-11-04T09:00:10');
    await s.r.tick(); await s.r.delivered();
    assert.deepEqual(s.scripts, ['informe', 'informe', 'informe']);
  } finally { await s.cleanup(); }
});

test('a routine from before asks once; a restart keeps the approval; a folder too big to watch says so; a new worktree is what is looked at', async () => {
  const s = await setup();
  try {
    s.code['/w'] = { print: 'v1' };
    const made = await s.r.add(script('informe'));
    await s.r.flush();
    // As a Battuta from before saved it: no code bound.
    const file = join(s.dir, 'routines.json');
    const saved = JSON.parse(await readFile(file, 'utf8')) as { routines: Record<string, unknown>[] };
    delete saved.routines[0]!.code;
    await writeFile(file, JSON.stringify(saved));
    const old = await setup(s.dir);
    old.code['/w'] = { print: 'v1' };
    old.set('2026-11-01T09:00:10');
    await old.r.tick(); await old.r.delivered();
    assert.deepEqual(old.scripts, []);
    assert.equal(runsOf(old, 'informe').at(-1)!.error, 'code-unapproved');
    await old.r.approveCode(made.id, 'v1');
    await old.r.flush();

    const again = await setup(s.dir);
    again.code['/w'] = { print: 'v1' };
    again.set('2026-11-02T09:00:10');
    await again.r.tick(); await again.r.delivered();
    assert.deepEqual(again.scripts, ['informe'], 'after a restart: approved as it was');

    again.code['/w'] = { error: 'too-much-code' };
    again.set('2026-11-03T09:00:10');
    await again.r.tick(); await again.r.delivered();
    assert.equal(runsOf(again, 'informe').at(-1)!.error, 'too-much-code');

    again.code['/x'] = { print: 'x1' };
    await again.r.add(script('copia', '/x', 'worktree'));
    again.set('2026-11-04T09:00:10');
    await again.r.tick(); await again.r.delivered();
    assert.ok(again.looked.includes('/x-copia'), 'the code of the worktree it runs in');
    assert.ok(again.scripts.includes('copia'));
    await again.cleanup();
    await old.cleanup();
  } finally { await s.cleanup(); }
});

test('the print of a command: its program, a helper next to it and the lock file count; its data does not', async () => {
  const { dir, cleanup } = await tempDir('routine-code-');
  try {
    await mkdir(join(dir, 'scripts', 'lib'), { recursive: true });
    await writeFile(join(dir, 'scripts', 'informe.py'), 'from lib import datos\nprint(datos.x)\n');
    await writeFile(join(dir, 'scripts', 'lib', 'datos.py'), 'x = 1\n');
    await writeFile(join(dir, 'scripts', 'ventas.csv'), 'a\n1\n');
    const print = async () => {
      const p = await commandPrint(['python3', 'scripts/informe.py', 'scripts/ventas.csv'], { cwd: dir, projectPath: dir }, [], join(dir, '.trash'));
      assert.ok(p.ok);
      return p.print;
    };
    const first = await print();
    await writeFile(join(dir, 'scripts', 'ventas.csv'), 'a\n2\n');
    assert.notEqual(await print(), first, 'a file the command names counts, whatever its kind');
    const named = await print();
    await writeFile(join(dir, 'scripts', 'otra.csv'), 'a\n3\n');
    assert.equal(await print(), named, 'data next to it that it does not name: not watched');
    await writeFile(join(dir, 'scripts', 'lib', 'datos.py'), 'x = 2\n');
    assert.notEqual(await print(), named, 'a helper it imports');
    const helper = await print();
    await writeFile(join(dir, 'requirements.txt'), 'requests\n');
    assert.notEqual(await print(), helper, 'a lock file up to the project');
    const locked = await print();
    await mkdir(join(dir, 'scripts', 'node_modules'));
    assert.notEqual(await print(), locked, 'a node_modules that appears next to it (the same walker as a page\'s program)');
    // A tool without an extension, given to Python: its folder is watched too.
    await mkdir(join(dir, 'bin'));
    await writeFile(join(dir, 'bin', 'tool'), 'import ayuda\n');
    await writeFile(join(dir, 'bin', 'ayuda.py'), 'X = 1\n');
    const tool = async () => { const p = await commandPrint(['/usr/bin/python3', 'bin/tool'], { cwd: dir, projectPath: dir }, [], join(dir, '.trash')); assert.ok(p.ok); return p.print; };
    const before = await tool();
    await writeFile(join(dir, 'bin', 'ayuda.py'), 'X = 2\n');
    assert.notEqual(await tool(), before, 'python3 by its path, an extensionless tool');
    // Each file's hash is kept beside the print: the card can name what changed.
    const p = await commandPrint(['python3', 'scripts/informe.py'], { cwd: dir, projectPath: dir }, [], join(dir, '.trash'));
    assert.ok(p.ok && p.parts);
    assert.ok(p.ok && p.parts!['scripts/informe.py'] && p.parts!['scripts/lib/datos.py'] && p.parts!['requirements.txt'], JSON.stringify(p.ok && p.parts));
  } finally { await cleanup(); }
});

test('a proposal that keeps the command keeps the approval as it was: code changed meanwhile still asks', async () => {
  const s = await setup();
  try {
    s.code['/w'] = { print: 'v1' };
    const made = await s.r.add(script('informe'));
    // A session changes helper.py, then proposes a new hour: accepting it binds nothing new.
    s.code['/w'] = { print: 'v2' };
    await s.r.update(made.id, { command: ['python3', 'informe.py'], schedule: '0 10 * * *' });
    s.set('2026-11-01T10:00:10');
    await s.r.tick(); await s.r.delivered();
    assert.deepEqual(s.scripts, [], 'the changed code does not run');
    assert.equal(runsOf(s, 'informe').at(-1)!.error, 'code-changed');
    // A routine that becomes a script is bound when it does.
    const ai = await s.r.add({ name: 'ia', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 9 * * *', missed: 'once', notify: 'problems' });
    await s.r.update(ai.id, { kind: 'script', command: ['python3', 'informe.py'] });
    s.set('2026-11-02T09:00:10');
    await s.r.tick(); await s.r.delivered();
    assert.ok((s.scripts as string[]).includes('ia'), 'bound to the code as it was when it became a script: it runs');
    const other = await s.r.add({ name: 'otra', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 9 * * *', missed: 'once', notify: 'problems' });
    await assert.rejects(s.r.approveCode(other.id, 'v2'), /not-found/, 'an AI routine has no code to approve');
  } finally { await s.cleanup(); }
});

test('a worktree routine: the card shows and approves the code where it ran, so «Permitir» ends the loop; it names the files that changed', async () => {
  const s = await setup();
  try {
    s.code['/w'] = { print: 'p1', files: ['informe.py'], parts: { 'informe.py': 'a', 'lib/x.py': 'b' } };
    const made = await s.r.add(script('informe', '/w', 'worktree'));
    // The worktree gets the committed code, not what the project's folder holds now.
    s.code['/w-copia'] = { print: 'c1', files: ['informe.py'], parts: { 'informe.py': 'a', 'lib/x.py': 'c', 'lib/y.py': 'd' }, code: { file: 'informe.py', text: 'print(1)' } };
    s.set('2026-11-01T09:00:10');
    await s.r.tick(); await s.r.delivered();
    assert.deepEqual(s.scripts, []);
    const card = await s.r.codeCard(made.id);
    assert.ok('print' in card);
    assert.equal(card.print, 'c1', 'what the run saw');
    assert.deepEqual(card.changed, ['lib/x.py', 'lib/y.py']);
    await s.r.approveCode(made.id, 'c1');
    s.set('2026-11-02T09:00:10');
    await s.r.tick(); await s.r.delivered();
    assert.deepEqual(s.scripts, ['informe'], 'approved as the worktree has it: it runs');
  } finally { await s.cleanup(); }
});
