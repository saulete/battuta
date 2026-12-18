import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { createHttpServer, type HttpDeps } from '../server/http.ts';
import type { AuthConfig } from '../server/auth.ts';
import { TerminalSlots, TERMINAL_LIMITS, terminalUpgrade } from '../server/terminals.ts';
import type { WsConn } from '../server/ws.ts';
import { startGateway } from '../mcp/gateway.ts';
import { spawnPty } from '../system/pty.ts';
import { forbiddenPlace, forbiddenRootsCache } from '../system/changed-files.ts';
import { personEnv } from '../system/claude-cli.ts';
import { moduleOfRoute } from '../shared/modules.ts';
import type { Modules } from '../core/modules.ts';
import type { Principal, Tenancy } from '../core/tenancy.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { Paths } from '../system/paths.ts';
import type { AppOptions } from '../wiring.ts';

export interface ServerDeps {
  httpDeps: HttpDeps;
  auth: AuthConfig;
  listen: ReturnType<typeof import('../server/listen.ts').resolveListen>;
  opts: AppOptions;
  paths: Paths;
  modules: Modules;
  forbidden: string[];
  onePerson: boolean;
  env: Record<string, string | undefined>;
  resolveScope: Parameters<typeof terminalUpgrade>[3]['scope'];
  auditRequest: (r: import('../server/http.ts').SeenRequest) => Promise<void>;
  ownsRequest: (req: import('node:http').IncomingMessage) => Promise<boolean>;
  gatewayTools: Parameters<typeof startGateway>[0]['toolsFor'];
  /** One gateway call, to the traces: exact time, error and the connector behind `run_tool`. */
  traceGateway?: Parameters<typeof startGateway>[0]['trace'];
  getSessions: () => SessionManager | null;
  writeAudit: (person: () => Promise<string>, action: string, opts: { wait: boolean }) => Promise<boolean>;
  principal: Principal;
  tenancy: Tenancy;
  /** Several people: the person's git variables for their terminal; absent for one person. */
  gitEnv?: () => Record<string, string>;
  setGateway: (gateway: Awaited<ReturnType<typeof startGateway>>) => void;
}

export async function createServer(d: ServerDeps) {
  const server = createHttpServer(d.httpDeps);
  // Terminal (spec 6): one WebSocket and one shell, which end together; several per place.
  const terminals = new TerminalSlots({ ...TERMINAL_LIMITS, ...d.opts.terminal?.limits });
  const sockets = new Set<WsConn>();
  const forbiddenNow = forbiddenRootsCache(d.forbidden);
  server.on('upgrade', (req, socket, head: Buffer) => terminalUpgrade(req, socket, head, {
    auth: d.auth, slots: terminals, sockets, home: d.paths.userHome,
    disabled: () => { const off = moduleOfRoute('/api/terminal/'); return off && !d.modules.on(off) ? off : null; },
    scope: d.resolveScope,
    forbidden: async (path) => forbiddenPlace(path, await forbiddenNow()),
    // Several people: the environment is the administrator's, and its keys stay out. The person's
    // git variables (author, and the global credentials and signing cleared) go on top; the rest of
    // their global git config (aliases, safe.directory) stays.
    env: () => ({ ...personEnv(d.env, { shared: !d.onePerson, noAgent: !!d.gitEnv }), ...(d.gitEnv?.() ?? {}) }),
    spawn: d.opts.terminal?.spawn ?? spawnPty,
    installDir: fileURLToPath(new URL('../..', import.meta.url)),
    onRequest: d.auditRequest,
    owns: d.ownsRequest,
  }));
  // Any other WebSocket is refused by terminalUpgrade itself: the terminal is the only one there is.

  // The gateway goes up right before the door opens, so a failure leaves nothing listening: if it
  // cannot start, the HTTP server closes; if the listen fails, the gateway does.
  let gateway: Awaited<ReturnType<typeof startGateway>> | null = null;
  try {
    gateway = await startGateway({
      toolsFor: d.gatewayTools,
      sessionOpen: (id) => { const v = d.getSessions()?.view(id)?.summary; return !!v && v.status === 'open'; },
      audit: (tool) => d.writeAudit(async () => d.principal.id, `mcp ${tool}`, { wait: true }),
      auditRequired: d.tenancy.audit.required,
      ...(d.traceGateway ? { trace: d.traceGateway } : {}),
    });
  } catch (e) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw e;
  }
  d.setGateway(gateway);
  await new Promise<void>((resolve, reject) => {
    server.once('error', (e) => { void gateway?.close().catch(() => {}); reject(e); });
    server.listen(d.auth.port, d.listen.host, () => resolve());
  });
  d.auth.port = (server.address() as AddressInfo).port;
  return { server, terminals, sockets, gateway };
}
