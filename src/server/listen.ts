import { isIP } from 'node:net';

/**
 * Where Battuta listens and how the browser reaches it (spec 9, criterion 2).
 *
 * By default only 127.0.0.1 on the port from the settings. On a server (a container, a VPS) the
 * environment can change that, but listening beyond loopback needs the public HTTPS address the
 * browser uses: Host and Origin are still checked inside Battuta against it, never trusted because
 * a proxy sits in front.
 */
export interface Listen {
  host: string;
  port: number;
  /** The address the browser uses, without a trailing slash: http://127.0.0.1:<port> locally. */
  publicUrl: string;
  /** Set only when Battuta is reached from outside this machine (BATTUTA_PUBLIC_URL). */
  publicOrigin?: string;
}

const DEFAULT_HOST = '127.0.0.1';

/**
 * BATTUTA_LISTEN_HOST, checked (spec 4): only an IP address, written the way Node
 * listens on it. A name (localhost, localhost., ip6-localhost…) is refused: it can resolve to ::1
 * or to anything. Another loopback address (::1 in any spelling, 127.0.0.2…) is refused too: the
 * Host check admits only 127.0.0.1:<port>, and the terminal (`open`, `stop`) always reaches Battuta
 * at 127.0.0.1, so Battuta would answer 403 to everything, or not be reached at all. The other
 * spellings of 127.0.0.1 (127.1, 0x7f000001, ::ffff:127.0.0.1) are 127.0.0.1, the default.
 */
function listenHost(raw: string): string {
  const given = raw.trim().replace(/^\[(.*)\]$/, '$1');
  const zoneAt = given.indexOf('%');
  const bare = zoneAt >= 0 ? given.slice(0, zoneAt) : given;
  const notIp = new Error(`BATTUTA_LISTEN_HOST=${raw} is not an IP address: use ${DEFAULT_HOST} (names such as localhost are not accepted: Battuta only answers requests for ${DEFAULT_HOST}), or on a server 0.0.0.0 with BATTUTA_PUBLIC_URL`);
  let v4: string | null = null;
  let v6: string | null = null;
  if (bare.includes(':')) {
    if (isIP(bare) !== 6) throw notIp;
    v6 = new URL(`http://[${bare}]`).hostname.slice(1, -1);
    // An IPv4 address mapped into IPv6 is that IPv4 address.
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v6);
    if (mapped) {
      const n = ((parseInt(mapped[1]!, 16) << 16) | parseInt(mapped[2]!, 16)) >>> 0;
      v4 = [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
    }
  } else {
    // The URL parser reads the old IPv4 forms (127.1, 0x7f000001, 2130706433) as browsers do.
    let h = '';
    try { h = new URL(`http://${bare}`).hostname; } catch { /* not a host at all */ }
    if (isIP(h) !== 4 || zoneAt >= 0) throw notIp;
    v4 = h;
  }
  if (v4 === DEFAULT_HOST) return DEFAULT_HOST;
  if (v6 === '::1' || v4?.startsWith('127.')) {
    throw new Error(`BATTUTA_LISTEN_HOST=${raw} is another loopback address: use ${DEFAULT_HOST} (Battuta and its terminal commands only use ${DEFAULT_HOST})`);
  }
  if (v4 !== null) return v4;
  return zoneAt >= 0 ? `${v6}${given.slice(zoneAt)}` : v6!;
}

export function resolveListen(env: Record<string, string | undefined>, settingsPort: number): Listen {
  const port = env.BATTUTA_PORT !== undefined && env.BATTUTA_PORT !== '' ? Number(env.BATTUTA_PORT) : settingsPort;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`BATTUTA_PORT is not a port: ${env.BATTUTA_PORT}`);
  const host = env.BATTUTA_LISTEN_HOST ? listenHost(env.BATTUTA_LISTEN_HOST) : DEFAULT_HOST;

  let publicOrigin: string | undefined;
  if (env.BATTUTA_PUBLIC_URL) {
    let u: URL;
    try { u = new URL(env.BATTUTA_PUBLIC_URL); } catch { throw new Error(`BATTUTA_PUBLIC_URL is not a URL: ${env.BATTUTA_PUBLIC_URL}`); }
    if (u.protocol !== 'https:') throw new Error('BATTUTA_PUBLIC_URL must use https');
    if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash || u.username || u.password) {
      throw new Error('BATTUTA_PUBLIC_URL must be only an origin, like https://battuta.example.com');
    }
    publicOrigin = u.origin;
  }
  if (host !== DEFAULT_HOST && !publicOrigin) {
    throw new Error('Listening beyond 127.0.0.1 needs BATTUTA_PUBLIC_URL (the https address the browser uses)');
  }
  return { host, port, publicUrl: publicOrigin ?? `http://127.0.0.1:${port}`, ...(publicOrigin ? { publicOrigin } : {}) };
}
