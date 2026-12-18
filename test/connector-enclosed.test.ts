import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Connectors } from '../src/core/connectors.ts';
import { Access } from '../src/core/access.ts';
import { detectEnclosure, NO_ENCLOSURE, type Enclosure, type WrapOptions } from '../src/system/enclose.ts';
import type { ConnectorProcess } from '../src/mcp/client.ts';
import { tempDir } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/mcp-echo.mjs', import.meta.url));

test('an enclosed connector is wrapped with its folder and network, and the setting can be turned off', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const seen: { folder?: string; network: WrapOptions['network']; cwd?: string; read?: string[] }[] = [];
    const enclosure: Enclosure = {
      available: true, kind: 'sandbox-exec', coverage: { reads: false, writes: true, network: true },
      wrap: (command, o) => { seen.push(o); return command; },
    };
    await mkdir(join(dir, 'home', 'connectors', 'packages'), { recursive: true });
    const work = join(dir, 'work');
    await mkdir(work, { recursive: true });
    const entry = {
      id: 'enc', nameKey: 'x', descriptionKey: 'x', enclosed: true,
      fields: [{ key: 'path', labelKey: 'x', kind: 'path' as const, required: false }],
      start: { kind: 'local' as const, command: [process.execPath, fixture, '{path}'] },
      auth: 'none' as const,
    };
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, catalog: [entry], battutaHome: join(dir, 'home'), enclosure });
    await c.load();
    try {
      await c.addFromCatalog('enc', { path: work });
      let view = await c.view();
      assert.equal(view.enclosure.available, true);
      assert.deepEqual(view.enclosure.coverage, { reads: false, writes: true, network: true });
      assert.equal(view.connectors[0]!.enclosed, true);
      assert.equal(view.connectors[0]!.enclosedNetwork, true);
      assert.deepEqual((await c.probe('enc')).map((t) => t.name).sort(), ['echo', 'escape', 'fail']);
      assert.equal(seen.length, 1);
      assert.equal(seen[0]!.folder, await realpath(work));
      assert.equal(seen[0]!.network, true);
      assert.ok((seen[0]!.read ?? []).some((p) => p.includes('connectors')));

      await c.setEnclosed('enc', false);
      view = await c.view();
      assert.equal(view.connectors[0]!.enclosed, false);
      seen.length = 0;
      await c.probe('enc');
      assert.equal(seen.length, 0, 'off: no wrapper');

      await c.setEnclosed('enc', true, false);
      seen.length = 0;
      await c.probe('enc');
      assert.equal(seen[0]!.network, false, 'the network is all or nothing, and this one is off');
    } finally { await c.close(); }
  } finally { await cleanup(); }
});

test('a connector is not enclosed where the system does not cover it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, enclosure: NO_ENCLOSURE });
    await c.load();
    try {
      await c.addLocal('plain', [process.execPath, fixture]);
      assert.equal((await c.view()).enclosure.available, false);
      await assert.rejects(c.setEnclosed('plain', true), /does not cover/);
      assert.equal((await c.view()).connectors[0]!.enclosed, false);
    } finally { await c.close(); }
  } finally { await cleanup(); }
});

test('a launcher is asked to enclose the connector, with the network all or nothing', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const seen: { enclosed?: boolean; enclosedNetwork?: boolean; command: string[] }[] = [];
    const spawnConnector = async (spec: { command: string[]; enclosed?: boolean; enclosedNetwork?: boolean }): Promise<ConnectorProcess> => {
      seen.push({ ...(spec.enclosed !== undefined ? { enclosed: spec.enclosed } : {}), ...(spec.enclosedNetwork !== undefined ? { enclosedNetwork: spec.enclosedNetwork } : {}), command: spec.command });
      const child = spawn(process.execPath, [fixture], { stdio: ['pipe', 'pipe', 'ignore'] });
      return {
        stdin: child.stdin!, stdout: child.stdout!, ...(child.pid !== undefined ? { pid: child.pid } : {}),
        exited: new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal }))),
        kill: (signal?: NodeJS.Signals) => { child.kill(signal); },
      };
    };
    const enclosure: Enclosure = { available: true, kind: 'bwrap', coverage: { reads: true, writes: true, network: true }, wrap: (c) => c };
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, enclosure, spawn: spawnConnector });
    await c.load();
    try {
      await c.addLocal('enc', [process.execPath, fixture], { enclosed: true, enclosedNetwork: false });
      assert.deepEqual((await c.probe('enc')).map((t) => t.name).sort(), ['echo', 'escape', 'fail']);
      assert.equal(seen[0]!.enclosed, true);
      assert.equal(seen[0]!.enclosedNetwork, false);
    } finally { await c.close(); }
  } finally { await cleanup(); }
});

test('the system probe is a real run, and a covered system keeps reads and writes in the folder', async (t) => {
  const e = await detectEnclosure();
  if (!e.available) {
    // The CI on Linux and macOS prepares the enclosure and requires it: a skip there would be a green that proved nothing.
    if (process.env.BATTUTA_TEST_ENCLOSURE_REQUIRED === '1') assert.fail(`the enclosure is required here (BATTUTA_TEST_ENCLOSURE_REQUIRED=1): ${e.reason}`);
    t.skip(`not covered here: ${e.reason}`);
    return;
  }
  assert.ok(e.kind === 'sandbox-exec' || e.kind === 'bwrap');
  assert.deepEqual(e.coverage, { reads: true, writes: true, network: true });
  const { dir, cleanup } = await tempDir();
  // Outside the folder and outside the temporary folder a connector keeps (macOS's own, a /tmp of its own under bwrap).
  const outside = process.platform === 'darwin' ? '/private/tmp' : '/var/tmp';
  const outsideRead = join(outside, `battuta-enclosed-read-${process.pid}.txt`);
  const outsideWrite = join(outside, `battuta-enclosed-write-${process.pid}.txt`);
  try {
    const rawFolder = join(dir, "O'Brien (x)");
    await mkdir(rawFolder, { recursive: true });
    const folder = await realpath(rawFolder);
    await writeFile(outsideRead, 'outside');
    const script = `(async()=>{const fs=require('fs');let r='';try{fs.readFileSync(${JSON.stringify(outsideRead)});r+='read '}catch{r+='no-read '}try{fs.writeFileSync(${JSON.stringify(outsideWrite)},'x');r+='write '}catch{r+='no-write '}try{await fetch('http://127.0.0.1:9');r+='net '}catch{r+='no-net '}console.log(r)})()`;
    const cmd = e.wrap([process.execPath, '-e', script], { folder, network: false, cwd: folder, read: [dirname(process.execPath)] });
    assert.equal(execFileSync(cmd[0]!, cmd.slice(1), { encoding: 'utf8', timeout: 15_000, cwd: folder }).trim(), 'no-read no-write no-net');
    // The folder with a quote and parentheses is still the one it may write.
    // Node's own folder read, as a connector's command gets it (enclosedRead): outside the system's
    // folders (a version manager's, the CI's /opt/hostedtoolcache) it could not start otherwise.
    const write = e.wrap([process.execPath, '-e', 'require("fs").writeFileSync("inside.txt","ok")'], { folder, network: false, cwd: folder, read: [dirname(process.execPath)] });
    execFileSync(write[0]!, write.slice(1), { timeout: 10_000, cwd: folder });
    assert.equal(await readFile(join(folder, 'inside.txt'), 'utf8'), 'ok');
  } finally { await rm(outsideRead, { force: true }); await rm(outsideWrite, { force: true }); await cleanup(); }
});

test('a nested sandbox-exec is detected and said', async (t) => {
  if (process.platform !== 'darwin') { t.skip('sandbox-exec is macOS only'); return; }
  const module = pathToFileURL(fileURLToPath(new URL('../src/system/enclose.ts', import.meta.url))).href;
  const code = `import(${JSON.stringify(module)}).then(async (m) => { const e = await m.detectEnclosure(); console.log(e.available, e.reason ?? '') })`;
  const r = spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', process.execPath, '-e', code], { encoding: 'utf8', timeout: 15_000 });
  assert.match(r.stdout, /false nested-sandbox/, r.stderr);
});

test('a connector that breaks under the enclosure says so and how to take it out', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const enclosure: Enclosure = { available: true, kind: 'sandbox-exec', coverage: { reads: true, writes: true, network: true }, wrap: (c) => c };
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, enclosure });
    await c.load();
    try {
      await c.addLocal('broken', [process.execPath, '-e', 'process.exit(2)'], { enclosed: true });
      await assert.rejects(c.probe('broken'), /Encerrada.*turn.*off/);
    } finally { await c.close(); }
  } finally { await cleanup(); }
});

test('a folder that contains Battuta\'s data cannot be enclosed', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const enclosure: Enclosure = { available: true, kind: 'sandbox-exec', coverage: { reads: true, writes: true, network: true }, wrap: (c) => c };
    const data = join(dir, 'data');
    await mkdir(data, { recursive: true });
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, enclosure, battutaHome: data, cwd: dir });
    await c.load();
    try {
      await c.addLocal('bad', [process.execPath, fixture], { enclosed: true });
      await assert.rejects(c.probe('bad'), /contains Battuta/);
      await assert.rejects(c.setEnclosed('bad', true), /contains Battuta/);
    } finally { await c.close(); }
  } finally { await cleanup(); }
});
