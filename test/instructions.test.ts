import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KNOWN_ASSISTANTS } from '../src/shared/assistants.ts';
import {
  INSTRUCTIONS_FILE, INSTRUCTIONS_LINKS_READ, assistantsOn, importsCommon, instructionsFilesOf, instructionsState, linkNotReadBy, readersOf, textReadBy,
  type InstructionsFileView,
} from '../src/shared/instructions.ts';
import { writeInstructions } from '../src/core/instructions.ts';

/** The two files of a folder: what is not given is not there. */
const folder = (agents: Partial<InstructionsFileView> = {}, claude: Partial<InstructionsFileView> = {}): InstructionsFileView[] => [
  { name: 'AGENTS.md', kind: 'none', text: null, etag: null, ...agents },
  { name: 'CLAUDE.md', kind: 'none', text: null, etag: null, ...claude },
];
const file = (text: string): Partial<InstructionsFileView> => ({ kind: 'file', text, etag: `e-${text}` });

test('the table: every known assistant has its instruction files, the common one in all, and its word on links', () => {
  for (const a of KNOWN_ASSISTANTS) {
    assert.ok(INSTRUCTIONS_FILE[a].length > 0, `${a} has files`);
    assert.ok(INSTRUCTIONS_FILE[a].includes('AGENTS.md'), `${a} reads the common file`);
    assert.equal(typeof INSTRUCTIONS_LINKS_READ[a], 'boolean');
  }
  assert.deepEqual(instructionsFilesOf('claude-code'), ['CLAUDE.md', 'AGENTS.md'], 'CLAUDE.md first: with it there, only that one');
  assert.deepEqual(instructionsFilesOf('opencode'), ['AGENTS.md']);
  assert.deepEqual(instructionsFilesOf('another'), [], 'an unknown assistant reads nothing');
});

test('the assistants on: Claude Code always, OpenCode only while it is on', () => {
  assert.deepEqual(assistantsOn(undefined), ['claude-code']);
  assert.deepEqual(assistantsOn({ opencode: false }), ['claude-code']);
  assert.deepEqual(assistantsOn({ opencode: true }), ['claude-code', 'opencode']);
});

test('@AGENTS.md and @./AGENTS.md, with blanks around, import the common file; other texts that start so do not', () => {
  for (const t of ['@AGENTS.md', '@./AGENTS.md', '  @AGENTS.md\n', '\n\n@./AGENTS.md  \n\n', '\t@AGENTS.md\r\n']) assert.equal(importsCommon(t), true, JSON.stringify(t));
  for (const t of ['@AGENTS.md\nMás reglas', '@AGENTS.mdx', '@agents.md', '@../AGENTS.md', 'Lee @AGENTS.md', '', null]) assert.equal(importsCommon(t), false, JSON.stringify(t));
});

test('the six states', () => {
  assert.equal(instructionsState(folder(file('a'))), 'common');
  assert.equal(instructionsState(folder({}, file('c'))), 'own');
  assert.equal(instructionsState(folder(file('a'), { kind: 'imports', text: '@AGENTS.md', etag: 'i' })), 'linked');
  assert.equal(instructionsState(folder(file('a'), file('c'))), 'both');
  assert.equal(instructionsState(folder()), 'none');
  assert.equal(instructionsState(folder({ kind: 'link', text: 'a', etag: 'l' }, file('c'))), 'symlink');
  assert.equal(instructionsState(folder({}, { kind: 'link', text: null, etag: null, unread: 'outside' })), 'symlink');
  // An import with nothing to import: what it lacks is the common file.
  assert.equal(instructionsState(folder({}, { kind: 'imports', text: '@AGENTS.md', etag: 'i' })), 'none');
  // A folder with the name is not a file.
  assert.equal(instructionsState(folder({ kind: 'other' })), 'none');
  assert.equal(instructionsState(folder({ kind: 'other' }, file('c'))), 'own');
});

test('who reads what, from the table', () => {
  const both = ['claude-code', 'opencode'];
  assert.deepEqual(readersOf('AGENTS.md', folder(file('a')), both), both, 'only AGENTS.md: both read it');
  assert.deepEqual(readersOf('CLAUDE.md', folder({}, file('c')), both), ['claude-code'], 'only CLAUDE.md: OpenCode reads nothing');
  assert.equal(textReadBy('opencode', folder({}, file('c'))), null);
  const linked = folder(file('a'), { kind: 'imports', text: '@AGENTS.md', etag: 'i' });
  assert.deepEqual(readersOf('AGENTS.md', linked, both), both, 'linked: Claude Code reads AGENTS.md through the import');
  const two = folder(file('a'), file('c'));
  assert.deepEqual(readersOf('CLAUDE.md', two, both), ['claude-code']);
  assert.deepEqual(readersOf('AGENTS.md', two, both), ['opencode']);
  // A link: Claude Code follows it, OpenCode does not, and does not look further.
  const link = folder({ kind: 'link', text: 'a', etag: 'l' });
  assert.deepEqual(readersOf('AGENTS.md', link, both), ['claude-code']);
  assert.equal(textReadBy('opencode', link), null);
  assert.deepEqual(linkNotReadBy('AGENTS.md', both), ['opencode']);
  assert.deepEqual(linkNotReadBy('CLAUDE.md', both), []);
});

/** A folder in memory for writeInstructions: its two files, and every save asked of it. */
function memory(start: Record<string, string>, fail: { name?: string; how?: 'conflict' | 'throw' } = {}) {
  const disk = new Map(Object.entries(start));
  const saves: string[] = [];
  const view = (): InstructionsFileView[] => (['AGENTS.md', 'CLAUDE.md'] as const).map((name) => {
    const t = disk.get(name);
    return t === undefined ? { name, kind: 'none', text: null, etag: null } : { name, kind: importsCommon(t) && name === 'CLAUDE.md' ? 'imports' : 'file', text: t, etag: `e-${t}` };
  });
  return {
    disk, saves,
    deps: {
      look: async () => view(),
      save: async (name: string, text: string) => {
        saves.push(name);
        if (fail.name === name && fail.how === 'throw') throw new Error('EIO');
        if (fail.name === name && fail.how === 'conflict') return { conflict: true as const, etag: 'otro' };
        disk.set(name, text);
        return { etag: `e-${text}` };
      },
    },
  };
}

test('writing the two files: every tag checked first; a stale one writes nothing', async () => {
  const m = memory({ 'CLAUDE.md': 'reglas' });
  const stale = await writeInstructions([{ name: 'AGENTS.md', text: 'reglas', etag: null }, { name: 'CLAUDE.md', text: '@AGENTS.md\n', etag: 'e-viejo' }], m.deps);
  assert.deepEqual(stale, { written: [], conflict: 'CLAUDE.md' });
  assert.deepEqual(m.saves, [], 'nothing written');
  // A common file that appeared since the page looked: a conflict too.
  const appeared = memory({ 'CLAUDE.md': 'reglas', 'AGENTS.md': 'de otro' });
  assert.deepEqual(await writeInstructions([{ name: 'AGENTS.md', text: 'reglas', etag: null }], appeared.deps), { written: [], conflict: 'AGENTS.md' });
  assert.deepEqual(appeared.saves, []);

  const ok = await writeInstructions([{ name: 'AGENTS.md', text: 'reglas', etag: null }, { name: 'CLAUDE.md', text: '@AGENTS.md\n', etag: 'e-reglas' }], m.deps);
  assert.deepEqual(ok, { written: ['AGENTS.md', 'CLAUDE.md'], etags: { 'AGENTS.md': 'e-reglas', 'CLAUDE.md': 'e-@AGENTS.md\n' } }, 'with the new tags, for the page');
  assert.deepEqual([...m.disk.entries()].sort(), [['AGENTS.md', 'reglas'], ['CLAUDE.md', '@AGENTS.md\n']]);
});

test('writing the two files: a second write that fails says exactly which one was written', async () => {
  for (const how of ['conflict', 'throw'] as const) {
    const m = memory({ 'CLAUDE.md': 'igual', 'AGENTS.md': 'igual' }, { name: 'CLAUDE.md', how });
    const r = await writeInstructions([{ name: 'AGENTS.md', text: 'nuevo', etag: 'e-igual' }, { name: 'CLAUDE.md', text: 'nuevo', etag: 'e-igual' }], m.deps);
    assert.deepEqual(r, { written: ['AGENTS.md'], failed: 'CLAUDE.md', etags: { 'AGENTS.md': 'e-nuevo' } }, how);
    assert.equal(m.disk.get('AGENTS.md'), 'nuevo');
    assert.equal(m.disk.get('CLAUDE.md'), 'igual');
  }
  // The first one failing: nothing written, said as a conflict, or the error as it came.
  const c = memory({ 'AGENTS.md': 'a' }, { name: 'AGENTS.md', how: 'conflict' });
  assert.deepEqual(await writeInstructions([{ name: 'AGENTS.md', text: 'b', etag: 'e-a' }], c.deps), { written: [], conflict: 'AGENTS.md' });
  const t = memory({ 'AGENTS.md': 'a' }, { name: 'AGENTS.md', how: 'throw' });
  await assert.rejects(writeInstructions([{ name: 'AGENTS.md', text: 'b', etag: 'e-a' }], t.deps), /EIO/);
});

test('a file that cannot be read (binary or too big) is never written over: refused before anything is written', async () => {
  const saves: string[] = [];
  const deps = {
    look: async (): Promise<InstructionsFileView[]> => [{ name: 'AGENTS.md', kind: 'none', text: null, etag: null }, { name: 'CLAUDE.md', kind: 'file', text: null, etag: 'size:9:1' }],
    save: async (name: string) => { saves.push(name); return { etag: 'n' }; },
  };
  const r = await writeInstructions([{ name: 'AGENTS.md', text: '', etag: null }, { name: 'CLAUDE.md', text: '@AGENTS.md\n', etag: 'size:9:1' }], deps);
  assert.deepEqual(r, { written: [], unreadable: 'CLAUDE.md' });
  assert.deepEqual(saves, [], 'no empty AGENTS.md, nothing partial');
});

test('writing never goes through a link nor onto a folder: refused before anything is written', async () => {
  const saves: string[] = [];
  const deps = {
    look: async (): Promise<InstructionsFileView[]> => [{ name: 'AGENTS.md', kind: 'link', text: 'x', etag: 'e-x' }, { name: 'CLAUDE.md', kind: 'other', text: null, etag: null }],
    save: async (name: string) => { saves.push(name); return { etag: 'n' }; },
  };
  assert.deepEqual(await writeInstructions([{ name: 'AGENTS.md', text: 'y', etag: 'e-x' }], deps), { written: [], conflict: 'AGENTS.md' });
  assert.deepEqual(await writeInstructions([{ name: 'CLAUDE.md', text: 'y', etag: null }], deps), { written: [], conflict: 'CLAUDE.md' });
  assert.deepEqual(saves, []);
});
