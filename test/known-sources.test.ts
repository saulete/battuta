import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { KEY_FILE, KNOWN_FILE, StoredKnownSources } from '../src/core/known-sources.ts';
import { decideTop } from '../src/shared/backup-rules.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const DAY = 24 * 60 * 60_000;
const NOW = 1_800_000_000_000;

test('the addresses that signed in survive a restart, written only as an HMAC, 0600', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const first = new StoredKnownSources({ home: dir, knownMs: 30 * DAY });
    await first.load(NOW);
    first.add('203.0.113.7', NOW);
    await until(async () => (await readFile(join(dir, KNOWN_FILE), 'utf8').catch(() => '')).includes('"h"'), 'the list to be written');
    const text = await readFile(join(dir, KNOWN_FILE), 'utf8');
    assert.ok(!text.includes('203.0.113.7'), 'never the address itself');
    if (process.platform !== 'win32') assert.equal((await stat(join(dir, KNOWN_FILE))).mode & 0o777, 0o600);
    if (process.platform !== 'win32') assert.equal((await stat(join(dir, KEY_FILE))).mode & 0o777, 0o600);
    const again = new StoredKnownSources({ home: dir, knownMs: 30 * DAY });
    await again.load(NOW + DAY);
    assert.equal(again.has('203.0.113.7', NOW + DAY), true);
    assert.equal(again.has('203.0.113.8', NOW + DAY), false);
    assert.equal(again.has('203.0.113.7', NOW + 31 * DAY), false, 'thirty days at most');
  } finally { await cleanup(); }
});

test('the list keeps twenty addresses at most and drops the expired ones when it is read', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const k = new StoredKnownSources({ home: dir, knownMs: 30 * DAY });
    await k.load(NOW);
    for (let i = 0; i < 25; i++) k.add(`198.51.100.${i}`, NOW + i);
    await until(async () => {
      const f = JSON.parse(await readFile(join(dir, KNOWN_FILE), 'utf8').catch(() => '{"known":[]}')) as { known: unknown[] };
      return f.known.length === 20;
    }, 'twenty kept');
    assert.equal(k.has('198.51.100.0', NOW + 30), false, 'the oldest went first');
    assert.equal(k.has('198.51.100.24', NOW + 30), true);
    const later = new StoredKnownSources({ home: dir, knownMs: 30 * DAY });
    await later.load(NOW + 31 * DAY);
    assert.equal(later.has('198.51.100.24', NOW + 31 * DAY), false);
  } finally { await cleanup(); }
});

test('neither file goes into a backup', () => {
  for (const name of [KEY_FILE, KNOWN_FILE, `${KNOWN_FILE}.broken-1`, 'sessions-since']) assert.equal(decideTop(name, false, true).take, false, name);
});

test('another key, a broken list or an unreadable key start empty, never refuse', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const k = new StoredKnownSources({ home: dir, knownMs: 30 * DAY });
    await k.load(NOW);
    k.add('203.0.113.7', NOW);
    await until(async () => (await readFile(join(dir, KNOWN_FILE), 'utf8').catch(() => '')).includes('"h"'), 'the list to be written');
    await writeFile(join(dir, KEY_FILE), Buffer.alloc(32, 7).toString('base64url'));
    const otherKey = new StoredKnownSources({ home: dir, knownMs: 30 * DAY });
    await otherKey.load(NOW);
    assert.equal(otherKey.has('203.0.113.7', NOW), false);
    await writeFile(join(dir, KNOWN_FILE), 'not json');
    const broken = new StoredKnownSources({ home: dir, knownMs: 30 * DAY });
    await broken.load(NOW);
    assert.equal(broken.has('203.0.113.7', NOW), false);
    await rm(join(dir, KEY_FILE));
    await mkdir(join(dir, KEY_FILE));
    const unreadable = new StoredKnownSources({ home: dir, knownMs: 30 * DAY });
    await unreadable.load(NOW);
    unreadable.add('203.0.113.9', NOW);
    assert.equal(unreadable.has('203.0.113.9', NOW), true, 'kept in memory');
  } finally { await cleanup(); }
});
