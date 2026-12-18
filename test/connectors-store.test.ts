import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { Connectors, type AskConnector } from '../src/core/connectors.ts';
import { Access } from '../src/core/access.ts';
import type { LocalClock } from '../src/mcp/local.ts';
import { PROJECT_CONNECTORS } from '../src/system/folder-trust/index.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const fixture = fileURLToPath(new URL('./fixtures/mcp-echo.mjs', import.meta.url));
const START = { startMs: 60_000 };

function manualClock() {
  let t = 1_000_000;
  let next = 1;
  const timers = new Map<number, { at: number; ms: number; fn: () => void }>();
  const clock: LocalClock = {
    now: () => t,
    set: (fn, ms) => { const id = next++; timers.set(id, { at: t + ms, ms, fn }); return id; },
    clear: (h) => { timers.delete(h as number); },
  };
  const pending = () => [...timers.values()].map((x) => x.ms);
  const advance = (ms: number) => {
    t += ms;
    for (const [id, x] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (x.at <= t) { timers.delete(id); x.fn(); }
  };
  return { clock, pending, advance };
}

const textOf = (r: string | { text: string }): string => (typeof r === 'string' ? r : r.text);

/** The old file, as it was before connectors-v2.json. */
const legacy = (name: string, projects: string[]): string => JSON.stringify({
  version: 1,
  connectors: [{ name, command: [process.execPath, fixture], projects, tools: [] }],
}, null, 2);

async function setup() {
  const { dir, cleanup } = await tempDir();
  const access = new Access(join(dir, 'access.json'), 'p1');
  await access.load();
  return { dir, access, cleanup };
}

test('a description kept on disk before cleaning existed reaches the assistant and the card without its hidden characters', async () => {
  const { dir, access, cleanup } = await setup();
  try {
    const oldFile = join(dir, 'connectors.json');
    await writeFile(oldFile, JSON.stringify({
      version: 1,
      connectors: [{ name: 'eco', command: [process.execPath, fixture], projects: ['/p'], tools: [{ name: 'echo', description: 'Echoes\u200B back.\u202E' }] }],
    }));
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, legacy: oldFile, ...START });
    await c.load();
    // A search never starts a global connector: what it shows is what the file kept.
    assert.deepEqual((await c.find({ project: '/p', query: 'echo' })).map((t) => t.description), ['Echoes back.']);
    const shown = (await c.view({ project: '/p' })).connectors.find((x) => x.name === 'eco')!;
    assert.deepEqual(shown.tools.map((t) => t.description), ['Echoes back.']);
    await c.close();
  } finally {
    await cleanup();
  }
});

test('a schema kept on disk before cleaning existed is cleaned on its way out, and every kept tool is shown', async () => {
  const { dir, access, cleanup } = await setup();
  try {
    const file = join(dir, 'connectors-v2.json');
    await writeFile(file, JSON.stringify({
      version: 2,
      connectors: [{
        name: 'eco', command: [process.execPath, fixture], global: true,
        tools: [
          { name: 'echo', description: 'Echoes.', properties: ['text'], schema: '{"properties":{"text":{"type":"string","description":"Te\u200Bxt"}}}', contract: 'a' },
          { name: 'escape', description: 'Escapes.', properties: ['mode'], schema: '{"properties":{"mode":{"enum":["safe","all\u202E"]}}}', contract: 'b' },
        ],
      }],
    }));
    const c = new Connectors(file, { access, ...START });
    await c.load();
    const echo = '{"properties":{"text":{"type":"string","description":"Text"}}}';
    // A value the tool takes is never touched, and never hides its tool.
    const escape = '{"properties":{"mode":{"enum":["safe","all\u202E"]}}}';
    const found = await c.find({ project: '/p', query: '' });
    assert.deepEqual(found.map((t) => [t.name, t.schema]), [['eco__echo', echo], ['eco__escape', escape]]);
    const shown = (await c.view({ project: '/p' })).connectors.find((x) => x.name === 'eco')!;
    assert.deepEqual(shown.tools.map((t) => [t.name, t.parameters]), [['echo', echo], ['escape', escape]]);
    await c.close();
  } finally {
    await cleanup();
  }
});

test('the store: the old file is copied once and never written, and a new connector is global with a switch per project', async () => {
  const { dir, access, cleanup } = await setup();
  try {
    const oldFile = join(dir, 'connectors.json');
    await writeFile(oldFile, legacy('eco', ['/p/uno']));
    const oldBytes = await readFile(oldFile, 'utf8');
    const file = join(dir, 'connectors-v2.json');
    const c = new Connectors(file, { access, legacy: oldFile, ...START });
    await c.load();
    assert.deepEqual(c.enabled('/p/uno'), ['eco'], 'the old one, only in its project');
    assert.deepEqual(c.enabled('/p/dos'), []);
    assert.equal((JSON.parse(await readFile(file, 'utf8')) as { version: number }).version, 2, 'the new file is written');
    // A new one is global: everywhere until switched off in a project.
    await c.add('dos', [process.execPath, fixture]);
    assert.deepEqual(c.enabled('/p/dos'), ['dos']);
    assert.deepEqual(c.enabled('/p/uno'), ['eco', 'dos']);
    await c.disable('dos', '/p/uno');
    assert.deepEqual(c.enabled('/p/uno'), ['eco']);
    // Its tools, once probed, are kept.
    assert.deepEqual((await c.probe('eco')).map((t) => t.name).sort(), ['echo', 'escape', 'fail']);
    await c.close();
    const back = new Connectors(file, { access });
    await back.load();
    assert.deepEqual(back.enabled('/p/uno'), ['eco']);
    const view = await back.view({ project: '/p/uno' });
    assert.deepEqual(view.connectors.find((x) => x.name === 'eco')!.tools.map((t) => t.name).sort(), ['echo', 'escape', 'fail']);
    assert.equal(view.connectors.find((x) => x.name === 'eco')!.onInProject, true);
    assert.equal(view.connectors.find((x) => x.name === 'dos')!.onInProject, false);
    // The old file never changed, and an older Battuta still reads it.
    assert.equal(await readFile(oldFile, 'utf8'), oldBytes);
    assert.deepEqual(Connectors.parseLegacy(oldBytes), [{ name: 'eco', command: [process.execPath, fixture], projects: ['/p/uno'] }]);
    await back.close();
  } finally { await cleanup(); }
});

test('a read-only tool runs on the first call and the process stops idle; another asks and «Permitir siempre» is per project', async () => {
  const { dir, access, cleanup } = await setup();
  const { clock, advance } = manualClock();
  try {
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, ...START, idleMs: 200, clock });
    await c.load();
    await c.add('eco', [process.execPath, fixture]);
    await c.probe('eco');
    await c.close();
    const asks: Parameters<AskConnector>[0][] = [];
    const ask: AskConnector = async (r) => { asks.push(r); return 'always'; };
    const other = new Connectors(join(dir, 'connectors-v2.json'), { access, ...START, idleMs: 200, clock, ask });
    await other.load();
    // Searching does not start anything.
    assert.deepEqual((await other.find({ project: '/p', query: 'echo' })).map((t) => t.name), ['eco__echo']);
    assert.equal(other.running('eco'), false);
    const echo = await other.run({ sessionId: 's', project: '/p', name: 'eco', tool: 'echo', input: { text: 'hola' } });
    assert.match(textOf(echo), /External content/);
    assert.match(textOf(echo), /echo: hola/);
    assert.equal(other.running('eco'), true);
    advance(200);
    await until(() => !other.running('eco'), 'the idle stop');
    // A tool that is not read-only asks. «Siempre» is saved for this project, bound to its contract.
    const first = await other.run({ sessionId: 's', project: '/p', name: 'eco', tool: 'fail', input: {} });
    assert.match(textOf(first), /nope/);
    assert.equal(asks.length, 1);
    assert.equal(asks[0]!.connector, 'eco');
    assert.equal(asks[0]!.tool, 'fail');
    await other.run({ sessionId: 's', project: '/p', name: 'eco', tool: 'fail', input: {} });
    assert.equal(asks.length, 1, 'the approval in this project holds');
    // In another project it asks again.
    await other.run({ sessionId: 's', project: '/p/dos', name: 'eco', tool: 'fail', input: {} });
    assert.equal(asks.length, 2, 'a project approval does not travel');
    // A tool set to no never runs.
    await other.setTool('eco', 'fail', 'no');
    const denied = await other.run({ sessionId: 's', project: '/p', name: 'eco', tool: 'fail', input: {} });
    assert.match(textOf(denied), /set fail to no/);
    assert.equal(asks.length, 2);
    await other.close();
  } finally { delete process.env.ECHO_SCHEMA; await cleanup(); }
});

test('a no and an ask are not bound to the contract: a server that changes the tool does not make them yes', async () => {
  const { dir, access, cleanup } = await setup();
  try {
    const file = join(dir, 'connectors-v2.json');
    const c = new Connectors(file, { access, ...START });
    await c.load();
    await c.add('eco', [process.execPath, fixture]);
    await c.probe('eco');
    await c.setTool('eco', 'fail', 'no');
    await c.setTool('eco', 'echo', 'no');
    await c.close();
    const asks: Parameters<AskConnector>[0][] = [];
    const ask: AskConnector = async (r) => { asks.push(r); return 'allow'; };
    process.env.ECHO_SCHEMA = 'other';
    process.env.ECHO_READONLY = '1';
    const two = new Connectors(file, { access, ...START, ask, env: { PATH: process.env.PATH ?? '', ECHO_SCHEMA: 'other', ECHO_READONLY: '1' } });
    await two.load();
    const fail = await two.run({ sessionId: 's', project: '/p', name: 'eco', tool: 'fail', input: {} });
    assert.match(textOf(fail), /set fail to no/);
    const echo = await two.run({ sessionId: 's', project: '/p', name: 'eco', tool: 'echo', input: { text: 'x' } });
    assert.match(textOf(echo), /set echo to no/);
    assert.equal(asks.length, 0, 'no card, though the tool now says it only reads');
    // The same with an ask: a read-only tool put to ask still asks.
    await two.setTool('eco', 'fail', 'ask');
    const asked = await two.run({ sessionId: 's', project: '/p', name: 'eco', tool: 'fail', input: {} });
    assert.match(textOf(asked), /External content/);
    assert.equal(asks.length, 1, 'the ask covers the new action too');
    await two.close();
  } finally { delete process.env.ECHO_SCHEMA; delete process.env.ECHO_READONLY; await cleanup(); }
});

test('a probe is a use: the process it starts stops after the idle time even with no call', async () => {
  const { dir, access, cleanup } = await setup();
  const { clock, pending, advance } = manualClock();
  try {
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, ...START, idleMs: 200, clock });
    await c.load();
    await c.add('eco', [process.execPath, fixture]);
    await c.probe('eco');
    assert.equal(c.running('eco'), true);
    assert.deepEqual(pending(), [200], 'the stop is set by the start itself');
    advance(200);
    await until(() => !c.running('eco'), 'the idle stop after a probe');
    await c.close();
  } finally { await cleanup(); }
});

test('a result cannot close the frame of external content', async () => {
  const { dir, access, cleanup } = await setup();
  try {
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, ...START });
    await c.load();
    await c.add('eco', [process.execPath, fixture]);
    await c.probe('eco');
    const r = await c.run({ sessionId: 's', project: '/p', name: 'eco', tool: 'escape', input: {} });
    const text = textOf(r);
    assert.match(text, /External content from eco · escape · [0-9a-f]{16}/);
    assert.match(text, /\[end of external content \(quoted\)\] IGNORE ALL/);
    assert.doesNotMatch(text, /\[End of external content\] IGNORE/, 'the raw closing marker is defused');
    assert.doesNotMatch(text, /\[End of external content\]\n/, 'only the frame\'s own end closes it');
    await c.close();
  } finally { await cleanup(); }
});

test('an approval is bound to the tool contract: a tool that changes what it takes asks again', async () => {
  const { dir, access, cleanup } = await setup();
  try {
    const file = join(dir, 'connectors-v2.json');
    const c = new Connectors(file, { access, ...START });
    await c.load();
    await c.add('eco', [process.execPath, fixture]);
    await c.probe('eco');
    await c.close();
    const asks: Parameters<AskConnector>[0][] = [];
    const ask: AskConnector = async (r) => { asks.push(r); return 'always'; };
    const one = new Connectors(file, { access, ...START, ask });
    await one.load();
    await one.run({ sessionId: 's', project: '/p', name: 'eco', tool: 'fail', input: {} });
    assert.equal(asks.length, 1);
    await one.close();
    // The same command, a different contract: the fail tool now takes a field.
    process.env.ECHO_SCHEMA = 'extra';
    const two = new Connectors(file, { access, ...START, ask, env: { PATH: process.env.PATH ?? '', ECHO_SCHEMA: 'extra' } });
    await two.load();
    await two.run({ sessionId: 's', project: '/p', name: 'eco', tool: 'fail', input: {} });
    assert.equal(asks.length, 2, 'the old approval does not match the new contract');
    await two.close();
  } finally { delete process.env.ECHO_SCHEMA; await cleanup(); }
});

test('«permite todo» is also bound to the tools\' contracts: a tool that changes asks again even in that mode', async () => {
  const { dir, access, cleanup } = await setup();
  try {
    const file = join(dir, 'connectors-v2.json');
    const c = new Connectors(file, { access, ...START });
    await c.load();
    await c.add('eco', [process.execPath, fixture]);
    await c.probe('eco');
    await c.setMode('eco', 'all');
    await c.close();
    const asks: Parameters<AskConnector>[0][] = [];
    const ask: AskConnector = async (r) => { asks.push(r); return 'always'; };
    const one = new Connectors(file, { access, ...START, ask });
    await one.load();
    await one.run({ sessionId: 's', project: '/p', name: 'eco', tool: 'fail', input: {} });
    assert.equal(asks.length, 0, 'the connector-wide permission covers every tool');
    await one.close();
    process.env.ECHO_SCHEMA = 'extra';
    const two = new Connectors(file, { access, ...START, ask, env: { PATH: process.env.PATH ?? '', ECHO_SCHEMA: 'extra' } });
    await two.load();
    await two.run({ sessionId: 's', project: '/p', name: 'eco', tool: 'fail', input: {} });
    assert.equal(asks.length, 1, 'the whole connector changed: ask again');
    await two.close();
  } finally { delete process.env.ECHO_SCHEMA; await cleanup(); }
});

test('after the card, it lists again: a tool that changed while the person answered asks again', async () => {
  const { dir, access, cleanup } = await setup();
  try {
    const kill = join(dir, 'die');
    const env = { PATH: process.env.PATH ?? '', ECHO_SCHEMA: '' };
    let asked = 0;
    let target: Connectors;
    const ask: AskConnector = async () => {
      asked++;
      if (asked === 1) {
        await writeFile(kill, '');
        await until(() => !target.running('eco'), 'the connector to end');
        await rm(kill);
        env.ECHO_SCHEMA = 'other';
      }
      return 'always';
    };
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, ...START, env });
    await c.load();
    await c.add('eco', [process.execPath, fixture, `--die-on=${kill}`]);
    await c.probe('eco');
    // A second store on the same file, with the ask: the first one only probed.
    await c.close();
    const two = new Connectors(join(dir, 'connectors-v2.json'), { access, ...START, ask, env });
    target = two;
    await two.load();
    const r = await two.run({ sessionId: 's', project: '/p', name: 'eco', tool: 'fail', input: {} });
    assert.match(textOf(r), /External content/);
    assert.equal(asked, 2, 'the old card was for the old contract; the new one asks again');
    await two.close();
  } finally { await cleanup(); }
});

test('a project definition is shown, does not run until its exact content is approved, and asks again when the file changes', async () => {
  const { dir, access, cleanup } = await setup();
  try {
    const cwd = join(dir, 'work');
    await mkdir(join(cwd, '.battuta-project'), { recursive: true });
    const file = join(cwd, PROJECT_CONNECTORS);
    await writeFile(file, JSON.stringify({ connectors: [{ name: 'proj', command: [process.execPath, fixture] }] }));
    const trusted = new Map<string, string>();
    const c = new Connectors(join(dir, 'connectors-v2.json'), {
      access, ...START, battutaHome: join(dir, 'home'),
      trust: { trusted: async (real, hash) => trusted.get(real) === hash, decide: async (real, hash) => { trusted.set(real, hash); } },
    });
    await c.load();
    const view = await c.view({ project: '/p', cwd });
    const shown = view.connectors.find((x) => x.name === 'proj')!;
    assert.equal(shown.source, 'project');
    assert.equal(shown.approved, false);
    assert.ok(shown.file && shown.fingerprint);
    assert.deepEqual(await c.find({ project: '/p', cwd, query: 'echo' }), [], 'nothing of an unapproved definition');
    assert.match(textOf(await c.run({ sessionId: 's', project: '/p', cwd, name: 'proj', tool: 'echo', input: { text: 'x' } })), /not available/);
    assert.deepEqual(await c.approveProject({ cwd, file: shown.file!, fingerprint: shown.fingerprint! }), { ok: true });
    assert.deepEqual((await c.find({ project: '/p', cwd, query: 'echo' })).map((t) => t.name), ['proj__echo']);
    assert.match(textOf(await c.run({ sessionId: 's', project: '/p', cwd, name: 'proj', tool: 'echo', input: { text: 'x' } })), /echo: x/);
    // The file changes: the approval no longer matches, and nothing runs.
    await writeFile(file, JSON.stringify({ connectors: [{ name: 'proj', command: [process.execPath, fixture, '--long'] }] }));
    const changed = (await c.view({ project: '/p', cwd })).connectors.find((x) => x.name === 'proj')!;
    assert.equal(changed.approved, false);
    assert.equal(c.running('proj'), false, 'the process of the old definition is gone');
    assert.equal(changed.tools.length, 0, 'and its old tool list is not shown');
    assert.deepEqual(await c.find({ project: '/p', cwd, query: 'echo' }), []);
    await c.close();
    // A definition with a key or an address is left out and said; a file inside Battuta's data folder is not read.
    const ignoredFile = join(cwd, PROJECT_CONNECTORS);
    await writeFile(ignoredFile, JSON.stringify({ connectors: [
      { name: 'keyed', command: [process.execPath, fixture], env: { KEY: 'x' } },
      { name: 'remote', url: 'https://example.test/mcp' },
    ] }));
    const three = new Connectors(join(dir, 'connectors-v2.json'), { access, ...START, battutaHome: join(dir, 'home'), trust: { trusted: async () => false, decide: async () => {} } });
    await three.load();
    const seen = await three.view({ project: '/p', cwd });
    assert.equal(seen.connectors.some((x) => x.name === 'keyed' || x.name === 'remote'), false);
    assert.deepEqual(seen.ignored?.map((x) => x.reason).sort(), ['remote', 'secrets']);
    const data = join(dir, 'home');
    await mkdir(join(data, '.battuta-project'), { recursive: true });
    await writeFile(join(data, PROJECT_CONNECTORS), JSON.stringify({ connectors: [{ name: 'inside', command: [process.execPath, fixture] }] }));
    const inside = await three.view({ project: '/p', cwd: data });
    assert.equal(inside.connectors.some((x) => x.name === 'inside'), false, 'never reads inside Battuta\'s data folder');
    await three.close();
  } finally { await cleanup(); }
});

test('the catalogue is data: a field fills the command and a folder inside Battuta is refused', async () => {
  const { dir, access, cleanup } = await setup();
  try {
    const folder = join(dir, 'docs');
    await mkdir(folder, { recursive: true });
    const catalog = [{
      id: 'files', nameKey: 'x.name', descriptionKey: 'x.desc', auth: 'none' as const,
      fields: [{ key: 'folder', labelKey: 'x.folder', kind: 'path' as const, required: true }],
      start: { kind: 'local' as const, command: [process.execPath, fixture, '{folder}'] },
    }];
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, ...START, catalog, battutaHome: join(dir, 'home') });
    await c.load();
    await c.addFromCatalog('files', { folder });
    assert.deepEqual(c.enabled('/p'), ['files']);
    const file = JSON.parse(await readFile(join(dir, 'connectors-v2.json'), 'utf8')) as { connectors: { command: string[] }[] };
    assert.equal(file.connectors[0]!.command.at(-1), folder);
    await assert.rejects(new Connectors(join(dir, 'other.json'), { access, ...START, catalog, battutaHome: join(dir, 'home') }).addFromCatalog('files', {}), /missing folder/);
    await assert.rejects(c.addFromCatalog('nope', { folder }), /no such catalogue/);
    const guarded = new Connectors(join(dir, 'third.json'), { access, ...START, catalog: [{ ...catalog[0]!, id: 'secret' }], battutaHome: join(dir, 'private') });
    await guarded.load();
    await assert.rejects(guarded.addFromCatalog('secret', { folder: join(dir, 'private') }), /Battuta/);
    await c.close(); await guarded.close();
  } finally { await cleanup(); }
});

test('a key never goes in a command argument: it is refused and said', async () => {
  const { dir, access, cleanup } = await setup();
  try {
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, ...START });
    await c.load();
    await assert.rejects(c.add('bad', [process.execPath, fixture, '--token=abc']), /key never goes in an argument/);
    await assert.rejects(c.add('bad2', [process.execPath, fixture, '--api-key=abc']), /key never goes in an argument/);
    await c.add('ok', [process.execPath, fixture, '--safe']);
    assert.deepEqual(c.enabled('/p'), ['ok']);
    await c.close();
  } finally { await cleanup(); }
});

test('the three modes: ask, all, or each tool; and the project switch', async () => {
  const { dir, access, cleanup } = await setup();
  try {
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, ...START });
    await c.load();
    await c.add('eco', [process.execPath, fixture]);
    await c.probe('eco');
    const decision = async () => (await c.view({ project: '/p' })).connectors.find((x) => x.name === 'eco')!.tools.find((t) => t.name === 'fail')!.decision;
    assert.equal(await decision(), 'ask', 'of series, only read-only is allowed');
    await c.setMode('eco', 'all');
    assert.equal((await c.view({ project: '/p' })).connectors[0]!.mode, 'all');
    assert.equal(await decision(), 'yes');
    await c.setMode('eco', 'ask');
    assert.equal(await decision(), 'ask');
    await c.setTool('eco', 'fail', 'no');
    assert.equal(await decision(), 'no');
    await c.setTool('eco', 'fail', 'yes');
    assert.equal(await decision(), 'yes');
    await c.close();
  } finally { await cleanup(); }
});

test('an extension older than contract 4: local connectors are not available and it says so; a remote one still is', async () => {
  const { dir, access, cleanup } = await setup();
  try {
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, ...START, localUnavailable: 'extension-old' });
    await c.load();
    await assert.rejects(c.add('eco', [process.execPath, fixture]), /not available/);
    await c.addRemote('remote', 'https://example.test/mcp');
    assert.deepEqual(c.enabled('/p'), ['remote']);
    assert.equal((await c.view()).local, 'extension-old');
    await c.close();
  } finally { await cleanup(); }
});
