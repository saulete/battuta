/**
 * The addresses Battuta is willing to reach on the person's behalf. A provider or a connector is
 * reached over https, or over plain http only on this machine (Ollama, a local gateway, a local MCP
 * server); a key never travels over plain http to another machine. The checks are literal: no name
 * is resolved here, so a public name that resolves to a private address is not caught (a later
 * connection-time check with its own lookup is the place for that).
 */

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** This machine's own names, the only ones plain http may reach. 127/8 only as a dotted IPv4, never a name that starts like one. */
export const isLocalHost = (hostname: string): boolean =>
  LOCAL.has(hostname) || hostname === '0.0.0.0' || hostname === 'host.docker.internal' || hostname.endsWith('.localhost') || parseV4(hostname)?.[0] === 127;

const parseV4 = (text: string): number[] | null => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.some((n) => n > 255) ? null : parts;
};

const privateV4 = (parts: number[]): boolean => {
  // Loopback is this machine's, in its canonical form; the caller decides whether that is allowed.
  if (parts[0] === 127) return false;
  for (const r of PRIVATE_V4) {
    let left = r.bits;
    let same = true;
    for (let i = 0; i < 4 && left > 0; i++) {
      const take = Math.min(8, left);
      const mask = take === 8 ? 0xff : (0xff << (8 - take)) & 0xff;
      if ((parts[i]! & mask) !== (r.from[i]! & mask)) { same = false; break; }
      left -= take;
    }
    if (same) return true;
  }
  return false;
};

const PRIVATE_V4: readonly { from: number[]; bits: number }[] = [
  { from: [0, 0, 0, 0], bits: 8 },
  { from: [10, 0, 0, 0], bits: 8 },
  { from: [100, 64, 0, 0], bits: 10 },
  { from: [127, 0, 0, 0], bits: 8 },
  { from: [169, 254, 0, 0], bits: 16 },
  { from: [172, 16, 0, 0], bits: 12 },
  { from: [192, 0, 0, 0], bits: 24 },
  { from: [192, 168, 0, 0], bits: 16 },
  { from: [198, 18, 0, 0], bits: 15 },
  { from: [198, 51, 100, 0], bits: 24 },
  { from: [203, 0, 113, 0], bits: 24 },
  { from: [224, 0, 0, 0], bits: 4 },
];

const pairV4 = (hi: number, lo: number): number[] => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];

const expandV6 = (h: string): number[] | null => {
  let noZone = h.split('%')[0]!;
  if (!noZone.includes(':')) return null;
  // A dotted IPv4 tail (`::169.254.169.254`) is the last two groups.
  const tail = /^(.*:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(noZone);
  if (tail) {
    const v4 = parseV4(tail[2]!);
    if (!v4) return null;
    noZone = `${tail[1]}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  const halves = noZone.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0]!.split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1]!.split(':') : [];
  const groups = halves.length === 2 ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  if (groups.length !== 8) return null;
  const nums = groups.map((g) => (g === '' ? 0 : parseInt(g, 16)));
  return nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff) ? null : nums;
};

/** An IPv4 embedded in an IPv6 spelling: `::ffff:10.0.0.1`, any `::ffff:hhhh:hhhh`, or NAT64 `64:ff9b::`. */
const embeddedV4 = (h: string): number[] | null => {
  let m = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(h);
  if (m) return parseV4(m[1]!);
  m = /^64:ff9b::(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(h);
  if (m) return parseV4(m[1]!);
  m = /^::ffff:0:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(h);
  if (m) return parseV4(m[1]!);
  const v6 = expandV6(h);
  if (!v6) return null;
  // IPv4-mapped, IPv4-translated, IPv4-compatible (`::a00:1`), 6to4 (`2002::/16`) and both NAT64
  // prefixes (`64:ff9b::/96` and the local-use `64:ff9b:1::/48`).
  if (v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0xffff) return pairV4(v6[6]!, v6[7]!);
  if (v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0xffff && v6[5] === 0) return pairV4(v6[6]!, v6[7]!);
  if (v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0) return pairV4(v6[6]!, v6[7]!);
  if (v6[0] === 0x2002) return pairV4(v6[1]!, v6[2]!);
  if (v6[0] === 0x64 && v6[1] === 0xff9b && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0) return pairV4(v6[6]!, v6[7]!);
  if (v6[0] === 0x64 && v6[1] === 0xff9b && v6[2] === 1 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0) return pairV4(v6[6]!, v6[7]!);
  return null;
};

const isLinkLocalV6 = (h: string): boolean => /^fe[89ab][0-9a-f]?:/.test(h);

/**
 * A cloud's metadata address, in any spelling: the provider's credential endpoint, which no
 * connector has a legitimate use for. Link-local is not here: a connector on the person's own
 * network may use it when `allowPrivateNetworks` is on.
 */
export function isCloudMetadata(hostname: string): boolean {
  let h = hostname.toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);
  if (h === 'metadata' || h === 'metadata.google.internal' || h.endsWith('.metadata.google.internal')) return true;
  // The metadata and credential addresses of the clouds that put them outside 169.254.169.254:
  // ECS, EKS Pod Identity, Tencent and Alibaba. `169.254.169.254` is the rest.
  const metadataV4 = (a: number[]): boolean =>
    (a[0] === 169 && a[1] === 254 && a[2] === 169 && a[3] === 254) ||
    (a[0] === 169 && a[1] === 254 && a[2] === 170 && a[3] === 2) ||
    (a[0] === 169 && a[1] === 254 && a[2] === 170 && a[3] === 23) ||
    (a[0] === 169 && a[1] === 254 && a[2] === 0 && a[3] === 23) ||
    (a[0] === 100 && a[1] === 100 && a[2] === 100 && a[3] === 200);
  const embedded = embeddedV4(h);
  if (embedded) return metadataV4(embedded);
  const v4 = parseV4(h);
  if (v4) return metadataV4(v4);
  // The IPv6 metadata and credential addresses of a cloud: `fd00:ec2::254` and `fd00:ec2::23`, in
  // any spelling.
  const v6 = expandV6(h);
  if (v6 && v6[0] === 0xfd00 && v6[1] === 0xec2 && v6.slice(2, 7).every((g) => g === 0) && (v6[7] === 0x254 || v6[7] === 0x23)) return true;
  return false;
}

/**
 * A link-local or cloud-metadata address. Mail has no `allowPrivateNetworks`: its servers are
 * public, so both stay out. A connector uses `isCloudMetadata` for the fixed refusal and leaves
 * link-local to the person's `allowPrivateNetworks`.
 */
export function isAlwaysBlocked(hostname: string): boolean {
  let h = hostname.toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);
  if (h === 'metadata' || h === 'metadata.google.internal' || h.endsWith('.metadata.google.internal')) return true;
  // Link-local, and the metadata address of a cloud that sits outside it (100.100.100.200).
  const metadataV4 = (a: number[]): boolean => (a[0] === 169 && a[1] === 254) || (a[0] === 100 && a[1] === 100 && a[2] === 100 && a[3] === 200);
  const embedded = embeddedV4(h);
  if (embedded) return metadataV4(embedded);
  const v4 = parseV4(h);
  if (v4) return metadataV4(v4);
  // The IPv6 metadata and credential addresses of a cloud (`fd00:ec2::254`, `fd00:ec2::23`), in
  // any spelling.
  const v6 = expandV6(h);
  if (v6 && v6[0] === 0xfd00 && v6[1] === 0xec2 && v6.slice(2, 7).every((g) => g === 0) && (v6[7] === 0x254 || v6[7] === 0x23)) return true;
  return isLinkLocalV6(h);
}

/** A literal address of this machine or of a private, link-local or otherwise internal network. */
export function isPrivateHost(hostname: string): boolean {
  let h = hostname.toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  // `localhost.` and `foo.internal.` are the same names as without the final dot.
  if (h.endsWith('.')) h = h.slice(0, -1);
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '::') return true;
  if (h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.home.arpa')) return true;
  if (h === 'metadata.google.internal' || h === 'metadata') return true;
  const embedded = embeddedV4(h);
  // A mapped loopback is a non-canonical spelling of this machine's loopback: it is refused here,
  // so only `127.0.0.1` and `[::1]` count as the local host.
  if (embedded) return embedded[0] === 127 || privateV4(embedded);
  const v4 = parseV4(h);
  if (v4) return privateV4(v4);
  // Unique local (fc00::/7) and link-local (fe80::/10).
  if (/^f[cd][0-9a-f]{0,2}:/.test(h)) return true;
  if (/^fe[89ab][0-9a-f]?:/.test(h)) return true;
  // Deprecated site-local (fec0::/10) is still not the public Internet.
  if (/^fe[c-f][0-9a-f]?:/.test(h)) return true;
  return false;
}

/** A provider's or a local gateway's address: https, or plain http only on this machine. */
export function safeAddress(url: string): void {
  const u = new URL(url);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocalHost(u.hostname))) throw new Error('bad-address');
}

/**
 * A remote connector's address: as safeAddress, and an account or a key only over https (or to this
 * machine). A private network, link-local included, is refused unless it is this machine, or the
 * person allowed private networks for a connector on their own network. A cloud's metadata address
 * is always refused: no connector uses it.
 */
export function safeRemoteAddress(url: string, o: { sensitive?: boolean; allowPrivate?: boolean; allowLocal?: boolean } = {}): void {
  const u = new URL(url);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocalHost(u.hostname))) throw new Error('bad-address');
  if (u.username || u.password) throw new Error('bad-address');
  const local = isLocalHost(u.hostname);
  // An account's metadata cannot send the code to this machine when the connector itself is public.
  if (local && o.allowLocal === false) throw new Error('local-address');
  if (isCloudMetadata(u.hostname)) throw new Error('private-address');
  if (u.protocol === 'http:' && o.sensitive && !local) throw new Error('bad-address');
  if (!o.allowPrivate && isPrivateHost(u.hostname) && !local) throw new Error('private-address');
}

/**
 * An address on the public Internet, written as it is: never this machine, a private or link-local
 * network, nor a cloud's metadata (another index of Python libraries). Literal, as the rest of this
 * file: the lookup of a name is checked when the socket opens (src/system/safe-net/).
 */
export const isPublicHost = (hostname: string): boolean => !isLocalHost(hostname) && !isPrivateHost(hostname) && !isCloudMetadata(hostname) && !isAlwaysBlocked(hostname);

/**
 * This machine, in any spelling: its names (isLocalHost), loopback also inside an IPv6 address or
 * written in full, and the unspecified address. A private network the person allows never opens it
 * (its own services may hold keys); its addresses on the network are the caller's (safe-net).
 */
export function isThisMachine(hostname: string): boolean {
  let h = hostname.toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);
  if (isLocalHost(h)) return true;
  const v4 = embeddedV4(h) ?? parseV4(h);
  if (v4) return v4[0] === 127 || v4[0] === 0;
  const v6 = expandV6(h);
  return !!v6 && v6.slice(0, 7).every((g) => g === 0) && (v6[7] === 0 || v6[7] === 1);
}

/**
 * An address in one spelling, so it is compared as what it is: IPv6 as the URL standard writes it
 * (`0:0:0:0:0:0:0:1` is `::1`), and an IPv4 written inside an IPv6 (`::ffff:7f00:1`,
 * `::ffff:127.0.0.1`, `::7f00:1`) as that IPv4. An IPv4 comes from the resolver in dotted form.
 */
export function canonicalAddress(address: string): string {
  const a = address.trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '').toLowerCase();
  if (!a.includes(':')) return a;
  let h: string;
  try { h = new URL(`http://[${a}]`).hostname.slice(1, -1); } catch { return a; }
  const m = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (!m) return h;
  const hi = parseInt(m[1]!, 16);
  const lo = parseInt(m[2]!, 16);
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
}
