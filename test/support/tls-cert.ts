import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A throwaway certificate for the local mail servers of the tests. It is made here, never stored:
 * a private key in the repository would be a secret to the scanners and a false habit.
 */
export interface TestCert { key: Buffer; cert: Buffer }

let cache: Promise<TestCert> | null = null;

/** Whether this machine has the `openssl` the certificate is made with. */
export function hasOpenSsl(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function testCert(): Promise<TestCert> {
  cache ??= make();
  return cache;
}

async function make(): Promise<TestCert> {
  const dir = await mkdtemp(join(tmpdir(), 'battuta-mail-cert-'));
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'),
      '-days', '1', '-subj', '/CN=localhost',
    ], { stdio: 'ignore' });
    return { key: await readFile(join(dir, 'key.pem')), cert: await readFile(join(dir, 'cert.pem')) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
