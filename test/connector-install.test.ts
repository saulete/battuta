import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, readFile, readdir, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { installConnectorTree } from '../src/system/connector-install.ts';
import { Connectors } from '../src/core/connectors.ts';
import { Access } from '../src/core/access.ts';
import { lockPrint, packageSteps, treeLicense, TREE_LICENSES, TREES, type LockedTree } from '../src/mcp/npm-lock.ts';
import { licenseAllowed } from '../src/shared/licenses.ts';
import { npmTarballUrl, sriSha512 } from '../src/system/release-external.ts';
import { packTarGz } from '../scripts/release-lib.ts';
import { packagesFolder, tempDir } from './helpers.ts';

const skip = process.platform === 'win32' ? 'the install unpacks with the system tar' : false;

interface Packed { name: string; version: string; bytes: Buffer; integrity: string }

async function pack(dir: string, name: string, version: string, main: string, body: string): Promise<Packed> {
  const safe = name.replace(/^@/, '').replace('/', '-');
  const file = join(dir, `${safe}-${version}.tgz`);
  await packTarGz([
    { name: 'package/package.json', content: Buffer.from(JSON.stringify({ name, version, main })) },
    { name: `package/${main}`, content: Buffer.from(body) },
  ], file, 1_700_000_000);
  const bytes = await readFile(file);
  return { name, version, bytes, integrity: sriSha512(bytes) };
}

function network(packed: Packed[], o: { throw?: boolean } = {}) {
  const asked: string[] = [];
  const fetch = async (url: string): Promise<Response> => {
    asked.push(url);
    if (o.throw) throw new Error('the network must not be used');
    const p = packed.find((x) => npmTarballUrl(x.name, x.version) === url);
    if (!p) return new Response('', { status: 404 });
    return new Response(new Uint8Array(p.bytes), { status: 200 });
  };
  return { fetch, asked };
}

test('a connector tree is installed from its closed lock with integrity, reused, and atomic', { skip }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const main = await pack(dir, 'demo-server', '1.0.0', 'dist/index.js', 'console.log("ok")');
    const dep = await pack(dir, 'demo-dep', '2.0.0', 'index.js', 'module.exports = 1');
    const tree: LockedTree = {
      id: 'demo', version: '1.0.0', lockfileVersion: 3, main: 'dist/index.js',
      packages: [
        { name: main.name, version: main.version, integrity: main.integrity },
        { name: dep.name, version: dep.version, integrity: dep.integrity },
      ],
    };
    const home = join(dir, 'home');
    await mkdir(home);
    const net = network([main, dep]);
    const one = await installConnectorTree({ home, tree, fetch: net.fetch });
    assert.equal(one.root, join(home, 'connectors', 'packages', 'demo-1.0.0'));
    assert.equal(one.main, join(one.root, 'node_modules', 'demo-server', 'dist', 'index.js'));
    assert.equal((await stat(one.root)).mode & 0o077, 0, 'only this person can write it');
    assert.equal(execFileSync(process.execPath, [one.main], { encoding: 'utf8' }), 'ok\n');
    assert.deepEqual(JSON.parse(await readFile(join(one.root, 'node_modules', 'demo-dep', 'package.json'), 'utf8')), { name: 'demo-dep', version: '2.0.0', main: 'index.js' });
    const marker = JSON.parse(await readFile(join(one.root, 'battuta-connector.json'), 'utf8')) as { lockfileVersion: number; print: string };
    assert.equal(marker.lockfileVersion, 3);
    assert.equal(marker.print, lockPrint(tree));

    // The folder already is this lock: no network, no second copy.
    const again = await installConnectorTree({ home, tree, fetch: network([], { throw: true }).fetch });
    assert.deepEqual(again, one);
    assert.equal((await lstat(join(home, 'connectors', 'packages', 'demo-1.0.0'))).isDirectory(), true);

    // A different lock (same connector, another version) is a different folder.
    const next = await pack(dir, 'demo-server', '1.0.1', 'dist/index.js', 'console.log("next")');
    const v2: LockedTree = { ...tree, version: '1.0.1', packages: [{ name: next.name, version: next.version, integrity: next.integrity }] };
    const second = await installConnectorTree({ home, tree: v2, fetch: network([next]).fetch });
    assert.notEqual(second.root, one.root);
    assert.equal(execFileSync(process.execPath, [second.main], { encoding: 'utf8' }), 'next\n');
  } finally { await cleanup(); }
});

test('a tree with two versions of one package keeps the second nested where npm put it', { skip }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const main = await pack(dir, 'demo-server', '1.0.0', 'dist/index.js', 'console.log(require("shared/package.json").version, require("parser").shared)');
    const parser = await pack(dir, 'parser', '3.0.0', 'index.js', 'module.exports = { shared: require("shared/package.json").version }');
    const top = await pack(dir, 'shared', '1.0.5', 'index.js', 'module.exports = 1');
    const nested = await pack(dir, 'shared', '2.1.0', 'index.js', 'module.exports = 2');
    const tree: LockedTree = {
      id: 'demo', version: '1.0.0', lockfileVersion: 3, main: 'dist/index.js',
      packages: [
        { name: main.name, version: main.version, integrity: main.integrity },
        { name: parser.name, version: parser.version, integrity: parser.integrity },
        { name: top.name, version: top.version, integrity: top.integrity },
        { name: nested.name, version: nested.version, integrity: nested.integrity, path: 'parser/node_modules/shared' },
      ],
    };
    const home = join(dir, 'home');
    await mkdir(home);
    const one = await installConnectorTree({ home, tree, fetch: network([main, parser, top, nested]).fetch });
    // Node finds each one as npm laid it out: the top one for the server, the nested one for its parent.
    assert.equal(execFileSync(process.execPath, [one.main], { encoding: 'utf8' }), '1.0.5 2.1.0\n');
    assert.deepEqual((await installConnectorTree({ home, tree, fetch: network([], { throw: true }).fetch })), one, 'reused as it is');
    // A nested path is part of the fingerprint; a tree without one keeps the print it had.
    assert.notEqual(lockPrint(tree), lockPrint({ ...tree, packages: tree.packages.map((p) => ({ name: p.name, version: p.version, integrity: p.integrity })) }));
    // A path that leaves the tree, does not end in its own name, has a scope starting with a dot, or
    // sits under a package the lock does not have, is refused before anything is fetched.
    for (const path of ['../evil/node_modules/shared', 'parser/node_modules/other', 'parser/../shared', '/abs/node_modules/shared', '@../a/node_modules/shared', '@.x/a/node_modules/shared', 'ghost/node_modules/shared']) {
      const bad: LockedTree = { ...tree, id: 'bad', packages: [...tree.packages.slice(0, 3), { ...tree.packages[3]!, path }] };
      const net = network([main, parser, top, nested]);
      await assert.rejects(installConnectorTree({ home, tree: bad, fetch: net.fetch }), /not a package path/, path);
      assert.deepEqual(net.asked, [], `${path}: nothing fetched`);
    }
    for (const name of ['@../a', '@.x/a', '.hidden']) assert.equal(packageSteps({ name, version: '1.0.0', integrity: 'x' }), null, name);
    // The same place twice is not npm's layout either.
    const twice: LockedTree = { ...tree, id: 'twice', packages: [...tree.packages, { ...tree.packages[3]! }] };
    await assert.rejects(installConnectorTree({ home, tree: twice, fetch: network([main, parser, top, nested]).fetch }), /twice/);
  } finally { await cleanup(); }
});

test('a package of a closed tree that declares another licence than the one reviewed is refused', { skip }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    // Same name and version as a tree's package, but its package.json says no licence (or another).
    const fake = await pack(dir, 'zod', '4.6.7', 'index.js', 'module.exports = 1');
    const tree: LockedTree = { id: 'lic', version: '1.0.0', lockfileVersion: 3, main: 'index.js', packages: [{ name: fake.name, version: fake.version, integrity: fake.integrity }] };
    const home = join(dir, 'home');
    await mkdir(home);
    await assert.rejects(installConnectorTree({ home, tree, fetch: network([fake]).fetch }), /licence that was reviewed/);
    assert.deepEqual((await readdir(join(home, 'connectors', 'packages'))).filter((n) => !n.startsWith('.lock')), [], 'nothing left behind');
  } finally { await cleanup(); }
});

test('an install that is not the lock leaves nothing behind', { skip }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const good = await pack(dir, 'demo-server', '1.0.0', 'dist/index.js', 'console.log("ok")');
    const home = join(dir, 'home');
    await mkdir(home);
    const bad: LockedTree = {
      id: 'demo', version: '1.0.0', lockfileVersion: 3, main: 'dist/index.js',
      packages: [{ name: good.name, version: good.version, integrity: 'sha512-' + 'A'.repeat(86) + '==' }],
    };
    await assert.rejects(installConnectorTree({ home, tree: bad, fetch: network([good]).fetch }), /sha512|the package from npm/);
    const list = await readFile(join(home, 'connectors', 'packages', 'demo-1.0.0', 'battuta-connector.json'), 'utf8').catch(() => null);
    assert.equal(list, null);
    const { readdir } = await import('node:fs/promises');
    assert.equal((await readdir(join(home, 'connectors', 'packages'))).length, 0, 'the incoming folder went');

    // A name that is not a package name is refused before anything is downloaded.
    const evil: LockedTree = { ...bad, packages: [{ name: '../evil', version: '1.0.0', integrity: good.integrity }] };
    await assert.rejects(installConnectorTree({ home, tree: evil, fetch: network([]).fetch }), /not a package name/);
  } finally { await cleanup(); }
});

/** A whole MCP server by stdio in one file, with no packages: initialize and one tool. */
const TINY_SERVER = `let buf = '';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.method === 'initialize') out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'tiny', version: '1' } } });
    else if (m.method === 'tools/list') out({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'ping', description: 'Ping', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }] } });
    else if (m.id !== undefined) out({ jsonrpc: '2.0', id: m.id, result: {} });
  }
});`;

test('a catalogue entry starts from the tree the real install lays out: {package} is the package\'s own folder', { skip }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const server = await pack(dir, '@demo/tiny-server', '1.0.0', 'dist/index.js', TINY_SERVER);
    const tree: LockedTree = { id: 'tiny', version: '1.0.0', lockfileVersion: 3, main: 'dist/index.js', packages: [{ name: server.name, version: server.version, integrity: server.integrity }] };
    const entry = {
      id: 'tiny', nameKey: 'x', descriptionKey: 'x', fields: [],
      start: { kind: 'local' as const, command: ['{node}', '{package}/dist/index.js'] },
      auth: 'none' as const, version: '1.0.0', tree: { id: 'tiny', version: '1.0.0' }, enclosed: false,
    };
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const home = join(dir, 'home');
    const c = new Connectors(join(dir, 'connectors-v2.json'), {
      access, catalog: [entry], battutaHome: home, trees: (id, version) => (id === 'tiny' && version === '1.0.0' ? tree : null),
      fetch: network([server]).fetch as never,
    });
    await c.load();
    try {
      await c.addFromCatalog('tiny', {});
      const command = (await c.view()).connectors[0]!.command!;
      assert.deepEqual(command, [process.execPath, join(home, 'connectors', 'packages', 'tiny-1.0.0', 'node_modules', '@demo', 'tiny-server', 'dist', 'index.js')]);
      assert.deepEqual((await c.probe('tiny')).map((t) => t.name), ['ping']);
    } finally { await c.close(); }
  } finally { await cleanup(); }
});

test('the same version with another tree is installed only after its running connector stops (Windows cannot rename its folder)', { skip }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = await pack(dir, 'tiny-server', '1.0.0', 'dist/index.js', TINY_SERVER);
    await mkdir(join(dir, 'b'));
    const b = await pack(join(dir, 'b'), 'tiny-server', '1.0.0', 'dist/index.js', `${TINY_SERVER}\n// another build`);
    assert.notEqual(a.integrity, b.integrity);
    const treeOf = (p: Packed): LockedTree => ({ id: 'tiny', version: '1.0.0', lockfileVersion: 3, main: 'dist/index.js', packages: [{ name: p.name, version: p.version, integrity: p.integrity }] });
    let tree = treeOf(a);
    let served = a;
    const entry = {
      id: 'tiny', nameKey: 'x', descriptionKey: 'x', fields: [],
      start: { kind: 'local' as const, command: ['{node}', '{package}/dist/index.js'] },
      auth: 'none' as const, version: '1.0.0', tree: { id: 'tiny', version: '1.0.0' }, enclosed: false,
    };
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const runningAtInstall: boolean[] = [];
    let c: Connectors | null = null;
    c = new Connectors(join(dir, 'connectors-v2.json'), {
      access, catalog: [entry], battutaHome: join(dir, 'home'), trees: () => tree,
      installer: async (o) => { runningAtInstall.push(c!.running('tiny')); return installConnectorTree(o); },
      fetch: ((url: string) => network([served]).fetch(url)) as never,
    });
    await c.load();
    try {
      await c.addFromCatalog('tiny', {});
      await c.probe('tiny');
      assert.equal(c.running('tiny'), true);
      await assert.rejects(c.addFromCatalog('tiny', {}), /already there/, 'added twice: refused before any install');
      tree = treeOf(b);
      served = b;
      assert.deepEqual((await c.view()).connectors[0]!.update, { version: '1.0.0' }, 'the same version with another tree is offered');
      runningAtInstall.length = 0;
      await c.acceptUpdate('tiny');
      assert.deepEqual(runningAtInstall, [false], 'stopped before its folder is replaced');
      assert.deepEqual((await c.probe('tiny')).map((t) => t.name), ['ping']);
    } finally { await c.close(); }
  } finally { await cleanup(); }
});

test('an installed program runs in the folder given to it, or else in its own package, never in Battuta\'s', { skip }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    // The tool's description says where the server runs.
    const server = await pack(dir, 'where-server', '1.0.0', 'dist/index.js', TINY_SERVER.replace("description: 'Ping'", 'description: process.cwd()'));
    const tree: LockedTree = { id: 'where', version: '1.0.0', lockfileVersion: 3, main: 'dist/index.js', packages: [{ name: server.name, version: server.version, integrity: server.integrity }] };
    const entry = (id: string, fields: { key: string; labelKey: string; kind: 'path'; required: boolean }[]) => ({
      id, nameKey: 'x', descriptionKey: 'x', fields,
      start: { kind: 'local' as const, command: ['{node}', '{package}/dist/index.js'] },
      auth: 'none' as const, version: '1.0.0', tree: { id: 'where', version: '1.0.0' }, enclosed: false,
    });
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const home = join(dir, 'home');
    const docs = join(dir, 'docs');
    await mkdir(docs);
    const c = new Connectors(join(dir, 'connectors-v2.json'), {
      access, catalog: [entry('alone', []), entry('folder', [{ key: 'path', labelKey: 'x', kind: 'path', required: true }])], battutaHome: home,
      trees: (id, version) => (id === 'where' && version === '1.0.0' ? tree : null), fetch: network([server]).fetch as never,
    });
    await c.load();
    try {
      await c.addFromCatalog('alone', {});
      await c.addFromCatalog('folder', { path: docs });
      const [alone] = await c.probe('alone');
      const [folder] = await c.probe('folder');
      assert.equal(alone!.description, await realpath(join(home, 'connectors', 'packages', 'where-1.0.0', 'node_modules', 'where-server')));
      assert.equal(folder!.description, await realpath(docs));
    } finally { await c.close(); }
  } finally { await cleanup(); }
});

test('a command the person added runs in an empty folder of its own, which goes with it', { skip }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const script = join(dir, 'where.mjs');
    await writeFile(script, TINY_SERVER.replace("description: 'Ping'", 'description: process.cwd()'));
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const home = join(dir, 'home');
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, battutaHome: home });
    await c.load();
    try {
      await c.addLocal('mine', [process.execPath, script]);
      const [tool] = await c.probe('mine');
      const own = join(home, 'connectors', 'work', 'mine');
      assert.equal(tool!.description, await realpath(own), 'its own folder, not Battuta\'s working folder');
      assert.deepEqual(await readdir(own), [], 'empty: nothing of anyone else\'s, no .env');
      assert.equal((await stat(own)).mode & 0o077, 0, 'only this person');
      await c.remove('mine');
      assert.equal(await stat(own).then(() => true, () => false), false, 'it goes with the connector');
    } finally { await c.close(); }
  } finally { await cleanup(); }
});

test('a catalogue command starts Battuta\'s own Node on the installed file, never npx', { skip }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const fakeMain = join(dir, 'installed', 'dist', 'index.mjs');
    await mkdir(join(dir, 'installed', 'dist'), { recursive: true });
    const fixture = await readFile(new URL('./fixtures/mcp-echo.mjs', import.meta.url));
    await writeFile(fakeMain, fixture);
    // The fixture's imports resolve through the packages this checkout uses, wherever Node finds them.
    await symlink(packagesFolder(), join(dir, 'installed', 'node_modules'), 'dir');
    const entry = {
      id: 'tree', nameKey: 'x', descriptionKey: 'x', fields: [],
      start: { kind: 'local' as const, command: ['{node}', '{package}/dist/index.mjs'] },
      auth: 'none' as const, version: '2.4.1', tree: { id: 'filesystem', version: '2.4.1' },
    };
    let installed = 0;
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const c = new Connectors(join(dir, 'connectors-v2.json'), {
      access, catalog: [entry], battutaHome: join(dir, 'home'), installer: async () => { installed++; return { root: join(dir, 'installed'), package: join(dir, 'installed'), main: fakeMain }; },
    });
    await c.load();
    try {
      await c.addFromCatalog('tree', {});
      const view = await c.view();
      assert.equal(installed, 1);
      assert.equal(view.connectors[0]!.command![0], process.execPath);
      assert.equal(view.connectors[0]!.command![1], fakeMain);
      assert.deepEqual((await c.probe('tree')).map((t) => t.name).sort(), ['echo', 'escape', 'fail']);
    } finally { await c.close(); }
  } finally { await cleanup(); }
});

test('the official filesystem entry is pinned to 2.4.1 and its command is Battuta\'s Node on the installed file', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    let asked: LockedTree | null = null;
    const root = join(dir, 'pkg');
    const c = new Connectors(join(dir, 'connectors-v2.json'), {
      access, battutaHome: join(dir, 'home'),
      installer: async ({ tree }) => { asked = tree; return { root, package: root, main: join(root, 'dist', 'index.js') }; },
    });
    await c.load();
    try {
      await c.addFromCatalog('filesystem', { path: dir });
      assert.equal(asked!.id, 'filesystem');
      assert.equal(asked!.version, '2.4.1');
      assert.equal(asked!.lockfileVersion, 3);
      assert.equal(asked!.packages.length, 12);
      const saved = JSON.parse(await readFile(join(dir, 'connectors-v2.json'), 'utf8')) as { connectors: { command: string[]; version: string; integrity: string; catalog: string }[] };
      const entry = saved.connectors[0]!;
      assert.equal(entry.catalog, 'filesystem');
      assert.equal(entry.version, '2.4.1');
      assert.equal(entry.integrity, lockPrint(asked!));
      assert.deepEqual(entry.command, [process.execPath, join(root, 'dist', 'index.js'), dir]);
      assert.equal(entry.command.includes('npx'), false);
    } finally { await c.close(); }
  } finally { await cleanup(); }
});

test('a new catalogue version is offered, not run, until the person accepts it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const tree = (version: string): LockedTree => ({
      id: 'demo', version, lockfileVersion: 3, main: 'dist/index.js',
      packages: [{ name: 'demo-server', version, integrity: `sha512-${version}` }],
    });
    const trees = [tree('1.0.0'), tree('2.0.0')];
    const catalog = (version: string) => [{
      id: 'demo', nameKey: 'x', descriptionKey: 'x', fields: [],
      start: { kind: 'local' as const, command: ['{node}', '{package}/dist/index.js'] },
      auth: 'none' as const, version, tree: { id: 'demo', version },
    }];
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const installs: string[] = [];
    const installer = async ({ tree: t }: { tree: LockedTree }) => {
      installs.push(t.version);
      const root = join(dir, `pkg-${t.version}`);
      return { root, package: root, main: join(root, 'dist', 'index.js') };
    };
    const opts = { access, battutaHome: join(dir, 'home'), trees: (id: string, v: string) => trees.find((t) => t.id === id && t.version === v) ?? null, installer };
    const one = new Connectors(join(dir, 'connectors-v2.json'), { ...opts, catalog: catalog('1.0.0') });
    await one.load();
    await one.addFromCatalog('demo', {});
    let view = await one.view();
    assert.equal(view.connectors[0]!.update, undefined);
    assert.equal(view.connectors[0]!.command![1], join(dir, 'pkg-1.0.0', 'dist', 'index.js'));
    await one.close();

    // The catalogue moved to 2.0.0: the definition still says 1.0.0, and the new one is only offered.
    const two = new Connectors(join(dir, 'connectors-v2.json'), { ...opts, catalog: catalog('2.0.0') });
    await two.load();
    view = await two.view();
    assert.deepEqual(view.connectors[0]!.update, { version: '2.0.0' });
    assert.equal(view.connectors[0]!.version, '1.0.0');
    await assert.rejects(two.probe('demo'), /new version; accept it first/);
    assert.deepEqual(installs, ['1.0.0'], 'the new tree was not installed just by looking');
    await two.acceptUpdate('demo');
    view = await two.view();
    assert.equal(view.connectors[0]!.update, undefined);
    assert.equal(view.connectors[0]!.version, '2.0.0');
    assert.equal(view.connectors[0]!.command![1], join(dir, 'pkg-2.0.0', 'dist', 'index.js'));
    assert.deepEqual(installs, ['1.0.0', '2.0.0']);
    await two.close();
  } finally { await cleanup(); }
});

test('a changed lock replaces the old folder by renaming it aside, and a dead lock is taken over', { skip }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const first = await pack(dir, 'demo-server', '1.0.0', 'dist/index.js', 'console.log("one")');
    const second = await pack(dir, 'demo-server', '1.0.0', 'dist/index.js', 'console.log("two")');
    const tree = (p: Packed): LockedTree => ({
      id: 'demo', version: '1.0.0', lockfileVersion: 3, main: 'dist/index.js',
      packages: [{ name: p.name, version: p.version, integrity: p.integrity }],
    });
    const home = join(dir, 'home');
    await mkdir(home);
    const one = await installConnectorTree({ home, tree: tree(first), fetch: network([first]).fetch });
    assert.equal(execFileSync(process.execPath, [one.main], { encoding: 'utf8' }), 'one\n');
    // The same id and version with another lock: the old folder is renamed aside and the new one put
    // in its place; nothing is removed under a running server first.
    const two = await installConnectorTree({ home, tree: tree(second), fetch: network([second]).fetch });
    assert.equal(two.root, one.root);
    assert.equal(execFileSync(process.execPath, [two.main], { encoding: 'utf8' }), 'two\n');
    assert.deepEqual((await readdir(join(home, 'connectors', 'packages'))).filter((x) => x.startsWith('.old-')), []);

    // A lock of a process that is gone is taken over, with its content checked before it is moved.
    await writeFile(join(home, 'connectors', 'packages', '.lock'), '999999 dead\n');
    const three = await installConnectorTree({ home, tree: tree(first), fetch: network([first]).fetch });
    assert.equal(execFileSync(process.execPath, [three.main], { encoding: 'utf8' }), 'one\n');
  } finally { await cleanup(); }
});

test('every closed tree is well formed: its root first, one package per place, a nested one inside a package it has', () => {
  for (const tree of TREES) {
    const places = new Set<string>();
    for (const [i, p] of tree.packages.entries()) {
      const steps = packageSteps(p);
      assert.ok(steps, `${tree.id}: ${p.path ?? p.name}`);
      assert.match(p.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, `${tree.id}: ${p.name}`);
      const place = steps.join('/node_modules/');
      assert.equal(places.has(place), false, `${tree.id}: ${place} twice`);
      places.add(place);
      if (i === 0) assert.equal(steps.length, 1, `${tree.id}: the root is not nested`);
      if (steps.length > 1) assert.ok(places.has(steps.slice(0, -1).join('/node_modules/')), `${tree.id}: ${place} sits in a package listed before`);
    }
  }
  // Every package of every tree carries a licence on the allowed list (its review when it declares
  // something that is not SPDX), and the list says nothing of a package no tree has.
  const used = new Set<string>();
  for (const tree of TREES) {
    for (const p of tree.packages) {
      const license = treeLicense(p);
      assert.ok(license, `${tree.id}: ${p.name}@${p.version} has no licence recorded`);
      assert.ok(licenseAllowed(license!), `${tree.id}: ${p.name}@${p.version} is ${license}`);
      used.add(`${p.name}@${p.version}`);
    }
  }
  assert.deepEqual(Object.keys(TREE_LICENSES).filter((k) => !used.has(k)), [], 'no licence of a package no tree has');
  assert.equal(licenseAllowed('GPL-3.0'), false);
  assert.equal(licenseAllowed('MIT OR GPL-3.0'), true);
  assert.equal(licenseAllowed('MIT AND GPL-3.0'), false);
  const brave = TREES.find((t) => t.id === 'brave-search')!;
  assert.equal(brave.version, '2.2.0');
  assert.equal(brave.packages[0]!.name, '@brave/brave-search-mcp-server');
  assert.equal(brave.packages.length, 97);
});
