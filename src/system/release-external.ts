import { createHash } from 'node:crypto';

/**
 * The packages a distributed version never carries: the Claude Agent SDK and its package per
 * system (the Claude Code binary). Their licence gives no written permission to redistribute them,
 * so a version's package leaves them out and an install fetches them from the npm registry, at the
 * exact version and integrity of package-lock.json, which the signed manifest repeats. The Anthropic
 * API SDK (`@anthropic-ai/sdk`, Apache-2.0) is not one of them.
 */
export const notRedistributed = (name: string): boolean =>
  name === '@anthropic-ai/claude-agent-sdk' || /^@anthropic-ai\/claude-agent-sdk-[a-z0-9]+(-[a-z0-9]+)*$/.test(name);

export interface NpmPackage { name: string; version: string; integrity: string }

interface LockEntry { version?: string; integrity?: string; os?: string[]; cpu?: string[]; libc?: string[] }

/**
 * The packages to fetch for one system, from a package-lock.json: the SDK, and the one package of it
 * for this platform and arch (glibc on Linux; macOS has no libc variants).
 */
export function externalFromLock(lock: { packages?: Record<string, LockEntry> }, platform: string, arch: string): NpmPackage[] {
  const packages = lock.packages ?? {};
  const out: NpmPackage[] = [];
  const take = (name: string) => {
    const e = packages[`node_modules/${name}`];
    if (!e?.version || !e.integrity) throw new Error(`release: ${name} is not in package-lock.json with its version and integrity`);
    out.push({ name, version: e.version, integrity: e.integrity });
  };
  take('@anthropic-ai/claude-agent-sdk');
  const own = Object.keys(packages)
    .map((k) => k.replace(/^node_modules\//, ''))
    .filter((n) => n !== '@anthropic-ai/claude-agent-sdk' && notRedistributed(n))
    .filter((n) => {
      const e = packages[`node_modules/${n}`]!;
      return (e.os ?? []).includes(platform) && (e.cpu ?? []).includes(arch) && !n.endsWith('-musl') && !(e.libc ?? []).includes('musl');
    });
  if (own.length !== 1) throw new Error(`release: no single package of the SDK for ${platform}/${arch} in package-lock.json`);
  take(own[0]!);
  return out;
}

/** The registry's address for a package's tarball: `@scope/name` → `/@scope/name/-/name-<version>.tgz`. */
export function npmTarballUrl(name: string, version: string): string {
  const base = name.includes('/') ? name.split('/')[1]! : name;
  return `https://registry.npmjs.org/${name}/-/${base}-${version}.tgz`;
}

/** The integrity npm writes: `sha512-` and the digest in base64. */
export const sriSha512 = (data: Buffer): string => `sha512-${createHash('sha512').update(data).digest('base64')}`;
