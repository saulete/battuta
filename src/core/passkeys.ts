import { join } from 'node:path';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransport, type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { readJson, writeJsonAtomic } from '../system/store.ts';
import { AttemptLimit } from './sign-in-limit.ts';

const Credential = z.object({
  /** The credential id, base64url. */
  id: z.string().min(1).max(1024),
  /** The public key (COSE), base64url. Nothing secret is stored. */
  publicKey: z.string().min(1).max(4096),
  counter: z.number().int().min(0),
  transports: z.array(z.string().max(40)).max(10).default([]),
  name: z.string().min(1).max(100),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
});
export type PasskeyRecord = z.infer<typeof Credential>;
const FileSchema = z.object({ version: z.literal(1), userId: z.string().min(1).max(200), credentials: z.array(Credential).max(50) });
type PasskeyFile = z.infer<typeof FileSchema>;

/** What the page sees of a passkey: never the key itself. */
export interface PasskeyView { id: string; name: string; createdAt: number; lastUsedAt: number | null }

export type PasskeyError = 'not-verified' | 'unknown-credential' | 'too-many' | 'full';

const CHALLENGE_MS = 2 * 60_000;
/** Failed sign-ins allowed per address and minute before answering «too many» (spec 4). */
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 60_000;
/** Sign-in challenges an address may ask for per minute. */
const MAX_OPTIONS = 30;

const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url');
const fromB64u = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'));

/**
 * Passkeys to sign in to a Battuta reached from outside (spec 4, server phase). Only with a public
 * https address: the RP ID is its host name and the expected origin is the address itself. The file
 * holds public keys only. A sign-in gives the same page session as the one-time code, which stays
 * as the way back in.
 *
 * Limits are per address (`source`), never for everybody: a signature cannot be guessed, so a cap
 * shared by all would only let anyone lock the owner out. Challenges are signed rather than kept,
 * so no flood of requests can push out the one the owner is answering; a challenge is spent when a
 * passkey answers it rightly, and only those are remembered until they expire.
 */
export class Passkeys {
  private data: PasskeyFile | null = null;
  private readonly file: string;
  private readonly rpID: string;
  private readonly origin: string;
  private readonly now: () => number;
  /** Signs the challenges; a restart makes the ones in flight (two minutes at most) invalid. */
  private readonly key = randomBytes(32);
  /** Challenges already answered, until they would expire anyway. */
  private readonly spent = new Map<string, number>();
  private readonly failures: AttemptLimit;
  private readonly asked: AttemptLimit;
  private saving: Promise<void> = Promise.resolve();

  constructor(opts: { home: string; publicOrigin: string; now?: () => number }) {
    this.file = join(opts.home, 'passkeys.json');
    this.origin = new URL(opts.publicOrigin).origin;
    this.rpID = new URL(opts.publicOrigin).hostname;
    this.now = opts.now ?? Date.now;
    this.failures = new AttemptLimit({ perSource: MAX_FAILURES, windowMs: FAILURE_WINDOW_MS, now: this.now });
    this.asked = new AttemptLimit({ perSource: MAX_OPTIONS, windowMs: FAILURE_WINDOW_MS, now: this.now });
  }

  private async load(): Promise<PasskeyFile> {
    this.data ??= await readJson(this.file, FileSchema, () => ({ version: 1 as const, userId: randomBytes(16).toString('base64url'), credentials: [] }));
    return this.data;
  }

  private save(): Promise<void> {
    const snapshot = this.data;
    this.saving = this.saving.then(() => writeJsonAtomic(this.file, snapshot, { mode: 0o600 }));
    return this.saving;
  }

  async list(): Promise<PasskeyView[]> {
    return (await this.load()).credentials.map(({ id, name, createdAt, lastUsedAt }) => ({ id, name, createdAt, lastUsedAt }));
  }

  async count(): Promise<number> {
    return (await this.load()).credentials.length;
  }

  async remove(id: string): Promise<boolean> {
    const d = await this.load();
    const before = d.credentials.length;
    d.credentials = d.credentials.filter((c) => c.id !== id);
    if (d.credentials.length === before) return false;
    await this.save();
    return true;
  }

  /** A new challenge: what it is for, when it was made and a nonce, signed with this process's key. */
  private challenge(kind: 'register' | 'login'): Uint8Array<ArrayBuffer> {
    const body = `${kind}.${this.now()}.${randomBytes(16).toString('base64url')}`;
    return new Uint8Array(Buffer.from(`${body}.${this.sign(body)}`));
  }

  private sign(body: string): string {
    return createHmac('sha256', this.key).update(body).digest('base64url');
  }

  /** The challenge (base64url, as the browser sends it) is ours, for `kind`, not expired nor spent. */
  private valid(challenge: string, kind: 'register' | 'login'): boolean {
    const parts = Buffer.from(challenge, 'base64url').toString('utf8').split('.');
    if (parts.length !== 4 || parts[0] !== kind) return false;
    const issued = Number(parts[1]);
    const now = this.now();
    if (!Number.isFinite(issued) || issued > now || now - issued > CHALLENGE_MS) return false;
    const sig = Buffer.from(this.sign(parts.slice(0, 3).join('.')));
    const given = Buffer.from(parts[3]!);
    return sig.length === given.length && timingSafeEqual(sig, given) && !this.spent.has(challenge);
  }

  /** Spends a challenge a passkey answered rightly; false when another answer spent it first. */
  private spend(challenge: string): boolean {
    const now = this.now();
    for (const [c, until] of this.spent) if (until < now) this.spent.delete(c);
    if (this.spent.has(challenge)) return false;
    this.spent.set(challenge, now + CHALLENGE_MS);
    return true;
  }

  async registrationOptions(userName: string): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const d = await this.load();
    return generateRegistrationOptions({
      rpName: 'Battuta',
      rpID: this.rpID,
      userName,
      userID: fromB64u(d.userId),
      challenge: this.challenge('register'),
      attestationType: 'none',
      excludeCredentials: d.credentials.map((c) => ({ id: c.id, transports: c.transports })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
  }

  /** Checks the browser's answer and keeps the new passkey under `name`. */
  async register(response: RegistrationResponseJSON, name: string): Promise<PasskeyView | PasskeyError> {
    const d = await this.load();
    if (d.credentials.length >= 50) return 'full';
    let result;
    let answered = '';
    try {
      result = await verifyRegistrationResponse({
        response,
        expectedChallenge: (c) => { answered = c; return this.valid(c, 'register'); },
        expectedOrigin: this.origin,
        expectedRPID: this.rpID,
        requireUserVerification: true,
      });
    } catch {
      // A wrong, used or expired challenge, another origin or a bad signature: all the same here.
      return 'not-verified';
    }
    if (!result.verified || !this.spend(answered)) return 'not-verified';
    const { credential } = result.registrationInfo;
    const rec: PasskeyRecord = {
      id: credential.id,
      publicKey: b64u(credential.publicKey),
      counter: credential.counter,
      transports: credential.transports ?? [],
      name,
      createdAt: this.now(),
      lastUsedAt: null,
    };
    d.credentials = [...d.credentials.filter((c) => c.id !== rec.id), rec];
    await this.save();
    return { id: rec.id, name: rec.name, createdAt: rec.createdAt, lastUsedAt: null };
  }

  /** A sign-in challenge for `source` (the address asking), unless it failed or asked too often. */
  async loginOptions(source: string): Promise<PublicKeyCredentialRequestOptionsJSON | 'too-many'> {
    const free = this.failures.begin(source);
    if (!free) return 'too-many';
    free.free();
    const ask = this.asked.begin(source);
    if (!ask) return 'too-many';
    ask.count();
    const d = await this.load();
    return generateAuthenticationOptions({
      rpID: this.rpID,
      challenge: this.challenge('login'),
      allowCredentials: d.credentials.map((c) => ({ id: c.id, transports: c.transports as AuthenticatorTransport[] })),
      userVerification: 'required',
    });
  }

  /** Checks a sign-in from `source`; true means the caller may issue a page session. */
  async login(response: AuthenticationResponseJSON, source: string): Promise<true | PasskeyError> {
    const attempt = this.failures.begin(source);
    if (!attempt) return 'too-many';
    const d = await this.load();
    const cred = d.credentials.find((c) => c.id === response.id);
    if (!cred) { attempt.count(); return 'unknown-credential'; }
    let result;
    let answered = '';
    try {
      result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: (c) => { answered = c; return this.valid(c, 'login'); },
        expectedOrigin: this.origin,
        expectedRPID: this.rpID,
        credential: { id: cred.id, publicKey: fromB64u(cred.publicKey), counter: cred.counter, transports: cred.transports as AuthenticatorTransport[] },
        requireUserVerification: true,
      });
    } catch {
      attempt.count();
      return 'not-verified';
    }
    if (!result.verified || !this.spend(answered)) { attempt.count(); return 'not-verified'; }
    attempt.clear();
    cred.counter = result.authenticationInfo.newCounter;
    cred.lastUsedAt = this.now();
    await this.save();
    return true;
  }
}

