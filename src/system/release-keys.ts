import type { ReleaseKey } from './release-manifest.ts';

/**
 * The public keys that sign Battuta's published versions. Fixed in the code on purpose: no
 * environment variable, setting or extension can add or replace one. Every version carries the list,
 * so a version signed by a trusted key can bring a new key or drop one (a dropped key stays trusted by
 * installs not updated yet).
 *
 * Two keys from the first version on: the active one, kept encrypted on the machine that builds
 * releases, and a spare that never touches that machine, to sign the version that retires a lost or
 * compromised active key. Generated with `node scripts/release-key.ts generate` (docs/releasing.md).
 */
export const RELEASE_KEYS: readonly ReleaseKey[] = Object.freeze([
].map((k: ReleaseKey) => Object.freeze(k)));
