import { CATALOG_CATEGORIES, type CatalogCategory } from '../shared/connectors.ts';

/**
 * The catalogue: data, not code. An entry says which fields the person fills in (which are secret),
 * how the server starts or its address, how entering with the account works, and the version it uses.
 * Adding a connector to the catalogue is adding an entry here.
 *
 * A key is never written in a command, a URL or a file: a secret field says where its value goes
 * instead (`put`: an environment variable of the local process, or a header of a remote request), and
 * the value lives in the person's secret store. A local program Battuta brings says its closed tree
 * (`tree`) in `npm-lock.ts`: it is installed once, pinned, and run with Battuta's own Node.
 */
export interface CatalogField {
  /** The key used in the command or address as `{key}`, and in the form. */
  key: string;
  labelKey: string;
  /** A folder: absolute, and never inside Battuta's data folder or a forbidden place. */
  kind: 'text' | 'path';
  required?: boolean;
  /** Its value goes to the secret store, never to a file nor to a command's arguments. */
  secret?: boolean;
  /** A secret's only way out: an environment variable of the local command, or a header. */
  put?: { env: string } | { header: string; prefix?: string };
}

export interface CatalogEntry {
  id: string;
  nameKey: string;
  descriptionKey: string;
  fields: CatalogField[];
  /**
   * `{node}` is Battuta's `process.execPath`; `{package}` is the installed root package's own folder (`node_modules/<name>`), when the
   * entry has one. A local command never carries a key: a secret goes in its environment.
   */
  start: { kind: 'local'; command: string[] } | { kind: 'remote'; url: string };
  auth: 'none' | 'oauth' | 'key';
  /** The version that is installed and pinned, when it is a program Battuta brings. */
  version?: string;
  /** The closed tree from `npm-lock.ts` to install for `version`. */
  tree?: { id: string; version: string };
  /** Whether its connector is enclosed by default where the system covers it (on unless false). */
  enclosed?: boolean;
  /** The entry to use when the official one refuses the account. */
  fallback?: string;
  /** Its group on screen, for the filter and the search. Every entry of `CATALOG` has one. */
  category?: CatalogCategory;
  /** The official page its data was taken from (its address or package, how it enters). */
  source?: string;
  /**
   * The day a remote's discovery was last tried for real (`scripts/check-catalog.ts`): it answers,
   * and how it enters is what `auth` says. A local program is tried by installing and starting it.
   */
  tested?: string;
}

/**
 * What a remote entry's discovery must find (`detectAccess`): an account (OAuth with dynamic
 * registration), a key (it refuses without one and offers no account Battuta can register with), or
 * an open server. The repository's test checks it against fake servers; `scripts/check-catalog.ts`
 * against the real ones.
 */
export const expectedAccess = (e: CatalogEntry): 'oauth' | 'key' | 'open' | null =>
  e.start.kind !== 'remote' ? null : e.auth === 'oauth' ? 'oauth' : e.auth === 'key' ? 'key' : 'open';

export { CATALOG_CATEGORIES, type CatalogCategory };

/**
 * A remote that enters with the person's account: OAuth whose dynamic registration accepts Battuta
 * as a client, tried for real (discovery and registration). A server that announces registration but
 * refuses unreviewed clients (Figma today) is not here: it can still be added by its address.
 */
const account = (id: string, url: string, category: CatalogCategory, source: string): CatalogEntry => ({
  id, nameKey: `connectors.catalog.${id}.name`, descriptionKey: `connectors.catalog.${id}.description`,
  fields: [], start: { kind: 'remote', url }, auth: 'oauth', category, source, tested: '2026-11-29',
});

/**
 * The catalogue, written here from each service's official documentation. Every remote was tried for
 * real on the day in `tested`: it answers, and its discovery says how it enters (an account with
 * dynamic registration, a key, or nothing). Services that need an app of the person's own (Google,
 * Microsoft 365, Slack, Asana, Box) are not here: they ask for a registered client. Nor is
 * a service whose address is not in its own documentation, although it answers.
 *
 * The local programs are installed from their closed tree and run with Battuta's own Node: the
 * official filesystem server (npm's `latest` 2.4.1; the date-based 2026.8.31 is not `latest`) and
 * Brave's own search server.
 */
export const CATALOG: readonly CatalogEntry[] = [
  account('telemetrydeck', 'https://mcp.telemetrydeckapi.com/', 'data', 'https://telemetrydeck.com/feature/mcp/'),
  account('notion', 'https://mcp.notion.com/mcp', 'work', 'https://developers.notion.com/guides/mcp/get-started-with-mcp'),
  account('linear', 'https://mcp.linear.app/mcp', 'dev', 'https://linear.app/docs/mcp'),
  account('atlassian', 'https://mcp.atlassian.com/v2/mcp', 'work', 'https://support.atlassian.com/rovo/docs/getting-started-with-the-atlassian-remote-mcp-server/'),
  account('sentry', 'https://mcp.sentry.dev/mcp', 'dev', 'https://docs.sentry.io/product/sentry-mcp/'),
  account('stripe', 'https://mcp.stripe.com', 'payments', 'https://docs.stripe.com/mcp'),
  {
    id: 'github',
    nameKey: 'connectors.catalog.github.name',
    descriptionKey: 'connectors.catalog.github.description',
    // Its OAuth has no dynamic registration: a personal access token, in the authorization header.
    fields: [{ key: 'token', labelKey: 'connectors.catalog.github.token', kind: 'text', required: true, secret: true, put: { header: 'Authorization', prefix: 'Bearer ' } }],
    start: { kind: 'remote', url: 'https://api.githubcopilot.com/mcp/' },
    auth: 'key', category: 'dev', source: 'https://github.com/github/github-mcp-server', tested: '2026-11-29',
  },
  {
    id: 'huggingface',
    nameKey: 'connectors.catalog.huggingface.name',
    descriptionKey: 'connectors.catalog.huggingface.description',
    fields: [],
    start: { kind: 'remote', url: 'https://huggingface.co/mcp' },
    auth: 'none', category: 'data', source: 'https://huggingface.co/docs/hub/hf-mcp-server', tested: '2026-11-29',
  },
  account('vercel', 'https://mcp.vercel.com', 'dev', 'https://vercel.com/docs/mcp/vercel-mcp'),
  // One address per region: an Intercom workspace hosted in the EU has its own.
  account('intercom', 'https://mcp.intercom.com/mcp', 'work', 'https://developers.intercom.com/docs/guides/mcp'),
  account('intercom-eu', 'https://mcp.eu.intercom.com/mcp', 'work', 'https://developers.intercom.com/docs/guides/mcp'),
  account('zapier', 'https://mcp.zapier.com/api/v1/connect', 'work', 'https://docs.zapier.com/mcp/overview/how-connections-work'),
  account('cloudflare', 'https://mcp.cloudflare.com/mcp', 'dev', 'https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/'),
  {
    id: 'brave-search',
    nameKey: 'connectors.catalog.brave-search.name',
    descriptionKey: 'connectors.catalog.brave-search.description',
    // The key goes to the process's environment; the server reads `BRAVE_API_KEY`.
    fields: [{ key: 'api-key', labelKey: 'connectors.catalog.brave-search.api-key', kind: 'text', required: true, secret: true, put: { env: 'BRAVE_API_KEY' } }],
    start: { kind: 'local', command: ['{node}', '{package}/dist/index.js'] },
    auth: 'key',
    enclosed: true,
    version: '2.2.0',
    tree: { id: 'brave-search', version: '2.2.0' },
    category: 'search', source: 'https://github.com/brave/brave-search-mcp-server', tested: '2026-11-29',
  },
  {
    id: 'filesystem',
    nameKey: 'connectors.catalog.filesystem.name',
    descriptionKey: 'connectors.catalog.filesystem.description',
    fields: [{ key: 'path', labelKey: 'connectors.catalog.filesystem.path', kind: 'path', required: true }],
    start: { kind: 'local', command: ['{node}', '{package}/dist/index.js', '{path}'] },
    auth: 'none',
    enclosed: true,
    version: '2.4.1',
    tree: { id: 'filesystem', version: '2.4.1' },
    category: 'files', source: 'https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem', tested: '2026-11-29',
  },
];
