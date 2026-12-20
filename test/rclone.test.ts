import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, chmod, mkdir, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { atLeast, bringFile, bringFolder, BringError, copyArgs, copyFolder, listArgs, parseList, parseRcloneVersion, projectFile, projectFileReal, projectTarget, rcloneStatus, syncArgs } from '../src/system/rclone.ts';
import { tempDir } from './helpers.ts';

test('reads the version from rclone version, and rejects anything else', () => {
  assert.equal(parseRcloneVersion('rclone v1.65.2\n- os/version: darwin 15.0.0'), '1.65.2');
  assert.equal(parseRcloneVersion('rclone v1.60'), '1.60');
  assert.equal(parseRcloneVersion('rclone v2.0.0-DEV'), '2.0.0');
  assert.equal(parseRcloneVersion('not rclone at all'), null);
  assert.equal(parseRcloneVersion(''), null);
  assert.equal(parseRcloneVersion(null), null);
});

test('compares versions part by part, with missing parts as zero', () => {
  assert.equal(atLeast('1.65.2', '1.60.0'), true);
  assert.equal(atLeast('1.60', '1.60.0'), true);
  assert.equal(atLeast('1.59.9', '1.60.0'), false);
  assert.equal(atLeast('2.0.0', '1.60.0'), true);
  assert.equal(atLeast('1.60.0.1', '1.60.0'), true);
});

/** A fake rclone in a temporary folder: the real program is never run, and no network is touched. */
async function fakeRclone(dir: string, body: string): Promise<string> {
  const bin = join(dir, 'bin');
  await mkdir(bin, { recursive: true });
  const name = process.platform === 'win32' ? 'rclone.cmd' : 'rclone';
  const file = join(bin, name);
  await writeFile(file, body, { mode: 0o755 });
  if (process.platform !== 'win32') await chmod(file, 0o755);
  return bin;
}

test('lsjson: one level, paths away from flags, and entries without a name skipped', () => {
  assert.deepEqual(listArgs('/remote'), ['lsjson', '--max-depth', '1', '/remote']);
  assert.throws(() => listArgs('-x'), /cannot be empty or start with/);
  const entries = parseList(JSON.stringify([
    { Path: 'a.txt', Name: 'a.txt', Size: 12, IsDir: false, ModTime: '2026-01-01T00:00:00Z' },
    { Path: 'sub', Name: 'sub', Size: -1, IsDir: true },
    { Path: 'bad' },
  ]));
  assert.deepEqual(entries, [
    { path: 'a.txt', name: 'a.txt', size: 12, isDir: false, modTime: '2026-01-01T00:00:00Z' },
    { path: 'sub', name: 'sub', size: -1, isDir: true, modTime: null },
  ]);
  assert.throws(() => parseList('{}'), /not a list/);
});

test('copy and sync keep paths away from flags', () => {
  assert.deepEqual(copyArgs('/a', '/b'), ['copy', '/a', '/b']);
  assert.deepEqual(copyArgs('/a', '/b', true), ['copy', '--dry-run', '/a', '/b']);
  assert.deepEqual(syncArgs('/a', '/b'), ['sync', '/a', '/b']);
  assert.throws(() => copyArgs('-a', '/b'), /cannot be empty or start with/);
});

test('copyFolder runs the program without a shell and returns its output', async () => {
  const t = await tempDir();
  try {
    const body = process.platform === 'win32'
      ? '@echo off\r\nif "%1"=="version" echo rclone v1.65.2\r\nif not "%1"=="version" echo %*\r\n'
      : '#!/bin/sh\nif [ "$1" = "version" ]; then echo "rclone v1.65.2"; exit 0; fi\nprintf "%s\\n" "$@"\n';
    const bin = await fakeRclone(t.dir, body);
    const found = await rcloneStatus({ PATH: bin });
    assert.ok(found.path);
    const got = await copyFolder({ rclone: found.path!, from: '/from', to: '/to', dryRun: true });
    assert.equal(got.code, 0);
    assert.match(got.stdout, /copy/);
    assert.match(got.stdout, /--dry-run/);
    assert.match(got.stdout, /\/from/);
  } finally {
    await t.cleanup();
  }
});

test('projectTarget keeps the file inside the project', () => {
  const repo = resolve('/repo');
  assert.equal(projectTarget(repo, 'docs', 'a.txt'), join(repo, 'docs', 'a.txt'));
  assert.throws(() => projectTarget(repo, '../x', 'a.txt'), (e: unknown) => e instanceof BringError && e.code === 'bad-path');
  assert.throws(() => projectTarget(repo, 'docs', 'a/b.txt'), (e: unknown) => e instanceof BringError && e.code === 'bad-path');
});

test('projectFile stays inside the project', () => {
  const repo = resolve('/repo');
  assert.equal(projectFile(repo, 'docs/a.txt'), join(repo, 'docs', 'a.txt'));
  assert.throws(() => projectFile(repo, '../a.txt'), (e: unknown) => e instanceof BringError && e.code === 'bad-path');
  assert.throws(() => projectFile(repo, '/etc/passwd'), (e: unknown) => e instanceof BringError && e.code === 'bad-path');
  assert.throws(() => projectFile(repo, 'C:\\x'), (e: unknown) => e instanceof BringError && e.code === 'bad-path');
});

test('bringFile lands the file by a temporary name and never overwrites', async () => {
  const t = await tempDir();
  try {
    const project = join(t.dir, 'repo');
    const copy = async (_from: string, to: string) => { await writeFile(to, 'hello'); return { code: 0 }; };
    const got = await bringFile({ rclone: '/fake', from: 'gdrive:a.txt', project, dest: 'docs', name: 'a.txt' }, copy);
    assert.equal(got, join(project, 'docs', 'a.txt'));
    assert.equal(await readFile(got, 'utf8'), 'hello');

    await assert.rejects(bringFile({ rclone: '/fake', from: 'gdrive:a.txt', project, dest: 'docs', name: 'a.txt' }, copy), (e: unknown) => e instanceof BringError && e.code === 'exists');

    const failed = async (_from: string, to: string) => { await writeFile(to, 'partial'); return { code: 1 }; };
    await assert.rejects(bringFile({ rclone: '/fake', from: 'gdrive:b.txt', project, dest: 'docs', name: 'b.txt' }, failed), (e: unknown) => e instanceof BringError && e.code === 'failed');
    await assert.rejects(access(join(project, 'docs', 'b.txt')));
    await assert.rejects(access(join(project, 'docs', 'b.txt.battuta-part')));
  } finally {
    await t.cleanup();
  }
});

test('bringFolder lands a whole folder and never merges', async () => {
  const t = await tempDir();
  try {
    const project = join(t.dir, 'repo');
    const copy = async (_from: string, to: string) => { await mkdir(to, { recursive: true }); await writeFile(join(to, 'a.txt'), 'x'); return { code: 0 }; };
    const got = await bringFolder({ rclone: '/fake', from: 'gdrive:Clientes', project, dest: 'docs', name: 'Clientes' }, copy);
    assert.equal(got, join(project, 'docs', 'Clientes'));
    assert.equal(await readFile(join(got, 'a.txt'), 'utf8'), 'x');

    await assert.rejects(bringFolder({ rclone: '/fake', from: 'gdrive:Clientes', project, dest: 'docs', name: 'Clientes' }, copy), (e: unknown) => e instanceof BringError && e.code === 'exists');

    const failed = async (_from: string, to: string) => { await mkdir(to, { recursive: true }); await writeFile(join(to, 'b.txt'), 'y'); return { code: 1 }; };
    await assert.rejects(bringFolder({ rclone: '/fake', from: 'gdrive:Otra', project, dest: 'docs', name: 'Otra' }, failed), (e: unknown) => e instanceof BringError && e.code === 'failed');
    await assert.rejects(access(join(project, 'docs', 'Otra')));
  } finally {
    await t.cleanup();
  }
});

test('a link inside the project that points outside never makes a fetch write there, nor an upload read from there (SEC-28)', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const t = await tempDir();
  try {
    const project = join(t.dir, 'repo');
    const outside = join(t.dir, 'outside');
    await mkdir(join(project, 'docs'), { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, 'secreto.txt'), 'no salir');
    await symlink(outside, join(project, 'enlace'));
    await symlink(join(outside, 'secreto.txt'), join(project, 'docs', 'parece.txt'));
    let copied = 0;
    const copyFile = async (_from: string, to: string) => { copied++; await writeFile(to, 'hello'); return { code: 0 }; };
    const copyDir = async (_from: string, to: string) => { copied++; await mkdir(to, { recursive: true }); await writeFile(join(to, 'a.txt'), 'x'); return { code: 0 }; };
    const badPath = (e: unknown) => e instanceof BringError && e.code === 'bad-path';
    // Bringing a file or a folder into the link (or below it): refused before anything is written.
    await assert.rejects(bringFile({ rclone: '/fake', from: 'gdrive:a.txt', project, dest: 'enlace', name: 'a.txt' }, copyFile), badPath);
    await assert.rejects(bringFile({ rclone: '/fake', from: 'gdrive:a.txt', project, dest: 'enlace/dentro', name: 'a.txt' }, copyFile), badPath);
    await assert.rejects(bringFolder({ rclone: '/fake', from: 'gdrive:Clientes', project, dest: 'enlace', name: 'Clientes' }, copyDir), badPath);
    assert.equal(copied, 0, 'nothing copied');
    assert.deepEqual((await readdir(outside)).sort(), ['secreto.txt'], 'nothing written outside');
    // Uploading a file that is a link to outside, or one under a linked folder: refused, nothing read.
    await assert.rejects(projectFileReal(project, 'docs/parece.txt'), badPath);
    await assert.rejects(projectFileReal(project, 'enlace/secreto.txt'), badPath);
    // A plain file of the project still goes.
    await writeFile(join(project, 'docs', 'de-verdad.txt'), 'si');
    assert.equal(await projectFileReal(project, 'docs/de-verdad.txt'), join(await realpath(project), 'docs', 'de-verdad.txt'));
    // A fetch into a real folder still works.
    assert.equal(await bringFile({ rclone: '/fake', from: 'gdrive:a.txt', project, dest: 'docs', name: 'a.txt' }, copyFile), join(project, 'docs', 'a.txt'));
  } finally {
    await t.cleanup();
  }
});

test('rcloneStatus finds rclone and its version, says when it is missing, and when it is too old', async () => {
  const t = await tempDir();
  try {
    const body = process.platform === 'win32'
      ? '@echo off\r\nif "%1"=="version" echo rclone v1.65.2\r\n'
      : '#!/bin/sh\nif [ "$1" = "version" ]; then echo "rclone v1.65.2"; fi\n';
    const bin = await fakeRclone(t.dir, body);
    const got = await rcloneStatus({ PATH: bin });
    assert.equal(got.version, '1.65.2');
    assert.equal(got.ok, true);
    assert.equal(got.path, join(bin, process.platform === 'win32' ? 'rclone.cmd' : 'rclone'));

    const empty = join(t.dir, 'empty');
    await mkdir(empty);
    assert.deepEqual(await rcloneStatus({ PATH: empty }), { path: null, version: null, ok: false });

    const oldBody = process.platform === 'win32'
      ? '@echo off\r\nif "%1"=="version" echo rclone v1.50.0\r\n'
      : '#!/bin/sh\nif [ "$1" = "version" ]; then echo "rclone v1.50.0"; fi\n';
    const old = await fakeRclone(join(t.dir, 'old'), oldBody);
    const tooOld = await rcloneStatus({ PATH: old });
    assert.equal(tooOld.version, '1.50.0');
    assert.equal(tooOld.ok, false);
  } finally {
    await t.cleanup();
  }
});
