import { timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, isIP, type Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import { canonicalAddress, isAlwaysBlocked, isLocalHost, isPrivateHost } from '../../shared/address.ts';

export { canonicalAddress };

/**
 * The only way out of a code step that goes out (spec 6, «Pasos que salen a internet»): under the
 * enclosure the step has no network of its own, and its Python is told to use this proxy (HTTP and
 * HTTPS through CONNECT, as `HTTPS_PROXY` asks any library). Battuta resolves each name itself and
 * looks at the address it will connect to: never this computer (any of its addresses), never a
 * cloud's metadata or a link-local address, a private network only while whoever administers Battuta
 * has «Los flujos pueden llegar a la red privada» on (`flowsPrivateNetworks`), and only the sites the step declares when it names some. One proxy per running step,
 * closed with it, answering only to the step's own key (`key`, in the proxy's address it is given),
 * so no other program on this computer can use it.
 */

export interface ProxyRules {
  /** The step's `red`: any site, or only these (`ejemplo.com`, `*.ejemplo.com`). */
  sites: 'any' | readonly string[];
  /** The setting «Los flujos pueden llegar a la red privada», read at each connection; absent: off. */
  allowPrivate?: () => boolean;
  /** The step's own key: a request without it is refused (407). Absent: none asked (tests). */
  key?: string;
  /** Tests: the resolver, and what the addresses of this computer are. */
  resolve?: (host: string) => Promise<string[]>;
  own?: () => Set<string>;
}

export interface StepProxy {
  /** Where it listens: a port on 127.0.0.1 (macOS) or a socket's path (Linux, bound into the step). */
  port?: number;
  socket?: string;
  close(): Promise<void>;
}

const MAX_OPEN = 64;
const IDLE_MS = 60_000;

/** `ejemplo.com` is that name; `*.ejemplo.com` is it and any name under it. */
export function siteAllowed(host: string, sites: ProxyRules['sites']): boolean {
  if (sites === 'any') return true;
  const h = host.toLowerCase().replace(/\.$/, '');
  return sites.some((s) => (s.startsWith('*.') ? h === s.slice(2) || h.endsWith(s.slice(1)) : h === s));
}

const ownAddresses = (): Set<string> => new Set(Object.values(networkInterfaces()).flat().flatMap((a) => (a ? [a.address] : [])));

/** Why Battuta does not connect a step to `address` (already resolved), or null. Both sides in their canonical form. */
export function addressProblem(address: string, o: { allowPrivate: boolean; own: Set<string> }): string | null {
  const a = canonicalAddress(address);
  if (isAlwaysBlocked(a)) return 'a cloud\'s metadata or a link-local address';
  if (isLocalHost(a) || a === '::' || a === '::1' || [...o.own].some((x) => canonicalAddress(x) === a)) return 'this computer';
  if (!o.allowPrivate && isPrivateHost(a)) return 'a private network: Battuta\'s setting «Los flujos pueden llegar a la red privada» (flowsPrivateNetworks) is off, and whoever administers Battuta can turn it on';
  return null;
}

/** The step's key in `Proxy-Authorization` (Basic, user `step`), compared in constant time. */
function keyed(req: IncomingMessage, key: string | undefined): boolean {
  if (key === undefined) return true;
  const got = Buffer.from(String(req.headers['proxy-authorization'] ?? ''));
  const want = Buffer.from(`Basic ${Buffer.from(`step:${key}`).toString('base64')}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function startStepProxy(rules: ProxyRules, listen: { socket: string } | 'tcp'): Promise<StepProxy> {
  const open = new Set<Socket>();
  const resolve = rules.resolve ?? (async (host: string) => (await lookup(host, { all: true })).map((r) => r.address));

  /** The address to connect to for `host`, or why not. Every answer of the name is looked at. */
  async function target(host: string): Promise<{ address: string } | { refused: string }> {
    const name = host.replace(/^\[|\]$/g, '');
    if (!siteAllowed(name, rules.sites)) return { refused: `${name} is not one of the sites this step declares in red` };
    let list: string[];
    try { list = isIP(name) ? [name] : await resolve(name); } catch { return { refused: `${name} could not be resolved` }; }
    if (!list.length) return { refused: `${name} could not be resolved` };
    const o = { allowPrivate: rules.allowPrivate?.() === true, own: (rules.own ?? ownAddresses)() };
    for (const a of list) { const p = addressProblem(a, o); if (p) return { refused: `${name} is ${p}: a step never reaches it` }; }
    return { address: list[0]! };
  }

  const track = (s: Socket) => { open.add(s); s.setTimeout(IDLE_MS, () => s.destroy()); s.once('close', () => open.delete(s)); };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      if (!keyed(req, rules.key)) { res.writeHead(407, { 'proxy-authenticate': 'Basic realm="battuta"' }).end('battuta: this proxy is only for its step'); return; }
      let url: URL;
      try { url = new URL(req.url ?? ''); } catch { res.writeHead(400).end('battuta: give the whole address (http://…)'); return; }
      if (url.protocol !== 'http:') { res.writeHead(400).end('battuta: https goes through CONNECT'); return; }
      const to = await target(url.hostname);
      if ('refused' in to) { res.writeHead(403, { 'content-type': 'text/plain' }).end(`battuta: ${to.refused}`); return; }
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !k.startsWith('proxy-')));
      const out = httpRequest({ host: to.address, port: Number(url.port || 80), method: req.method, path: `${url.pathname}${url.search}`, headers: { ...headers, host: url.host }, setHost: false }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      out.on('error', () => { if (!res.headersSent) res.writeHead(502).end('battuta: the site did not answer'); else res.destroy(); });
      req.pipe(out);
    })();
  });

  server.on('connect', (req: IncomingMessage, client: Socket, head: Buffer) => {
    track(client);
    if (open.size > MAX_OPEN) { client.end('HTTP/1.1 429 Too Many\r\n\r\n'); return; }
    if (!keyed(req, rules.key)) { client.end('HTTP/1.1 407 Proxy Authentication Required\r\nproxy-authenticate: Basic realm="battuta"\r\n\r\n'); return; }
    const m = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(req.url ?? '');
    if (!m) { client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    void target(m[1]!).then((to) => {
      if ('refused' in to) { client.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\n\r\nbattuta: ${to.refused}`); return; }
      const far = connect(Number(m[2]), to.address);
      track(far);
      far.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) far.write(head);
        far.pipe(client);
        client.pipe(far);
      });
      far.once('error', () => client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
      client.once('error', () => far.destroy());
    });
  });
  server.on('connection', track);

  await new Promise<void>((ok, fail) => {
    server.once('error', fail);
    if (listen === 'tcp') server.listen(0, '127.0.0.1', ok);
    else server.listen(listen.socket, ok);
  });
  const where = server.address();
  return {
    ...(typeof where === 'object' && where ? { port: where.port } : {}),
    ...(listen !== 'tcp' ? { socket: listen.socket } : {}),
    close: () => new Promise<void>((done) => { for (const s of open) s.destroy(); server.close(() => done()); }),
  };
}
