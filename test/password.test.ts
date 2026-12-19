import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { KNOWN_FILE } from '../src/core/known-sources.ts';
import { PasswordLogin, PASSWORD_FILE, setPassword } from '../src/core/password.ts';
import { hashPassword, passwordProblem, verifyPassword } from '../src/system/password.ts';

const GOOD = 'correct horse battery staple';
const SOURCE = '203.0.113.7';

test('a password is kept as a scrypt hash, never as the password itself', async () => {
  const hash = await hashPassword(GOOD);
  assert.match(hash, /^scrypt\$32768\$8\$1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
  assert.ok(!hash.includes(GOOD));
  assert.equal(await verifyPassword(hash, GOOD), true);
  assert.equal(await verifyPassword(hash, GOOD + '!'), false);
  // A second hash of the same password has another salt.
  assert.notEqual(await hashPassword(GOOD), hash);
});

test('a damaged or edited hash is refused, never used', async () => {
  for (const bad of ['', 'nope', 'scrypt$32768$8$1$only-five', 'scrypt$1$8$1$c2FsdA$aGFzaA', 'scrypt$32768$8$1$%%%$%%%']) {
    assert.equal(await verifyPassword(bad, GOOD), false, bad);
  }
  assert.equal(passwordProblem('short'), 'short');
  assert.equal(passwordProblem('12345678'), null);
  assert.equal(passwordProblem('x'.repeat(201)), 'long');
});

test('the password file is 0600 in the installation folder, and the class reads it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await setPassword(home, GOOD);
    const file = join(home, PASSWORD_FILE);
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
    const data = JSON.parse(await readFile(file, 'utf8')) as { version: number; hash: string };
    assert.equal(data.version, 1);
    assert.ok(!data.hash.includes(GOOD));
    assert.equal(await new PasswordLogin({ home }).configured(), true);
    assert.equal(await new PasswordLogin({ home }).check(GOOD, SOURCE), 'ok');
    assert.equal(await new PasswordLogin({ home }).check('wrong password', SOURCE), 'wrong');
  } finally { await cleanup(); }
});

test('five wrong attempts in ten minutes close the door for a while; the right one opens it after', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await setPassword(home, GOOD);
    let now = 1_000_000;
    const login = new PasswordLogin({ home, now: () => now });
    for (let i = 0; i < 5; i++) assert.equal(await login.check(`wrong-${i}`, SOURCE), 'wrong');
    assert.equal(await login.check(GOOD, SOURCE), 'too-many');
    now += 10 * 60_000 + 1;
    assert.equal(await login.check(GOOD, SOURCE), 'ok');
  } finally { await cleanup(); }
});

test('a new password is a new key: it starts without the failures of the old one', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await setPassword(home, GOOD);
    const login = new PasswordLogin({ home });
    for (let i = 0; i < 5; i++) assert.equal(await login.check(`wrong-${i}`, SOURCE), 'wrong');
    assert.equal(await login.check(GOOD, SOURCE), 'too-many');
    const fresh = 'a new password for the same installation';
    await setPassword(home, fresh);
    assert.equal(await login.check(fresh, SOURCE), 'ok');
  } finally { await cleanup(); }
});

test('without a file there is no password; a broken one is set aside and does not open anything', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const login = new PasswordLogin({ home });
    assert.equal(await login.configured(), false);
    assert.equal(await login.check(GOOD, SOURCE), 'not-configured');

    await setPassword(home, GOOD);
    await writeFile(join(home, PASSWORD_FILE), 'not json');
    assert.equal(await login.configured(), false);
    assert.equal(await login.check(GOOD, SOURCE), 'not-configured');
    assert.ok((await readdir(home)).some((n) => n.startsWith(`${PASSWORD_FILE}.broken-`)));
  } finally { await cleanup(); }
});

test('a password that is too short or too long is not written', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await assert.rejects(setPassword(home, 'short'));
    await assert.rejects(setPassword(home, 'x'.repeat(201)));
    await assert.rejects(readFile(join(home, PASSWORD_FILE), 'utf8'));
  } finally { await cleanup(); }
});

test('a burst of guesses sent at once is held to five: each takes its place before the hash is checked', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await setPassword(home, GOOD);
    const login = new PasswordLogin({ home });
    const answers = await Promise.all(Array.from({ length: 40 }, (_, i) => login.check(`guess-${i}`, SOURCE)));
    assert.equal(answers.filter((a) => a === 'wrong').length, 5);
    assert.equal(answers.filter((a) => a === 'too-many').length, 35);
    assert.equal(await login.check(GOOD, SOURCE), 'too-many');
  } finally { await cleanup(); }
});

test('a passing read error answers an error and keeps the failures counted so far', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await setPassword(home, GOOD);
    const login = new PasswordLogin({ home });
    for (let i = 0; i < 5; i++) assert.equal(await login.check(`wrong-${i}`, SOURCE), 'wrong');
    const file = join(home, PASSWORD_FILE);
    const saved = await readFile(file, 'utf8');
    await rm(file);
    await mkdir(file);
    await assert.rejects(login.check(GOOD, SOURCE));
    await rm(file, { recursive: true });
    await writeFile(file, saved);
    assert.equal(await login.check(GOOD, SOURCE), 'too-many', 'the five failures still count');
  } finally { await cleanup(); }
});

test('an address that signed in stays out of the global cap after a restart', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await setPassword(home, GOOD);
    assert.equal(await new PasswordLogin({ home }).check(GOOD, 'owner'), 'ok');
    await until(async () => (await readdir(home)).includes(KNOWN_FILE), 'the known list to be written');
    const restarted = new PasswordLogin({ home });
    const answers = await Promise.all(Array.from({ length: 35 }, (_, i) => restarted.check(`guess-${i}`, `bot-${i % 7}`)));
    assert.equal(answers.filter((a) => a === 'wrong').length, 30);
    assert.equal(await restarted.check(GOOD, 'a-new-address'), 'too-many');
    assert.equal(await restarted.check(GOOD, 'owner'), 'ok');
  } finally { await cleanup(); }
});

test('the guesses of one address do not lock the owner out of another', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await setPassword(home, GOOD);
    const login = new PasswordLogin({ home });
    for (let i = 0; i < 5; i++) assert.equal(await login.check(`wrong-${i}`, 'attacker'), 'wrong');
    assert.equal(await login.check(GOOD, 'attacker'), 'too-many');
    assert.equal(await login.check(GOOD, 'owner'), 'ok');
  } finally { await cleanup(); }
});

