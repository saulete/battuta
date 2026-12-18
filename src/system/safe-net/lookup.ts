import { lookup as dnsLookup, type LookupAddress, type LookupAllOptions } from 'node:dns';
import { networkInterfaces } from 'node:os';
import type { LookupFunction } from 'node:net';
import { canonicalAddress, isAlwaysBlocked, isCloudMetadata, isLocalHost, isPrivateHost, isThisMachine } from '../../shared/address.ts';

export type Resolve = (hostname: string, options: LookupAllOptions, callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void;

export interface SafeLookupOptions {
  /** The person allows a connector on their own network: private and link-local addresses are let in. */
  allowPrivate?: boolean | (() => boolean);
  /** The connector's own server is here, so a literal local name may resolve to loopback (a function: read at each lookup). */
  allowLocal?: boolean | (() => boolean);
  /** Never this computer, even with private networks allowed: loopback, and its own addresses on any network. */
  neverThisComputer?: boolean;
  /** Never link-local either, even with private networks allowed: the code steps' own rule (flow-step/net-proxy.ts). */
  neverLinkLocal?: boolean;
}

/**
 * This computer, as written or as a name answers: loopback in any spelling, the unspecified address,
 * and every address of its own network interfaces (read each time: they change with the network).
 */
export function isThisComputer(address: string): boolean {
  if (isThisMachine(address)) return true;
  // Both sides in their canonical form: `[::ffff:192.168.1.146]` is that IPv4 of this computer.
  const a = canonicalAddress(address);
  return Object.values(networkInterfaces()).some((list) => list?.some((i) => canonicalAddress(i.address) === a));
}

/**
 * Whether one address a name gave (or an address typed as such, `hostname` and `address` the same)
 * is refused: a cloud's metadata always; this computer when it must never be reached; link-local
 * when the rule says so; a private or loopback one unless private networks are allowed or the name
 * is a literal local one and local is allowed.
 */
export function blockedAnswer(hostname: string, address: string, o: SafeLookupOptions): boolean {
  const allowPrivate = typeof o.allowPrivate === 'function' ? o.allowPrivate() : o.allowPrivate === true;
  const localName = isLocalHost(hostname) && (typeof o.allowLocal === 'function' ? o.allowLocal() : o.allowLocal !== false);
  return isCloudMetadata(address) || (!!o.neverThisComputer && isThisComputer(address)) || (!!o.neverLinkLocal && isAlwaysBlocked(address))
    || (!allowPrivate && !localName && (isPrivateHost(address) || isLocalHost(address)));
}

/**
 * The DNS lookup of every remote connector: the resolver, then the addresses it gave. A name that
 * answers with a cloud's metadata address is refused whatever the person allowed; one that answers
 * with a private or link-local address is refused unless private networks are allowed. A literal
 * local name (`localhost`, `127.0.0.1`) keeps working when the connector itself is local. Every
 * answer is looked at before one is handed to the socket, so a name with a public and a private
 * answer is refused whole.
 */
export function safeLookup(o: SafeLookupOptions = {}, resolve: Resolve = (hostname, options, callback) => dnsLookup(hostname, options, callback)): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (err, list) => {
      if (err) { callback(err, '', 0); return; }
      if (!list.length || list.some((a) => blockedAnswer(hostname, a.address, o))) {
        callback(Object.assign(new Error(`connector: ${hostname} resolves to a blocked address`), { code: 'EBLOCKED' }), '', 0);
        return;
      }
      if (options.all) (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
      else callback(null, list[0]!.address, list[0]!.family);
    });
  };
}
