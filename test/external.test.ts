import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { ExternalSessions } from '../src/core/external.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { tempDir } from './helpers.ts';

const L = (o: Record<string, unknown>) => JSON.stringify(o);

test('outside sessions: recent or alive, not Battuta’s, automatic ones marked, names from titles', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const claude = join(dir, 'claude');
    const proj = join(claude, 'projects', '-w-shop');
    await mkdir(proj, { recursive: true });
    await mkdir(join(claude, 'sessions'), { recursive: true });
    const write = async (id: string, lines: string[], ageDays = 0) => {
      const f = join(proj, `${id}.jsonl`);
      await writeFile(f, lines.join('\n') + '\n');
      const t = new Date(Date.now() - ageDays * 864e5);
      await utimes(f, t, t);
    };
    await write('ide-1', [L({ type: 'user', cwd: '/w/shop', entrypoint: 'claude-vscode', message: { content: 'Arregla el carrito' } }), L({ type: 'ai-title', aiTitle: 'Arreglar carrito' })]);
    await write('cli-2', [L({ type: 'user', cwd: '/w/shop', entrypoint: 'cli', message: { content: 'Explícame el router' } })]);
    await write('sdk-3', [L({ type: 'user', cwd: '/w/shop', entrypoint: 'sdk-cli', message: { content: 'routine run' } })]);
    await write('old-4', [L({ type: 'user', cwd: '/w/shop', entrypoint: 'cli', message: { content: 'viejo' } })], 90);
    await write('ours-5', [L({ type: 'user', cwd: '/w/shop', entrypoint: 'sdk-ts', message: { content: 'de Battuta' } })]);
    await write('scratch-6', [L({ type: 'user', cwd: '/t/claude-501/-x/11111111-2222-3333-4444-555555555555/scratchpad', message: { content: 'x' } })]);
    await writeFile(join(claude, 'sessions', `${process.pid}.json`), L({ pid: process.pid, sessionId: 'ide-1', cwd: '/w/shop', status: 'waiting', entrypoint: 'claude-vscode', startedAt: Date.now() }));
    const ext = new ExternalSessions({ reader: localConversationReader(claude), isOurs: (id) => id === 'ours-5', projectOf: async (cwd) => cwd });
    const list = await ext.scan();
    assert.equal((await ext.one('ide-1'))?.status, 'waiting');
    assert.equal(await ext.one('ours-5'), null);
    const by = new Map(list.map((x) => [x.id, x]));
    assert.deepEqual([...by.keys()].sort(), ['cli-2', 'ide-1', 'sdk-3']);
    assert.deepEqual([by.get('ide-1')!.name, by.get('ide-1')!.alive, by.get('ide-1')!.status], ['Arreglar carrito', true, 'waiting']);
    assert.equal(by.get('cli-2')!.name, 'Explícame el router');
    assert.equal(by.get('cli-2')!.status, 'stopped');
    assert.equal(by.get('sdk-3')!.automatic, true);
    assert.equal(by.get('ide-1')!.automatic, false);
    assert.deepEqual((await ext.live()).map((r) => r.sessionId), ['ide-1']);
  } finally { await cleanup(); }
});

test('automatic sessions of a project, of any age, for the bulk delete', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const claude = join(dir, 'claude');
    const proj = join(claude, 'projects', '-w-shop');
    await mkdir(proj, { recursive: true });
    const write = async (id: string, cwd: string, entrypoint: string, ageDays: number) => {
      const f = join(proj, `${id}.jsonl`);
      await writeFile(f, L({ type: 'user', cwd, entrypoint, message: { content: 'x' } }) + '\n');
      const t = new Date(Date.now() - ageDays * 864e5);
      await utimes(f, t, t);
    };
    await write('auto-old', '/w/shop', 'sdk-cli', 90);
    await write('auto-new', '/w/shop', 'sdk-py', 1);
    await write('ide', '/w/shop', 'claude-vscode', 90);
    await write('other', '/w/other', 'sdk-cli', 90);
    const ext = new ExternalSessions({ reader: localConversationReader(claude), isOurs: () => false, projectOf: async (cwd) => cwd });
    const list = await ext.automaticOf('/w/shop');
    assert.deepEqual(list.map((x) => x.id).sort(), ['auto-new', 'auto-old']);
    assert.ok(list.every((x) => x.size > 0 && !x.alive));
  } finally { await cleanup(); }
});

test('an archived outside session is left out of the lists and out of «Automáticas», and its page still says so', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const claude = join(dir, 'claude');
    const proj = join(claude, 'projects', '-w-shop');
    await mkdir(proj, { recursive: true });
    const write = async (id: string, entrypoint: string) => {
      await writeFile(join(proj, `${id}.jsonl`), L({ type: 'user', cwd: '/w/shop', entrypoint, message: { content: 'x' } }) + '\n');
    };
    await write('ide-1', 'claude-vscode');
    await write('cli-2', 'cli');
    await write('auto-3', 'sdk-cli');
    const archived = new Map([['ide-1', 1_000], ['auto-3', 2_000]]);
    const ext = new ExternalSessions({ reader: localConversationReader(claude), isOurs: () => false, projectOf: async () => '/w/shop', archivedAt: (id) => archived.get(id) });
    assert.deepEqual((await ext.scan()).map((x) => x.id), ['cli-2'], 'hidden from the lists');
    assert.deepEqual(await ext.automaticOf('/w/shop'), [], 'and from the bulk delete of «Automáticas»');
    const v = await ext.one('ide-1');
    assert.deepEqual([v?.archived, v?.archivedAt], [true, 1_000], 'its own page still opens it, saying it is archived');
    assert.equal((await ext.one('cli-2'))?.archived, undefined);
  } finally { await cleanup(); }
});

test('a session taken out of Battuta is one of the human outside ones: never automatic, with the name and folder Battuta had', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const claude = join(dir, 'claude');
    const proj = join(claude, 'projects', '-w-shop-wt');
    await mkdir(proj, { recursive: true });
    // Born in Battuta (the SDK): its transcript says sdk-ts, and its first line may name another folder.
    await writeFile(join(proj, 'out-1.jsonl'), L({ type: 'user', cwd: '/w/shop', entrypoint: 'sdk-ts', message: { content: 'Revisa los enlaces' } }) + '\n');
    await writeFile(join(proj, 'auto-2.jsonl'), L({ type: 'user', cwd: '/w/shop', entrypoint: 'sdk-ts', message: { content: 'routine run' } }) + '\n');
    const handed = new Map([['out-1', { name: 'revisar-enlaces', cwd: '/w/shop/wt', provider: 'ollama-cloud' }]]);
    const ext = new ExternalSessions({ reader: localConversationReader(claude), isOurs: () => false, projectOf: async () => '/w/shop', handedOut: (id) => handed.get(id) });
    const v = await ext.one('out-1');
    assert.equal(v?.automatic, false);
    assert.equal(v?.handedOut, true);
    assert.equal(v?.name, 'revisar-enlaces');
    assert.equal(v?.cwd, '/w/shop/wt', 'the folder to resume it in is the one Battuta ran it in (a worktree)');
    assert.equal(v?.provider, 'ollama-cloud', 'the view says the terminal goes on with Claude');
    assert.equal((await ext.one('auto-2'))?.handedOut, false);
    assert.deepEqual((await ext.automaticOf('/w/shop')).map((x) => x.id), ['auto-2'], 'not offered for the bulk delete of automatic ones');
  } finally { await cleanup(); }
});
