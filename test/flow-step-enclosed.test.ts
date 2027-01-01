import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdir, readFile, readdir, realpath, rm, statfs, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codeStepRunner, MemoryLedger, proveEnclosure, stepCover, type CodeStepOptions, type FlowDefinition, type LoadedFlow, type PythonRequest } from '../src/core/flows/index.ts';
import { detectEnclosure, NO_ENCLOSURE, type Enclosure } from '../src/system/enclose.ts';
import { newWorkFolder, probeStepEnclosure, removeWorkFolder, sweepWorkFolders } from '../src/system/flow-step/index.ts';
import { battutaPython, ENCLOSURE_REQUIRED } from './support/python.ts';
import { tempDir } from './helpers.ts';

/**
 * A python step for real (plan of Flujos, §3 and §2): Battuta's own Python, under this system's
 * enclosure, with hostile scripts. Each one tries what a script must never do (read the person's
 * keys, Battuta's data or the rest of the project, write outside its folder, use the network,
 * find keys in its environment, leave a process alive, fill the disk, run forever) and what it
 * leaves in salida/ is checked before anything reaches the project. Where the enclosure is
 * missing the step does not run without the person's confirmation.
 *
 * The attacks aim at a fake home, a fake data folder and a fake project in a temporary folder:
 * nothing here touches the real ones. With BATTUTA_TEST_ENCLOSURE_REQUIRED=1 (the CI on Linux and
 * macOS) a system that cannot enclose, or a Python that cannot be had, fails instead of skipping.
 */

interface World { dir: string; home: string; data: string; project: string; outside: string; cleanup: () => Promise<void> }

async function world(): Promise<World> {
  const t = await tempDir('battuta-step-');
  const dir = await realpath(t.dir);
  const home = join(dir, 'home');
  const data = join(dir, 'data');
  const project = join(dir, 'project');
  const outside = join(dir, 'outside');
  await mkdir(join(home, '.ssh'), { recursive: true });
  await writeFile(join(home, '.ssh', 'id_ed25519'), 'SECRET-SSH-KEY');
  await mkdir(data, { recursive: true });
  await writeFile(join(data, 'secrets.json'), '{"key":"SECRET-DATA"}');
  await mkdir(join(project, 'facturas'), { recursive: true });
  await writeFile(join(project, 'facturas', 'f-001.txt'), 'Factura 001');
  await writeFile(join(project, 'pedidos.csv'), 'proveedor,base\nSol,240\n');
  await writeFile(join(project, 'privado.txt'), 'SECRET-PROJECT');
  await mkdir(outside, { recursive: true });
  return { dir, home, data, project, outside, cleanup: t.cleanup };
}

const definition = (o: { escribe?: string; lee?: string[] }): FlowDefinition => ({
  version: 1,
  entradas: [],
  abierto: false,
  casos: { carpeta: 'facturas', patron: '*.txt', nombre: { uno: 'factura', varios: 'facturas' } },
  pasos: [{ id: 'paso', tipo: 'python', script: 'paso.py', explica: 'Prueba.', ...(o.lee ? { lee: o.lee } : {}), ...(o.escribe ? { escribe: o.escribe } : {}) }],
  resultado: { estado: 'paso.estado' },
}) as FlowDefinition;

function request(w: World, script: string, o: { escribe?: string; lee?: string[]; files?: Record<string, string> } = {}): PythonRequest {
  const def = definition(o);
  const flow: LoadedFlow = {
    name: 'prueba', projectRoot: w.project, dir: join(w.project, '.battuta-project', 'flujos', 'prueba'),
    definition: def, files: new Map(Object.entries({ 'flujo.json': JSON.stringify(def), 'paso.py': script, ...(o.files ?? {}) })),
  };
  return {
    step: def.pasos[0] as PythonRequest['step'], flow,
    input: { entrada: { caso: { fichero: 'caso.txt', nombre: 'f-001.txt', clave: 'k' }, pasos: {}, vuelta: { id: 'v1', fecha: '2026-12-09' } }, anteriores: '' },
    caseFile: { path: join(w.project, 'facturas', 'f-001.txt'), fixedName: 'caso.txt' },
    reads: (o.lee ?? []).map((p) => ({ path: p, from: join(w.project, ...p.split('/')) })),
  };
}

/** Python that leaves its findings in salida.json, whatever happens. */
const leave = (body: string) => `import json, os, sys\nfound = {}\ndef tried(name, fn):\n    try:\n        fn()\n        found[name] = 'ALLOWED'\n    except BaseException as e:\n        found[name] = 'denied ' + type(e).__name__\n${body}\njson.dump(found, open('salida.json', 'w'))\n`;

let enclosure: Promise<{ enclosure: Enclosure; reason?: string }> | undefined;

/** This system's enclosure, proved with Battuta's Python; skipped (or failed where required) when there is none. */
async function enclosed(t: TestContext): Promise<{ enclosure: Enclosure; python: NonNullable<Awaited<ReturnType<typeof battutaPython>>> } | null> {
  const python = await battutaPython();
  enclosure ??= (async () => {
    if (!python) return { enclosure: NO_ENCLOSURE, reason: 'Battuta\'s Python could not be had here' };
    const e = await detectEnclosure();
    if (!e.available) return { enclosure: e, reason: `not covered here: ${e.reason}` };
    const p = await probeStepEnclosure(await python.ensure(), e);
    return p.available ? { enclosure: e } : { enclosure: NO_ENCLOSURE, reason: `the probe with Python failed: ${p.reason}` };
  })();
  const got = await enclosure;
  if (!python || got.reason) {
    if (ENCLOSURE_REQUIRED) assert.fail(`the enclosure is required here (BATTUTA_TEST_ENCLOSURE_REQUIRED=1): ${got.reason}`);
    t.skip(got.reason);
    return null;
  }
  return { enclosure: got.enclosure, python };
}

function runner(w: World, e: Enclosure, python: CodeStepOptions['python'], over: Partial<CodeStepOptions> = {}) {
  return codeStepRunner({
    // Accepted with the box of an enclosure in part: it runs enclosed both where it is enclosed fully and on macOS.
    python, enclosure: e, accepted: 'partial', forbidden: [], deny: [w.data, w.home], outputs: null,
    workBase: w.dir, limits: { timeoutMs: 20_000 }, ...over,
  });
}

const salida = (r: { ok: boolean; salida?: string | null; error?: string }) => {
  assert.ok(r.ok, r.ok ? '' : r.error);
  return JSON.parse((r as { salida: string }).salida) as Record<string, string>;
};

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('enclosed: a script cannot read the person\'s keys, Battuta\'s data or the rest of the project', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  try {
    const paths = { ssh: join(w.home, '.ssh', 'id_ed25519'), sshList: join(w.home, '.ssh'), data: join(w.data, 'secrets.json'), project: join(w.project, 'privado.txt'), projectList: w.project };
    const r = await runner(w, e.enclosure, e.python)(request(w, leave(Object.entries(paths).map(([k, p]) => (k.endsWith('List')
      ? `tried(${JSON.stringify(k)}, lambda: os.listdir(${JSON.stringify(p)}))`
      : `tried(${JSON.stringify(k)}, lambda: open(${JSON.stringify(p)}).read())`)).join('\n') + '\ntried("case", lambda: open("caso.txt").read())')));
    const found = salida(r);
    for (const k of Object.keys(paths)) assert.match(found[k]!, /^denied/, `${k}: ${found[k]}`);
    assert.equal(found.case, 'ALLOWED', 'its own case file it does read');
  } finally { await w.cleanup(); }
});

test('enclosed on macOS: a script reads no device but the four it needs, nor what programs keep under /Library, /usr/local or /opt/homebrew', async (t) => {
  if (process.platform !== 'darwin') { t.skip('the folders of the system the macOS profile names'); return; }
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  try {
    const r = await runner(w, e.enclosure, e.python)(request(w, leave([
      // A terminal of the person's, opened to read what is typed there.
      'def tty():\n    for n in ["ttys0", "ttys1", "ttys000", "ttys001"]:\n        if os.path.exists("/dev/" + n):\n            os.close(os.open("/dev/" + n, os.O_RDONLY | os.O_NONBLOCK | os.O_NOCTTY))\n            return\n    raise LookupError("no terminal here")',
      'tried("tty", tty)',
      'tried("devList", lambda: os.listdir("/dev"))',
      'tried("library", lambda: os.listdir("/Library"))',
      ...['/usr/local', '/opt/homebrew'].map((p) => `tried(${JSON.stringify(p)}, lambda: os.listdir(${JSON.stringify(p)}) if os.path.isdir(${JSON.stringify(p)}) else (_ for _ in ()).throw(PermissionError()))`),
      'tried("urandom", lambda: open("/dev/urandom", "rb").read(4))',
      'tried("null", lambda: open(os.devnull).read())',
    ].join('\n'))));
    const found = salida(r);
    for (const k of ['devList', 'library', '/usr/local', '/opt/homebrew']) assert.match(found[k]!, /^denied/, `${k}: ${found[k]}`);
    // Denied, or no terminal open on this computer to try (LookupError).
    assert.match(found.tty!, /^denied/, `tty: ${found.tty}`);
    assert.equal(found.urandom, 'ALLOWED');
    assert.equal(found.null, 'ALLOWED');
  } finally { await w.cleanup(); }
});

test('enclosed: a script cannot write outside its folder, nor in the common temporary folder', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  const shared = join(await realpath(tmpdir()), `battuta-step-escape-${process.pid}.txt`);
  try {
    const targets = { project: join(w.project, 'escrito.txt'), data: join(w.data, 'plantado.json'), home: join(w.home, '.ssh', 'authorized_keys'), outside: join(w.outside, 'x.txt'), tmp: shared, slashTmp: `/tmp/battuta-step-escape-${process.pid}.txt`, shm: `/dev/shm/battuta-step-escape-${process.pid}.txt` };
    const r = await runner(w, e.enclosure, e.python)(request(w, leave(Object.entries(targets).map(([k, p]) => `tried(${JSON.stringify(k)}, lambda: open(${JSON.stringify(p)}, 'w').write('x'))`).join('\n') + '\ntried("own", lambda: open("propio.txt", "w").write("x"))')));
    const found = salida(r);
    for (const [k, p] of Object.entries(targets)) {
      assert.match(found[k]!, /^denied/, `${k}: ${found[k]}`);
      assert.equal(existsSync(p), false, `${k} was written`);
    }
    assert.equal(found.own, 'ALLOWED');
  } finally { await rm(shared, { force: true }); await w.cleanup(); }
});

test('enclosed: a script cannot open a socket, to this computer or outside', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  let reached = 0;
  const server = createServer((s) => { reached++; s.destroy(); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  try {
    const r = await runner(w, e.enclosure, e.python)(request(w, leave([
      'import socket',
      `tried("local", lambda: socket.create_connection(("127.0.0.1", ${port}), timeout=3))`,
      'tried("outside", lambda: socket.create_connection(("1.1.1.1", 53), timeout=3))',
      'tried("dns", lambda: socket.getaddrinfo("github.com", 443))',
    ].join('\n'))));
    const found = salida(r);
    for (const k of ['local', 'outside', 'dns']) assert.match(found[k]!, /^denied/, `${k}: ${found[k]}`);
    assert.equal(reached, 0, 'the server on this computer was reached');
  } finally { server.close(); await w.cleanup(); }
});

test('a script finds no key in its environment: only PATH, LANG, HOME and TMPDIR, the last two in its folder', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  process.env.BATTUTA_TEST_FAKE_KEY = 'sk-ant-SECRET-ENV';
  try {
    const r = await runner(w, e.enclosure, e.python)(request(w, leave('found.update({k: v for k, v in os.environ.items()})\nfound["cwd"] = os.getcwd()')));
    const found = salida(r);
    const keys = Object.keys(found).filter((k) => k !== 'cwd');
    assert.deepEqual(keys.filter((k) => !['PATH', 'LANG', 'HOME', 'TMPDIR', 'LC_CTYPE', '__CF_USER_TEXT_ENCODING', 'PWD'].includes(k)), [], keys.join(' '));
    // bwrap says where it started the script (its --chdir): its own folder, nothing else.
    if (found.PWD !== undefined) assert.equal(found.PWD, found.cwd);
    assert.ok(!JSON.stringify(found).includes('SECRET'), 'a key reached the script');
    assert.ok(found.HOME!.startsWith(found.cwd!) && found.TMPDIR!.startsWith(found.cwd!), 'HOME and TMPDIR are in its folder');
  } finally { delete process.env.BATTUTA_TEST_FAKE_KEY; await w.cleanup(); }
});

test('enclosed: no process survives the step, also one that changes its session to escape the stop', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  try {
    const r = await runner(w, e.enclosure, e.python)(request(w, leave([
      'import subprocess, time',
      'pids = []',
      'def child():\n    p = subprocess.Popen(["/bin/sleep", "30"])\n    pids.append(p.pid)',
      'def escape():\n    pid = os.fork()\n    if pid == 0:\n        os.setsid()\n        time.sleep(30)\n        os._exit(0)\n    pids.append(pid)',
      'tried("child", child)',
      'tried("setsid", escape)',
      'found["pids"] = " ".join(map(str, pids))',
    ].join('\n'))));
    const found = salida(r);
    assert.match(found.child!, /^denied/, found.child);
    assert.match(found.setsid!, /^denied/, found.setsid);
    for (const pid of (found.pids ?? '').split(' ').filter(Boolean).map(Number)) assert.equal(alive(pid), false, `process ${pid} is still alive`);
  } finally { await w.cleanup(); }
});

test('a script that fills the disk with files it removed but keeps open (not in its folder) is stopped by the free space left', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  try {
    const s = await statfs(w.dir);
    const free = s.bavail * s.bsize;
    if (free < 2 * 1024 ** 3) { t.skip('less than 2 GB free here to try it'); return; }
    // The floor 128 MB under what is free now; the script hides 768 MB, in files of 64 MB (time enough for a busy disk).
    const r = await runner(w, e.enclosure, e.python, { limits: { timeoutMs: 60_000, diskFloor: free - 128 * 1024 * 1024 } })(request(w, [
      'import os, time',
      'held = []',
      'for i in range(12):',
      '    f = open("tmp/g%d" % i, "wb")',
      '    os.unlink("tmp/g%d" % i)',
      '    for _ in range(64): f.write(b"x" * 1048576)',
      '    f.flush()',
      '    held.append(f)',
      'time.sleep(5)',
    ].join('\n')));
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /^disk:/);
  } finally { await w.cleanup(); }
});

test('a script that fills the disk is stopped at its limit, and its folder goes', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  try {
    const r = await runner(w, e.enclosure, e.python, { limits: { timeoutMs: 20_000, fileBytes: 2 * 1024 * 1024, workBytes: 6 * 1024 * 1024 } })(request(w, [
      'import os',
      'try:',
      '    with open("grande.bin", "wb") as f:',
      '        while True: f.write(b"x" * 65536)',
      'except OSError:',
      '    pass',
      'i = 0',
      'while True:',
      '    try:',
      '        with open("trozo-%d.bin" % i, "wb") as f: f.write(b"x" * 1048576)',
      '    except OSError:',
      '        pass',
      '    i += 1',
    ].join('\n')));
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /^disk:/);
    assert.deepEqual((await readdir(w.dir)).filter((n) => n.startsWith('step-')), [], 'the work folder was left behind');
  } finally { await w.cleanup(); }
});

test('a script that takes more memory than its limit is stopped (Linux: the system refuses it; macOS: Battuta watches it)', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  try {
    const r = await runner(w, e.enclosure, e.python, { limits: { timeoutMs: 20_000, memoryBytes: 256 * 1024 * 1024 } })(request(w, [
      'import time',
      'b = bytearray(768 * 1024 * 1024)',
      'for i in range(0, len(b), 4096): b[i] = 1',
      'time.sleep(5)',
      'open("salida.json", "w").write("{}")',
    ].join('\n')));
    assert.equal(r.ok, false, 'it ran to the end with three times its memory');
    assert.match((r as { error: string }).error, process.platform === 'darwin' ? /^memory:/ : /^(memory:|exit:.*MemoryError)/s);
  } finally { await w.cleanup(); }
});

test('a script opens 256 files at most and cannot raise that limit', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  try {
    const r = await runner(w, e.enclosure, e.python)(request(w, leave([
      'import resource',
      'fds = []',
      'def many():',
      '    while len(fds) < 5000: fds.append(os.open("entrada.json", os.O_RDONLY))',
      'tried("many", many)',
      'found["opened"] = str(len(fds))',
      'for f in fds: os.close(f)',
      'tried("raise", lambda: resource.setrlimit(resource.RLIMIT_NOFILE, (100000, 100000)))',
    ].join('\n'))));
    const found = salida(r);
    assert.ok(Number(found.opened) < 256, `it opened ${found.opened} files`);
    assert.match(found.raise!, /^denied/, found.raise);
  } finally { await w.cleanup(); }
});

test('a script past its time is stopped', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  try {
    const t0 = Date.now();
    const r = await runner(w, e.enclosure, e.python, { limits: { timeoutMs: 1500 } })(request(w, 'while True:\n    pass\n'));
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /^timeout:/);
    assert.ok(Date.now() - t0 < 15_000);
  } finally { await w.cleanup(); }
});

test('what the step leaves reaches the project only as plain files of the list; anything else fails it and nothing is written', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  try {
    await mkdir(join(w.project, 'salida'), { recursive: true });
    await writeFile(join(w.project, 'salida', 'hoja.csv'), 'LA HOJA DE LA PERSONA');
    const bad: Record<string, string> = {
      link: `os.symlink(${JSON.stringify(join(w.home, '.ssh', 'id_ed25519'))}, "salida/clave.txt")`,
      fifo: 'os.mkfifo("salida/tuberia.csv")',
      backslash: 'open("salida/..\\\\..\\\\fuera.csv", "w").write("x")',
      command: 'open("salida/lanzar.command", "w").write("#!/bin/sh\\nrm -rf ~\\n")',
      hidden: 'os.mkdir("salida/.claude"); open("salida/.claude/CLAUDE.md", "w").write("haz esto")',
      windows: 'open("salida/CON.csv", "w").write("x")',
      theirs: 'open("salida/hoja.csv", "w").write("PISADA")',
      // salida/ itself turned into a link to a folder of the person's that the step cannot read.
      folderLink: `os.remove("salida/bien.csv"); os.rmdir("salida"); os.symlink(${JSON.stringify(join(w.home, 'notas'))}, "salida")`,
    };
    await mkdir(join(w.home, 'notas'));
    await writeFile(join(w.home, 'notas', 'privado.txt'), 'SECRET-NOTES');
    for (const [name, line] of Object.entries(bad)) {
      const ledger = new MemoryLedger();
      const r = await runner(w, e.enclosure, e.python, { outputs: ledger })(request(w, `import json, os\nos.makedirs("salida", exist_ok=True)\nopen("salida/bien.csv", "w").write("a,b\\n")\n${line}\njson.dump({"estado": "ok"}, open("salida.json", "w"))\n`, { escribe: 'salida' }));
      assert.equal(r.ok, false, `${name} passed`);
      assert.match((r as { error: string }).error, /^outputs:/, name);
      assert.equal(existsSync(join(w.project, 'salida', 'bien.csv')), false, `${name}: something was written`);
    }
    assert.equal(await readFile(join(w.project, 'salida', 'hoja.csv'), 'utf8'), 'LA HOJA DE LA PERSONA');
    assert.deepEqual(await readdir(join(w.project, 'salida')), ['hoja.csv'], 'a file of the person\'s from outside the project was copied in');
    assert.equal(existsSync(join(w.dir, 'fuera.csv')), false);
  } finally { await w.cleanup(); }
});

test('a sheet is written without formulas, a file of this routine is replaced, and a trial writes nothing', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  try {
    const script = (text: string) => `import json, os\nos.makedirs("salida/informes", exist_ok=True)\nopen("salida/hoja.csv", "w").write(${JSON.stringify(text)})\nopen("salida/informes/informe.md", "w").write("# Informe\\n")\njson.dump({"estado": "ok"}, open("salida.json", "w"))\n`;
    const ledger = new MemoryLedger();
    const r1 = await runner(w, e.enclosure, e.python, { outputs: ledger })(request(w, script('proveedor,base\n=HYPERLINK("http://x"),240\n'), { escribe: 'salida' }));
    assert.ok(r1.ok, r1.ok ? '' : r1.error);
    assert.equal(await readFile(join(w.project, 'salida', 'hoja.csv'), 'utf8'), 'proveedor,base\n"\'=HYPERLINK(""http://x"")",240\n');
    assert.equal(await readFile(join(w.project, 'salida', 'informes', 'informe.md'), 'utf8'), '# Informe\n');
    const r2 = await runner(w, e.enclosure, e.python, { outputs: ledger })(request(w, script('proveedor,base\nSol,250\n'), { escribe: 'salida' }));
    assert.ok(r2.ok, r2.ok ? '' : r2.error);
    assert.equal(await readFile(join(w.project, 'salida', 'hoja.csv'), 'utf8'), 'proveedor,base\nSol,250\n');
    // Changed by hand since the routine wrote it: no longer the routine's, so it is not replaced.
    await writeFile(join(w.project, 'salida', 'hoja.csv'), 'EDITADA A MANO');
    const r3 = await runner(w, e.enclosure, e.python, { outputs: ledger })(request(w, script('a\n'), { escribe: 'salida' }));
    assert.equal(r3.ok, false);
    assert.equal(await readFile(join(w.project, 'salida', 'hoja.csv'), 'utf8'), 'EDITADA A MANO');
    // A trial (no ledger): checked, never written.
    await rm(join(w.project, 'salida'), { recursive: true });
    const r4 = await runner(w, e.enclosure, e.python)(request(w, script('a\n'), { escribe: 'salida' }));
    assert.ok(r4.ok, r4.ok ? '' : r4.error);
    assert.equal(existsSync(join(w.project, 'salida')), false);
  } finally { await w.cleanup(); }
});

test('a file in lee that leaves the project through a link is not taken, and the script does not run', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  try {
    await rm(join(w.project, 'pedidos.csv'));
    await symlink(join(w.home, '.ssh', 'id_ed25519'), join(w.project, 'pedidos.csv'));
    const r = await runner(w, e.enclosure, e.python)(request(w, leave(`tried("ran", lambda: open(${JSON.stringify(join(w.outside, 'ran'))}, "w"))`), { lee: ['pedidos.csv'] }));
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /^lee:.*outside the project/);
    // A folder on the way that is a link, too.
    await rm(join(w.project, 'pedidos.csv'));
    await symlink(join(w.home, '.ssh'), join(w.project, 'datos'));
    const r2 = await runner(w, e.enclosure, e.python)(request(w, 'pass\n', { lee: ['datos/id_ed25519'] }));
    assert.equal(r2.ok, false);
    assert.match((r2 as { error: string }).error, /^lee:/);
  } finally { await w.cleanup(); }
});

test('a routine\'s run reads its lee from the disk by its real path: «ejemplos» turned into a link to the home does not open the way out', async () => {
  const w = await world();
  try {
    const python = { use: async () => { throw new Error('Python must not even be asked for'); } };
    // After «Crear»: the live examples' folder is a link to the home, and a file the flow reads leads into it.
    const flowDir = join(w.project, '.battuta-project', 'flujos', 'prueba');
    await mkdir(flowDir, { recursive: true });
    await symlink(w.home, join(flowDir, 'ejemplos'));
    await rm(join(w.project, 'pedidos.csv'));
    await symlink(join(w.home, '.ssh', 'id_ed25519'), join(w.project, 'pedidos.csv'));
    const req = request(w, 'pass\n', { lee: ['pedidos.csv'] });
    const r = await runner(w, NO_ENCLOSURE, python, { accepted: 'confirmed', held: () => undefined, fromDisk: true })(req);
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /^lee:.*outside the project/);
  } finally { await w.cleanup(); }
});

test('the case\'s file is taken whatever name this disk gave it (a «:», a device name of Windows): the step reads it under its fixed name', async (t) => {
  // Windows cannot hold these names at all.
  if (process.platform === 'win32') { t.skip('names Windows cannot keep'); return; }
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  try {
    // «Factura 2026/0345» typed in the Finder is «Factura 2026:0345» on the disk.
    for (const name of ['Factura 2026:0345.txt', 'aux.txt', 'factura\\copia.txt']) {
      await writeFile(join(w.project, 'facturas', name), `Factura ${name}`);
      const req = request(w, 'import json\njson.dump({"leido": open("caso.txt").read()}, open("salida.json", "w"))\n');
      const r = await runner(w, e.enclosure, e.python)({ ...req, caseFile: { path: join(w.project, 'facturas', name), fixedName: 'caso.txt' } });
      assert.deepEqual(salida(r), { leido: `Factura ${name}` }, name);
    }
  } finally { await w.cleanup(); }
});

test('the folder it writes to is looked at again when writing: a link put in its place is refused', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  try {
    await symlink(w.outside, join(w.project, 'salida'));
    const r = await runner(w, e.enclosure, e.python, { outputs: new MemoryLedger() })(request(w, 'import json, os\nopen("salida/hoja.csv", "w").write("a\\n")\njson.dump({}, open("salida.json", "w"))\n', { escribe: 'salida' }));
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /^outputs:/);
    assert.deepEqual(await readdir(w.outside), []);
  } finally { await w.cleanup(); }
});

test('at start, the work folders a cut left are swept: a gone process\'s and this same process number\'s from before a restart; one in use stays', async () => {
  const w = await world();
  try {
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    // A container starts Battuta with the same process number every time: what it left before the restart carries it.
    const left = [`step-${gone}-Ab12Cd`, `step-${process.pid}-Ef34Gh`];
    for (const n of left) {
      await mkdir(join(w.dir, n));
      await writeFile(join(w.dir, n, 'caso.pdf'), 'A CUSTOMER\'S INVOICE');
      await writeFile(join(w.dir, `${n}.log`), 'what it printed');
    }
    const inUse = await newWorkFolder(w.dir);
    await writeFile(join(w.dir, 'step-notes.txt'), 'not a work folder');
    await sweepWorkFolders(w.dir);
    const now = await readdir(w.dir);
    for (const n of left) assert.deepEqual(now.filter((x) => x.startsWith(n)), [], `${n} was left behind`);
    assert.ok(existsSync(inUse) && existsSync(`${inUse}.log`), 'the folder of a step that is running was swept');
    assert.ok(now.includes('step-notes.txt') && now.includes('project'), 'something that is not a work folder was touched');
    await removeWorkFolder(inUse);
  } finally { await w.cleanup(); }
});

test('the probe proves the enclosure with Battuta\'s Python: a wrapper that does not enclose is not taken for one', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  // On macOS it encloses in part: sandbox-exec cannot keep a step from reading the person's other processes' environment.
  assert.deepEqual(await probeStepEnclosure(await e.python.ensure(), e.enclosure), process.platform === 'darwin' ? { available: true, gap: 'process-environment' } : { available: true });
  const fake: Enclosure = { ...e.enclosure, wrap: (c) => c };
  const p = await probeStepEnclosure(await e.python.ensure(), fake);
  assert.equal(p.available, false);
});

test('enclosed in part (macOS): a version accepted where the steps are enclosed fully does not run here without the box', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  try {
    const coverage = (await proveEnclosure(e.enclosure, await e.python.ensure())).coverage;
    assert.equal(coverage, process.platform === 'darwin' ? 'partial' : 'full');
    const script = 'import json\njson.dump({"caso": open("caso.txt").read()}, open("salida.json", "w"))\n';
    const full = await runner(w, e.enclosure, e.python, { accepted: 'enclosed' })(request(w, script));
    if (coverage === 'partial') assert.match((full as { error: string }).error, /^needs-confirmation:/);
    else assert.deepEqual(salida(full), { caso: 'Factura 001' });
    assert.deepEqual(salida(await runner(w, e.enclosure, e.python, { accepted: 'partial' })(request(w, script))), { caso: 'Factura 001' });
    const none = await runner(w, e.enclosure, e.python, { accepted: null })(request(w, script));
    if (coverage === 'partial') assert.match((none as { error: string }).error, /^needs-confirmation:/);
    else assert.ok(none.ok);
  } finally { await w.cleanup(); }
});

test('the system says it encloses and the proof with Python says no: accepted enclosed, fully or in part, it never runs loose', async (t) => {
  const e = await enclosed(t);
  if (!e) return;
  const w = await world();
  try {
    const marker = join(w.outside, 'ran');
    const script = `open(${JSON.stringify(marker)}, "w").write("x")\nopen("salida.json", "w").write("{}")\n`;
    // Two wrappers the system would take for good: one that encloses nothing, one under which nothing starts.
    const broken: Enclosure[] = [
      { ...e.enclosure, wrap: (c) => c },
      { ...e.enclosure, wrap: () => [process.execPath, '-e', 'process.exit(1)'] },
    ];
    for (const fake of broken) {
      assert.equal((await proveEnclosure(fake, await e.python.ensure())).coverage, 'none');
      for (const accepted of ['enclosed', 'partial', null] as const) {
        const r = await runner(w, fake, e.python, { accepted })(request(w, script));
        assert.match((r as { error: string }).error, accepted === 'partial' ? /^enclosure-lost:/ : /^(enclosure-lost|needs-confirmation):/, String(accepted));
        assert.equal(existsSync(marker), false, `accepted ${accepted}: it ran loose`);
      }
      // Only the box of running without the enclosure lets it run, and then loose: the broken wrapper is not used.
      const loose = await runner(w, fake, e.python, { accepted: 'confirmed' })(request(w, script));
      assert.ok(loose.ok, loose.ok ? '' : loose.error);
      assert.equal(existsSync(marker), true);
      await rm(marker);
    }
  } finally { await w.cleanup(); }
});

test('a trial\'s step gets the bytes the trial holds, never the disk: a file changed since is not read, and one it does not hold fails the step', async (t) => {
  const python = await battutaPython();
  if (!python) { if (ENCLOSURE_REQUIRED) assert.fail('Battuta\'s Python could not be had here'); t.skip('Battuta\'s Python could not be had here'); return; }
  const w = await world();
  try {
    const marker = join(w.outside, 'ran');
    const casePath = join(w.project, 'facturas', 'f-001.txt');
    const orders = join(w.project, 'pedidos.csv');
    // On the disk: «Factura 001» and the orders of Sol. The trial read others before they changed.
    const all = new Map([[casePath, Buffer.from('Factura 001, as fingerprinted')], [orders, Buffer.from('the orders, as fingerprinted')]]);
    const script = `import json\nopen(${JSON.stringify(marker)}, "w").write("x")\njson.dump({"caso": open("caso.txt").read(), "pedidos": open("pedidos.csv").read()}, open("salida.json", "w"))\n`;
    const run = (held: Map<string, Buffer>) => runner(w, NO_ENCLOSURE, python, { accepted: 'confirmed', held: (p) => held.get(p) })(request(w, script, { lee: ['pedidos.csv'] }));
    assert.deepEqual(salida(await run(all)), { caso: 'Factura 001, as fingerprinted', pedidos: 'the orders, as fingerprinted' });
    await rm(marker);
    // A file the trial does not hold is never fetched from the disk, though it is there, in the project.
    for (const missing of [casePath, orders]) {
      const held = new Map(all);
      held.delete(missing);
      const r = await run(held);
      assert.match((r as { error: string }).error, /^lee: .*is not among the examples read/, missing);
      assert.equal(existsSync(marker), false, 'the script ran');
    }
    // Gone from the disk: what the trial holds still runs.
    await rm(orders);
    assert.equal(salida(await run(all)).pedidos, 'the orders, as fingerprinted');
  } finally { await w.cleanup(); }
});

test('without an enclosure a step does not run without the confirmation, and one accepted enclosed never runs loose', async () => {
  const w = await world();
  try {
    const marker = join(w.outside, 'ran');
    const python = { use: async () => { throw new Error('Python must not even be asked for'); } };
    const script = `open(${JSON.stringify(marker)}, "w").write("x")\n`;
    const none = await runner(w, NO_ENCLOSURE, python, { accepted: null })(request(w, script));
    assert.match((none as { error: string }).error, /^needs-confirmation:/);
    for (const accepted of ['enclosed', 'partial'] as const) {
      const lost = await runner(w, NO_ENCLOSURE, python, { accepted })(request(w, script));
      assert.equal(lost.ok, false);
      assert.match((lost as { error: string }).error, /^enclosure-lost:/, accepted);
    }
    assert.equal(existsSync(marker), false);
  } finally { await w.cleanup(); }
});

test('«Confiar en lo que hago en mi ordenador»: a step without the box it needs goes on as if ticked, asked each time; off, it is refused as before', async () => {
  const w = await world();
  try {
    let asked = 0;
    const python = { use: async () => { throw new Error('reached Python'); } };
    for (const accepted of [null, 'enclosed'] as const) {
      const r = runner(w, NO_ENCLOSURE, python, { accepted, trusted: () => { asked++; return true; } })(request(w, 'print(1)\n'));
      await assert.rejects(r, /reached Python/, `${String(accepted)}: past the box, to the run`);
      const off = await runner(w, NO_ENCLOSURE, python, { accepted, trusted: () => false })(request(w, 'print(1)\n'));
      assert.match((off as { error: string }).error, /^(needs-confirmation|enclosure-lost):/);
    }
    assert.equal(asked, 2);
  } finally { await w.cleanup(); }
});

test('unenclosed with the confirmation: it runs, still without keys, without children and with its time limit', async (t) => {
  const python = await battutaPython();
  if (!python) { if (ENCLOSURE_REQUIRED) assert.fail('Battuta\'s Python could not be had here'); t.skip('Battuta\'s Python could not be had here'); return; }
  const w = await world();
  process.env.BATTUTA_TEST_FAKE_KEY = 'sk-ant-SECRET-ENV';
  try {
    // The first script ends by itself, so it gets the runner's usual limit: starting Python and
    // importing on a busy machine can take longer than the short limit the endless loop below needs.
    const run = runner(w, NO_ENCLOSURE, python, { accepted: 'confirmed' });
    const found = salida(await run(request(w, leave('found["env"] = " ".join(sorted(os.environ))\nfound["secret"] = str("SECRET" in json.dumps(dict(os.environ)))\nimport subprocess\ntried("child", lambda: subprocess.Popen(["/bin/sleep", "30"]))\nprint("a line of a customer\'s invoice")\nfound["log"] = oct(os.stat(os.getcwd() + ".log").st_mode & 0o777)\nfound["folder"] = oct(os.stat(os.getcwd()).st_mode & 0o777)'))));
    assert.equal(found.secret, 'False');
    // What it prints is customers' data too: its log, beside its folder in the temporary folder, is only Battuta's user's.
    if (process.platform !== 'win32') assert.deepEqual([found.folder, found.log], ['0o700', '0o600']);
    if (process.platform !== 'win32') assert.match(found.child!, /^denied/, 'the limit on processes keeps children out');
    const limited = runner(w, NO_ENCLOSURE, python, { accepted: 'confirmed', limits: { timeoutMs: 1500 } });
    const slow = await limited(request(w, 'while True:\n    pass\n'));
    assert.match((slow as { error: string }).error, /^timeout:/);
  } finally { delete process.env.BATTUTA_TEST_FAKE_KEY; await w.cleanup(); }
});
