import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { showFile, showFileTool, type KeptResult } from '../src/core/show-file.ts';
import { SHOW_FILE_TOOL, INLINE_MAX, copyLine, inlinePicture, shownFileOf, shownLine, shownTarget } from '../src/shared/show-file.ts';
import { MAX_VIEW } from '../src/system/files.ts';
import { transcriptToEvents } from '../src/engine/transcript.ts';
import { reduceChat, type ChatItem } from '../src/shared/chat.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c40000000049454e44ae426082', 'hex');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1');

/** A project with a session folder inside it, a picture, a PDF and a report; and a folder outside. */
/** A result without its size, where the size is not the point. */
const where = (r: Awaited<ReturnType<typeof showFile>>) => { if (!r.ok) return r; const { size: _size, ...rest } = r; return rest; };

async function world() {
  const t = await tempDir();
  const project = join(t.dir, 'project');
  const cwd = join(project, 'web');
  const outside = join(t.dir, 'outside');
  const secret = join(t.dir, 'claude');
  await mkdir(join(cwd, 'out'), { recursive: true });
  await mkdir(outside);
  await mkdir(secret);
  await mkdir(join(project, '.git'));
  await writeFile(join(cwd, 'out', 'chart.png'), PNG);
  await writeFile(join(cwd, 'out', 'report.pdf'), PDF);
  await writeFile(join(cwd, 'notes.csv'), 'a,b\n1,2\n');
  await writeFile(join(cwd, 'fake.png'), 'not a picture');
  await writeFile(join(project, 'cover.png'), PNG);
  await writeFile(join(project, '.git', 'config'), '[core]\n');
  await writeFile(join(outside, 'secret.png'), PNG);
  await writeFile(join(secret, '.credentials.json'), '{}');
  return { ...t, project, cwd, outside, secret, forbidden: [secret] };
}

test('show_file: a picture and a PDF inside the session folder are shown, by absolute or relative path', async () => {
  const w = await world();
  try {
    const base = { cwd: w.cwd, projectPath: w.project, forbidden: w.forbidden };
    assert.deepEqual(where(await showFile({ ...base, path: join(w.cwd, 'out', 'chart.png') })), { ok: true, scope: 'session', path: 'out/chart.png', kind: 'image' });
    assert.deepEqual(await showFile({ ...base, path: 'out/report.pdf' }), { ok: true, scope: 'session', path: 'out/report.pdf', kind: 'pdf', size: PDF.length });
    assert.deepEqual(where(await showFile({ ...base, path: './out/../out/chart.png' })), { ok: true, scope: 'session', path: 'out/chart.png', kind: 'image' });
  } finally { await w.cleanup(); }
});

test('show_file: a file of the project outside the session folder is shown from the project', async () => {
  const w = await world();
  try {
    assert.deepEqual(where(await showFile({ cwd: w.cwd, projectPath: w.project, forbidden: w.forbidden, path: join(w.project, 'cover.png') })), { ok: true, scope: 'project', path: 'cover.png', kind: 'image' });
    assert.deepEqual(where(await showFile({ cwd: w.cwd, projectPath: w.project, forbidden: w.forbidden, path: '../cover.png' })), { ok: true, scope: 'project', path: 'cover.png', kind: 'image' });
  } finally { await w.cleanup(); }
});

test('show_file: a root behind a symlink is the same folder, spelt either way', async () => {
  const w = await world();
  try {
    const alias = join(w.dir, 'alias');
    // A link to a folder needs its type on Windows; elsewhere the argument is ignored.
    await symlink(w.project, alias, 'dir');
    const real = await realpath(w.project);
    const realChart = join(real, 'web', 'out', 'chart.png');
    // The session sees the alias; the path comes physical.
    assert.deepEqual(where(await showFile({ cwd: join(alias, 'web'), projectPath: alias, forbidden: [], path: realChart })), { ok: true, scope: 'session', path: 'out/chart.png', kind: 'image' });
    // The session sees the real folder; the path comes through the alias.
    assert.deepEqual(where(await showFile({ cwd: join(real, 'web'), projectPath: real, forbidden: [], path: join(alias, 'web', 'out', 'chart.png') })), { ok: true, scope: 'session', path: 'out/chart.png', kind: 'image' });
    assert.deepEqual(where(await showFile({ cwd: join(real, 'web'), projectPath: real, forbidden: [], path: join(alias, 'cover.png') })), { ok: true, scope: 'project', path: 'cover.png', kind: 'image' });
    // A missing file behind the alias is missing, not outside.
    assert.deepEqual(await showFile({ cwd: join(real, 'web'), projectPath: real, forbidden: [], path: join(alias, 'web', 'out', 'nope.png') }), { ok: false, error: 'not-found' });
  } finally { await w.cleanup(); }
});

test('show_file: a session in a worktree outside its project shows from both', async () => {
  const w = await world();
  try {
    const wt = join(w.dir, 'worktrees', 'feature');
    await mkdir(join(wt, 'shots'), { recursive: true });
    await writeFile(join(wt, 'shots', 'home.png'), PNG);
    const base = { cwd: wt, projectPath: w.project, forbidden: w.forbidden };
    assert.deepEqual(where(await showFile({ ...base, path: 'shots/home.png' })), { ok: true, scope: 'session', path: 'shots/home.png', kind: 'image' });
    assert.deepEqual(where(await showFile({ ...base, path: join(w.project, 'cover.png') })), { ok: true, scope: 'project', path: 'cover.png', kind: 'image' });
    assert.deepEqual(await showFile({ ...base, path: join(w.outside, 'secret.png') }), { ok: false, error: 'outside' });
  } finally { await w.cleanup(); }
});

test('show_file: nothing outside the folder or the project, through .. or a symlink, nor .git or a forbidden folder', async () => {
  const w = await world();
  try {
    const base = { cwd: w.cwd, projectPath: w.project, forbidden: w.forbidden };
    assert.deepEqual(await showFile({ ...base, path: join(w.outside, 'secret.png') }), { ok: false, error: 'outside' });
    assert.deepEqual(await showFile({ ...base, path: '../../outside/secret.png' }), { ok: false, error: 'outside' });
    await symlink(join(w.outside, 'secret.png'), join(w.cwd, 'escape.png'));
    assert.deepEqual(await showFile({ ...base, path: 'escape.png' }), { ok: false, error: 'outside' }, 'a symlink that leaves the folder');
    await symlink(w.outside, join(w.cwd, 'escape-dir'));
    assert.deepEqual(await showFile({ ...base, path: 'escape-dir/secret.png' }), { ok: false, error: 'outside' }, 'a symlinked folder that leaves it');
    assert.deepEqual(await showFile({ ...base, path: join(w.project, '.git', 'config') }), { ok: false, error: 'forbidden' });
    // A forbidden folder (Claude Code's, credentials) even when it sits inside the project.
    const inProject = join(w.project, 'claude-home');
    await mkdir(inProject);
    await writeFile(join(inProject, '.credentials.json'), '{}');
    assert.deepEqual(await showFile({ ...base, forbidden: [inProject], path: join(inProject, '.credentials.json') }), { ok: false, error: 'forbidden' });
    assert.deepEqual(await showFile({ ...base, path: join(w.secret, '.credentials.json') }), { ok: false, error: 'outside' });
    assert.deepEqual(await showFile({ ...base, path: 'out' }), { ok: false, error: 'not-a-file' });
    assert.deepEqual(await showFile({ ...base, path: 'out/missing.png' }), { ok: false, error: 'not-found' });
    assert.deepEqual(await showFile({ ...base, path: '' }), { ok: false, error: 'invalid' });
    assert.deepEqual(await showFile({ ...base, path: 'a\0b' }), { ok: false, error: 'invalid' });
  } finally { await w.cleanup(); }
});

test('show_file: a type outside the list, or a picture whose bytes are not one, is a plain file card', async () => {
  const w = await world();
  try {
    const base = { cwd: w.cwd, projectPath: w.project, forbidden: w.forbidden };
    assert.deepEqual(where(await showFile({ ...base, path: 'notes.csv' })), { ok: true, scope: 'session', path: 'notes.csv', kind: 'file' });
    assert.deepEqual(where(await showFile({ ...base, path: 'fake.png' })), { ok: true, scope: 'session', path: 'fake.png', kind: 'file' });
    // A picture by its bytes whatever its name is one (the viewer's sniffing): the card draws it.
    await writeFile(join(w.cwd, 'chart.bin'), PNG);
    assert.deepEqual(where(await showFile({ ...base, path: 'chart.bin' })), { ok: true, scope: 'session', path: 'chart.bin', kind: 'image' });
    // Too big for the viewer (over 50 MB, a sparse file): a file card, never drawn.
    const big = join(w.cwd, 'huge.png');
    await writeFile(big, PNG);
    await truncate(big, MAX_VIEW + 1);
    assert.deepEqual(await showFile({ ...base, path: 'huge.png' }), { ok: true, scope: 'session', path: 'huge.png', kind: 'file', size: MAX_VIEW + 1 });
  } finally { await w.cleanup(); }
});

test('the card is drawn from the tool call itself: live and after the history is read again from the transcript', () => {
  const L = (o: unknown) => JSON.stringify(o);
  const lines = [
    L({ type: 'user', uuid: 'u1', parentUuid: null, isSidechain: false, timestamp: '2026-11-04T10:00:00Z', message: { role: 'user', content: 'make the chart' } }),
    L({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', isSidechain: false, timestamp: '2026-11-04T10:00:05Z', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 's1', name: SHOW_FILE_TOOL, input: { path: '/work/web/out/chart.png', caption: 'Sales by month' } }] } }),
    L({ type: 'user', uuid: 'u2', parentUuid: 'a1', isSidechain: false, timestamp: '2026-11-04T10:00:06Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 's1', content: [{ type: 'text', text: `${shownLine({ scope: 'session', kind: 'image', size: 2048, path: 'out/my chart.png' })}\nShown to the user.` }] }] } }),
    L({ type: 'assistant', uuid: 'a2', parentUuid: 'u2', isSidechain: false, timestamp: '2026-11-04T10:00:07Z', message: { id: 'm2', role: 'assistant', content: [{ type: 'tool_use', id: 's2', name: SHOW_FILE_TOOL, input: { path: '/etc/passwd', caption: 'x' } }] } }),
    L({ type: 'user', uuid: 'u3', parentUuid: 'a2', isSidechain: false, timestamp: '2026-11-04T10:00:08Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 's2', is_error: true, content: [{ type: 'text', text: 'Not shown.' }] }] } }),
  ];
  const items = transcriptToEvents(lines).reduce<ChatItem[]>((acc, e) => reduceChat(acc, e), []);
  const cards = items.map(shownFileOf).filter(Boolean);
  assert.deepEqual(cards, [{ path: '/work/web/out/chart.png', caption: 'Sales by month', target: { scope: 'session', kind: 'image', size: 2048, path: 'out/my chart.png' } }], 'the refused call is not a card');
  // A transcript from before the first line: a card that finds the file by the path as spelt.
  assert.deepEqual(shownFileOf({ kind: 'tool', id: 'o', name: SHOW_FILE_TOOL, input: { path: 'a.png', caption: '' }, running: false, result: { text: 'Shown to the user.', isError: false } }), { path: 'a.png', caption: '', target: null });
  // Drawn only when the server said it is a picture, and not too big.
  assert.equal(inlinePicture('image', INLINE_MAX), true);
  assert.equal(inlinePicture('image', INLINE_MAX + 1), false);
  assert.equal(inlinePicture('file', 10), false);
  assert.equal(inlinePicture('pdf', 10), false);
  // Still running, or another server's tool with the same short name: no card.
  assert.equal(shownFileOf({ kind: 'tool', id: 'x', name: SHOW_FILE_TOOL, input: { path: 'a.png' }, running: true }), null);
  assert.equal(shownFileOf({ kind: 'tool', id: 'y', name: 'mcp__other__show_file', input: { path: 'a.png' }, running: false, result: { text: '', isError: false } }), null);
});

test('the tool line carries the path encoded, so a name with a newline or a percent sign survives', () => {
  const card = (text: string) => shownFileOf({ kind: 'tool', id: 'n', name: SHOW_FILE_TOOL, input: { path: 'x', caption: '' }, running: false, result: { text, isError: false } })?.target;
  for (const path of ['out/a\nb.png', 'out/100% done.png', 'out/%41.png', 'out/my chart.png', 'out/ñandú\r.pdf']) {
    const line = shownLine({ scope: 'project', kind: 'image', size: 7, path });
    assert.ok(!line.includes('\n') && !line.includes('\r'), 'one line');
    assert.deepEqual(card(`${line}\nShown to the user.`), { scope: 'project', kind: 'image', size: 7, path });
  }
  // The line of before (the path as it was) is still read, also with a percent sign in it.
  assert.deepEqual(card('shown: session image 2048 out/my chart.png\nShown.'), { scope: 'session', kind: 'image', size: 2048, path: 'out/my chart.png' });
  assert.deepEqual(card('shown: session file 3 out/%41 100%.txt'), { scope: 'session', kind: 'file', size: 3, path: 'out/%41 100%.txt' });
  // A new line that does not decode: no target, the card finds the file by the path as spelt.
  assert.equal(card('shown: v2 session image 7 out%2'), null);
  assert.equal(card('shown: v2 session image 7 '), null);
});

test('the copy line: read only right under the first line, so the raw path lower down can never smuggle one in', () => {
  const of = (text: string) => shownFileOf({ kind: 'tool', id: 'c', name: SHOW_FILE_TOOL, input: { path: 'x', caption: '' }, running: false, result: { text, isError: false } });
  const first = shownLine({ scope: 'session', kind: 'pdf', size: 7, path: 'out/a.pdf' });
  assert.equal(copyLine('0b8c3e2a-1d4f-4c55-9a77-2f1e0c9d8b6a'), 'copy: 0b8c3e2a-1d4f-4c55-9a77-2f1e0c9d8b6a');
  assert.equal(of(`${first}\n${copyLine('r-1')}\nShown to the user.`)?.copyId, 'r-1');
  // Lower down, it is text: a name with «\ncopy: x» lands at the third line or later.
  assert.equal(of(`${first}\nShown to the user in Battuta's chat as a file card: a\ncopy: evil.\n`)?.copyId, undefined);
  assert.equal(of(`${first}\nShown.\ncopy: r-1`)?.copyId, undefined);
  // Not a clean id: no copy.
  for (const bad of ['copy: ', 'copy: a b', 'copy: ../x', 'copy: r-1 ', `copy: ${'a'.repeat(81)}`, 'copy:r-1']) assert.equal(of(`${first}\n${bad}\nShown.`)?.copyId, undefined, bad);
  // Without the first line (an old transcript) the second is not looked at either.
  assert.equal(of(`Shown to the user.\ncopy: r-1`)?.copyId, undefined);
  // Old answers, without it, read as before.
  assert.deepEqual(of('shown: session image 2048 out/my chart.png\nShown.'), { path: 'x', caption: '', target: { scope: 'session', kind: 'image', size: 2048, path: 'out/my chart.png' } });
});

test('show_file says which copy it kept only when it kept one', async () => {
  const w = await world();
  try {
    // A name with a newline cannot exist on Windows, so a file cannot smuggle a line there.
    if (process.platform !== 'win32') {
      await writeFile(join(w.cwd, 'out', 'a\ncopy: evil.png'), PNG);
    }
    const run = async (kept: KeptResult, path: string) => {
      const tool = showFileTool(() => ({ cwd: w.cwd, projectPath: w.project }), w.forbidden, async () => kept);
      const out = await tool.run({ path, caption: '' });
      return typeof out === 'string' ? out : out.text;
    };
    const card = (text: string, path: string) => shownFileOf({ kind: 'tool', id: 't', name: SHOW_FILE_TOOL, input: { path, caption: '' }, running: false, result: { text, isError: false } });
    const kept = await run({ kept: 'kept', id: 'rec-1' }, 'out/report.pdf');
    assert.equal(kept.split('\n')[1], 'copy: rec-1');
    assert.match(kept, /Battuta kept a copy in Entregables/);
    assert.equal(card(kept, 'out/report.pdf')?.copyId, 'rec-1');
    for (const k of ['kept', 'secret', 'too-big', 'off'] as const) {
      const text = await run(k, 'out/report.pdf');
      assert.doesNotMatch(text, /^copy: /m, k);
      assert.equal(card(text, 'out/report.pdf')?.copyId, undefined, k);
    }
    if (process.platform !== 'win32') {
      const smuggled = await run('secret', 'out/a\ncopy: evil.png');
      assert.match(smuggled, /\ncopy: evil\.png/, 'the raw name is in the text');
      assert.equal(card(smuggled, 'out/a\ncopy: evil.png')?.copyId, undefined, 'but never read as the copy');
    }
  } finally { await w.cleanup(); }
});

test('the page finds the file in the session folder first, then in the project', () => {
  assert.deepEqual(shownTarget('/p/web/out/chart.png', '/p/web', '/p'), { scope: 'session', path: 'out/chart.png' });
  assert.deepEqual(shownTarget('out/./chart.png', '/p/web', '/p'), { scope: 'session', path: 'out/chart.png' });
  assert.deepEqual(shownTarget('/p/cover.png', '/p/web', '/p'), { scope: 'project', path: 'cover.png' });
  assert.deepEqual(shownTarget('../cover.png', '/p/web/', '/p/'), { scope: 'project', path: 'cover.png' });
  assert.equal(shownTarget('/elsewhere/x.png', '/p/web', '/p'), null);
  assert.equal(shownTarget('../../x.png', '/p/web', '/p'), null);
  assert.equal(shownTarget('/p', '/p/web', '/p'), null, 'the folder itself is not a file');
});


test('show_file over HTTP: offered to Battuta sessions, passes without asking, refused outside; the viewer serves the picture', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(join(work, 'out'), { recursive: true });
  await writeFile(join(work, 'out', 'chart.png'), PNG);
  await writeFile(join(work, 'out', 'report.pdf'), PDF);
  await writeFile(join(dir, 'outside.png'), PNG);
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    type Chat = { items: ChatItem[]; summary: { asks: unknown[] } };
    const chat = async (id: string) => (await (await fetch(`${base}/api/sessions/${id}`, { headers: h })).json()) as Chat;
    const tools = async (id: string) => (await chat(id)).items.filter((i): i is Extract<ChatItem, { kind: 'tool' }> => i.kind === 'tool' && i.name === SHOW_FILE_TOOL && !i.running);

    const { id } = (await (await post('/api/sessions', { cwd: work, text: 'show out/chart.png', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await tools(id)).length === 1);
    const t = engine.sessions[0]!.opts.tools?.find((x) => x.name === 'show_file');
    assert.ok(t, 'offered to the session');
    assert.equal(t.readOnly, true);
    assert.match(engine.sessions[0]!.opts.startContext ?? '', /show_file/, 'the note every session gets tells it about the tool');
    const [shown] = await tools(id);
    assert.equal(shown!.result?.isError, false, shown!.result?.text ?? '');
    assert.deepEqual(shown!.input, { path: 'out/chart.png', caption: 'Así queda' });
    // With the id of the copy Entregables kept of this version: the card opens that one.
    const { copyId, where: at, ...seen } = shownFileOf(shown!)!;
    assert.deepEqual(seen, { path: 'out/chart.png', caption: 'Así queda', target: { scope: 'session', kind: 'image', size: PNG.length, path: 'out/chart.png' } });
    assert.match(at ?? '', /out(?:%2F|%5C|[\\/])chart\.png$/, 'and where the file was, whole');
    assert.match(copyId ?? '', /^[0-9A-Za-z-]{1,80}$/);
    assert.equal((await chat(id)).summary.asks.length, 0, 'no permission asked');
    assert.equal(engine.sessions[0]!.answers.length, 0, 'nothing waited for the user');

    // The card's picture, through the viewer route and its checks.
    const view = await fetch(`${base}/api/panel/session/${id}/fs/view?path=${encodeURIComponent('out/chart.png')}`, { headers: h });
    assert.equal(view.status, 200);
    assert.equal(view.headers.get('content-type'), 'image/png');
    assert.equal(view.headers.get('x-content-type-options'), 'nosniff');

    // A PDF: shown as a file card; refused outside the folder, with an error the model reads.
    await post(`/api/sessions/${id}/messages`, { text: 'show out/report.pdf', mode: 'now' });
    await until(async () => (await tools(id)).length === 2);
    assert.match((await tools(id))[1]!.result!.text, /PDF/);
    await post(`/api/sessions/${id}/messages`, { text: `show ${join(dir, 'outside.png')}`, mode: 'now' });
    await until(async () => (await tools(id)).length === 3);
    const refused = (await tools(id))[2]!;
    assert.equal(refused.result?.isError, true);
    assert.match(refused.result!.text, /outside/);
    assert.equal(shownFileOf(refused), null);

    // Swapped after the call for a symlink out of the folder: the viewer checks again and refuses.
    await rename(join(work, 'out', 'chart.png'), join(work, 'out', 'old.png'));
    await symlink(join(dir, 'outside.png'), join(work, 'out', 'chart.png'));
    assert.equal((await fetch(`${base}/api/panel/session/${id}/fs/view?path=${encodeURIComponent('out/chart.png')}`, { headers: h })).status, 403);

    // A session in a subfolder of a project shows a file of the project: the card reads it from the project.
    await post('/api/projects', { path: work });
    await mkdir(join(work, 'web'));
    await rm(join(work, 'out', 'chart.png'));
    await writeFile(join(work, 'cover.png'), PNG);
    const { id: sub } = (await (await post('/api/sessions', { cwd: join(work, 'web'), text: 'show ../cover.png', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await tools(sub)).length === 1);
    const card = shownFileOf((await tools(sub))[0]!);
    assert.deepEqual(card?.target, { scope: 'project', kind: 'image', size: PNG.length, path: 'cover.png' });
    const project = (await (await fetch(`${base}/api/projects`, { headers: h })).json() as { id: string; path: string }[]).find((p) => p.path === work)!;
    const fromProject = await fetch(`${base}/api/panel/project/${project.id}/fs/view?path=cover.png`, { headers: h });
    assert.equal(fromProject.status, 200);
    assert.equal(fromProject.headers.get('content-type'), 'image/png');
  } finally {
    await app.close();
    await cleanup();
  }
});
