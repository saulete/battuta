import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { claudeSlug, dropProjects, eraseClaudeFolder, eraseClaudeSession, plansIn } from '../src/system/claude-erase.ts';
import { tempDir } from './helpers.ts';

/**
 * What Claude Code keeps of a session and of a folder, erased for good (a project erased for good by
 * its app): every place it writes, by the session's id or by the folder's path, and nothing of another
 * session or folder. All the data is invented.
 */
const exists = (p: string) => stat(p).then(() => true, () => false);
const MARK = 'Marcador-claude-inventado-77c1';

async function allText(dir: string): Promise<string> {
  let out = '';
  const walk = async (d: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) out += `\n${p}\n${await readFile(p, 'utf8')}`;
    }
  };
  await walk(dir);
  return out;
}

async function setup() {
  const { dir, cleanup } = await tempDir();
  const claude = join(dir, 'claude');
  const config = join(claude, '.claude.json');
  const folder = join(dir, 'proyectos', 'Casos', 'La terminal-abc123');
  const other = join(dir, 'proyectos', 'otro');
  const id = '0f0f0f0f-0000-4000-8000-0000000000c1';
  const keep = '0f0f0f0f-0000-4000-8000-0000000000c2';
  const slug = join(claude, 'projects', claudeSlug(folder));
  const otherSlug = join(claude, 'projects', claudeSlug(other));
  await mkdir(join(slug, id, 'subagents'), { recursive: true });
  await mkdir(join(slug, 'memory'), { recursive: true });
  await mkdir(otherSlug, { recursive: true });
  await writeFile(join(slug, `${id}.jsonl`), `{"cwd":${JSON.stringify(folder)},"sessionId":"${id}","message":"${MARK} plan en ${join(claude, 'plans', 'calm-river.md')}"}\n`);
  await writeFile(join(slug, id, 'subagents', 'agent-1.jsonl'), `{"text":"${MARK}"}\n`);
  await writeFile(join(slug, 'memory', 'MEMORY.md'), `${MARK}\n`);
  await writeFile(join(otherSlug, `${keep}.jsonl`), `{"cwd":${JSON.stringify(other)},"message":"se queda"}\n`);
  for (const [sub, name] of [['file-history', id], ['session-env', id]] as const) {
    await mkdir(join(claude, sub, name), { recursive: true });
    await writeFile(join(claude, sub, name, 'x'), MARK);
  }
  await mkdir(join(claude, 'debug'), { recursive: true });
  await writeFile(join(claude, 'debug', `${id}.txt`), MARK);
  await writeFile(join(claude, 'debug', `${keep}.txt`), 'se queda');
  await mkdir(join(claude, 'todos'), { recursive: true });
  await writeFile(join(claude, 'todos', `${id}-agent-${id}.json`), MARK);
  await mkdir(join(claude, 'telemetry'), { recursive: true });
  await writeFile(join(claude, 'telemetry', `1p_failed_events.${id}.0f0f.json`), MARK);
  await mkdir(join(claude, 'plans'), { recursive: true });
  await writeFile(join(claude, 'plans', 'calm-river.md'), MARK);
  await writeFile(join(claude, 'plans', 'other-plan.md'), 'se queda');
  await mkdir(join(claude, 'paste-cache'), { recursive: true });
  await writeFile(join(claude, 'paste-cache', 'abc123.txt'), MARK);
  await writeFile(join(claude, 'history.jsonl'), [
    { display: `${MARK} escrito`, pastedContents: { 1: { id: 1, type: 'text', contentHash: 'abc123' } }, project: folder, sessionId: id },
    { display: `${MARK} desde otra`, pastedContents: {}, project: join(folder, 'informes'), sessionId: 'x' },
    { display: 'se queda', pastedContents: {}, project: other, sessionId: keep },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n');
  const projects = { [folder]: { lastSessionId: id, allowedTools: [] }, [join(folder, 'sub')]: { a: 1 }, [other]: { lastSessionId: keep } };
  await writeFile(config, JSON.stringify({ numStartups: 3, projects }, null, 2));
  await mkdir(join(claude, 'backups'), { recursive: true });
  await writeFile(join(claude, 'backups', '.claude.json.backup.1700000000000'), JSON.stringify({ projects }));
  return { dir, cleanup, claude, config, folder, other, id, keep, slug, otherSlug };
}

test('a session erased: its transcript, subagents, history, env, debug log, todos, telemetry, plans and typed lines go; another stays', async () => {
  const t = await setup();
  try {
    const left = await eraseClaudeSession(t.claude, t.id);
    assert.deepEqual(left, []);
    for (const p of [join(t.slug, `${t.id}.jsonl`), join(t.slug, t.id), join(t.claude, 'file-history', t.id), join(t.claude, 'session-env', t.id),
      join(t.claude, 'debug', `${t.id}.txt`), join(t.claude, 'todos', `${t.id}-agent-${t.id}.json`), join(t.claude, 'telemetry', `1p_failed_events.${t.id}.0f0f.json`),
      join(t.claude, 'plans', 'calm-river.md'), join(t.claude, 'paste-cache', 'abc123.txt')]) {
      assert.equal(await exists(p), false, p);
    }
    for (const p of [join(t.otherSlug, `${t.keep}.jsonl`), join(t.claude, 'debug', `${t.keep}.txt`), join(t.claude, 'plans', 'other-plan.md')]) assert.equal(await exists(p), true, p);
    const history = await readFile(join(t.claude, 'history.jsonl'), 'utf8');
    assert.equal(history.includes(`${MARK} escrito`), false);
    assert.equal(history.includes('se queda'), true);
    // Twice is the same: nothing left, nothing to say.
    assert.deepEqual(await eraseClaudeSession(t.claude, t.id), []);
  } finally { await t.cleanup(); }
});

test('a folder erased: its lines of history, its entries in .claude.json and its backups, and its memory go; another folder stays', async () => {
  const t = await setup();
  try {
    await eraseClaudeSession(t.claude, t.id);
    const left = await eraseClaudeFolder(t.claude, t.config, t.folder);
    assert.deepEqual(left, []);
    assert.equal(await exists(t.slug), false, 'the folder of its conversations and memory');
    assert.equal(await exists(join(t.otherSlug, `${t.keep}.jsonl`)), true);
    const config = JSON.parse(await readFile(t.config, 'utf8')) as { numStartups: number; projects: Record<string, unknown> };
    assert.deepEqual(Object.keys(config.projects), [t.other]);
    assert.equal(config.numStartups, 3);
    const backup = await readFile(join(t.claude, 'backups', '.claude.json.backup.1700000000000'), 'utf8');
    // A path as JSON writes it: on Windows, each «\\» doubled.
    const inJson = (p: string) => JSON.stringify(p).slice(1, -1);
    assert.equal(backup.includes(inJson(t.folder)), false);
    assert.equal(backup.includes(inJson(t.other)), true);
    const all = await allText(t.claude);
    assert.equal(all.includes(MARK), false, 'nothing with the mark under Claude Code\'s folder');
    assert.equal(all.includes(t.folder) || all.includes(inJson(t.folder)), false, 'nor the folder\'s path');
  } finally { await t.cleanup(); }
});

test('a transcript of another folder in the same slug folder stays, and so does that folder', async () => {
  const t = await setup();
  try {
    const stranger = '0f0f0f0f-0000-4000-8000-0000000000c3';
    await writeFile(join(t.slug, `${stranger}.jsonl`), `{"cwd":"/otro/sitio","message":"ajeno"}\n`);
    await eraseClaudeSession(t.claude, t.id);
    assert.deepEqual(await eraseClaudeFolder(t.claude, t.config, t.folder), []);
    assert.equal(await exists(join(t.slug, `${stranger}.jsonl`)), true);
    assert.equal(await exists(join(t.slug, 'memory')), false, 'its memory is the folder\'s');
  } finally { await t.cleanup(); }
});

test('nothing through a link and no odd id becomes a path', async () => {
  const t = await setup();
  try {
    const outside = join(t.dir, 'fuera');
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, 'x'), 'no se toca');
    await symlink(outside, join(t.claude, 'file-history', 'linked-id'));
    await eraseClaudeSession(t.claude, 'linked-id');
    assert.equal(await exists(join(outside, 'x')), true);
    assert.deepEqual(await eraseClaudeSession(t.claude, '../../etc'), []);
    assert.equal(await exists(t.config), true);
  } finally { await t.cleanup(); }
});

test('a plan goes only when the transcript names it by its whole path in this Claude Code', () => {
  const home = '/datos/claude';
  const text = `{"m":"Hecho el plan en /datos/claude/plans/calm-river.md y mira plans/other-plan.md, docs/plans/mine.md y /otra/claude/plans/ajeno.md"}`;
  assert.deepEqual(plansIn(text, home), ['calm-river.md']);
  // As JSON writes a Windows path: its backslashes doubled.
  const win = 'C:\\Users\\ana\\.claude';
  assert.deepEqual(plansIn(JSON.stringify({ m: `plan en ${win}\\plans\\fox.md y plans\\no.md` }), win), ['fox.md']);
});

test('.claude.json changed while it is read: the change stays and the folder\'s entry still goes', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, '.claude.json');
    await writeFile(file, JSON.stringify({ theme: 'dark', projects: { '/w/caso': { a: 1 }, '/w/otro': { b: 2 } } }));
    let once = true;
    const ok = await dropProjects(file, '/w/caso', {
      afterRead: async () => {
        if (!once) return;
        once = false;
        // Claude Code writes the person's settings in that gap.
        await writeFile(file, JSON.stringify({ theme: 'light', numStartups: 9, projects: { '/w/caso': { a: 1 }, '/w/otro': { b: 2 } } }));
      },
    });
    assert.equal(ok, true);
    const v = JSON.parse(await readFile(file, 'utf8')) as { theme: string; numStartups: number; projects: Record<string, unknown> };
    assert.equal(v.theme, 'light');
    assert.equal(v.numStartups, 9);
    assert.deepEqual(Object.keys(v.projects), ['/w/otro']);
    // A file that keeps changing is not rewritten: said as not done.
    const busy = await dropProjects(file, '/w/otro', { afterRead: () => writeFile(file, `${JSON.stringify({ projects: { '/w/otro': {} }, n: Math.random() })}`) });
    assert.equal(busy, false);
  } finally { await cleanup(); }
});

test('a .claude.json that is a link or not JSON is not looked at: said as left, never skipped in silence', { skip: process.platform === 'win32' && 'symbolic links' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const broken = join(dir, 'roto.json');
    await writeFile(broken, '{"projects": {"/w/caso": ');
    assert.equal(await dropProjects(broken, '/w/caso'), false);
    assert.equal(await readFile(broken, 'utf8'), '{"projects": {"/w/caso": ', 'left as it was');
    const target = join(dir, 'real.json');
    await writeFile(target, JSON.stringify({ projects: { '/w/caso': {} } }));
    await symlink(target, join(dir, 'enlace.json'));
    assert.equal(await dropProjects(join(dir, 'enlace.json'), '/w/caso'), false);
    assert.equal(await dropProjects(join(dir, 'no-esta.json'), '/w/caso'), true, 'none at all: nothing to do');
    const claude = join(dir, 'claude');
    await mkdir(claude, { recursive: true });
    assert.deepEqual(await eraseClaudeFolder(claude, broken, '/w/caso'), ['claude:config']);
  } finally { await cleanup(); }
});
