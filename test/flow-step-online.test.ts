import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { lookup } from 'node:dns/promises';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { codeStepRunner, type CodeStepOptions, type FlowDefinition, type LoadedFlow, type PythonRequest } from '../src/core/flows/index.ts';
import { detectEnclosure, type Enclosure } from '../src/system/enclose.ts';
import { probeStepEnclosure } from '../src/system/flow-step/index.ts';
import { battutaPython, ENCLOSURE_REQUIRED } from './support/python.ts';
import { tempDir } from './helpers.ts';

/**
 * A code step that goes out (spec 6, «Pasos que salen a internet»): Battuta's own Python under this
 * system's enclosure, with `red`. The enclosure keeps its files closed and opens the network only for
 * the step that declares it. The network is a local server; one test reaches the real internet over
 * https (DNS and certificates inside the enclosure) and is skipped when this computer has none.
 */

let proved: Promise<Enclosure | string> | undefined;
async function enclosed(t: TestContext): Promise<{ enclosure: Enclosure; python: NonNullable<Awaited<ReturnType<typeof battutaPython>>> } | null> {
  const python = await battutaPython();
  proved ??= (async () => {
    if (!python) return 'Battuta\'s Python could not be had here';
    const e = await detectEnclosure();
    if (!e.available) return `not covered here: ${e.reason}`;
    const p = await probeStepEnclosure(await python.ensure(), e);
    return p.available ? e : `the probe with Python failed: ${p.reason}`;
  })();
  const got = await proved;
  if (!python || typeof got === 'string') {
    if (ENCLOSURE_REQUIRED) assert.fail(`the enclosure is required here: ${String(got)}`);
    t.skip(String(got));
    return null;
  }
  return { enclosure: got, python };
}

async function project() {
  const t = await tempDir('battuta-online-');
  const dir = await realpath(t.dir);
  const root = join(dir, 'project');
  await mkdir(join(root, 'casos'), { recursive: true });
  await writeFile(join(root, 'casos', 'c.txt'), 'caso');
  await writeFile(join(dir, 'secreto.txt'), 'SECRET');
  return { dir, root, cleanup: t.cleanup };
}

function request(root: string, script: string, red?: 'cualquiera' | string[]): PythonRequest {
  const def = {
    version: 1, entradas: [], abierto: false,
    casos: { carpeta: 'casos', patron: '*.txt', nombre: { uno: 'caso', varios: 'casos' } },
    pasos: [{ id: 'paso', tipo: 'python', script: 'paso.py', explica: 'Prueba.', ...(red !== undefined ? { red } : {}) }],
    resultado: { r: 'paso.r' },
  } as FlowDefinition;
  const flow: LoadedFlow = { name: 'p', projectRoot: root, dir: join(root, '.battuta-project', 'flujos', 'p'), definition: def, files: new Map([['flujo.json', JSON.stringify(def)], ['paso.py', script]]) };
  return {
    step: def.pasos[0] as PythonRequest['step'], flow,
    input: { entrada: { caso: { fichero: 'caso.txt', nombre: 'c.txt', clave: 'k' }, pasos: {}, vuelta: { id: 'v', fecha: '2026-12-11' } }, anteriores: '' },
    caseFile: { path: join(root, 'casos', 'c.txt'), fixedName: 'caso.txt' }, reads: [],
  };
}

/** An address of this computer on a network (not loopback): what a step that goes out reaches as «the network». */
const lanAddress = (): string | null => Object.values(networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address ?? null;

const run = (dir: string, e: Enclosure, python: CodeStepOptions['python'], over: Partial<CodeStepOptions> = {}) => codeStepRunner({
  python, enclosure: e, accepted: 'partial', forbidden: [], deny: [], outputs: null, workBase: dir, limits: { timeoutMs: 30_000 }, ...over,
});

const fetchScript = (url: string, extra = '') => `import json, urllib.request\nout = {}\ndef said(e):\n    body = e.read().decode()[:200] if hasattr(e, 'read') else ''\n    return type(e).__name__ + ' ' + str(e)[:200] + ' ' + body\ntry:\n    out['r'] = urllib.request.urlopen(${JSON.stringify(url)}, timeout=15).read().decode()[:200]\nexcept BaseException as e:\n    out['r'] = 'denied ' + said(e)\n${extra}json.dump(out, open('salida.json', 'w'))\n`;

/**
 * A machine on this computer's network, played by a server on its own address: the proxy is told
 * that address is not this computer's, so it stands for another machine of a private network.
 */
async function lan(t: TestContext) {
  const ip = lanAddress();
  if (!ip) { t.skip('this computer has no address on a network'); return null; }
  const server = createServer((_q, res) => res.end('hola desde la red'));
  await new Promise<void>((r) => server.listen(0, '0.0.0.0', r));
  const port = (server.address() as { port: number }).port;
  const net = { resolve: async (h: string) => (h.endsWith('.test') ? [ip] : (await lookup(h, { all: true })).map((a) => a.address)), own: () => new Set<string>() };
  return { ip, port, net, close: () => server.close() };
}

const tried = (name: string, code: string) => `try:\n    ${code}\nexcept BaseException as e:\n    out['${name}'] = 'denied ' + said(e)\n`;

test('a code step with red goes out only through Battuta\'s proxy: its sites, never this computer, a private network only with the setting, never another program\'s socket', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const net = await lan(t);
  if (!net) return;
  const p = await project();
  // Another program's socket (as Docker's or the SSH agent's), out of the step's folder.
  const sock = join(p.dir, 'otro.sock');
  const other = createNetServer((c) => c.end('hola desde otro programa'));
  await new Promise<void>((r) => other.listen(sock, r));
  try {
    const extra = [
      tried('secret', `out['secret'] = open(${JSON.stringify(join(p.dir, 'secreto.txt'))}).read()`),
      tried('local', `out['local'] = urllib.request.urlopen('http://127.0.0.1:${net.port}/', timeout=5).read().decode()`),
      tried('direct', `import socket; socket.create_connection((${JSON.stringify(net.ip)}, ${net.port}), timeout=5); out['direct'] = 'open'`),
      tried('other', `out['other'] = urllib.request.urlopen('http://otra.test:${net.port}/', timeout=5).read().decode()`),
      tried('socket', `import socket; s = socket.socket(socket.AF_UNIX); s.connect(${JSON.stringify(sock)}); out['socket'] = s.recv(100).decode()`),
    ].join('');
    const step = (o: Partial<CodeStepOptions>, red: 'cualquiera' | string[]) => run(p.dir, e.enclosure, e.python, { net: net.net, ...o })(request(p.root, fetchScript(`http://red.test:${net.port}/`, extra), red));
    const allowed = await step({ privateNetwork: () => true }, ['red.test']);
    assert.ok(allowed.ok, allowed.ok ? '' : allowed.error);
    const got = JSON.parse((allowed as { salida: string }).salida) as Record<string, string>;
    assert.equal(got.r, 'hola desde la red', 'through the proxy, to a site it declares, with the setting');
    assert.match(got.local!, /^denied .*not one of the sites/);
    assert.match(got.direct!, /^denied/, 'never around the proxy');
    assert.match(got.other!, /^denied .*not one of the sites/, 'the list of sites holds');
    assert.match(got.socket!, /^denied/, 'never another program\'s socket');
    assert.equal(got.secret?.startsWith('denied'), true, 'its files stay closed');

    const off = await step({}, 'cualquiera');
    assert.ok(off.ok, off.ok ? '' : off.error);
    const any = JSON.parse((off as { salida: string }).salida) as Record<string, string>;
    assert.match(any.r!, /^denied .*private network/, 'without the setting, no private network');
    assert.match(any.local!, /^denied .*this computer/, 'any site, but never this computer');

    const offline = await run(p.dir, e.enclosure, e.python)(request(p.root, fetchScript(`http://${net.ip}:${net.port}/`)));
    assert.ok(offline.ok, offline.ok ? '' : offline.error);
    assert.match((JSON.parse((offline as { salida: string }).salida) as { r: string }).r, /^denied/, 'without red, no network, as always');
  } finally {
    net.close();
    other.close();
    await p.cleanup();
  }
});

test('real internet over https from inside the enclosure (DNS and certificates); skipped without network', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  // GitHub: a CI reaches it by definition, and its chain ends in a root every system's store has had
  // for years. example.com's chain changed to one the macOS runner's store (/etc/ssl/cert.pem, which
  // Python's OpenSSL reads) cannot complete, while the Keychain can.
  if (!(await lookup('github.com').then(() => true, () => false))) { t.skip('this computer has no network'); return; }
  const p = await project();
  try {
    const r = await run(p.dir, e.enclosure, e.python)(request(p.root, fetchScript('https://github.com/robots.txt'), ['github.com']));
    assert.ok(r.ok, r.ok ? '' : r.error);
    assert.match((JSON.parse((r as { salida: string }).salida) as { r: string }).r, /github/i);
  } finally { await p.cleanup(); }
});
