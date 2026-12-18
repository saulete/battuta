import { randomBytes } from 'node:crypto';
import { whoamiProof, TOKEN_HEADER } from './auth.ts';

/** True only if the listener on that port proves it holds our token (the token is never sent). */
export async function isOurBattuta(port: number, token: string, timeoutMs = 2000): Promise<boolean> {
  const nonce = randomBytes(18).toString('base64url');
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/whoami?nonce=${nonce}`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return false;
    const body = (await res.json()) as { proof?: unknown };
    return body.proof === whoamiProof(token, nonce);
  } catch {
    return false;
  }
}

/** A CLI call to the running Battuta with the master token. Call isOurBattuta first. */
export async function masterPost<T = unknown>(port: number, token: string, path: string, body: unknown = {}): Promise<{ status: number; body: T | null }> {
  return masterCall<T>(port, token, 'POST', path, body);
}

/** A CLI reading from the running Battuta with the master token. Call isOurBattuta first. */
export async function masterGet<T = unknown>(port: number, token: string, path: string): Promise<{ status: number; body: T | null }> {
  return masterCall<T>(port, token, 'GET', path);
}

async function masterCall<T>(port: number, token: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; body: T | null }> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { [TOKEN_HEADER]: token, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
    ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
    signal: AbortSignal.timeout(5000),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as T) : null };
}
