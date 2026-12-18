import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Passkeys } from '../src/core/passkeys.ts';
import { tempDir } from './helpers.ts';

const ORIGIN = 'https://battuta.example.com';
const RP_ID = 'battuta.example.com';

// --- A software authenticator, enough to exercise the real verification -----------------------

/** Minimal CBOR: unsigned and negative ints, byte and text strings, maps. */
function cbor(v: unknown): Buffer {
  const head = (major: number, n: number) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b;
  };
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') { const s = Buffer.from(v, 'utf8'); return Buffer.concat([head(3, s.length), s]); }
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), Buffer.from(v)]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error('cbor: unsupported');
}

const b64u = (b: Uint8Array | string) => Buffer.from(b).toString('base64url');
const sha256 = (b: Uint8Array | string) => createHash('sha256').update(b).digest();

class FakeAuthenticator {
  readonly credId = randomBytes(16);
  private readonly key: KeyObject;
  private readonly pub: KeyObject;
  private count = 0;
  constructor() {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.key = privateKey;
    this.pub = publicKey;
  }
  private cose(): Buffer {
    const jwk = this.pub.export({ format: 'jwk' });
    return cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, 'base64url')], [-3, Buffer.from(jwk.y!, 'base64url')]]));
  }
  register(challenge: string, o: { origin?: string; rpId?: string; uv?: boolean } = {}) {
    const clientData = JSON.stringify({ type: 'webauthn.create', challenge, origin: o.origin ?? ORIGIN, crossOrigin: false });
    const flags = 0x01 | (o.uv === false ? 0 : 0x04) | 0x40;
    const len = Buffer.alloc(2); len.writeUInt16BE(this.credId.length);
    const authData = Buffer.concat([sha256(o.rpId ?? RP_ID), Buffer.from([flags]), Buffer.alloc(4), Buffer.alloc(16), len, this.credId, this.cose()]);
    const attestationObject = cbor(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
    return {
      id: b64u(this.credId), rawId: b64u(this.credId), type: 'public-key' as const, clientExtensionResults: {},
      response: { clientDataJSON: b64u(clientData), attestationObject: b64u(attestationObject), transports: ['internal' as const] },
    };
  }
  login(challenge: string, o: { origin?: string; uv?: boolean } = {}) {
    const clientData = JSON.stringify({ type: 'webauthn.get', challenge, origin: o.origin ?? ORIGIN, crossOrigin: false });
    const cnt = Buffer.alloc(4); cnt.writeUInt32BE(++this.count);
    const authData = Buffer.concat([sha256(RP_ID), Buffer.from([0x01 | (o.uv === false ? 0 : 0x04)]), cnt]);
    const signature = sign('sha256', Buffer.concat([authData, sha256(clientData)]), this.key);
    return {
      id: b64u(this.credId), rawId: b64u(this.credId), type: 'public-key' as const, clientExtensionResults: {},
      response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(authData), signature: b64u(signature) },
    };
  }
}

/** Every test's folder, removed when the file ends. */
const made: (() => Promise<void>)[] = [];
after(async () => { for (const cleanup of made) await cleanup(); });

async function setup() {
  const t = await tempDir('battuta-passkeys-');
  made.push(t.cleanup);
  const home = t.dir;
  let now = 1_800_000_000_000;
  const clock = { advance: (ms: number) => { now += ms; } };
  const pk = new Passkeys({ home, publicOrigin: `${ORIGIN}/`, now: () => now });
  return { home, pk, clock };
}

async function registered() {
  const s = await setup();
  const auth = new FakeAuthenticator();
  const opts = await s.pk.registrationOptions('battuta');
  const r = await s.pk.register(auth.register(opts.challenge), 'MacBook');
  assert.equal(typeof r, 'object');
  return { ...s, auth };
}

// --- Registration ------------------------------------------------------------------------------

test('a passkey registers with the server origin and RP ID, and only its public key is stored', async () => {
  const { home, pk, auth } = await registered();
  const [view] = await pk.list();
  assert.equal(view!.id, b64u(auth.credId));
  assert.equal(view!.name, 'MacBook');
  assert.equal(view!.lastUsedAt, null);
  const opts = await pk.registrationOptions('battuta');
  assert.equal(opts.rp.id, RP_ID);
  assert.equal(opts.authenticatorSelection?.userVerification, 'required');
  assert.deepEqual(opts.excludeCredentials?.map((c) => c.id), [b64u(auth.credId)]);
  const file = JSON.parse(await readFile(join(home, 'passkeys.json'), 'utf8'));
  assert.deepEqual(Object.keys(file.credentials[0]).sort(), ['counter', 'createdAt', 'id', 'lastUsedAt', 'name', 'publicKey', 'transports']);
});

test('registration fails with another origin or RP ID, without user verification, or a reused challenge', async () => {
  const { pk } = await setup();
  const auth = new FakeAuthenticator();
  for (const bad of [{ origin: 'https://evil.example.com' }, { rpId: 'evil.example.com' }, { uv: false }]) {
    const { challenge } = await pk.registrationOptions('battuta');
    assert.equal(await pk.register(auth.register(challenge, bad), 'x'), 'not-verified');
  }
  const { challenge } = await pk.registrationOptions('battuta');
  assert.equal(typeof await pk.register(auth.register(challenge), 'x'), 'object');
  assert.equal(await pk.register(auth.register(challenge), 'x'), 'not-verified');
  assert.equal(await pk.register(auth.register('made-up-challenge'), 'x'), 'not-verified');
});

test('a sign-in challenge cannot be used to register', async () => {
  const { pk } = await setup();
  const opts = await pk.loginOptions(HERE);
  assert.notEqual(opts, 'too-many');
  assert.equal(await pk.register(new FakeAuthenticator().register((opts as { challenge: string }).challenge), 'x'), 'not-verified');
});

// --- Sign-in -----------------------------------------------------------------------------------

/** The address the owner signs in from; others are made up per test. */
const HERE = '198.51.100.20';

test('signing in with the registered passkey works once per challenge and updates its use', async () => {
  const { pk, auth, clock } = await registered();
  const opts = await pk.loginOptions(HERE);
  assert.ok(opts !== 'too-many');
  assert.deepEqual(opts.allowCredentials?.map((c) => c.id), [b64u(auth.credId)]);
  assert.equal(opts.userVerification, 'required');
  clock.advance(1000);
  const answer = auth.login(opts.challenge);
  assert.equal(await pk.login(answer, HERE), true);
  assert.equal((await pk.list())[0]!.lastUsedAt, 1_800_000_001_000);
  assert.equal(await pk.login(answer, HERE), 'not-verified');
});

test('two answers to one challenge sent at once sign in only once', async () => {
  const { pk, auth } = await registered();
  const opts = await pk.loginOptions(HERE) as { challenge: string };
  const answer = auth.login(opts.challenge);
  const both = await Promise.all([pk.login(answer, HERE), pk.login(answer, HERE)]);
  assert.deepEqual(both.sort(), [true, 'not-verified'].sort());
});

test('sign-in fails with an expired challenge, another origin, no user verification or an unknown passkey', async () => {
  const { pk, auth, clock } = await registered();
  let opts = await pk.loginOptions(HERE) as { challenge: string };
  clock.advance(3 * 60_000);
  assert.equal(await pk.login(auth.login(opts.challenge), HERE), 'not-verified');
  opts = await pk.loginOptions(HERE) as { challenge: string };
  assert.equal(await pk.login(auth.login(opts.challenge, { origin: 'https://evil.example.com' }), HERE), 'not-verified');
  opts = await pk.loginOptions(HERE) as { challenge: string };
  assert.equal(await pk.login(auth.login(opts.challenge, { uv: false }), HERE), 'not-verified');
  opts = await pk.loginOptions(HERE) as { challenge: string };
  assert.equal(await pk.login(new FakeAuthenticator().login(opts.challenge), HERE), 'unknown-credential');
});

test('a challenge this Battuta did not sign (forged, or from another run) is refused', async () => {
  const { pk, auth } = await registered();
  const opts = await pk.loginOptions(HERE) as { challenge: string };
  const [kind, issued, nonce] = Buffer.from(opts.challenge, 'base64url').toString('utf8').split('.');
  assert.equal(kind, 'login');
  const forged = Buffer.from(`${kind}.${issued}.${nonce}.${b64u(randomBytes(32))}`).toString('base64url');
  assert.equal(await pk.login(auth.login(forged), HERE), 'not-verified');
  const other = new Passkeys({ home: (await setup()).home, publicOrigin: ORIGIN, now: () => 1_800_000_000_000 });
  const theirs = await other.loginOptions(HERE) as { challenge: string };
  assert.equal(await pk.login(auth.login(theirs.challenge), HERE), 'not-verified');
});

test('after ten failed sign-ins in a minute from one address, that address waits until the minute passes', async () => {
  const { pk, auth, clock } = await registered();
  for (let i = 0; i < 10; i++) assert.equal(await pk.login(auth.login('made-up'), HERE), 'not-verified');
  assert.equal(await pk.loginOptions(HERE), 'too-many');
  assert.equal(await pk.login(auth.login('x'), HERE), 'too-many');
  clock.advance(61_000);
  const fresh = await pk.loginOptions(HERE) as { challenge: string };
  assert.equal(await pk.login(auth.login(fresh.challenge), HERE), true);
});

test('made-up passkeys and floods of challenges from elsewhere do not lock the owner out', async () => {
  const { pk, auth } = await registered();
  // The owner asks first; then others flood the challenges and fail with made-up passkeys.
  const mine = await pk.loginOptions(HERE) as { challenge: string };
  for (let i = 0; i < 200; i++) {
    const source = `203.0.113.${i % 50}`;
    const theirs = await pk.loginOptions(source);
    if (theirs !== 'too-many') await pk.login(new FakeAuthenticator().login(theirs.challenge), source);
    await pk.login(auth.login('made-up'), source);
  }
  assert.equal(await pk.login(auth.login(mine.challenge), HERE), true);
});

test('one address asking for challenges again and again is told to wait', async () => {
  const { pk } = await registered();
  const answers = [];
  for (let i = 0; i < 31; i++) answers.push(await pk.loginOptions('203.0.113.9'));
  assert.equal(answers.at(-1), 'too-many');
  assert.notEqual(await pk.loginOptions(HERE), 'too-many');
});

test('a removed passkey can no longer sign in', async () => {
  const { pk, auth } = await registered();
  assert.equal(await pk.remove(b64u(auth.credId)), true);
  assert.equal(await pk.remove(b64u(auth.credId)), false);
  assert.deepEqual(await pk.list(), []);
  const opts = await pk.loginOptions(HERE) as { challenge: string };
  assert.equal(await pk.login(auth.login(opts.challenge), HERE), 'unknown-credential');
});
