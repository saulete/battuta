import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { languageNote, sessionContext } from '../src/wiring/session-context.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import type { Lang } from '../src/shared/i18n/t.ts';
import { zipOf } from './archive-fixtures.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * What every session is told at start: in the person's language, the same text for Claude Code and
 * OpenCode (the OpenCode file is made from this same text), and a message in another language is
 * still answered in that one.
 */
type ParentOf = (sessionId: string) => { id: string; name?: string } | null;
const deps = (lang: () => Lang, on: string[] = ['routines', 'library', 'recipes'], parent: ParentOf = () => null) => ({
  modules: { on: (id: string) => on.includes(id) },
  lang,
  team: () => false,
  parent,
  container: false,
});

const daughterNote = (name: string) => `This session answers to the session «${name}». What you write when you end a turn reaches it as a message, and its replies come back to you here. To ask it something, end your turn with the question and wait for its reply: there is no tool to write to it in the middle of a turn. Do not end a turn only to report progress.`;

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
const zip = zipOf([{ name: 'opencode', data: exe }]);
const release: BinaryRelease = {
  id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
  assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
};
const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };

test('the language note: Spanish or English, and what the person writes wins', () => {
  const es = languageNote('es');
  assert.match(es, /Write every message to the user in Spanish: the short lines before and between tool calls as well as your answers/);
  assert.doesNotMatch(es, /English/);
  assert.match(es, /If the user writes to you in another language, answer in that language instead/);
  const en = languageNote('en');
  assert.match(en, /Write every message to the user in English: the short lines before and between tool calls as well as your answers/);
  assert.doesNotMatch(en, /Spanish/);
  assert.match(en, /If the user writes to you in another language, answer in that language instead/);
});

test('every session is told the language Battuta shows now, read at each start', () => {
  let lang: Lang = 'es';
  const context = sessionContext(deps(() => lang));
  assert.ok(context('s1').includes(languageNote('es')));
  // The person changes the language in Ajustes: the next session is told the new one.
  lang = 'en';
  const next = context('s2');
  assert.ok(next.includes(languageNote('en')));
  assert.ok(!next.includes(languageNote('es')));
});

test('the language goes with every module off too, and the rest of the text is as before', () => {
  const all = sessionContext(deps(() => 'es'))();
  assert.match(all, /^This session runs inside Battuta, .* and routines\. The user reads Battuta in Spanish\./);
  assert.match(all, /propose_routine/);
  assert.match(all, /\.battuta-tmp\//);
  const none = sessionContext(deps(() => 'en', []))();
  assert.ok(none.includes(languageNote('en')));
  assert.doesNotMatch(none, /propose_routine|propose_recipe/);
  assert.doesNotMatch(none, /in a container/);
  const server = sessionContext({ ...deps(() => 'es', []), container: true })();
  assert.match(server, /in a container/);
});

test('a session that answers to another is told its coordinator and how to reach it; one that does not is not', () => {
  const context = sessionContext(deps(() => 'en', undefined, (id) => id === 'kid' ? { id: 'boss', name: 'Coordinadora' } : null));
  assert.ok(context('kid').includes(daughterNote('Coordinadora')));
  assert.doesNotMatch(context('solo'), /This session answers to the session/);
  assert.doesNotMatch(context('solo'), /end your turn with the question/);
});

test('an unnamed coordinator is named by its id', () => {
  const unnamed = sessionContext(deps(() => 'en', undefined, () => ({ id: '00000000-0000-4000-8000-000000000042' })));
  assert.ok(unnamed('kid').includes(daughterNote('00000000-0000-4000-8000-000000000042')));
  const blank = sessionContext(deps(() => 'en', undefined, () => ({ id: 'parent-id', name: '   ' })));
  assert.ok(blank('kid').includes(daughterNote('parent-id')));
});

test('Claude Code and OpenCode give the note to a session that answers to another, with its coordinator\'s name, and not to one that does not', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const home = join(dir, 'home');
  const claude = new FakeEngine();
  const opencode = new FakeEngine();
  const app = await createApp({
    env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en' }, port: 0, webRoot: dir, engine: claude, secrets,
    opencodeDownload: { release, platform: 'test-os', fetch: async () => new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } }) },
    opencodeEngine: opencode,
  });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (p: string, b: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
    const get = async <T>(p: string) => (await (await fetch(`${base}${p}`, { headers: h })).json()) as T;
    assert.equal((await post('/api/assistants/opencode/try')).status, 202);
    await until(async () => (await get<{ ready?: string[] }>('/api/state')).ready?.includes('opencode') === true, 'OpenCode ready');
    const created = async (body: Record<string, unknown>) => {
      const r = await post('/api/sessions', { cwd: work, permissionMode: 'default', ...body });
      assert.equal(r.status, 201, await r.clone().text());
      return (await r.json()) as { id: string };
    };
    const claudeContext = (id: string) => claude.sessions.find((x) => x.opts.sessionId === id)?.opts.startContext ?? '';

    const boss = await created({ text: 'coordina', assistant: 'claude-code', name: 'Coordinadora' });
    await until(() => claude.sessions.length === 1, 'the Claude Code coordinator starts');
    const kid = await created({ text: 'trabaja', assistant: 'claude-code', parentId: boss.id });
    await until(() => claude.sessions.length === 2, 'the Claude Code daughter starts');
    assert.ok(claudeContext(kid.id).includes(daughterNote('Coordinadora')));
    assert.doesNotMatch(claudeContext(boss.id), /This session answers to the session/);

    const ocBoss = await created({ text: 'coordina', assistant: 'opencode', name: 'Jefa OpenCode' });
    await until(() => opencode.sessions.length === 1, 'the OpenCode coordinator starts');
    const ocKid = await created({ text: 'trabaja', assistant: 'opencode', parentId: ocBoss.id });
    await until(() => opencode.sessions.length === 2, 'the OpenCode daughter starts');
    const ocContext = (id: string) => readFile(join(home, 'run', 'opencode-context', `${id}.md`), 'utf8');
    assert.ok((await ocContext(ocKid.id)).includes(daughterNote('Jefa OpenCode')));
    assert.doesNotMatch(await ocContext(ocBoss.id), /This session answers to the session/);
  } finally { await app.close(); await cleanup(); }
});
