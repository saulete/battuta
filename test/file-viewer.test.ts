import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { Files } from '../src/system/files.ts';
import { isSameMachine } from '../src/server/auth.ts';
import { openableName, previewOf } from '../src/system/file-types.ts';
import { tempDir } from './helpers.ts';

const PDF = Buffer.from('%PDF-1.4\n%invented\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><script>alert(1)</script><rect width="4" height="4"/></svg>';

async function fixture() {
  const t = await tempDir();
  const root = join(t.dir, 'informes');
  await mkdir(join(root, 'out'), { recursive: true });
  await mkdir(join(root, '.git'), { recursive: true });
  await mkdir(join(root, 'Tool.app', 'Contents'), { recursive: true });
  await writeFile(join(root, 'out', 'report.pdf'), PDF);
  await writeFile(join(root, 'out', 'chart.png'), PNG);
  await writeFile(join(root, 'out', 'logo.svg'), SVG);
  await writeFile(join(root, 'run.command'), '#!/bin/sh\necho hi\n');
  await writeFile(join(root, 'build.sh'), 'echo hi\n');
  await writeFile(join(root, 'page.html'), '<script>1</script>');
  await writeFile(join(root, 'tool'), 'x');
  await writeFile(join(root, 'notes.txt'), 'hola\n');
  // A program renamed .pdf, and a real PDF with the executable bit (as on exFAT or SMB volumes).
  await writeFile(join(root, 'fake.pdf'), Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]));
  await writeFile(join(root, 'fake.png'), '#!/bin/sh\necho hi\n');
  await writeFile(join(root, 'exec.pdf'), PDF);
  await chmod(join(root, 'exec.pdf'), 0o755);
  await symlink(join(root, 'build.sh'), join(root, 'script.pdf'));
  await writeFile(join(root, 'empty.pdf'), '');
  await writeFile(join(root, '.git', 'shot.png'), PNG);
  await writeFile(join(t.dir, 'secret.pdf'), PDF);
  await symlink(join(t.dir, 'secret.pdf'), join(root, 'link.pdf'));
  await symlink(t.dir, join(root, 'up'));
  return { ...t, root, files: new Files(root, join(t.dir, 'trash')) };
}

test('types: what the page shows and what «Abrir» may hand to the system', () => {
  assert.deepEqual(previewOf('a/Report.PDF'), { type: 'application/pdf', kind: 'pdf' });
  assert.equal(previewOf('x.jpeg')?.type, 'image/jpeg');
  assert.equal(previewOf('x.svg')?.type, 'image/svg+xml');
  assert.equal(previewOf('x.html'), null);
  assert.equal(previewOf('x.txt'), null);
  for (const ok of ['a.pdf', 'b.PNG', 'c.jpg', 'notes.txt', 'data.csv', 'deck.pptx', 'clip.mov']) assert.ok(openableName(ok), ok);
  for (const no of ['Tool.app', 'run.command', 'build.sh', 'x.exe', 'x.bat', 'x.ps1', 'x.jar', 'x.html', 'x.svg', 'x.webloc', 'x.url', 'x.desktop', 'x.scpt', 'x.pkg', 'x.dmg', 'x.docm', 'x.xlsm', 'tool', 'x.pdf.app', 'x.terminal', 'x.workflow']) assert.ok(!openableName(no), no);
});

test('view: only inside the folder, never through .., a symlink or .git, with its type', async () => {
  const f = await fixture();
  try {
    const pdf = await f.files.view('out/report.pdf');
    assert.equal(pdf.type, 'application/pdf');
    assert.deepEqual([Buffer.concat(await pdf.stream.toArray()), pdf.size], [PDF, PDF.length]);
    const svg = await f.files.view('out/logo.svg');
    svg.stream.destroy();
    assert.equal(svg.type, 'image/svg+xml');
    for (const bad of ['../secret.pdf', join(f.dir, 'secret.pdf'), 'out/../../secret.pdf', 'link.pdf', 'up/secret.pdf', '.git/shot.png', 'out/../.git/shot.png', 'a\0b.pdf']) {
      await assert.rejects(f.files.view(bad), /outside|forbidden/, bad);
    }
    await assert.rejects(f.files.view('notes.txt'), /not-viewable/);
    for (const no of ['fake.pdf', 'fake.png']) await assert.rejects(f.files.view(no), /not-viewable/, `${no}: content is not what the name says`);
    assert.deepEqual([(await f.files.read('fake.pdf')).preview, (await f.files.read('fake.pdf')).openable], [null, false]);
    await assert.rejects(f.files.view('out'), /not-a-file/);
    // Read says how it is shown, without reading the bytes of a PDF or a picture.
    const r = await f.files.read('out/report.pdf');
    assert.deepEqual([r.preview, r.openable, r.text, r.binary], ['pdf', true, null, true]);
    const s = await f.files.read('out/logo.svg');
    assert.deepEqual([s.preview, s.openable, s.text], ['image', false, SVG]);
    assert.deepEqual([(await f.files.read('notes.txt')).preview, (await f.files.read('notes.txt')).openable], [null, true]);
  } finally { await f.cleanup(); }
});

test('«Abrir»: plain document files inside the folder only; never bundles, scripts or executables', async () => {
  const f = await fixture();
  try {
    assert.equal(await f.files.openTarget('out/report.pdf'), join(await import('node:fs/promises').then((m) => m.realpath(f.root)), 'out', 'report.pdf'));
    await f.files.openTarget('out/chart.png');
    await f.files.openTarget('notes.txt');
    for (const no of ['Tool.app', 'run.command', 'build.sh', 'page.html', 'tool', 'out/logo.svg']) await assert.rejects(f.files.openTarget(no), /not-openable/, no);
    for (const no of ['fake.pdf', 'fake.png', 'script.pdf', 'empty.pdf']) await assert.rejects(f.files.openTarget(no), /not-openable/, no);
    await f.files.openTarget('exec.pdf');
    for (const bad of ['../secret.pdf', 'link.pdf', 'up/secret.pdf', '.git/shot.png']) await assert.rejects(f.files.openTarget(bad), /outside|forbidden/, bad);
  } finally { await f.cleanup(); }
});

test('same machine: loopback socket and Battuta\'s own Host and Origin, never a tunnel', () => {
  const cfg = { token: 't', port: 8790, allowedOrigins: ['https://tunnel.example'] };
  const req = (remoteAddress: string | undefined, host: string, origin?: string) => ({ method: 'POST', remoteAddress, headers: { host, ...(origin ? { origin } : {}) } });
  assert.ok(isSameMachine(req('127.0.0.1', '127.0.0.1:8790'), cfg));
  assert.ok(isSameMachine(req('::ffff:127.0.0.1', '127.0.0.1:8790', 'http://127.0.0.1:8790'), cfg));
  assert.ok(!isSameMachine(req('127.0.0.1', 'tunnel.example', 'https://tunnel.example'), cfg));
  assert.ok(!isSameMachine(req('127.0.0.1', '127.0.0.1:8790', 'https://tunnel.example'), cfg));
  assert.ok(!isSameMachine(req('192.168.1.20', '127.0.0.1:8790'), cfg));
  assert.ok(!isSameMachine(req(undefined, '127.0.0.1:8790'), cfg));
  assert.ok(!isSameMachine({ ...req('127.0.0.1', '127.0.0.1:8790'), headers: { host: '127.0.0.1:8790', 'x-forwarded-for': '10.0.0.4' } }, cfg), 'a proxy that rewrites Host');
  assert.ok(!isSameMachine({ ...req('127.0.0.1', '127.0.0.1:8790'), headers: { host: '127.0.0.1:8790', forwarded: 'for=10.0.0.4' } }, cfg));
  assert.ok(!isSameMachine({ ...req('127.0.0.1', '127.0.0.1:8790'), headers: { host: '127.0.0.1:8790', 'sec-fetch-site': 'same-site' } }, cfg));
  assert.ok(!isSameMachine({ ...req('127.0.0.1', '127.0.0.1:8790'), headers: { host: '127.0.0.1:8790', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } }, cfg), 'a link from another site is not this machine');
  assert.ok(isSameMachine({ ...req('127.0.0.1', '127.0.0.1:8790'), headers: { host: '127.0.0.1:8790', 'sec-fetch-site': 'same-origin' } }, cfg));
});

test('over HTTP: the viewer route, its headers, «Abrir» and the capability', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'informes');
  await mkdir(join(work, 'out'), { recursive: true });
  await writeFile(join(work, 'out', 'report.pdf'), PDF);
  await writeFile(join(work, 'out', 'logo.svg'), SVG);
  await writeFile(join(work, 'run.command'), '#!/bin/sh\n');
  const claude = join(dir, 'claude');
  const slug = join(claude, 'projects', '-informes');
  await mkdir(slug, { recursive: true });
  await writeFile(join(slug, '55555555-5555-4555-8555-555555555555.jsonl'), JSON.stringify({ type: 'user', uuid: 'u', parentUuid: null, cwd: work, entrypoint: 'cli', timestamp: new Date().toISOString(), message: { role: 'user', content: 'Genera el informe' } }) + '\n');
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, allowedOrigins: ['https://tunnel.example'] }));
  const opened: string[] = [];
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(), openPath: async (abs) => { opened.push(abs); } });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const projects = (await (await fetch(`${base}/api/projects`, { headers: h })).json()) as { id: string; path: string }[];
    const pid = projects.find((p) => p.path.endsWith('informes'))!.id;
    const view = (path: string, headers: Record<string, string> = { 'x-battuta-session': session }) => fetch(`${base}/api/panel/project/${pid}/fs/view?path=${encodeURIComponent(path)}`, { headers });

    const pdf = await view('out/report.pdf');
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.equal(pdf.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(pdf.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), PDF);
    const svg = await view('out/logo.svg');
    assert.equal(svg.headers.get('content-type'), 'image/svg+xml');
    assert.match(svg.headers.get('content-security-policy') ?? '', /default-src 'none'.*sandbox/);
    assert.equal((await view('out/report.pdf', {})).status, 401, 'no session, no bytes');
    assert.equal((await view('../../etc/hosts')).status, 403);
    assert.equal((await view('run.command')).status, 415);

    const state = (await (await fetch(`${base}/api/state`, { headers: h })).json()) as { capabilities: { openLocal: boolean } };
    assert.deepEqual(state.capabilities, { openLocal: true, close: true, server: false, platform: process.platform, install: 'source', appVersion: null });
    const open = (path: string, headers: Record<string, string> = h) => fetch(`${base}/api/panel/project/${pid}/fs/open`, { method: 'POST', headers, body: JSON.stringify({ path }) });
    assert.equal((await open('out/report.pdf')).status, 204);
    assert.equal(opened.length, 1);
    assert.match(opened[0]!, /out[\\/]report\.pdf$/);
    assert.equal((await open('run.command')).status, 415);
    assert.equal((await open('../../etc/hosts')).status, 403);
    assert.equal((await open('out/logo.svg')).status, 415);
    // Through the tunnel (an allowed origin): no capability, and the route refuses.
    const viaTunnel = (method: string, path: string, body?: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const r = httpRequest(`${base}${path}`, { method, headers: { ...h, host: 'tunnel.example', origin: 'https://tunnel.example' } }, (res) => {
        let b = '';
        res.on('data', (c) => { b += c; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b }));
      });
      r.on('error', reject);
      r.end(body);
    });
    assert.deepEqual(JSON.parse((await viaTunnel('GET', '/api/state')).body).capabilities, { openLocal: false, close: false, server: false, platform: process.platform, install: 'source', appVersion: null });
    const t = await viaTunnel('POST', `/api/panel/project/${pid}/fs/open`, JSON.stringify({ path: 'out/report.pdf' }));
    assert.equal(t.status, 403);
    assert.match(t.body, /not-local/);
    assert.equal(opened.length, 1);
  } finally { await app.close(); await cleanup(); }
});
