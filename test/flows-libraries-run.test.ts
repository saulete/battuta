import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { chmod, mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { codeStepRunner, type CodeStepOptions, type FlowDefinition, type InstalledLibraries, type Library, type LoadedFlow, type PythonRequest } from '../src/core/flows/index.ts';
import { detectEnclosure, NO_ENCLOSURE, type Enclosure } from '../src/system/enclose.ts';
import { probeStepEnclosure } from '../src/system/flow-step/index.ts';
import { PythonLibraries } from '../src/system/python-libs/index.ts';
import { PYTHON_RELEASE, pythonPlatform } from '../src/system/python/index.ts';
import { battutaPython, ENCLOSURE_REQUIRED, removeReadOnly } from './support/python.ts';
import { fakePyPI, wheel } from './support/wheels.ts';
import { tempDir } from './helpers.ts';

/**
 * A step of code with the flow's libraries, for real (plan of Flujos, second part, A2): Battuta's own
 * Python run with `-I -S`, only the space of that version added to its `sys.path`, read and never
 * written, and no network under the enclosure. Two versions with different versions of one library
 * never see each other's. The last test installs python-docx from the real PyPI and makes a .docx
 * (skipped without network).
 */

const posix = process.platform !== 'win32';
const PLATFORM = pythonPlatform();

async function world() {
  const t = await tempDir('battuta-libsrun-');
  const dir = await realpath(t.dir);
  const home = join(dir, 'home');
  const project = join(dir, 'project');
  await mkdir(home, { mode: 0o700 });
  await mkdir(join(project, 'facturas'), { recursive: true });
  await writeFile(join(project, 'facturas', 'f-001.txt'), 'Factura 001');
  if (posix) await chmod(dir, 0o700);
  return { dir, home, project, cleanup: async () => { await removeReadOnly(dir); await t.cleanup(); } };
}

function request(project: string, script: string, librerias?: Library[]): PythonRequest {
  const def = {
    version: 1,
    entradas: [],
    abierto: false,
    casos: { carpeta: 'facturas', patron: '*.txt', nombre: { uno: 'factura', varios: 'facturas' } },
    pasos: [{ id: 'paso', tipo: 'python', script: 'paso.py', explica: 'Prueba.' }],
    resultado: { estado: 'paso.estado' },
    ...(librerias ? { librerias } : {}),
  } as FlowDefinition;
  const flow: LoadedFlow = {
    name: 'prueba', projectRoot: project, dir: join(project, '.battuta-project', 'flujos', 'prueba'),
    definition: def, files: new Map(Object.entries({ 'flujo.json': JSON.stringify(def), 'paso.py': script })),
  };
  return {
    step: def.pasos[0] as PythonRequest['step'], flow,
    input: { entrada: { caso: { fichero: 'caso.txt', nombre: 'f-001.txt', clave: 'k' }, pasos: {}, vuelta: { id: 'v1', fecha: '2026-12-10' } }, anteriores: '' },
    caseFile: { path: join(project, 'facturas', 'f-001.txt'), fixedName: 'caso.txt' },
    reads: [],
  };
}

type Python = NonNullable<Awaited<ReturnType<typeof battutaPython>>>;

async function needPython(t: TestContext): Promise<Python | null> {
  const python = await battutaPython();
  if (!python || !PLATFORM) {
    if (ENCLOSURE_REQUIRED) assert.fail('Battuta\'s Python is required here');
    t.skip('Battuta\'s Python could not be had here');
    return null;
  }
  return python;
}

let proved: Promise<{ enclosure: Enclosure; reason?: string }> | undefined;
async function enclosed(t: TestContext, python: Python): Promise<Enclosure | null> {
  proved ??= (async () => {
    const e = await detectEnclosure();
    if (!e.available) return { enclosure: e, reason: `not covered here: ${e.reason}` };
    const p = await probeStepEnclosure(await python.ensure(), e);
    return p.available ? { enclosure: e } : { enclosure: NO_ENCLOSURE, reason: `the probe with Python failed: ${p.reason}` };
  })();
  const got = await proved;
  if (got.reason) {
    if (ENCLOSURE_REQUIRED) assert.fail(`the enclosure is required here: ${got.reason}`);
    t.skip(got.reason);
    return null;
  }
  return got.enclosure;
}

function runner(dir: string, python: Python, o: Partial<CodeStepOptions> = {}) {
  return codeStepRunner({
    python, enclosure: NO_ENCLOSURE, accepted: 'confirmed', forbidden: [], deny: [], outputs: null, workBase: dir, limits: { timeoutMs: 60_000 }, ...o,
  });
}

const salida = (r: { ok: boolean; salida?: string | null; error?: string }) => {
  assert.ok(r.ok, r.ok ? '' : r.error);
  return JSON.parse((r as { salida: string }).salida) as Record<string, unknown>;
};

const SHOW = [
  'import json, sys',
  'import shared_lib',
  'json.dump({"estado": "ok", "version": shared_lib.VERSION, "path": sys.path, "file": shared_lib.__file__}, open("salida.json", "w"))',
].join('\n');

test('a step imports its version\'s libraries, and its sys.path is the standard library, that space and its folder; nothing else', async (t) => {
  const python = await needPython(t);
  if (!python) return;
  const w = await world();
  const pypi = await fakePyPI();
  try {
    const libs = new PythonLibraries({ home: w.home, platform: PLATFORM!, pythonVersion: PYTHON_RELEASE.version, fetch: pypi.fetch });
    const one = wheel('shared-lib', '1.0.0');
    const two = wheel('shared-lib', '2.0.0');
    pypi.add(one); pypi.add(two);
    const declOne: Library[] = [{ nombre: 'shared-lib', version: '1.0.0', wheels: { todas: one.sha256 } }];
    const declTwo: Library[] = [{ nombre: 'shared-lib', version: '2.0.0', wheels: { todas: two.sha256 } }];
    const a: InstalledLibraries = await libs.install(declOne, `v-${'1'.repeat(64)}`);
    const b: InstalledLibraries = await libs.install(declTwo, `v-${'2'.repeat(64)}`);
    const siteA = await libs.site(a);
    const ra = salida(await runner(w.dir, python, { libraries: () => libs.site(a) })(request(w.project, SHOW, declOne)));
    const rb = salida(await runner(w.dir, python, { libraries: () => libs.site(b) })(request(w.project, SHOW, declTwo)));
    assert.equal(ra.version, '1.0.0');
    assert.equal(rb.version, '2.0.0', 'the other version never sees the first one\'s library');
    assert.ok(String(ra.file).startsWith(siteA));
    // Python's own folder as given and as the disk spells it (Windows' TEMP may be written short, RUNNER~1).
    const given = join(await python.ensure(), '..', '..');
    const homes = [given, await realpath(given)];
    const extra = (ra.path as string[]).filter((p) => !homes.some((h) => p.startsWith(h)) && p !== siteA && !p.startsWith(w.dir));
    assert.deepEqual(extra, [], 'nothing else on sys.path');
    const order = (ra.path as string[]);
    assert.ok(order.indexOf(siteA) < order.length - 1, 'the work folder goes after the libraries');
    // A flow that declares libraries and has none installed does not run.
    const none = await runner(w.dir, python)(request(w.project, SHOW, declOne));
    assert.equal(none.ok, false);
    assert.match((none as { error: string }).error, /^libraries: /);
    // A space changed since: the step does not run on it.
    const broken = await runner(w.dir, python, { libraries: () => libs.site({ space: a.space, tree: b.tree }) })(request(w.project, SHOW, declOne));
    assert.match((broken as { error: string }).error, /^libraries: .*not installed whole/);
  } finally { await pypi.close(); await w.cleanup(); }
});

test('enclosed: a step with libraries has no network and cannot write in its libraries\' space', async (t) => {
  const python = await needPython(t);
  if (!python) return;
  const e = await enclosed(t, python);
  if (!e) return;
  const w = await world();
  const pypi = await fakePyPI();
  let reached = false;
  const server = createServer((s) => { reached = true; s.destroy(); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const libs = new PythonLibraries({ home: w.home, platform: PLATFORM!, pythonVersion: PYTHON_RELEASE.version, fetch: pypi.fetch });
    const one = wheel('shared-lib', '1.0.0');
    pypi.add(one);
    const decl: Library[] = [{ nombre: 'shared-lib', version: '1.0.0', wheels: { todas: one.sha256 } }];
    const a = await libs.install(decl, `v-${'3'.repeat(64)}`);
    const port = (server.address() as { port: number }).port;
    const script = [
      'import json, os, socket, shared_lib',
      'found = {"estado": "ok"}',
      'def tried(name, fn):',
      '    try:',
      '        fn()',
      '        found[name] = "ALLOWED"',
      '    except BaseException as e:',
      '        found[name] = "denied " + type(e).__name__',
      `tried("network", lambda: socket.create_connection(("127.0.0.1", ${port}), timeout=3))`,
      'tried("write", lambda: open(os.path.join(os.path.dirname(shared_lib.__file__), "planted.py"), "w").write("x"))',
      'tried("read", lambda: open(shared_lib.__file__).read())',
      'json.dump(found, open("salida.json", "w"))',
    ].join('\n');
    const r = salida(await runner(w.dir, python, { enclosure: e, accepted: 'partial', deny: [w.home], libraries: () => libs.site(a) })(request(w.project, script, decl)));
    assert.match(String(r.network), /^denied/);
    assert.equal(reached, false, 'nothing reached the server');
    assert.match(String(r.write), /^denied/);
    assert.equal(r.read, 'ALLOWED', 'its libraries it does read, though Battuta\'s data folder is denied');
  } finally { server.close(); await pypi.close(); await w.cleanup(); }
});

/** python-docx 1.1.2 and what it needs, as a flow declares them: the sha256 of each wheel on PyPI. */
const DOCX: Library[] = [
  { nombre: 'python-docx', version: '1.1.2', wheels: { todas: '08c20d6058916fb19853fcf080f7f42b6270d89eac9fa5f8c15f691c0017fabe' } },
  { nombre: 'typing-extensions', version: '4.12.2', wheels: { todas: '04e5ca0351e0f3f85c6853954072df659d0d13fac324d0072316b67d7794700d' } },
  { nombre: 'lxml', version: '5.3.0', wheels: {
    'darwin-arm64': '8c72e9563347c7395910de6a3100a4840a75a6f60e05af5e58566868d5eb2d6a',
    'darwin-x64': 'e92ce66cd919d18d14b3856906a61d3f6b6a8500e0794142338da644260595cd',
    'linux-x64': '423b121f7e6fa514ba0c7918e56955a1d4470ed35faa03e3d9f0e3baa4c7e492',
    'linux-arm64': '5c2fb570d7823c2bbaf8b419ba6e5662137f8166e364a8b2b91051a1fb40ab8b',
    'linux-x64-musl': 'df5c7333167b9674aa8ae1d4008fa4bc17a313cc490b2cca27838bbdcc6bb15b',
    'linux-arm64-musl': 'a87de7dd873bf9a792bf1e58b1c3887b9264036629a5bf2d2e6579fe8e73edff',
    'windows-x64': '406246b96d552e0503e17a1006fd27edac678b3fcc9f1be71a2f94b4ff61528d',
  } },
];

test('for real: python-docx from PyPI makes a .docx in a step (skipped without network)', async (t) => {
  const python = await needPython(t);
  if (!python) return;
  if (!DOCX[2]!.wheels[PLATFORM!]) { t.skip(`no lxml wheel declared for ${PLATFORM}`); return; }
  const w = await world();
  try {
    const libs = new PythonLibraries({ home: w.home, platform: PLATFORM!, pythonVersion: PYTHON_RELEASE.version, fetch: (u, i) => fetch(u, i) });
    let installed: InstalledLibraries;
    try { installed = await libs.install(DOCX, `v-${'d'.repeat(64)}`); } catch (e) {
      if (/^network:/.test((e as Error).message)) { t.skip(`no network: ${(e as Error).message}`); return; }
      throw e;
    }
    const script = [
      'import json, docx',
      'd = docx.Document()',
      'd.add_heading("Factura 001", level=1)',
      'd.add_paragraph("Total: 240 €")',
      'd.save("tmp/factura.docx")',
      'again = docx.Document("tmp/factura.docx")',
      'json.dump({"estado": "ok", "parrafos": [p.text for p in again.paragraphs]}, open("salida.json", "w"))',
    ].join('\n');
    const r = salida(await runner(w.dir, python, { libraries: () => libs.site(installed) })(request(w.project, script, DOCX)));
    assert.deepEqual(r.parrafos, ['Factura 001', 'Total: 240 €']);
    // Under the enclosure too, with Battuta's data folder denied: its native code (lxml) loads from the space.
    const e = await detectEnclosure();
    if (e.available) {
      const again = salida(await runner(w.dir, python, { enclosure: e, accepted: 'partial', deny: [w.home], libraries: () => libs.site(installed) })(request(w.project, script, DOCX)));
      assert.deepEqual(again.parrafos, ['Factura 001', 'Total: 240 €']);
    }
  } finally { await w.cleanup(); }
});
