import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadOrCreateToken, rotateToken, readToken, readSessionsSince, writeSessionsSince } from '../src/system/token.ts';
import { tempDir } from './helpers.ts';

test('creates a 32-byte token once and reuses it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = await loadOrCreateToken(dir);
    assert.equal(Buffer.from(a, 'base64url').length, 32);
    assert.equal(await loadOrCreateToken(dir), a);
    assert.equal(await readToken(dir), a);
    if (process.platform !== 'win32') assert.equal((await stat(join(dir, 'token'))).mode & 0o777, 0o600);
  } finally { await cleanup(); }
});

test('the time every session was closed: missing is never, damaged or unreadable fails closed, the future is now', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const now = 1_800_000_000_000;
    assert.equal(await readSessionsSince(dir, now), 0);
    await writeSessionsSince(dir, now - 5000);
    assert.equal(await readSessionsSince(dir, now), now - 5000);
    if (process.platform !== 'win32') assert.equal((await stat(join(dir, 'sessions-since'))).mode & 0o777, 0o600);
    await writeSessionsSince(dir, now + 60_000);
    assert.equal(await readSessionsSince(dir, now), now, 'a time in the future is taken as now');
    await writeFile(join(dir, 'sessions-since'), 'garbage');
    assert.equal(await readSessionsSince(dir, now), now, 'damaged: every session until now is refused');
    await rm(join(dir, 'sessions-since'));
    await mkdir(join(dir, 'sessions-since'));
    assert.equal(await readSessionsSince(dir, now), now, 'unreadable: the same');
  } finally { await cleanup(); }
});

test('rotate replaces the token', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = await loadOrCreateToken(dir);
    const b = await rotateToken(dir);
    assert.notEqual(a, b);
    assert.equal(await loadOrCreateToken(dir), b);
  } finally { await cleanup(); }
});

test('readToken is null when there is none', async () => {
  const { dir, cleanup } = await tempDir();
  try { assert.equal(await readToken(dir), null); } finally { await cleanup(); }
});
