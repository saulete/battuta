import { networkInterfaces } from 'node:os';

/**
 * Whether this machine has any network besides loopback: a laptop with Wi-Fi off has none. Says
 * nothing about the internet behind it; Estado uses it so an offline machine does not blame its providers.
 */
export function hasNetwork(): boolean {
  return Object.values(networkInterfaces()).some((list) => (list ?? []).some((i) => !i.internal));
}
