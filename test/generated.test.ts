import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { GeneratedFiles, pathsIn } from '../src/core/generated.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { fakeDisk } from './fake-disk.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import { tempDir } from './helpers.ts';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const call = (id: string, name: string, input: Record<string, unknown>): EngineEvent => ({ type: 'assistant', messageId: `m-${id}`, parentToolUseId: null, blocks: [{ kind: 'tool_use', id, name, input }] });
const done = (id: string, text = 'ok'): EngineEvent => ({ type: 'tool-result', toolUseId: id, text, isError: false });
const end: EngineEvent = { type: 'result', ok: true, subtype: 'success', text: 'listo', durationMs: 1, turnCostUsd: 0, usage: null };

async function world() {
  const t = await tempDir();
  const cwd = join(t.dir, 'informes');
  await mkdir(join(cwd, 'out'), { recursive: true });
  await mkdir(join(cwd, '.git'), { recursive: true });
  await mkdir(join(cwd, 'node_modules', 'x'), { recursive: true });
  await mkdir(join(cwd, '.cache'), { recursive: true });
  await writeFile(join(cwd, 'old.pdf'), 'before');
  const published: unknown[] = [];
  const g = new GeneratedFiles({ home: join(t.dir, 'home'), publish: (type, data) => published.push([type, data]), slackMs: 5 });
  await pause(30);
  return { ...t, cwd, g, published };
}

test('a command\'s files: found by their time, also when nothing names them; never .git, node_modules, hidden or older', async () => {
  const w = await world();
  try {
    w.g.observe('s1', w.cwd, call('b1', 'Bash', { command: 'python3 scripts/report_to_pdf.py informes/oct.md' }));
    await writeFile(join(w.cwd, 'out', 'ventas-octubre.pdf'), '%PDF-1.4');
    await writeFile(join(w.cwd, 'out', 'grafica.png'), 'png');
    await writeFile(join(w.cwd, '.git', 'index'), 'x');
    await writeFile(join(w.cwd, 'node_modules', 'x', 'a.js'), 'x');
    await writeFile(join(w.cwd, '.cache', 'c.bin'), 'x');
    await writeFile(join(w.cwd, 'out', '.DS_Store'), 'x');
    await pause(20);
    w.g.observe('s1', w.cwd, done('b1', 'Informe listo: 2 ficheros en out/'));
    // What the session wrote itself stays with the chat's A/M.
    w.g.observe('s1', w.cwd, call('w1', 'Write', { file_path: join(w.cwd, 'informes', 'oct.md'), content: '# Oct' }));
    await mkdir(join(w.cwd, 'informes'), { recursive: true });
    await writeFile(join(w.cwd, 'informes', 'oct.md'), '# Oct');
    w.g.observe('s1', w.cwd, end);
    await w.g.idle();
    const v = await w.g.list('s1', w.cwd);
    assert.deepEqual(v.files.map((f) => f.path).sort(), ['out/grafica.png', 'out/ventas-octubre.pdf']);
    assert.equal(v.partial, false);
    assert.ok(v.files.every((f) => f.exists));
    assert.deepEqual(w.published, [['generated', { sessionId: 's1' }]]);
  } finally { await w.cleanup(); }
});

test('a turn of reading needs no look at the folder; a deleted file stays, marked gone', async () => {
  const w = await world();
  try {
    w.g.observe('s1', w.cwd, call('r1', 'Read', { file_path: join(w.cwd, 'old.pdf') }));
    await writeFile(join(w.cwd, 'out', 'other-program.pdf'), 'x');
    w.g.observe('s1', w.cwd, done('r1'));
    w.g.observe('s1', w.cwd, end);
    await w.g.idle();
    assert.deepEqual((await w.g.list('s1', w.cwd)).files, []);
    assert.deepEqual(w.published, []);
    await pause(30);
    w.g.observe('s1', w.cwd, call('b2', 'Bash', { command: 'make' }));
    await writeFile(join(w.cwd, 'out', 'made.txt'), 'x');
    w.g.observe('s1', w.cwd, done('b2'));
    w.g.observe('s1', w.cwd, end);
    await w.g.idle();
    const { rm } = await import('node:fs/promises');
    await rm(join(w.cwd, 'out', 'made.txt'));
    assert.deepEqual((await w.g.list('s1', w.cwd)).files.map((f) => [f.path, f.exists]), [['out/made.txt', false]]);
  } finally { await w.cleanup(); }
});

test('cp -p or unzip keep an old modification time: found when named; a file only read is never listed', async () => {
  const w = await world();
  try {
    // A synced file the command only reads: its ctime may move (download), its mtime does not.
    await writeFile(join(w.cwd, 'out', 'input.csv'), 'a,b');
    const old = new Date(Date.now() - 30 * 86_400_000);
    await utimes(join(w.cwd, 'out', 'input.csv'), old, old);
    await pause(30);
    w.g.observe('s1', w.cwd, call('b1', 'Bash', { command: 'unzip informes.zip -d out && touch -r out/input.csv out/input.csv' }));
    await writeFile(join(w.cwd, 'out', 'from-zip.pdf'), 'x');
    await utimes(join(w.cwd, 'out', 'from-zip.pdf'), old, old);
    await utimes(join(w.cwd, 'out', 'input.csv'), old, old);
    w.g.observe('s1', w.cwd, done('b1', 'inflating: out/from-zip.pdf'));
    w.g.observe('s1', w.cwd, end);
    await w.g.idle();
    assert.deepEqual((await w.g.list('s1', w.cwd)).files.map((f) => f.path).sort(), ['out/from-zip.pdf', 'out/input.csv'], 'named: both count by their ctime');
  } finally { await w.cleanup(); }
});

test('the walk alone does not count a file whose only change is its ctime (a read synced file)', async () => {
  const w = await world();
  try {
    await writeFile(join(w.cwd, 'out', 'input.csv'), 'a,b');
    const old = new Date(Date.now() - 30 * 86_400_000);
    await utimes(join(w.cwd, 'out', 'input.csv'), old, old);
    await pause(30);
    w.g.observe('s1', w.cwd, call('b1', 'Bash', { command: 'python3 summarize.py' }));
    await utimes(join(w.cwd, 'out', 'input.csv'), old, old);
    w.g.observe('s1', w.cwd, done('b1', 'done'));
    w.g.observe('s1', w.cwd, end);
    await w.g.idle();
    assert.deepEqual((await w.g.list('s1', w.cwd)).files, []);
  } finally { await w.cleanup(); }
});

test('two Battuta sessions in one folder: a file named by one command goes to that session only', async () => {
  const w = await world();
  try {
    w.g.observe('a', w.cwd, call('a1', 'Bash', { command: 'npm run build' }));
    w.g.observe('b', w.cwd, call('b1', 'Bash', { command: 'python3 make_report.py --out out/b-report.pdf' }));
    await writeFile(join(w.cwd, 'out', 'b-report.pdf'), 'x');
    await writeFile(join(w.cwd, 'out', 'unnamed.png'), 'x');
    w.g.observe('a', w.cwd, done('a1', 'built'));
    w.g.observe('b', w.cwd, done('b1', 'written'));
    w.g.observe('a', w.cwd, end);
    w.g.observe('b', w.cwd, end);
    await w.g.idle();
    assert.deepEqual((await w.g.list('a', w.cwd)).files.map((f) => f.path).sort(), ['out/unnamed.png']);
    assert.deepEqual((await w.g.list('b', w.cwd)).files.map((f) => f.path).sort(), ['out/b-report.pdf', 'out/unnamed.png']);
  } finally { await w.cleanup(); }
});

test('a big folder stops at the limits (partial), and a path named in the output is still found', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'big');
    for (let i = 0; i < 40; i++) await mkdir(join(cwd, `d${String(i).padStart(2, '0')}`), { recursive: true });
    await mkdir(join(cwd, 'zz', 'deep'), { recursive: true });
    const g = new GeneratedFiles({ home: join(t.dir, 'home'), publish: () => {}, slackMs: 5, limits: { maxEntries: 10, maxMs: 5000, maxDepth: 12 } });
    await pause(20);
    g.observe('s1', cwd, call('b1', 'Bash', { command: './export.sh' }));
    await writeFile(join(cwd, 'zz', 'deep', 'final.pdf'), 'x');
    await writeFile(join(cwd, 'zz', 'deep', 'unnamed.pdf'), 'x');
    g.observe('s1', cwd, done('b1', 'Wrote zz/deep/final.pdf (3 pages).'));
    g.observe('s1', cwd, end);
    await g.idle();
    const v = await g.list('s1', cwd);
    assert.equal(v.partial, true);
    assert.deepEqual(v.files.map((f) => f.path), ['zz/deep/final.pdf']);
  } finally { await t.cleanup(); }
});

test('a background command that ends after its turn: one more look at its own window', async () => {
  const w = await world();
  try {
    w.g.observe('s1', w.cwd, { type: 'task', phase: 'started', taskId: 'bg1', description: 'render all charts' });
    w.g.observe('s1', w.cwd, call('b1', 'Bash', { command: 'render.sh', run_in_background: true }));
    w.g.observe('s1', w.cwd, done('b1', 'Command running in background with ID: bg1'));
    w.g.observe('s1', w.cwd, end);
    await w.g.idle();
    await writeFile(join(w.cwd, 'out', 'late-chart.png'), 'x');
    w.g.observe('s1', w.cwd, { type: 'task', phase: 'done', taskId: 'bg1', description: 'render all charts' });
    await w.g.idle();
    assert.deepEqual((await w.g.list('s1', w.cwd)).files.map((f) => f.path), ['out/late-chart.png']);
  } finally { await w.cleanup(); }
});

test('symlinks are never followed and nothing outside the folder is listed', async () => {
  const w = await world();
  try {
    const outside = join(w.dir, 'elsewhere');
    await mkdir(outside, { recursive: true });
    await symlink(outside, join(w.cwd, 'link'));
    w.g.observe('s1', w.cwd, call('b1', 'Bash', { command: 'cp a ../elsewhere/x.pdf link/y.pdf' }));
    await writeFile(join(outside, 'x.pdf'), 'x');
    await writeFile(join(outside, 'y.pdf'), 'x');
    w.g.observe('s1', w.cwd, done('b1', `${join(outside, 'x.pdf')} link/y.pdf`));
    w.g.observe('s1', w.cwd, end);
    await w.g.idle();
    const listed = (await w.g.list('s1', w.cwd)).files.map((f) => f.path);
    assert.deepEqual(listed, [], 'neither through the link nor by an absolute path outside');
  } finally { await w.cleanup(); }
});

test('a named path keeps the walk\'s rules for a session too: no hidden folder, no noise, no forbidden root', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'home-as-project');
    for (const d of ['.git/hooks', '.claude', '.ssh', '.cache', 'claude-home', 'out']) await mkdir(join(cwd, d), { recursive: true });
    const g = new GeneratedFiles({ home: join(t.dir, 'battuta'), publish: () => {}, slackMs: 5, forbidden: [join(cwd, 'claude-home')] });
    await pause(30);
    const named = ['.git/hooks/pre-commit', '.claude/settings.json', '.ssh/id_rsa', '.cache/out.json', 'claude-home/notes.txt', 'out/x.tmp', 'out/report.pdf'];
    g.observe('s1', cwd, call('b1', 'Bash', { command: `./setup.sh ${named.join(' ')}` }));
    for (const p of named) await writeFile(join(cwd, p), 'x');
    g.observe('s1', cwd, done('b1', named.join('\n')));
    g.observe('s1', cwd, end);
    await g.idle();
    assert.deepEqual((await g.list('s1', cwd)).files.map((f) => f.path), ['out/report.pdf']);
    const { readdir, readFile } = await import('node:fs/promises');
    const stored = await Promise.all((await readdir(join(t.dir, 'battuta', 'generated'))).map((f) => readFile(join(t.dir, 'battuta', 'generated', f), 'utf8')));
    assert.ok(stored.every((s) => !/\.git|\.claude|\.ssh|claude-home/.test(s)), 'none of them is stored either');
  } finally { await t.cleanup(); }
});

test('paths in a command or its output', () => {
  assert.deepEqual(pathsIn('python3 scripts/report_to_pdf.py "informes/oct 2.md" --out=out/r.pdf; open https://x.com/a.pdf ~/x.txt -o.txt'), ['scripts/report_to_pdf.py', '2.md', 'out/r.pdf']);
  assert.deepEqual(pathsIn('Wrote out/final.pdf.'), ['out/final.pdf']);
});

test('over HTTP: a command of a session writes a PDF and a picture, and the list has them', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'informes');
  await mkdir(work, { recursive: true });
  const msg = 'Genera el informe en PDF';
  const engine = new FakeEngine({ turns: { [msg]: [
    { event: { type: 'assistant', messageId: 'm1', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'python3 build.py' } }] } },
    { delayMs: 20 },
    { files: { [join(work, 'out', 'informe.pdf')]: Buffer.from('%PDF-1.4').toString('base64'), [join(work, 'out', 'grafica.png')]: Buffer.from('png').toString('base64') } },
    { event: { type: 'tool-result', toolUseId: 'b1', text: 'hecho', isError: false } },
    { text: 'Listo.' },
  ] } }, fakeDisk);
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const { id } = (await (await fetch(`${base}/api/sessions`, { method: 'POST', headers: h, body: JSON.stringify({ cwd: work, text: msg, permissionMode: 'default' }) })).json()) as { id: string };
    let files: { path: string; exists: boolean }[] = [];
    for (let i = 0; i < 100 && files.length < 2; i++) {
      await pause(30);
      files = ((await (await fetch(`${base}/api/sessions/${id}/generated`, { headers: h })).json()) as { files: { path: string; exists: boolean }[] }).files;
    }
    assert.deepEqual(files.map((f) => f.path).sort(), ['out/grafica.png', 'out/informe.pdf']);
    assert.equal((await fetch(`${base}/api/sessions/nope/generated`, { headers: h })).status, 404);
    assert.equal((await fetch(`${base}/api/sessions/${id}/generated`)).status, 401);
  } finally { await app.close(); await cleanup(); }
});

const tline = (o: Record<string, unknown>) => JSON.stringify(o);
const toolUse = (at: number, id: string, name: string, input: Record<string, unknown>) => tline({ type: 'assistant', uuid: `a-${id}`, timestamp: new Date(at).toISOString(), message: { id: `m-${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const toolResult = (at: number, id: string, text: string) => tline({ type: 'user', uuid: `u-${id}`, timestamp: new Date(at).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } });

test('transcript: each tool call and its result with their times', async () => {
  const { transcriptToolTimes } = await import('../src/engine/transcript.ts');
  const ev = transcriptToolTimes([toolResult(3000, 'b1', 'hecho'), toolUse(1000, 'b1', 'Bash', { command: 'make' }), 'not json', tline({ type: 'user', message: { content: 'hola' } })]);
  assert.deepEqual(ev.map((x) => [x.at, x.e.type]), [[1000, 'assistant'], [3000, 'tool-result']]);
  assert.equal((ev[1]!.e as { text: string }).text, 'hecho');
});

test('earlier turns: the first list looks at the commands of the transcript, once', async () => {
  const w = await world();
  try {
    await writeFile(join(w.cwd, 'out', 'before.pdf'), 'x');
    await pause(30);
    const t0 = Date.now();
    await writeFile(join(w.cwd, 'out', 'informe-viejo.pdf'), '%PDF');
    await mkdir(join(w.cwd, 'notas'), { recursive: true });
    await writeFile(join(w.cwd, 'notas', 'resumen.md'), '# R');
    await pause(20);
    const t1 = Date.now();
    await pause(30);
    await writeFile(join(w.cwd, 'out', 'after.pdf'), 'x');
    let loads = 0;
    const history = async () => {
      loads++;
      const { transcriptToolTimes } = await import('../src/engine/transcript.ts');
      return transcriptToolTimes([
        toolUse(t0 - 1, 'b1', 'Bash', { command: 'python3 informe.py' }),
        toolUse(t0, 'w1', 'Write', { file_path: join(w.cwd, 'notas', 'resumen.md'), content: '# R' }),
        toolResult(t0 + 1, 'w1', 'ok'),
        toolResult(t1, 'b1', 'listo'),
        toolUse(t1 + 5000, 'r1', 'Read', { file_path: 'x' }),
      ]);
    };
    const v = await w.g.list('s1', w.cwd, history);
    assert.deepEqual(v.files.map((f) => f.path), ['out/informe-viejo.pdf'], 'the Write stays with the chat; before and after the command, out');
    await w.g.list('s1', w.cwd, history);
    assert.equal(loads, 1, 'only once');
    // What a live turn finds afterwards joins the same list.
    await pause(50);
    w.g.observe('s1', w.cwd, call('b2', 'Bash', { command: 'make' }));
    await writeFile(join(w.cwd, 'out', 'nuevo.png'), 'x');
    w.g.observe('s1', w.cwd, done('b2'));
    w.g.observe('s1', w.cwd, end);
    await w.g.idle();
    assert.deepEqual((await w.g.list('s1', w.cwd, history)).files.map((f) => f.path), ['out/nuevo.png', 'out/informe-viejo.pdf']);
    assert.equal(loads, 1);
  } finally { await w.cleanup(); }
});

test('over HTTP: a closed session\'s earlier turns, from its transcript', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'informes');
  await mkdir(join(work, 'out'), { recursive: true });
  const claude = join(dir, 'claude');
  const home = join(dir, 'home');
  const id = '66666666-6666-4666-8666-666666666666';
  const t0 = Date.now();
  await writeFile(join(work, 'out', 'cierre.pdf'), '%PDF');
  const t1 = Date.now() + 5;
  const slug = join(claude, 'projects', work.replace(/[^A-Za-z0-9]/g, '-'));
  await mkdir(slug, { recursive: true });
  await writeFile(join(slug, `${id}.jsonl`), [
    tline({ type: 'user', uuid: 'u0', parentUuid: null, cwd: work, sessionId: id, timestamp: new Date(t0 - 2000).toISOString(), message: { role: 'user', content: 'Genera el cierre' } }),
    toolUse(t0 - 1000, 'b1', 'Bash', { command: 'python3 cierre.py' }),
    toolResult(t1 + 1000, 'b1', 'listo'),
  ].join('\n') + '\n');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'sessions.json'), JSON.stringify({ version: 1, queues: {}, sessions: [{ id, projectPath: work, cwd: work, name: 'cierre', nameSource: 'user', permissionMode: 'default', status: 'closed', origin: 'battuta', totalCostUsd: 0, createdAt: t0 - 3000, updatedAt: t1 + 2000, closedAt: t1 + 2000 }] }));
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(null, fakeDisk) });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const r = (await (await fetch(`${base}/api/sessions/${id}/generated`, { headers: { 'x-battuta-session': session } })).json()) as { files: { path: string }[] };
    assert.deepEqual(r.files.map((f) => f.path), ['out/cierre.pdf']);
  } finally { await app.close(); await cleanup(); }
});
