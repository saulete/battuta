import { safeRemoteAddress } from '../shared/address.ts';
import { safeNet, type Resolve, type SafeNet } from '../system/safe-net/index.ts';

/**
 * The checked HTTP of each remote connector: its account and its transport share one client, and a
 * test's own fetch replaces it whole. `safeNet` is the only piece that imports `undici`; this keeps
 * that door and the per-connector lifetime out of `connectors.ts`.
 */
export interface ConnectorNetsDeps {
  fetch?: (url: string | URL, init?: RequestInit) => Promise<Response>;
  /** «Redes privadas», read at each check. */
  allowPrivate: () => boolean;
  /**
   * A server (a container, several people): this computer, its loopback and the container's host
   * (`host.docker.internal`) count as a private network, behind the same switch.
   */
  localIsPrivate?: boolean;
  resolve?: Resolve;
}

export class ConnectorNets {
  private readonly nets = new Map<string, SafeNet>();
  private readonly d: ConnectorNetsDeps;

  constructor(d: ConnectorNetsDeps) {
    this.d = d;
  }

  /** This computer (and the container's host) may be reached: always on a person's own computer; on a server, with the switch. */
  private readonly localAllowed = (): boolean => !this.d.localIsPrivate || this.d.allowPrivate();

  /** A remote connector's address, checked when it is added, changed, imported or started: throws `connector: …`. */
  checkAddress(url: string, sensitive: boolean): void {
    try { safeRemoteAddress(url, { sensitive, allowPrivate: this.d.allowPrivate(), allowLocal: this.localAllowed() }); } catch (e) {
      const why = (e as Error).message;
      throw new Error(`connector: ${why === 'private-address' || why === 'local-address' ? 'that address is in a private network' : 'bad url'}`);
    }
  }

  for(name: string): SafeNet {
    let net = this.nets.get(name);
    if (!net) {
      net = this.d.fetch
        ? { fetch: (url, init) => this.d.fetch!(url, init), close: async () => {} }
        : safeNet({ allowPrivate: this.d.allowPrivate, allowLocal: this.localAllowed }, this.d.resolve);
      this.nets.set(name, net);
    }
    return net;
  }

  async close(name: string): Promise<void> {
    const net = this.nets.get(name);
    this.nets.delete(name);
    if (net) await net.close().catch(() => {});
  }

  async closeAll(): Promise<void> {
    const nets = [...this.nets.values()];
    this.nets.clear();
    await Promise.all(nets.map((n) => n.close().catch(() => {})));
  }
}
