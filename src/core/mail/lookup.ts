import { lookup as dnsLookup, type LookupAddress, type LookupAllOptions } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import { isAlwaysBlocked, isPrivateHost } from '../../shared/address.ts';
import { isThisComputer } from '../../system/safe-net/lookup.ts';

type Resolve = (hostname: string, options: LookupAllOptions, callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void;

/**
 * On a server (a container, several people): a mail server on this computer or on the private
 * network is reached only while «redes privadas» is on, read at each connection. Absent on a
 * person's own computer, where their own mail server may live next to Battuta.
 */
export interface MailReach { allowPrivate: () => boolean }

/** One address refused: the machine's link or a cloud's metadata always; on a server with the switch off, a private one or this computer by any of its addresses (loopback and its network interfaces, as safeNet). */
const refused = (address: string, reach?: MailReach): boolean =>
  isAlwaysBlocked(address) || (!!reach && !reach.allowPrivate() && (isPrivateHost(address) || isThisComputer(address)));

/**
 * The name lookup of every mail connection: the resolver, then the same check as a literal address.
 * A name that resolves to the machine's link or to a cloud's metadata address (in any of its answers)
 * is refused before a socket opens, so a mail server's name cannot point there; on a server, neither
 * to this computer nor the private network unless it is allowed.
 */
export function mailLookup(resolve: Resolve, reach?: MailReach): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (err, list) => {
      if (err) { callback(err, '', 0); return; }
      if (!list.length || list.some((a) => refused(a.address, reach))) {
        callback(Object.assign(new Error(`mail: ${hostname} resolves to a blocked address`), { code: 'EBLOCKED' }), '', 0);
        return;
      }
      if (options.all) (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
      else callback(null, list[0]!.address, list[0]!.family);
    });
  };
}

const system: Resolve = (hostname, options, callback) => dnsLookup(hostname, options, callback);

export const safeMailLookup: LookupFunction = mailLookup(system);

/**
 * The lookup of a connection to `host`, under `reach`. An address typed as an IP skips the lookup
 * (the socket goes straight to it), so it is checked here first: refused, it throws `EBLOCKED`.
 */
export function mailLookupFor(host: string, reach?: MailReach): LookupFunction {
  const literal = host.replace(/^\[|\]$/g, '');
  if (isIP(literal) && refused(literal, reach)) throw Object.assign(new Error(`mail: ${literal} is a blocked address`), { code: 'EBLOCKED' });
  return reach ? mailLookup(system, reach) : safeMailLookup;
}
