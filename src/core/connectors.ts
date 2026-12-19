import { createHash } from 'node:crypto';
import { isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { readJson, readTextIfAny, writeJsonAtomic, fileStamp } from '../system/store.ts';
import { PROJECT_CONNECTORS, readProjectConnectors, type ProjectConnectors } from '../system/folder-trust/index.ts';
import { Access, type Action, type Decision, type Question } from './access.ts';
import { LocalConnector, type LocalOptions, type LocalToolInfo } from '../mcp/local.ts';
import { RemoteConnector } from '../mcp/remote.ts';
import { canonicalJson, storedToolsShown } from '../mcp/client.ts';
import { ConnectorAccount, NeedsSignIn, detectAccess, type DetectedAccess } from '../mcp/oauth.ts';
import { problemOf, said } from './connector-problems.ts';
import { actionOf, connectorPrint, coverCredentials, definitionOf, hashOf, keyHeaderAllowed, toolPrint, type ConnectorTiming } from './connector-support.ts';
export { keyHeaderAllowed } from './connector-support.ts';
export type { ConnectorTiming } from './connector-support.ts';
import { runnableAt, which } from '../system/exec.ts';
import { connectorWorkFolder, installConnectorTree, removeConnectorWorkFolder, treeInstalled, type InstalledConnector } from '../system/connector-install.ts';
import { lockPrint, treeOf, type LockedTree } from '../mcp/npm-lock.ts';
import { ConnectorNets, type ConnectorNetsDeps } from './connector-net.ts';
import { EntrySchema, FileSchema, LegacyFile, NAME, empty, legacyConnectors, type File, type FileEntry } from './connector-schema.ts';
import { enclosedError, enclosedFolder, enclosedProblem, enclosedRead, type EncloseTarget } from './connector-enclosure.ts';
import { RemovedConnectors } from './connector-undo.ts';
import { deleteSecrets, forgetAccount, secretNamesOf } from './connector-removal.ts';
import { connectorIdFrom, freeConnectorId } from '../shared/connector-id.ts';
import { type ConnectorEdit, type ConnectorProblem, type ConnectorProblemCode, type ConnectorToolView, type ConnectorView, type ConnectorsView } from '../shared/connectors.ts';
import { NO_ENCLOSURE, realFolder, type Enclosure } from '../system/enclose.ts';
import { externalContent } from '../shared/external.ts';
import { looksLikeKeyArgument, looksLikeKeyUrl } from '../shared/key-args.ts';
import { CATALOG, type CatalogEntry } from '../mcp/catalog.ts';
import type { Secrets } from '../system/secrets.ts';
import type { Fetch } from '../system/releases.ts';

export type { ConnectorToolView, ConnectorView, ConnectorsView };

/**
 * The connectors: one list per person, global, with a switch per project. A connector is a local
 * command or a remote address that speaks MCP; its tools are searched with `find_tools` and run with
 * `run_tool`, never announced one by one. Nothing starts on listing: it starts on the first call and
 * stops after a while without use.
 *
 * The definitions live in `connectors-v2.json`, a new file: the old `connectors.json` is read once,
 * copied, and never written again, so an older Battuta still finds its connectors. The permissions
 * live in `access.json` (see access.ts): a tool's decision and its approvals, bound to the
 * definition and each tool's contract.
 *
 * A project may bring its own definitions in `.battuta-project/connectors.json`, from the session's
 * folder (a worktree included). They only run when the person approves exactly that content; a
 * definition with a key or a remote address is left out and said.
 */
/** How long a detection's answer is kept for one address (a probe or a retry asks again). */
const DETECT_KEEP_MS = 10 * 60_000;
/** How long a look on PATH is kept. */
const PATH_KEEP_MS = 30_000;
/** A project's definition: the file's exact content matters too, so any change asks again. */
const projectDefinition = (command: readonly string[], hash: string): string => hashOf({ project: command, file: hash });

export interface FoundTool {
  /** `connector__tool`, what `run_tool` takes. */
  name: string;
  connector: string;
  tool: string;
  description: string;
  /** Its input schema as JSON, capped. */
  schema: string;
  readOnly: boolean;
  decision: Decision;
}

/** What a session's card answers: allow once, allow always (this project), deny, or the turn went. */
export type ConnectorAnswer = 'allow' | 'always' | 'deny' | 'cancelled';
export type AskConnector = (r: {
  sessionId: string;
  connector: string;
  tool: string;
  input: Record<string, unknown>;
  fingerprints: { connector: string; tool: string };
  signal?: AbortSignal;
}) => Promise<ConnectorAnswer>;

export interface ConnectorsOptions extends LocalOptions, Pick<ConnectorNetsDeps, 'localIsPrivate'> {
  /** The old file, read once and never written. */
  legacy?: string;
  access: Access;
  /** The project folders' answers (system/folder-trust.ts). */
  trust?: {
    trusted(real: string, hash: string, cwd?: string): Promise<boolean>;
    decide(real: string, hash: string): Promise<void>;
  };
  audit?: (connector: string, tool: string) => Promise<boolean>;
  ask?: AskConnector;
  battutaHome?: string;
  forbidden?: (real: string) => Promise<boolean> | boolean;
  catalog?: readonly CatalogEntry[];
  /** An extension whose launcher does not know a connector (older than 3), or that has none: local ones do not run. */
  localUnavailable?: 'extension-old' | 'extension-no-launcher';
  /** Where an account's refresh token and keys live. Without it, keys and accounts are not offered. */
  secrets?: Secrets;
  /** The one callback of this Battuta, read when a sign-in starts (a desktop's port may change). */
  redirectUrl?: string | (() => string);
  /**
   * The process environment, for finding a program on PATH (from wiring; the core reads none). Not
   * `env`, which is the local connector's own environment (`LocalOptions`).
   */
  hostEnv?: Record<string, string | undefined>;
  /** Tests: their own network and the resolver behind `safeNet`; production leaves both out. */
  fetch?: (url: string | URL, init?: RequestInit) => Promise<Response>; resolve?: import('../system/safe-net/index.ts').Resolve;
  /** Tests: replace the install. */
  installer?: (o: { home: string; tree: LockedTree; fetch: Fetch }) => Promise<InstalledConnector>;
  /** Tests: the closed trees this Battuta knows (default: `npm-lock.ts`). */
  trees?: (id: string, version: string) => LockedTree | null;
  now?: () => number;
  /** The person allows a connector on their own network: private ranges are no longer refused. */
  allowPrivateNetworks?: boolean | (() => boolean);
  /** An extension older than contract 5 cannot route an account callback: sign-in is not offered. */
  signInUnavailable?: 'extension-old';
  /** What the system covers for «Encerrada»; tests give their own. */
  enclosure?: Enclosure;
  /**
   * Look on its own at how a remote without a way in is entered: when it is brought from another
   * assistant and the first time the list shows it. A probe and a call always look. Off in tests
   * that stay off the network.
   */
  autoDetect?: boolean;
  /** Something changed without a request (a detection in the background): the screens read again. */
  onChange?: () => void;
}

interface Resolved {
  data: FileEntry;
  project?: { cwd: string; file: string; real: string | null; hash: string; approved: boolean };
}

/** Where an «Encerrada» connector writes: its catalogue's folder or the project's. */
const targetOf = (entry: Resolved): EncloseTarget => ({
  ...(entry.data.values.path ? { path: entry.data.values.path } : {}),
  ...(entry.project ? { cwd: entry.project.cwd } : {}),
});

const publicEntry = (e: FileEntry): FileEntry => ({ ...e, ...(e.command ? { command: [...e.command] } : {}), values: { ...e.values }, secretFields: [...e.secretFields], env: [...e.env], headers: e.headers.map((h) => ({ ...h })), secretNames: [...e.secretNames], projects: [...e.projects], off: [...e.off], tools: e.tools.map((t) => ({ ...t, properties: [...t.properties], annotations: { ...t.annotations } })) });

export class Connectors {
  private readonly file: string;
  private readonly legacy?: string;
  private readonly opts: ConnectorsOptions;
  private readonly access: Access;
  private readonly catalog: readonly CatalogEntry[];
  private data: File = empty();
  private readonly trees: (id: string, version: string) => LockedTree | null;
  private readonly live = new Map<string, LocalConnector | RemoteConnector>();
  /** One checked HTTP client per remote connector: its account and its transport share it. */
  private readonly nets: ConnectorNets;
  private readonly projects = new Map<string, { stamp: string | null; read: ProjectConnectors | null; entries: Resolved[]; ignored: { name: string; reason: string }[] }>();
  private readonly projectTools = new Map<string, LocalToolInfo[]>();
  private readonly accounts = new Map<string, ConnectorAccount>();
  /** The state of a sign-in in flight, to the connector it belongs to: one use, expired with it. */
  private readonly pendingStates = new Map<string, { connector: string; at: number }>();
  /** One detection at a time per connector, and the ones the list already started in this process. */
  private readonly detecting = new Map<string, Promise<DetectedAccess | null>>();
  private readonly looked = new Set<string>();
  /** Each problem's raw text, for a folded «Detalles»: in memory only, its credentials covered. */
  private readonly details = new Map<string, string>();
  /** What the last detection found, per connector and address, kept `DETECT_KEEP_MS`. */
  private readonly detected = new Map<string, { url: string; at: number; found: DetectedAccess }>();
  /** Whether a program is on PATH, kept a moment: the list is read on every event. */
  private readonly onPath = new Map<string, { at: number; ok: boolean }>();
  /** The connectors «Quitar conector» removed a moment ago, for its «Deshacer». */
  private readonly removed = new RemovedConnectors();

  constructor(file: string, opts: ConnectorsOptions) {
    this.file = file;
    this.legacy = opts.legacy;
    this.opts = opts;
    this.access = opts.access;
    this.catalog = opts.catalog ?? CATALOG;
    this.trees = opts.trees ?? treeOf;
    this.nets = new ConnectorNets({ ...(opts.fetch ? { fetch: opts.fetch } : {}), allowPrivate: () => this.privateNetworksAllowed(), ...(opts.localIsPrivate ? { localIsPrivate: true } : {}), ...(opts.resolve ? { resolve: opts.resolve } : {}) });
  }

  /** The current setting, for an import preview and for the checked HTTP. */
  privateNetworksAllowed(): boolean {
    const v = this.opts.allowPrivateNetworks;
    return typeof v === 'function' ? v() : v === true;
  }

  private catalogOf(e: FileEntry): CatalogEntry | undefined {
    return e.catalog ? this.catalog.find((c) => c.id === e.catalog) : undefined;
  }

  private accountOf(e: FileEntry): ConnectorAccount | undefined {
    if (e.auth !== 'oauth' || e.kind !== 'remote' || !e.url || !this.opts.secrets) return undefined;
    const r = this.opts.redirectUrl;
    const redirect = typeof r === 'function' ? r() : (r ?? '');
    if (!redirect) return undefined;
    let account = this.accounts.get(e.name);
    if (!account) {
      account = new ConnectorAccount({
        connector: e.name, serverUrl: e.url, redirectUrl: redirect, secrets: this.opts.secrets,
        fetch: this.nets.for(e.name).fetch, ...(this.opts.now ? { now: this.opts.now } : {}),
        allowPrivateNetworks: () => this.privateNetworksAllowed(),
      });
      this.accounts.set(e.name, account);
    }
    return account;
  }

  /** A catalogue field's secret name: one value per connector and field. */
  static secretName(connector: string, field: string): string {
    return `connector.${connector}.${field}`;
  }

  /** A full secret name: one imported environment variable or header value. */
  static importSecretName(connector: string, kind: 'env' | 'header', name: string): string {
    const safe = name.toLowerCase().replace(/[^a-z0-9._-]/g, '-').slice(0, 40);
    const mark = createHash('sha256').update(name).digest('hex').slice(0, 8);
    return `connector.${connector}.${kind}.${safe}.${mark}`;
  }

  private async secretByName(name: string): Promise<string | null> {
    if (!this.opts.secrets) return null;
    return this.opts.secrets.getLong
      ? this.opts.secrets.getLong(name).catch(() => null)
      : this.opts.secrets.get(name).catch(() => null);
  }

  private async secretOf(connector: string, field: string): Promise<string | null> {
    return this.secretByName(Connectors.secretName(connector, field));
  }

  async load(): Promise<void> {
    const there = await fileStamp(this.file);
    if (there !== null) {
      this.data = await readJson(this.file, FileSchema, empty);
      return;
    }
    // The first time: copy the old file's connectors, never touching it.
    const text = this.legacy ? await readTextIfAny(this.legacy) : null;
    if (!text) { this.data = empty(); return; }
    try {
      this.data = { version: 2, connectors: legacyConnectors(text) };
      await this.save();
    } catch (e) {
      console.error(`connectors: the old file could not be read: ${said(e)}`);
      this.data = empty();
    }
  }

  /** The old file, for the migration test: it is never written. */
  static parseLegacy(text: string): { name: string; command: string[]; projects: string[] }[] {
    return LegacyFile.parse(JSON.parse(text)).connectors.map((e) => ({ name: e.name, command: [...e.command], projects: [...e.projects] }));
  }

  /** Whether the person has a connector by that name (a project's own are not theirs). */
  has(name: string): boolean { return this.data.connectors.some((c) => c.name === name); }

  /** Its last problem's code, kept until it works again. */
  problemCode(name: string): ConnectorProblemCode | undefined { return this.data.connectors.find((c) => c.name === name)?.problem?.code; }

  /** The connectors on in a project (names only; tests and a quick look). */
  enabled(project: string | undefined): string[] {
    if (!project) return [];
    return this.data.connectors.filter((e) => this.on(e, project)).map((e) => e.name);
  }

  private on(e: FileEntry, project: string): boolean {
    return e.global ? !e.off.includes(project) : e.projects.includes(project);
  }

  /** Whether its process is alive now (tests; the view says it too). */
  running(name: string): boolean {
    for (const [key, live] of this.live) if (key === `g:${name}` || key.startsWith(`p:${name}\0`)) if (live.running) return true;
    return false;
  }

  /** Adds a local command. Same name twice is refused; nothing is started. */
  async add(name: string, command: string[]): Promise<void> {
    await this.addLocal(name, command);
  }

  /**
   * The id an addition gets: the one given, or one derived from the person's name. The check for a
   * free number and the insert happen with no await in between, so two additions at once never take
   * the same one.
   */
  private nameFor(name: string, label?: string): string {
    if (name) return name;
    const free = label ? freeConnectorId(connectorIdFrom(label), (n) => this.data.connectors.some((c) => c.name === n)) : null;
    if (!free) throw new Error(label ? 'connector: already there' : 'connector: bad name');
    return free;
  }

  /** The name kept for the screen, when the person wrote one that is not the id. */
  private labelFor(id: string, label: string | undefined): { label?: string } {
    const written = label?.trim();
    if (written && /[\u0000-\u001f\u007f]/.test(written)) throw new Error('connector: bad label');
    return written && written !== id ? { label: written } : {};
  }

  async addLocal(name: string, command: string[], extra: { source?: 'added' | 'catalog'; catalog?: string; version?: string; values?: Record<string, string>; integrity?: string; auth?: 'none' | 'oauth' | 'key'; secretFields?: string[]; env?: string[]; headers?: { name: string; prefix?: string }[]; secretNames?: string[]; global?: boolean; projects?: string[]; enclosed?: boolean; enclosedNetwork?: boolean; label?: string } = {}): Promise<string> {
    if (this.opts.localUnavailable) throw new Error('connector: local connectors are not available with this extension');
    const id = this.nameFor(name, extra.label);
    if (!NAME.test(id)) throw new Error('connector: bad name');
    if (!Array.isArray(command) || !command.length || command.some((c) => typeof c !== 'string' || !c || c.length > 2000)) throw new Error('connector: bad command');
    if (command.some(looksLikeKeyArgument)) throw new Error('connector: a key never goes in an argument: use its environment or a header');
    if (this.data.connectors.some((c) => c.name === id)) throw new Error('connector: already there');
    const entry = EntrySchema.parse({ name: id, kind: 'local', command: [...command], source: extra.source ?? 'added', ...(extra.catalog ? { catalog: extra.catalog } : {}), ...(extra.version ? { version: extra.version } : {}), ...this.labelFor(id, extra.label), values: { ...(extra.values ?? {}) }, ...(extra.integrity ? { integrity: extra.integrity } : {}), auth: extra.auth ?? 'none', secretFields: [...(extra.secretFields ?? [])], env: [...(extra.env ?? [])], headers: [...(extra.headers ?? [])], secretNames: [...(extra.secretNames ?? [])], global: extra.global ?? true, projects: [...(extra.projects ?? [])], enclosed: extra.enclosed ?? false, enclosedNetwork: extra.enclosedNetwork ?? true, off: [], mode: 'ask', tools: [] });
    this.data = { ...this.data, connectors: [...this.data.connectors, entry] };
    await this.save();
    return id;
  }

  async addRemote(name: string, url: string, extra: { source?: 'added' | 'catalog'; catalog?: string; version?: string; values?: Record<string, string>; integrity?: string; auth?: 'none' | 'oauth' | 'key'; secretFields?: string[]; env?: string[]; headers?: { name: string; prefix?: string }[]; secretNames?: string[]; global?: boolean; projects?: string[]; enclosed?: boolean; enclosedNetwork?: boolean; authChosen?: boolean; label?: string } = {}): Promise<string> {
    const id = this.nameFor(name, extra.label);
    if (!NAME.test(id)) throw new Error('connector: bad name');
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new Error('connector: bad url'); }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('connector: bad url');
    if (parsed.username || parsed.password) throw new Error('connector: a key never goes in the url');
    if (looksLikeKeyUrl(url)) throw new Error('connector: a key never goes in the url');
    if (url.length > 2000) throw new Error('connector: bad url');
    const auth = extra.auth ?? 'none';
    this.nets.checkAddress(url, auth !== 'none');
    if (this.data.connectors.some((c) => c.name === id)) throw new Error('connector: already there');
    const entry = EntrySchema.parse({ name: id, kind: 'remote', url, source: extra.source ?? 'added', ...(extra.catalog ? { catalog: extra.catalog } : {}), ...(extra.version ? { version: extra.version } : {}), ...this.labelFor(id, extra.label), values: { ...(extra.values ?? {}) }, ...(extra.integrity ? { integrity: extra.integrity } : {}), auth, secretFields: [...(extra.secretFields ?? [])], env: [...(extra.env ?? [])], headers: [...(extra.headers ?? [])], secretNames: [...(extra.secretNames ?? [])], global: extra.global ?? true, projects: [...(extra.projects ?? [])], enclosed: extra.enclosed ?? false, enclosedNetwork: extra.enclosedNetwork ?? true, off: [], mode: 'ask', tools: [], ...(extra.authChosen ? { authChosen: true } : {}) });
    this.data = { ...this.data, connectors: [...this.data.connectors, entry] };
    await this.save();
    return id;
  }

  private treeFor(entry: CatalogEntry): LockedTree | null {
    if (!entry.tree) return null;
    const tree = this.trees(entry.tree.id, entry.tree.version);
    if (!tree) throw new Error(`connector: ${entry.id} ${entry.tree.version} is not a version this Battuta installs`);
    return tree;
  }

  /** Its installed, pinned tree (the folder from `Paths`). */
  private async installTree(tree: LockedTree): Promise<InstalledConnector> {
    const home = this.opts.battutaHome;
    if (!home) throw new Error('connector: there is no Battuta folder to install it in');
    // An install that will replace the folder (the same version with another tree, or one left
    // broken) first stops every connector running from it: it runs inside that folder, and Windows
    // cannot rename a folder a running process has as its working folder.
    if (!(await treeInstalled(home, tree))) await this.stopTree(tree.id);
    const install = this.opts.installer ?? installConnectorTree;
    return install({ home, tree, fetch: this.opts.fetch ?? ((url, init) => fetch(url, init)) });
  }

  /** Stops the running connectors installed from one tree (any of its catalogue entries). */
  private async stopTree(treeId: string): Promise<void> {
    for (const e of this.data.connectors) {
      if (this.catalogOf(e)?.tree?.id !== treeId) continue;
      const live = this.live.get(`g:${e.name}`);
      if (live) { this.live.delete(`g:${e.name}`); await live.close().catch(() => {}); }
    }
  }

  /** A catalogue entry whose version the person has not accepted yet: the new one is offered, not run. */
  private updateFor(entry: FileEntry): { version: string } | null {
    const catalog = this.catalogOf(entry);
    if (!catalog?.tree || !entry.version) return null;
    const tree = this.trees(catalog.tree.id, catalog.tree.version);
    if (!tree) return { version: catalog.tree.version };
    if (catalog.tree.version !== entry.version || entry.integrity !== lockPrint(tree)) return { version: catalog.tree.version };
    return null;
  }

  private buildCommand(entry: CatalogEntry, values: Record<string, string>, installed: InstalledConnector | null): string[] {
    // `{package}` is the root package's own folder, where its files are (`node_modules/<name>`), not
    // the install's folder: an entry says `{package}/dist/index.js` as the package lays it out.
    const all: Record<string, string> = { ...values, node: process.execPath, ...(installed ? { package: installed.package } : {}) };
    const fill = (s: string): string => s.replace(/\{([a-z0-9-]+)\}/gi, (_, k: string) => all[k] ?? '');
    // A file of the package, in the system's own form (on Windows, «\\» all along, never half «/»).
    const command = entry.start.kind === 'local' ? entry.start.command.map((c) => (c.startsWith('{package}/') ? normalize(fill(c)) : fill(c))) : [];
    if (command.some((c) => !c || /\{[^}]+\}/.test(c))) throw new Error('connector: missing a value');
    return command;
  }

  /**
   * The name a catalogue entry is added with: its id, or, when one the person made already has that
   * name (another `github` that goes elsewhere), the id with the first free number (`github-2`).
   */
  private catalogName(id: string): string {
    const name = freeConnectorId(id, (n) => this.data.connectors.some((c) => c.name === n));
    if (!name) throw new Error('connector: already there');
    return name;
  }

  /**
   * From the catalogue: its command or address, with the person's values in the fields it asks for.
   * Says the name it was added with (its id, or the id with a number when that name is taken).
   */
  async addFromCatalog(id: string, values: Record<string, string>): Promise<string> {
    const entry = this.catalog.find((c) => c.id === id);
    if (!entry) throw new Error('connector: no such catalogue entry');
    // Once per entry, and checked before anything is installed: adding it twice would replace the
    // tree it runs from.
    if (this.data.connectors.some((c) => c.catalog === entry.id)) throw new Error('connector: already there');
    const name = this.catalogName(entry.id);
    const filled: Record<string, string> = {};
    const secrets: { name: string; value: string }[] = [];
    for (const field of entry.fields) {
      if (!/^[a-z][a-z0-9-]{0,40}$/.test(field.key)) throw new Error(`connector: bad field name: ${field.key}`);
      const value = (values[field.key] ?? '').trim();
      if (!value) { if (field.required !== false) throw new Error(`connector: missing ${field.key}`); continue; }
      if (field.secret) {
        if (!field.put) throw new Error(`connector: ${field.key} says nowhere safe to keep its key`);
        if (!this.opts.secrets) throw new Error('connector: there is no secret store here for its key');
        if (this.opts.secrets.kind === 'env') throw new Error('connector: its key must come from the environment (BATTUTA_SECRETS=env)');
        // A secret never appears in the command or the URL, even if the entry's template names it.
        const named = entry.start.kind === 'local' ? entry.start.command.some((c) => c.includes(`{${field.key}}`)) : entry.start.url.includes(`{${field.key}}`);
        if (named) throw new Error(`connector: a key never goes in an argument or a url: ${field.key}`);
        if (entry.start.kind === 'local' && !('env' in field.put)) throw new Error(`connector: ${field.key} must go in the command's environment`);
        if (entry.start.kind === 'remote' && !('header' in field.put)) throw new Error(`connector: ${field.key} must go in a header`);
        secrets.push({ name: Connectors.secretName(name, field.key), value });
        continue;
      }
      if (field.kind === 'path') {
        if (!isAbsolute(value)) throw new Error('connector: the folder must be absolute');
        const real = resolve(value);
        const home = this.opts.battutaHome;
        if (home && (real === home || real.startsWith(home.endsWith(sep) ? home : home + sep))) throw new Error('connector: that folder is Battuta\'s');
        if (this.opts.forbidden && await Promise.resolve(this.opts.forbidden(real)).catch(() => true)) throw new Error('connector: that folder is forbidden');
      }
      filled[field.key] = value;
    }
    const tree = this.treeFor(entry);
    const installed = tree ? await this.installTree(tree) : null;
    const extra = {
      source: 'catalog' as const, catalog: entry.id,
      ...(entry.version ? { version: entry.version } : {}),
      values: filled,
      ...(tree ? { integrity: lockPrint(tree) } : {}),
      auth: entry.auth,
      secretFields: entry.fields.filter((f) => f.secret).map((f) => f.key),
      enclosed: entry.start.kind === 'local' && entry.enclosed !== false && this.opts.enclosure?.available === true,
      enclosedNetwork: true,
    };
    if (entry.start.kind === 'local') {
      await this.addLocal(name, this.buildCommand(entry, filled, installed), extra);
    } else {
      const all = { ...filled };
      const url = entry.start.url.replace(/\{([a-z0-9-]+)\}/gi, (_, k: string) => all[k] ?? '');
      if (/\{[^}]+\}/.test(url)) throw new Error('connector: missing a value');
      if (looksLikeKeyUrl(url)) throw new Error('connector: a key never goes in the url');
      this.nets.checkAddress(url, entry.auth !== 'none');
      await this.addRemote(name, url, extra);
    }
    // The keys, after the definition is written: a value is never in the file. If saving one fails,
    // the connector goes (with what was saved) and nothing is left half made.
    try {
      for (const s of secrets) {
        if (this.opts.secrets!.setLong) await this.opts.secrets!.setLong(s.name, s.value);
        else await this.opts.secrets!.set(s.name, s.value);
      }
    } catch (e) {
      await this.remove(name).catch(() => {});
      throw e;
    }
    return name;
  }

  /**
   * One connector brought from another assistant's file: the definition is copied, every environment
   * value and header value goes to the secret store, and the file itself is never written. A value the
   * store cannot keep, a key-shaped argument or a key in the URL leaves nothing half made.
   */
  async importConnector(def: {
    name: string; kind: 'local' | 'remote'; command?: string[]; url?: string;
    env?: Record<string, string>; headers?: Record<string, string>;
    global: boolean; projects?: string[];
  }): Promise<void> {
    if (this.data.connectors.some((c) => c.name === def.name)) throw new Error('connector: already there');
    const saved: string[] = [];
    const env: string[] = [];
    const headers: { name: string; prefix?: string }[] = [];
    const secretNames: string[] = [];
    const set = async (full: string, value: string): Promise<void> => {
      if (!this.opts.secrets) throw new Error('connector: there is no secret store here');
      if (this.opts.secrets.kind === 'env') throw new Error('connector: keys must come from the environment (BATTUTA_SECRETS=env)');
      if (this.opts.secrets.setLong) await this.opts.secrets.setLong(full, value);
      else await this.opts.secrets.set(full, value);
      saved.push(full);
    };
    try {
      for (const [name, value] of Object.entries(def.env ?? {})) {
        if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(name)) throw new Error(`connector: ${name} is not an environment variable name`);
        const full = Connectors.importSecretName(def.name, 'env', name);
        try { await set(full, value); } catch { throw new Error(`connector: the value of ${name} is not one the secret store can keep`); }
        env.push(name);
        secretNames.push(full);
      }
      for (const [name, raw] of Object.entries(def.headers ?? {})) {
        if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) throw new Error(`connector: ${name} is not a header name`);
        if (!keyHeaderAllowed(name)) throw new Error(`connector: ${name} is not a header a key goes in`);
        const full = Connectors.importSecretName(def.name, 'header', name);
        let prefix: string | undefined;
        let value = raw;
        try {
          await set(full, value);
        } catch {
          // `Authorization: Bearer <token>`: the scheme stays in the definition, the token in the store.
          const m = /^(\S+)\s+(\S+)$/.exec(raw);
          if (!m) throw new Error(`connector: the value of ${name} is not one the secret store can keep`);
          prefix = `${m[1]} `;
          value = m[2]!;
          try { await set(full, value); } catch { throw new Error(`connector: the value of ${name} is not one the secret store can keep`); }
        }
        headers.push({ name, ...(prefix ? { prefix } : {}) });
        secretNames.push(full);
      }
      const extra = {
        source: 'added' as const, auth: secretNames.length ? 'key' as const : 'none' as const,
        env, headers, secretNames, global: def.global, projects: def.projects ?? [],
      };
      if (def.kind === 'local') await this.addLocal(def.name, def.command ?? [], extra);
      else await this.addRemote(def.name, def.url ?? '', extra);
      // Another assistant keeps a remote's account out of its file: it arrives with no way in, and its
      // server is asked how to enter, in the background (several brought at once do not wait for each
      // other), so an account comes back as «sign in» instead of a dead end.
      if (def.kind === 'remote' && extra.auth === 'none' && this.opts.autoDetect) {
        this.looked.add(def.name);
        void this.detect(def.name).then((found) => { if (found?.kind === 'oauth' || found?.kind === 'key') this.opts.onChange?.(); }, () => {});
      }
    } catch (e) {
      for (const full of saved) {
        try {
          if (this.opts.secrets?.deleteLong) await this.opts.secrets.deleteLong(full);
          else if (this.opts.secrets) await this.opts.secrets.delete(full);
        } catch { /* the store refused the cleanup too */ }
      }
      throw e;
    }
  }

  /**
   * Starts it once, on purpose, and keeps what it listed. A failure is kept as its problem; a remote
   * without a way in that is refused asks its server how to enter, and an account found becomes its own.
   */
  async probe(name: string, o: { force?: boolean } = {}): Promise<LocalToolInfo[]> {
    const entry = this.data.connectors.find((c) => c.name === name);
    if (!entry) throw new Error('connector: no such connector');
    if (entry.kind === 'local' && this.opts.localUnavailable) {
      const e = new Error(`connector: ${localUnavailableText(this.opts.localUnavailable)}`);
      await this.failed(name, e);
      throw e;
    }
    // The person asks again: a client that failed a moment ago is not waited for.
    const old = this.live.get(`g:${name}`);
    if (old && !old.running) { this.live.delete(`g:${name}`); await old.close().catch(() => {}); }
    try {
      const tools = await (await this.liveFor({ data: entry })).start();
      await this.setTools(entry, tools);
      return tools;
    } catch (e) {
      const problem = await this.failed(name, e, o.force === true);
      if (problem.code === 'needs-sign-in' && !(e instanceof NeedsSignIn)) throw new NeedsSignIn();
      throw new Error(enclosedError(entry.enclosed, e));
    }
  }

  private now(): number { return this.opts.now?.() ?? Date.now(); }

  /**
   * A failure of a person's connector, kept as its problem (asking its server first when it has no
   * way in and the person did not choose «nothing»). `force`: «Comprobar» or «Reintentar», which skip
   * what an earlier detection found.
   */
  private async failed(name: string, e: unknown, force = false): Promise<ConnectorProblem & { at: number }> {
    const entry = this.data.connectors.find((c) => c.name === name);
    let problem = problemOf(entry ?? { kind: 'local', auth: 'none' }, e, this.now());
    if (!entry) return problem;
    if (entry.kind === 'remote' && entry.auth === 'none' && !entry.authChosen && (problem.code === 'needs-key' || problem.code === 'failed')) {
      const found = await this.detect(name, { force }).catch(() => null);
      if (found?.kind === 'oauth') problem = { ...problem, code: 'needs-sign-in' };
      else if (found?.kind === 'key') problem = { ...problem, code: 'needs-key' };
      else if (found?.kind === 'unreachable') problem = { ...problem, code: 'unreachable' };
    }
    if (problem.detail) problem = { ...problem, detail: await this.coverOwn(name, problem.detail) };
    await this.setProblem(name, problem);
    return problem;
  }

  /**
   * A server's text with this connector's own secrets covered: the exact values of its keys (catalogue
   * fields, environment, headers) and of its account's tokens, then anything that looks like one.
   */
  private async coverOwn(name: string, text: string): Promise<string> {
    const entry = this.data.connectors.find((c) => c.name === name);
    const values: string[] = [];
    if (entry) for (const slot of this.keySlots(entry).values()) { const v = await this.secretByName(slot.secret); if (v) values.push(v); }
    const account = this.accounts.get(name);
    if (account) values.push(...await account.ownValues().catch(() => [] as string[]));
    let out = text;
    for (const v of [...new Set(values)].filter((x) => x.length >= 4).sort((a, b) => b.length - a.length)) out = out.split(v).join('…');
    return coverCredentials(out);
  }

  private async setProblem(name: string, problem: (ConnectorProblem & { at: number }) | undefined): Promise<void> {
    const i = this.data.connectors.findIndex((c) => c.name === name);
    if (i < 0) return;
    const current = this.data.connectors[i]!;
    if (problem?.detail) this.details.set(name, coverCredentials(problem.detail).slice(0, 600));
    else this.details.delete(name);
    if (!problem && !current.problem) return;
    if (problem && current.problem?.code === problem.code) return;
    const next: FileEntry = { ...current };
    if (problem) next.problem = { code: problem.code, at: problem.at };
    else delete next.problem;
    this.data = { ...this.data, connectors: this.data.connectors.map((c, j) => (j === i ? next : c)) };
    await this.save();
  }

  /**
   * How a remote without a way in is entered, asked to its server (MCP's authorization: the 401, its
   * resource metadata, its authorization server). An OAuth server with registration makes it an
   * account connector that needs the person to sign in; a refusal without OAuth means it needs a key.
   * One at a time per connector; a definition changed meanwhile is left as it is. What it found is
   * kept ten minutes for that address, so calls that fail one after another do not ask again; only
   * `force` («Comprobar», «Reintentar») does. A way in the person chose is never changed.
   */
  async detect(name: string, o: { force?: boolean } = {}): Promise<DetectedAccess | null> {
    const running = this.detecting.get(name);
    if (running) return running;
    const run = (async (): Promise<DetectedAccess | null> => {
      const entry = this.data.connectors.find((c) => c.name === name);
      if (!entry || entry.kind !== 'remote' || entry.auth !== 'none' || entry.authChosen || !entry.url) return null;
      const seen = this.detected.get(name);
      let found: DetectedAccess;
      if (!o.force && seen && seen.url === entry.url && seen.at + DETECT_KEEP_MS > this.now()) found = seen.found;
      else {
        found = await detectAccess(entry.url, { fetch: this.nets.for(entry.name).fetch, allowPrivate: () => this.privateNetworksAllowed() });
        this.detected.set(name, { url: entry.url, at: this.now(), found });
      }
      const now = this.data.connectors.find((c) => c.name === name);
      if (!now || now.url !== entry.url || now.auth !== 'none' || now.authChosen) return found;
      if (found.kind === 'oauth') {
        const next = await this.redefine(name, (e) => ({ ...e, auth: 'oauth', problem: { code: 'needs-sign-in', at: this.now() } }));
        // What was found is kept with the account: the sign-in starts from the same resource metadata.
        await this.accountOf(next)?.saveDiscoveryState(found.discovery).catch(() => {});
      } else if (found.kind === 'key') {
        await this.setProblem(name, { code: 'needs-key', at: this.now() });
      }
      return found;
    })().finally(() => { this.detecting.delete(name); });
    this.detecting.set(name, run);
    return run;
  }

  private async deleteSecret(n: string): Promise<void> {
    try {
      if (this.opts.secrets?.deleteLong) await this.opts.secrets.deleteLong(n);
      else if (this.opts.secrets) await this.opts.secrets.delete(n);
    } catch (e) {
      if (this.opts.secrets?.kind !== 'env') console.error(`connectors: a secret could not be deleted: ${said(e)}`);
    }
  }

  private async putSecret(n: string, value: string): Promise<void> {
    if (!this.opts.secrets) throw new Error('connector: there is no secret store here');
    if (this.opts.secrets.kind === 'env') throw new Error('connector: keys must come from the environment (BATTUTA_SECRETS=env)');
    if (this.opts.secrets.setLong) await this.opts.secrets.setLong(n, value);
    else await this.opts.secrets.set(n, value);
  }

  /**
   * A new definition for a person's connector. When what it is changes (its address, command or way
   * in), what was approved for the old one asks again, as a changed fingerprint does: its grants go and
   * its mode is «ask». An account belongs to one address: another address or way in signs it out.
   */
  private async redefine(name: string, change: (e: FileEntry) => FileEntry, keepGrants = false): Promise<FileEntry> {
    const before = this.data.connectors.find((c) => c.name === name);
    if (!before) throw new Error('connector: no such connector');
    const next = EntrySchema.parse(change(publicEntry(before)));
    const moved = definitionOf(before) !== definitionOf(next);
    if (moved && !keepGrants) {
      await this.access.clear((g) => g.subject.kind === 'connector' && g.subject.id === name);
      next.mode = 'ask';
    }
    if (before.auth === 'oauth' && (next.auth !== 'oauth' || next.url !== before.url)) {
      const account = this.accounts.get(name);
      this.accounts.delete(name);
      if (account) await account.signOut().catch((e: unknown) => console.error(`connector ${name}: its account could not be closed: ${said(e)}`));
      else await this.deleteSecret(ConnectorAccount.secretName(name));
    }
    this.data = { ...this.data, connectors: this.data.connectors.map((c) => (c.name === name ? next : c)) };
    await this.save();
    if (moved) {
      const live = this.live.get(`g:${name}`);
      if (live) { this.live.delete(`g:${name}`); await live.close().catch(() => {}); }
    }
    return next;
  }

  /**
   * The person changes a connector: its name on screen, its address or command, how it enters (an
   * account, a key in a header, or nothing) and where it is on. Only what is given changes. A catalogue
   * connector keeps its command, address and way in: they come from its entry. Says whether the
   * definition changed, so the caller probes it again.
   */
  async edit(name: string, change: ConnectorEdit): Promise<{ changed: boolean }> {
    const entry = this.data.connectors.find((c) => c.name === name);
    if (!entry) throw new Error('connector: no such connector');
    const fromCatalog = entry.source === 'catalog';
    let label = entry.label;
    if (change.label !== undefined) {
      const l = change.label.trim();
      if (l.length > 80 || /[\u0000-\u001f\u007f]/.test(l)) throw new Error('connector: bad label');
      label = l || undefined;
    }
    let url = entry.url;
    if (change.url !== undefined && change.url !== entry.url) {
      if (entry.kind !== 'remote') throw new Error('connector: only a remote connector has an address');
      if (fromCatalog) throw new Error('connector: a catalogue connector keeps its address');
      url = change.url.trim();
    }
    let command = entry.command;
    if (change.command !== undefined && JSON.stringify(change.command) !== JSON.stringify(entry.command)) {
      if (entry.kind !== 'local') throw new Error('connector: only a local connector has a command');
      if (fromCatalog) throw new Error('connector: a catalogue connector keeps its command');
      if (!Array.isArray(change.command) || !change.command.length || change.command.some((c) => typeof c !== 'string' || !c || c.length > 2000)) throw new Error('connector: bad command');
      if (change.command.some(looksLikeKeyArgument)) throw new Error('connector: a key never goes in an argument: use its environment or a header');
      command = [...change.command];
    }
    let auth = entry.auth;
    let headers = entry.headers.map((h) => ({ ...h }));
    let secretNames = [...entry.secretNames];
    const goneSecrets: string[] = [];
    let key: { secret: string; value: string } | null = null;
    if (change.auth !== undefined || change.key) {
      if (entry.kind !== 'remote') throw new Error('connector: only a remote connector enters with an account or a key here');
      if (fromCatalog) throw new Error('connector: its way in comes from its catalogue entry');
      auth = change.auth ?? 'key';
    }
    const dropHeaders = (): void => {
      for (const h of headers) goneSecrets.push(Connectors.importSecretName(name, 'header', h.name));
      secretNames = secretNames.filter((n) => !goneSecrets.includes(n));
      headers = [];
    };
    // Another origin is another server: a key in a header never travels to it. It stays «key», and
    // the view says the key is missing until the person puts one for the new address.
    let originMoved = false;
    if (entry.kind === 'remote' && url !== entry.url) {
      try { originMoved = new URL(url ?? '').origin !== new URL(entry.url ?? '').origin; } catch { originMoved = true; }
    }
    if (originMoved && !fromCatalog && headers.length) dropHeaders();
    if (change.key) {
      if (auth !== 'key') throw new Error('connector: a key goes with «key»');
      const header = (change.key.header ?? 'Authorization').trim() || 'Authorization';
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,200}$/.test(header)) throw new Error(`connector: ${header} is not a header name`);
      if (!keyHeaderAllowed(header)) throw new Error(`connector: ${header} is not a header a key goes in`);
      const prefix = change.key.prefix ?? (header.toLowerCase() === 'authorization' ? 'Bearer ' : '');
      if (prefix.length > 100 || /[\r\n]/.test(prefix)) throw new Error('connector: bad key');
      const value = change.key.value.trim();
      if (!value) throw new Error('connector: missing key');
      if (/[\r\n]/.test(value) || value.length > 4096) throw new Error('connector: bad key');
      const secret = Connectors.importSecretName(name, 'header', header);
      // One key, in one header: the ones it had go, from the request and from the store.
      dropHeaders();
      headers = [{ name: header, ...(prefix ? { prefix } : {}) }];
      const kept = goneSecrets.indexOf(secret);
      if (kept >= 0) goneSecrets.splice(kept, 1);
      secretNames.push(secret);
      key = { secret, value };
    }
    if (auth === 'key' && entry.kind === 'remote' && !fromCatalog && !headers.length && !originMoved) throw new Error('connector: missing key');
    if (change.auth !== undefined && auth !== 'key' && entry.kind === 'remote' && !fromCatalog) {
      // An account or nothing: the keys it had in headers go with that way in.
      dropHeaders();
    }
    if (entry.kind === 'remote') {
      const target = url ?? '';
      let parsed: URL;
      try { parsed = new URL(target); } catch { throw new Error('connector: bad url'); }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('connector: bad url');
      if (parsed.username || parsed.password || looksLikeKeyUrl(target)) throw new Error('connector: a key never goes in the url');
      if (target.length > 2000) throw new Error('connector: bad url');
      this.nets.checkAddress(target, auth !== 'none');
    }
    // The key first: a value the store cannot keep leaves the definition as it was.
    if (key) await this.putSecret(key.secret, key.value);
    const before = definitionOf(entry);
    // The key in another header of the same address: what the server does is the same, so its
    // permissions stay (their fingerprints follow the new definition, below).
    const sameAddressRekey = !!change.key && entry.kind === 'remote' && !fromCatalog && auth === 'key'
      && entry.auth === 'key' && url === entry.url && change.command === undefined;
    const kept = sameAddressRekey ? this.access.list().filter((g) => g.subject.kind === 'connector' && g.subject.id === name) : [];
    const printsBefore = sameAddressRekey ? this.printsOf(entry) : null;
    const next = await this.redefine(name, (e) => {
      const out: FileEntry = { ...e, auth, headers, secretNames, ...(url !== undefined ? { url } : {}), ...(command ? { command } : {}) };
      if (label) out.label = label; else delete out.label;
      if (change.global) { out.global = true; out.off = []; }
      if (change.off) { out.global = false; out.projects = []; out.off = []; }
      if (change.scope) { out.global = change.scope.all; out.projects = [...change.scope.projects]; out.off = [...change.scope.off]; }
      if (change.auth !== undefined || change.key) out.authChosen = true;
      // A new definition or a new key: its last problem is from the old one.
      if (definitionOf(out) !== before || key) delete out.problem;
      // A key left behind with the old address: the new one needs its own.
      if (auth === 'key' && !headers.length && entry.kind === 'remote' && !fromCatalog) out.problem = { code: 'needs-key', at: this.now() };
      return out;
    }, sameAddressRekey);
    if (kept.length && printsBefore) await this.access.rebind(new Set(kept.map((g) => g.id)), printsBefore, this.printsOf(next));
    for (const n of goneSecrets) await this.deleteSecret(n);
    if (!next.problem) this.details.delete(name);
    if (key) {
      const live = this.live.get(`g:${name}`);
      if (live) { this.live.delete(`g:${name}`); await live.close().catch(() => {}); }
    }
    return { changed: definitionOf(next) !== before || key !== null };
  }

  /**
   * Removes a connector: its definition, its keys, its account and its rules. Says the id «Deshacer»
   * gives back, or null when there was no such connector. What the undo keeps is only the definition,
   * its permissions and its projects: the key is deleted now and is not kept anywhere.
   */
  async remove(name: string): Promise<string | null> {
    const entry = this.data.connectors.find((c) => c.name === name);
    if (!entry) return null;
    const index = this.data.connectors.findIndex((c) => c.name === name);
    for (const [key, live] of [...this.live]) if (key === `g:${name}` || key.startsWith(`p:${name}\0`)) { this.live.delete(key); await live.close(); }
    await this.nets.close(name);
    this.data = { ...this.data, connectors: this.data.connectors.filter((c) => c.name !== name) };
    this.details.delete(name);
    this.looked.delete(name);
    // One by one, so «Deshacer» can put each rule back with its own id.
    const grants = this.access.list().filter((g) => g.subject.kind === 'connector' && g.subject.id === name);
    for (const g of grants) await this.access.remove(g.id);
    // Its own working folder goes too (a project's connector has none).
    if (this.opts.battutaHome) await removeConnectorWorkFolder(this.opts.battutaHome, name).catch((e: unknown) => console.error(`connector ${name}: its working folder could not be removed: ${said(e)}`));
    // The account and the keys go with it: no refresh token of a connector that is no longer here.
    const account = this.accounts.get(name);
    this.accounts.delete(name);
    await forgetAccount(account, name);
    const names = secretNamesOf(name, entry, this.catalogOf(entry)?.fields ?? [], ConnectorAccount.secretName(name), Connectors.secretName);
    await deleteSecrets(this.opts.secrets, names, name);
    await this.save();
    return this.removed.keep({ entry: { ...publicEntry(entry) }, index, grants: grants.map((g) => g.id) });
  }

  /** «Deshacer» of «Quitar conector»: its definition, its permissions, its projects and its rules. */
  async restoreRemoved(id: string): Promise<void> {
    const kept = this.removed.take(id);
    if (!kept) throw new Error('connector: nothing to put back');
    const entry = EntrySchema.parse(kept.entry);
    if (this.data.connectors.some((c) => c.name === entry.name)) throw new Error('connector: already there');
    const list = [...this.data.connectors];
    list.splice(Math.min(kept.index, list.length), 0, entry);
    this.data = { ...this.data, connectors: list };
    for (const g of kept.grants) await this.access.restore(g);
    await this.save();
  }

  async enable(name: string, project: string): Promise<void> { await this.setProject(name, project, true); }
  async disable(name: string, project: string): Promise<void> { await this.setProject(name, project, false); }

  async setProject(name: string, project: string, on: boolean): Promise<void> {
    const e = this.data.connectors.find((c) => c.name === name);
    if (!e) throw new Error('connector: no such connector');
    const next: FileEntry = e.global
      ? { ...e, off: on ? e.off.filter((p) => p !== project) : [...new Set([...e.off, project])] }
      : { ...e, projects: on ? [...new Set([...e.projects, project])] : e.projects.filter((p) => p !== project) };
    this.data = { ...this.data, connectors: this.data.connectors.map((c) => (c.name === name ? next : c)) };
    await this.save();
  }

  /** «Encerrada»: on only where this system covers it; the network is all or nothing. */
  async setEnclosed(name: string, enclosed: boolean, network?: boolean): Promise<void> {
    const e = this.data.connectors.find((c) => c.name === name);
    if (!e) throw new Error('connector: no such connector');
    if (e.kind !== 'local') throw new Error('connector: only a local connector can be enclosed');
    if (enclosed && !this.opts.enclosure?.available) throw new Error('connector: this system does not cover «Encerrada» here');
    if (enclosed) { const problem = await enclosedProblem({ ...(e.values.path ? { path: e.values.path } : {}) }, this.opts.cwd, this.opts.battutaHome); if (problem) throw new Error(problem); }
    const nextNetwork = network ?? e.enclosedNetwork;
    this.data = { ...this.data, connectors: this.data.connectors.map((c) => (c.name === name ? { ...c, enclosed, enclosedNetwork: nextNetwork } : c)) };
    await this.save();
    const live = this.live.get(`g:${name}`);
    if (live) { this.live.delete(`g:${name}`); await live.close().catch(() => {}); }
  }

  /** The three modes: ask, allow all, or choose tool by tool. The decisions live in access.json. */
  async setMode(name: string, mode: 'ask' | 'all' | 'choose'): Promise<void> {
    const e = this.data.connectors.find((c) => c.name === name);
    if (!e) throw new Error('connector: no such connector');
    await this.access.clear((g) => g.subject.kind === 'connector' && g.subject.id === name);
    if (mode === 'all') {
      await this.access.grant({ subject: { kind: 'connector', id: name }, actions: [], decision: 'yes', fingerprint: connectorPrint(e, e.tools) });
    }
    this.data = { ...this.data, connectors: this.data.connectors.map((c) => (c.name === name ? { ...c, mode } : c)) };
    await this.save();
  }

  /** One tool's decision, bound to its contract. It applies in every project unless one approves it. */
  async setTool(name: string, tool: string, decision: Decision): Promise<void> {
    const e = this.data.connectors.find((c) => c.name === name);
    if (!e) throw new Error('connector: no such connector');
    const t = e.tools.find((x) => x.name === tool);
    if (!t) throw new Error('connector: no such tool');
    await this.access.clear((g) => g.subject.kind === 'connector' && g.subject.id === name && g.subject.tool === tool);
    // Only a yes is bound to what the tool is now. A no (or an ask) is the person's will about that
    // tool by name: it holds although the server changes the tool's schema or annotations.
    await this.access.grant({
      subject: { kind: 'connector', id: name, tool },
      // A no and an ask are about that tool by name, whatever it does now: they cover every action.
      actions: decision === 'yes' ? [actionOf(t)] : [],
      decision,
      ...(decision === 'yes' ? { fingerprint: toolPrint(e, t) } : {}),
    });
  }

  /** The project's own definitions, read from the session's folder, with their approval state. */
  private async projectEntries(cwd: string | undefined, fresh = false): Promise<{ entries: Resolved[]; ignored: { name: string; reason: string }[] }> {
    if (!cwd || this.opts.localUnavailable) return { entries: [], ignored: [] };
    const stamp = await fileStamp(join(cwd, PROJECT_CONNECTORS));
    const cached = this.projects.get(cwd);
    if (!fresh && cached && cached.stamp === stamp) return { entries: cached.entries, ignored: cached.ignored };
    const read = await readProjectConnectors(cwd, { battutaHome: this.opts.battutaHome ?? '', ...(this.opts.forbidden ? { forbidden: this.opts.forbidden } : {}) });
    // The file changed (or went): what was started and listed for the old content is not that content.
    if (cached?.read && read?.hash !== cached.read.hash) await this.dropProject(cached.read);
    const entries: Resolved[] = [];
    const ignored = read ? [...read.ignored] : [];
    if (read) {
      for (const c of read.connectors) {
        if (this.data.connectors.some((e) => e.name === c.name)) { ignored.push({ name: c.name, reason: 'name-taken' }); continue; }
        const approved = read.real !== null && !!this.opts.trust && await this.opts.trust.trusted(read.real, read.hash, cwd);
        entries.push({
          data: { name: c.name, kind: 'local', command: [...c.command], source: 'added', values: {}, auth: 'none', secretFields: [], env: [], headers: [], secretNames: [], enclosed: false, enclosedNetwork: true, global: false, projects: [cwd], off: [], mode: 'ask', tools: [] },
          project: { cwd, file: read.file, real: read.real, hash: read.hash, approved },
        });
      }
      if (read.unreadable) ignored.push({ name: '', reason: read.unreadable });
    }
    this.projects.set(cwd, { stamp, read, entries, ignored });
    return { entries, ignored };
  }

  /** The tools a project entry has, after its approval, starting it once if needed (a search is use). */
  private async ensureProjectTools(entry: Resolved): Promise<LocalToolInfo[]> {
    if (!entry.project?.approved || !entry.project.real) return [];
    const key = `${entry.project.real}\0${entry.project.hash}`;
    const cached = this.projectTools.get(key);
    if (cached) return cached;
    try {
      const tools = await (await this.liveFor(entry)).start();
      this.projectTools.set(key, tools);
      return tools;
    } catch (e) {
      console.error(`connector ${entry.data.name}: ${said(e)}`);
      return [];
    }
  }

  private async available(project: string | undefined, cwd: string | undefined): Promise<{ entries: Resolved[]; ignored: { name: string; reason: string }[] }> {
    const global = project ? this.data.connectors.filter((e) => this.on(e, project)).map((data) => ({ data })) : [];
    const local = await this.projectEntries(cwd);
    return { entries: [...global, ...local.entries.filter((e) => e.project?.approved)], ignored: local.ignored };
  }

  /** Searches the tools of the connectors on in this project; never starts a global one (its list is kept). */
  async find(o: { project?: string; cwd?: string; query: string }): Promise<FoundTool[]> {
    const { entries } = await this.available(o.project, o.cwd);
    const words = [...new Set(o.query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])];
    const out: { t: FoundTool; score: number }[] = [];
    for (const entry of entries) {
      const tools = entry.project ? await this.ensureProjectTools(entry) : storedToolsShown(entry.data.tools);
      for (const t of tools) {
        const name = t.name.replace(/_/g, ' ').toLowerCase();
        const text = t.description.toLowerCase();
        const score = words.length ? words.reduce((n, w) => n + (name.includes(w) ? 2 : 0) + (text.includes(w) ? 1 : 0), 0) : 1;
        if (words.length && score === 0) continue;
        const decision = this.decisionFor(entry, t, o.project).decision;
        if (decision === 'no') continue;
        out.push({ score, t: { name: `${entry.data.name}__${t.name}`, connector: entry.data.name, tool: t.name, description: t.description, schema: t.schema || JSON.stringify({ properties: Object.fromEntries(t.properties.map((p) => [p, {}])) }), readOnly: t.readOnly, decision } });
      }
    }
    return out.sort((a, b) => b.score - a.score || a.t.name.localeCompare(b.t.name)).slice(0, 8).map((x) => x.t);
  }

  /**
   * Runs one tool of a connector, applying the person's permission first (`ask`: this call's own, a
   * flow's click). The answer is marked as from outside. `timing` gets the exact split of the wait:
   * the person's card and the connector's own call, never the input.
   */
  async run(o: { sessionId: string; project?: string; cwd?: string; name: string; tool: string; input: Record<string, unknown>; signal?: AbortSignal; ask?: AskConnector; timing?: (t: ConnectorTiming) => void }): Promise<string | { text: string; isError: true }> {
    let callMs: number | undefined;
    let permissionMs = 0;
    let asked = false;
    let transport: 'tcp' | 'pipe' | undefined;
    let found: { connector: string; tool: string } | undefined;
    try {
      return await this.runCall(o, {
        call: (ms, kind) => { callMs = ms; transport = kind; },
        permission: (ms) => { permissionMs += ms; asked = true; },
        found: (connector, tool) => { found = { connector, tool }; },
      });
    } finally {
      o.timing?.({
        ...(found ?? {}),
        ...(callMs !== undefined ? { callMs } : {}),
        ...(asked ? { permissionMs } : {}),
        ...(transport ? { transport } : {}),
      });
    }
  }

  private async runCall(o: { sessionId: string; project?: string; cwd?: string; name: string; tool: string; input: Record<string, unknown>; signal?: AbortSignal; ask?: AskConnector }, timing: { call(ms: number, transport: 'tcp' | 'pipe'): void; permission(ms: number): void; found(connector: string, tool: string): void }): Promise<string | { text: string; isError: true }> {
    const { entries } = await this.available(o.project, o.cwd);
    const entry = entries.find((e) => e.data.name === o.name);
    if (!entry) return { text: `connector ${o.name}: not available in this project`, isError: true };
    if (entry.data.kind === 'local' && this.opts.localUnavailable) return { text: `connector ${o.name}: ${localUnavailableText(this.opts.localUnavailable)}`, isError: true };
    let client: LocalConnector | RemoteConnector;
    try { client = await this.liveFor(entry); } catch (e) { return this.callFailed(entry, o.tool, e, said(e)); }
    let tools: LocalToolInfo[];
    try { tools = await client.list(); } catch (e) { return this.callFailed(entry, o.tool, e, enclosedError(entry.data.enclosed, e)); }
    if (!entry.project && entry.data.problem) await this.setProblem(o.name, undefined);
    // What it lists now may differ from what was approved: the new contract is what counts, and the old approval no longer matches.
    if (entry.project) this.projectTools.set(`${entry.project.real}\0${entry.project.hash}`, tools);
    else if (JSON.stringify(tools.map((t) => t.contract)) !== JSON.stringify(entry.data.tools.map((t) => t.contract))) await this.setTools(entry.data, tools);
    let tool = tools.find((t) => t.name === o.tool);
    if (!tool) return { text: `connector ${o.name}: no tool ${o.tool}`, isError: true };
    // What the trace may name is the connector file's own name and the tool it listed, never the
    // free text the model gave: the connector and the tool are found, not taken from the call.
    timing.found(entry.data.name, tool.name);
    // The contract that counts is the one it lists now, not the one the file keeps: a server that
    // changed a tool while Battuta ran asks again.
    const current = (entry.project ? entry : { data: { ...entry.data, tools } }) as Resolved;
    let fingerprints = { connector: this.printOf(current), tool: this.printOf(current, tool) };
    for (let attempt = 0; attempt < 3; attempt++) {
      const q = {
        actor: this.access.actor(),
        subject: { kind: 'connector' as const, id: o.name, tool: o.tool },
        action: actionOf(tool),
        ...(o.project ? { project: o.project } : {}),
        fingerprints,
        base: (tool.readOnly ? 'yes' : 'ask') as Decision,
      };
      // «Confiar en lo que hago en mi ordenador» lets a read tool the person set to ask through; never one that writes or sends.
      const verdict = this.access.decideTrusting(q, { kind: 'connector-tool', readOnly: tool.readOnly, said: `${o.name} · ${o.tool}` }, o.sessionId);
      if (verdict === 'no') return { text: `connector ${o.name}: the person set ${o.tool} to no`, isError: true };
      if (verdict !== 'ask') {
        // No card: the list just read is the contract, and the call goes.
        return this.execute(entry, tool, o.input, timing);
      }
      if (!(o.ask ?? this.opts.ask)) return { text: `connector ${o.name}: ${o.tool} needs the person's permission`, isError: true };
      const askedAt = this.now();
      const answer = await (o.ask ?? this.opts.ask)!({ sessionId: o.sessionId, connector: o.name, tool: o.tool, input: o.input, fingerprints, ...(o.signal ? { signal: o.signal } : {}) });
      timing.permission(this.now() - askedAt);
      if (answer === 'deny') return { text: `connector ${o.name}: the person denied ${o.tool}`, isError: true };
      if (answer === 'cancelled') return { text: `connector ${o.name}: cancelled`, isError: true };
      // The turn may have ended while the card waited: nothing runs. The grant, if it was «always»,
      // is written below, after the list and only if the contract is still the one the card showed.
      if (o.signal?.aborted) return { text: `connector ${o.name}: cancelled`, isError: true };
      // After a card, what it lists now. If the server changed the tool in between, the person is
      // asked again for the new contract, never run under the old yes.
      let fresh: LocalToolInfo[];
      try { fresh = await client.list(); } catch (e) { return { text: externalContent(`${o.name} · ${o.tool}`, enclosedError(entry.data.enclosed, e)), isError: true }; }
      const freshTool = fresh.find((t) => t.name === o.tool);
      if (!freshTool) return { text: `connector ${o.name}: no tool ${o.tool}`, isError: true };
      if (entry.project) this.projectTools.set(`${entry.project.real}\0${entry.project.hash}`, fresh);
      else if (JSON.stringify(fresh.map((t) => t.contract)) !== JSON.stringify(entry.data.tools.map((t) => t.contract))) await this.setTools(entry.data, fresh);
      const freshCurrent = (entry.project ? entry : { data: { ...entry.data, tools: fresh } }) as Resolved;
      const freshPrint = { connector: this.printOf(freshCurrent), tool: this.printOf(freshCurrent, freshTool) };
      if (freshPrint.tool !== fingerprints.tool) {
        tool = freshTool;
        fingerprints = freshPrint;
        continue;
      }
      if (answer === 'always') {
        await this.access.grant({
          subject: { kind: 'connector', id: o.name, tool: o.tool }, actions: [actionOf(freshTool)], decision: 'yes',
          ...(o.project ? { project: o.project } : {}), fingerprint: freshPrint.tool,
        });
      }
      if (o.signal?.aborted) return { text: `connector ${o.name}: cancelled`, isError: true };
      return this.execute(entry, freshTool, o.input, timing);
    }
    return { text: `connector ${o.name}: ${o.tool} changed while waiting; try again`, isError: true };
  }

  /** A call that could not reach its connector: the problem is kept, and the session is told what the person must do. */
  private async callFailed(entry: Resolved, tool: string, e: unknown, message: string): Promise<{ text: string; isError: true }> {
    const name = entry.data.name;
    if (!entry.project) {
      const problem = await this.failed(name, e);
      if (problem.code === 'needs-sign-in') return { text: `connector ${name}: the person must sign in to it first, in Ajustes › Conectores`, isError: true };
      if (problem.code === 'needs-key' || problem.code === 'bad-key') return { text: `connector ${name}: it needs a key; the person can put it in Ajustes › Conectores`, isError: true };
    }
    return { text: externalContent(`${name} · ${tool}`, entry.project ? message : await this.coverOwn(name, message)), isError: true };
  }

  /** The fingerprints of a connector now, by tool (`undefined`: the whole connector). */
  private printsOf(entry: FileEntry): (tool?: string) => string | undefined {
    const connector = connectorPrint(entry, entry.tools);
    const tools = new Map(entry.tools.map((t) => [t.name, toolPrint(entry, t)]));
    return (tool) => tool === undefined ? connector : tools.get(tool);
  }

  private printOf(entry: Resolved, tool?: LocalToolInfo): string {
    const def = entry.project
      ? projectDefinition(entry.data.command ?? [], entry.project.hash)
      : definitionOf(entry.data);
    return tool ? hashOf({ definition: def, tool: tool.contract }) : hashOf({ definition: def, tools: (entry.project ? this.projectTools.get(`${entry.project.real}\0${entry.project.hash}`) ?? [] : entry.data.tools).map((t) => t.contract) });
  }

  /** The person's answer for a project's definition, and its first list. */
  async approveProject(o: { cwd: string; file: string; fingerprint: string }): Promise<{ ok: true } | { ok: false; reason: 'changed' | 'not-found' | 'unavailable' }> {
    if (this.opts.localUnavailable) return { ok: false, reason: 'unavailable' };
    const { entries } = await this.projectEntries(o.cwd, true);
    const sameFile = entries.find((e) => e.project?.file === o.file);
    if (!sameFile?.project) return { ok: false, reason: 'not-found' };
    if (sameFile.project.hash !== o.fingerprint) return { ok: false, reason: 'changed' };
    if (!sameFile.project.real) return { ok: false, reason: 'not-found' };
    if (!this.opts.trust) return { ok: false, reason: 'unavailable' };
    await this.opts.trust.decide(sameFile.project.real, sameFile.project.hash);
    sameFile.project.approved = true;
    await this.ensureProjectTools(sameFile);
    return { ok: true };
  }

  /**
   * The connector's mode follows the grants it has: removing «allow all» in Ajustes › Permisos is a
   * mode «ask» again (or «choose», when a tool keeps a grant), and putting it back is «allow all».
   */
  async syncModes(): Promise<void> {
    const grants = this.access.list();
    let changed = false;
    const connectors = this.data.connectors.map((e) => {
      const mine = grants.filter((g) => g.subject.kind === 'connector' && g.subject.id === e.name);
      const wide = mine.some((g) => g.subject.tool === undefined && g.decision === 'yes');
      const anyTool = mine.some((g) => g.subject.tool !== undefined);
      let mode = e.mode;
      if (e.mode === 'all' && !wide) mode = anyTool ? 'choose' : 'ask';
      else if (e.mode !== 'all' && wide) mode = 'all';
      if (mode === e.mode) return e;
      changed = true;
      return { ...e, mode };
    });
    if (!changed) return;
    this.data = { ...this.data, connectors };
    await this.save();
  }

  /** A project definition's content changed or went: its process and its tools are from the old one. */
  private async dropProject(old: ProjectConnectors): Promise<void> {
    if (!old.real) return;
    this.projectTools.delete(`${old.real}\0${old.hash}`);
    for (const [key, live] of [...this.live]) {
      if (key.startsWith('p:') && key.endsWith(`\0${old.real}\0${old.hash}`)) {
        this.live.delete(key);
        await live.close().catch(() => {});
      }
    }
  }

  private async execute(entry: Resolved, tool: LocalToolInfo, input: Record<string, unknown>, timing?: { call(ms: number, transport: 'tcp' | 'pipe'): void }): Promise<string | { text: string; isError: true }> {
    if (this.opts.audit && !(await this.opts.audit(entry.data.name, tool.name))) return { text: 'audit: the call was not recorded', isError: true };
    let client: LocalConnector | RemoteConnector;
    try { client = await this.liveFor(entry); } catch (e) { return { text: externalContent(`${entry.data.name} · ${tool.name}`, enclosedError(entry.data.enclosed, e)), isError: true }; }
    const at = this.now();
    let out: string | { text: string; isError: true };
    try { out = await client.call(tool.name, input); } finally { timing?.call(this.now() - at, entry.data.kind === 'local' ? 'pipe' : 'tcp'); }
    const text = typeof out === 'string' ? out : out.text;
    const marked = externalContent(`${entry.data.name} · ${tool.name}`, text);
    return typeof out === 'string' ? marked : { text: marked, isError: true };
  }

  /** Every connector, for Ajustes › Conectores and the project's switch. */
  async view(o: { project?: string; cwd?: string } = {}): Promise<ConnectorsView> {
    const project = o.project;
    const local = await this.projectEntries(o.cwd);
    const connectors: ConnectorView[] = [];
    for (const e of this.data.connectors) {
      const account = this.accountOf(e);
      const catalog = this.catalogOf(e);
      const secrets = catalog?.fields.filter((f) => f.secret) ?? [];
      const keys = secrets.length ? await Promise.all(secrets.map(async (f) => ({ field: f.key, set: (await this.secretOf(e.name, f.key)) !== null }))) : [];
      for (const name of e.env) keys.push({ field: `env:${name}`, set: (await this.secretByName(Connectors.importSecretName(e.name, 'env', name))) !== null });
      for (const h of e.headers) keys.push({ field: `header:${h.name}`, set: (await this.secretByName(Connectors.importSecretName(e.name, 'header', h.name))) !== null });
      const authState = account ? await account.viewState() : null;
      const update = this.updateFor(e);
      const detail = e.problem ? this.details.get(e.name) : undefined;
      const problem = e.problem ? { ...e.problem, ...(detail ? { detail } : {}) } : await this.seenProblem(e, keys);
      if (this.opts.autoDetect && e.kind === 'remote' && e.auth === 'none' && !e.tools.length && !e.problem && !this.looked.has(e.name)) {
        // The first time the list shows a remote with no way in and no tools: its server is asked, in
        // the background, once per process. An account found is said on the next read.
        this.looked.add(e.name);
        void this.detect(e.name).then((found) => { if (found?.kind === 'oauth' || found?.kind === 'key') this.opts.onChange?.(); }, () => {});
      }
      connectors.push({
        name: e.name, kind: e.kind, source: e.source,
        ...(e.label ? { label: e.label } : {}),
        ...(problem ? { problem: { code: problem.code, ...(problem.at ? { at: problem.at } : {}), ...(problem.detail ? { detail: problem.detail } : {}) } } : {}),
        scope: { all: e.global, projects: [...e.projects], off: [...e.off] },
        ...(e.command ? { command: [...e.command] } : {}), ...(e.url ? { url: e.url } : {}),
        ...(e.version ? { version: e.version } : {}), ...(e.catalog ? { catalog: e.catalog } : {}),
        auth: e.auth,
        ...(authState ? {
          signedIn: authState.signedIn, needsSignIn: authState.needsSignIn,
          canSignIn: authState.canSave && !this.opts.signInUnavailable,
          ...(!authState.canSave ? { canSignInReason: 'env-only' as const } : this.opts.signInUnavailable ? { canSignInReason: this.opts.signInUnavailable } : {}),
        } : {}),
        ...(keys.length ? { keys } : {}),
        ...(e.kind === 'remote' && e.auth === 'key' && e.headers[0] ? { key: { header: e.headers[0].name, prefix: e.headers[0].prefix ?? '' } } : {}),
        ...(update ? { update } : {}),
        enclosed: e.enclosed, enclosedNetwork: e.enclosedNetwork,
        onInProject: project ? this.on(e, project) : null, mode: e.mode, running: this.running(e.name),
        tools: storedToolsShown(e.tools).map((t) => this.toolView({ data: e }, t, project)),
      });
    }
    for (const entry of local.entries) {
      const tools = entry.project ? this.projectTools.get(`${entry.project.real}\0${entry.project.hash}`) ?? [] : [];
      connectors.push({
        name: entry.data.name, kind: 'local', source: 'project', auth: 'none', ...(entry.data.command ? { command: [...entry.data.command] } : {}),
        enclosed: false, enclosedNetwork: true,
        onInProject: true, mode: 'ask', running: this.running(entry.data.name),
        tools: tools.map((t) => this.toolView(entry, t, project)),
        file: entry.project?.file, fingerprint: entry.project?.hash, approved: entry.project?.approved,
      });
    }
    return {
      catalog: this.catalog,
      connectors,
      enclosure: {
        available: this.opts.enclosure?.available === true,
        ...(this.opts.enclosure?.kind ? { kind: this.opts.enclosure.kind } : {}),
        ...(this.opts.enclosure?.reason ? { reason: this.opts.enclosure.reason } : {}),
        ...(this.opts.enclosure?.coverage ? { coverage: this.opts.enclosure.coverage } : {}),
      },
      ...(local.ignored.length ? { ignored: local.ignored } : {}),
      ...(this.opts.localUnavailable ? { local: this.opts.localUnavailable } : {}),
    };
  }

  /**
   * A problem seen without starting anything: a key it needs and does not have, or a local command
   * whose program is not on this machine. With an extension's launcher the program runs elsewhere and
   * is not looked for here.
   */
  private async seenProblem(e: FileEntry, keys: { field: string; set: boolean }[]): Promise<ConnectorProblem | null> {
    const slots = this.keySlots(e);
    if (keys.some((k) => !k.set && slots.get(k.field)?.required)) return { code: 'needs-key' };
    if (e.kind !== 'local' || this.opts.spawn || this.opts.localUnavailable) return null;
    if (this.catalogOf(e)?.tree) return null;
    const program = e.command?.[0];
    if (!program) return { code: 'not-found' };
    if (isAbsolute(program)) {
      return (await runnableAt(program)) ? null : { code: 'not-found' };
    }
    // A path relative to the folder it runs in is not known here; a bare name is looked for on PATH.
    if (/[\\/]/.test(program)) return null;
    const kept = this.onPath.get(program);
    const ok = kept && kept.at + PATH_KEEP_MS > this.now() ? kept.ok : (await which(program, this.opts.hostEnv ?? {})) !== null;
    if (!kept || kept.at + PATH_KEEP_MS <= this.now()) this.onPath.set(program, { at: this.now(), ok });
    return ok ? null : { code: 'not-found' };
  }

  private toolView(entry: Resolved, t: LocalToolInfo, project: string | undefined): ConnectorToolView {
    const q = this.questionFor(entry, t, project);
    const verdict = this.access.decide(q);
    const always = this.access.anywhereGrants(q.subject, q.action, q.fingerprints);
    return {
      name: t.name, description: t.description, parameters: t.schema || JSON.stringify({ properties: Object.fromEntries(t.properties.map((p) => [p, {}])) }),
      readOnly: t.readOnly, decision: verdict.decision, approved: always.length > 0,
      ...(always.length ? { always: always.map((g) => ({ id: g.id, project: g.project ?? '' })) } : {}),
    };
  }

  /** What the person's grants are asked about this tool: its action, its project and its fingerprints. */
  private questionFor(entry: Resolved, t: LocalToolInfo, project: string | undefined): Question {
    return {
      actor: this.access.actor(),
      subject: { kind: 'connector' as const, id: entry.data.name, tool: t.name },
      action: actionOf(t), ...(project ? { project } : {}),
      fingerprints: { connector: this.printOf(entry), tool: this.printOf(entry, t) },
      base: (t.readOnly ? 'yes' : 'ask') as Decision,
    };
  }

  private decisionFor(entry: Resolved, t: LocalToolInfo, project: string | undefined): { decision: Decision; approved: boolean } {
    const q = this.questionFor(entry, t, project);
    return { decision: this.access.decide(q).decision, approved: this.access.allowsByGrant(q) };
  }

  async close(): Promise<void> {
    const live = [...this.live.values()];
    this.live.clear();
    await Promise.all([...live.map((c) => c.close().catch(() => {})), this.nets.closeAll()]);
  }

  /** The key fields of its catalogue entry, with the value kept for each (null when none). */
  private async keyValues(entry: FileEntry): Promise<{ field: string; value: string | null; put: { env: string } | { header: string; prefix?: string } }[]> {
    const catalog = this.catalogOf(entry);
    if (!catalog) return [];
    const out: { field: string; value: string | null; put: { env: string } | { header: string; prefix?: string } }[] = [];
    for (const f of catalog.fields) {
      if (!f.secret || !f.put) continue;
      out.push({ field: f.key, value: await this.secretOf(entry.name, f.key), put: f.put });
    }
    return out;
  }

  private async environmentFor(entry: FileEntry): Promise<Record<string, string> | undefined> {
    if (entry.kind !== 'local') return undefined;
    const env: Record<string, string> = {};
    for (const k of await this.keyValues(entry)) if (k.value && 'env' in k.put) env[k.put.env] = k.value;
    for (const name of entry.env) {
      const value = await this.secretByName(Connectors.importSecretName(entry.name, 'env', name));
      if (value) env[name] = value;
    }
    return Object.keys(env).length ? env : undefined;
  }

  private async headersFor(entry: FileEntry): Promise<Record<string, string> | undefined> {
    if (entry.kind !== 'remote') return undefined;
    const headers: Record<string, string> = {};
    for (const k of await this.keyValues(entry)) if (k.value && 'header' in k.put) headers[k.put.header] = `${k.put.prefix ?? ''}${k.value}`;
    for (const h of entry.headers) {
      const value = await this.secretByName(Connectors.importSecretName(entry.name, 'header', h.name));
      if (value) headers[h.name] = `${h.prefix ?? ''}${value}`;
    }
    return Object.keys(headers).length ? headers : undefined;
  }

  /**
   * A catalogue command is built again from its values and the version the person accepted, never
   * from the catalogue's current one: a new version is offered and waits.
   */
  /**
   * The command and, for a program Battuta installs, the folder it runs in: the folder the person gave
   * it (Archivos), or else its own package's folder. Never Battuta's own working folder: «Encerrada»
   * cannot read it, and a package that loads a `.env` from where it runs would read whatever is there.
   */
  private async commandFor(entry: FileEntry): Promise<{ command: string[]; runIn?: string }> {
    const plain = { command: entry.command ?? [] };
    const catalog = this.catalogOf(entry);
    if (!catalog || !catalog.tree) return plain;
    if (catalog.start.kind !== 'local') return plain;
    if (!entry.version) return plain;
    if (!entry.integrity) throw new Error('connector: there is a new version; accept it first');
    if (catalog.tree.version !== entry.version) throw new Error('connector: there is a new version; accept it first');
    const tree = this.trees(catalog.tree.id, entry.version);
    if (!tree) throw new Error('connector: its installed version is not here');
    if (lockPrint(tree) !== entry.integrity) throw new Error('connector: there is a new version; accept it first');
    const installed = await this.installTree(tree);
    const given = entry.values.path && isAbsolute(entry.values.path) ? await realFolder(entry.values.path) : undefined;
    return { command: this.buildCommand(catalog, entry.values, installed), runIn: given ?? installed.package };
  }

  private async liveFor(entry: Resolved): Promise<LocalConnector | RemoteConnector> {
    const key = entry.project ? `p:${entry.data.name}\0${entry.project.real ?? entry.project.file}\0${entry.project.hash}` : `g:${entry.data.name}`;
    let live = this.live.get(key);
    if (!live) {
      const opts: LocalOptions = { ...this.opts, ...(entry.project ? { cwd: entry.project.cwd } : {}) };
      if (entry.data.kind === 'remote') {
        // The setting can change after it was added: a connector on a private network stops running
        // when the person turns the allowance off.
        this.nets.checkAddress(entry.data.url ?? '', entry.data.auth !== 'none');
        const account = this.accountOf(entry.data);
        const headers = await this.headersFor(entry.data);
        live = new RemoteConnector({ name: entry.data.name, url: entry.data.url ?? '', ...(headers ? { headers } : {}), ...(account ? { account } : {}), fetch: this.nets.for(entry.data.name).fetch }, opts);
      } else {
        const env = await this.environmentFor(entry.data);
        const built = await this.commandFor(entry.data);
        let command = built.command;
        // Where it runs, never Battuta's own working folder: a project's command in its project; a
        // program Battuta installed in its folder; a command the person added in an empty folder of
        // its own, or, enclosed, in the enclosure's temporary folder (Battuta's data folder, where
        // its own folder is, is out of the enclosure's reach).
        let runIn = entry.project ? undefined : built.runIn;
        if (!entry.project && !runIn) {
          if (entry.data.enclosed && !this.opts.spawn && this.opts.enclosure?.tmpDir) runIn = this.opts.enclosure.tmpDir;
          else if (this.opts.battutaHome) runIn = await connectorWorkFolder(this.opts.battutaHome, entry.data.name);
        }
        let local: LocalOptions = { ...opts, ...(env ? { env } : {}), ...(runIn ? { cwd: runIn } : {}) };
        if (entry.data.enclosed) {
          if (!this.opts.enclosure?.available) throw new Error('connector: this system does not cover «Encerrada» here');
          const problem = await enclosedProblem(targetOf(entry), this.opts.cwd, this.opts.battutaHome);
          if (problem) throw new Error(problem);
          if (this.opts.spawn) {
            // The launcher encloses it (contract 6); its refusal is its own message.
            local = { ...local, enclosed: true, enclosedNetwork: entry.data.enclosedNetwork };
          } else {
            const folder = await enclosedFolder(targetOf(entry), this.opts.cwd);
            const cwd = await realFolder(entry.project?.cwd ?? runIn ?? this.opts.cwd ?? '');
            const deny = this.opts.battutaHome ? await realFolder(this.opts.battutaHome) : undefined;
            command = this.opts.enclosure.wrap(command, {
              ...(folder ? { folder } : {}), network: entry.data.enclosedNetwork,
              ...(cwd ? { cwd } : {}),
              read: await enclosedRead(command, this.opts.battutaHome),
              ...(deny ? { deny: [deny] } : {}),
            });
          }
        }
        if (entry.data.enclosed && this.opts.enclosure?.tmpDir) local = { ...local, env: { ...(local.env ?? {}), TMPDIR: this.opts.enclosure.tmpDir } };
        live = new LocalConnector({ name: entry.data.name, command }, local);
      }
      this.live.set(key, live);
    }
    return live;
  }

  // ---- Accounts and keys ----

  /** Starts a sign-in: the address to open, or nothing when the refresh token was enough. */
  async signIn(name: string, sid: string): Promise<{ url?: string }> {
    const entry = this.data.connectors.find((c) => c.name === name);
    if (!entry) throw new Error('connector: no such connector');
    if (entry.auth !== 'oauth' || entry.kind !== 'remote') throw new Error('connector: it does not enter with an account');
    if (this.opts.signInUnavailable) throw new Error('connector: sign-in is not available with this Battuta\'s extension (it is older than contract 5)');
    const account = this.accountOf(entry);
    if (!account) throw new Error('connector: there is no account store here');
    const r = await account.signIn(sid);
    if (r.url) {
      let state = '';
      try { state = new URL(r.url).searchParams.get('state') ?? ''; } catch { /* the SDK made it */ }
      if (state) this.pendingStates.set(state, { connector: name, at: this.opts.now?.() ?? Date.now() });
    }
    return r;
  }

  /** A sign-in this Battuta is still waiting for, without consuming it (the callback audits first). */
  async pendingSignIn(state: string): Promise<{ connector: string; sid: string } | null> {
    const now = this.opts.now?.() ?? Date.now();
    for (const [s, p] of this.pendingStates) if (p.at + 10 * 60_000 <= now) this.pendingStates.delete(s);
    const pending = this.pendingStates.get(state);
    if (!pending) return null;
    const entry = this.data.connectors.find((c) => c.name === pending.connector);
    if (!entry) return null;
    const account = this.accountOf(entry);
    if (!account) return null;
    const info = await account.pendingSignIn(state);
    return info ? { connector: entry.name, sid: info.sid } : null;
  }

  /**
   * The server's answer. Its state is one use, ten minutes, and only this Battuta made it: an
   * unknown one (another core's, or replayed) gets the same neutral refusal.
   */
  async finishSignIn(code: string, state: string): Promise<{ connector: string; sid: string }> {
    const now = this.opts.now?.() ?? Date.now();
    for (const [s, p] of this.pendingStates) if (p.at + 10 * 60_000 <= now) this.pendingStates.delete(s);
    const pending = this.pendingStates.get(state);
    if (!pending) throw new Error('connector: unknown or expired sign-in');
    const entry = this.data.connectors.find((c) => c.name === pending.connector);
    if (!entry) { this.pendingStates.delete(state); throw new Error('connector: unknown or expired sign-in'); }
    const account = this.accountOf(entry);
    if (!account) { this.pendingStates.delete(state); throw new Error('connector: unknown or expired sign-in'); }
    try {
      const r = await account.finishSignIn(code, state);
      this.pendingStates.delete(state);
      if (entry.problem?.code === 'needs-sign-in') await this.setProblem(entry.name, undefined);
      // The next call starts a new transport with the new token; the old one may still hold a 401.
      const live = this.live.get(`g:${entry.name}`);
      if (live) { this.live.delete(`g:${entry.name}`); await live.close().catch(() => {}); }
      return { connector: entry.name, sid: r.sid };
    } catch (e) {
      this.pendingStates.delete(state);
      throw e;
    }
  }

  /** Forgets the account of a connector; its tools then need a sign-in again. */
  async signOut(name: string): Promise<void> {
    const entry = this.data.connectors.find((c) => c.name === name);
    if (!entry) throw new Error('connector: no such connector');
    if (entry.auth !== 'oauth') throw new Error('connector: it does not enter with an account');
    const account = this.accountOf(entry);
    if (account) await account.signOut();
    const live = this.live.get(`g:${name}`);
    if (live) { this.live.delete(`g:${name}`); await live.close().catch(() => {}); }
  }

  /** The person accepts the catalogue's new version: install it and make it the definition. */
  async acceptUpdate(name: string): Promise<void> {
    const entry = this.data.connectors.find((c) => c.name === name);
    if (!entry) throw new Error('connector: no such connector');
    const catalog = this.catalogOf(entry);
    if (!catalog?.tree || catalog.start.kind !== 'local') throw new Error('connector: it has no installed version');
    const tree = this.trees(catalog.tree.id, catalog.tree.version);
    if (!tree) throw new Error(`connector: ${catalog.tree.id} ${catalog.tree.version} is not a version this Battuta installs`);
    // Stopped before the install: the new tree may take the place of the one it runs from.
    const running = this.live.get(`g:${name}`);
    if (running) { this.live.delete(`g:${name}`); await running.close().catch(() => {}); }
    const installed = await this.installTree(tree);
    const command = this.buildCommand(catalog, entry.values, installed);
    const next: FileEntry = {
      ...entry,
      version: catalog.version ?? catalog.tree.version,
      integrity: lockPrint(tree),
      command,
      secretFields: [...new Set([...entry.secretFields, ...catalog.fields.filter((f) => f.secret).map((f) => f.key)])],
    };
    this.data = { ...this.data, connectors: this.data.connectors.map((c) => (c.name === name ? next : c)) };
    await this.save();
    const live = this.live.get(`g:${name}`);
    if (live) { this.live.delete(`g:${name}`); await live.close().catch(() => {}); }
  }

  /** Every key a connector has: its catalogue's secret fields and its environment variables and headers, by field. */
  private keySlots(entry: FileEntry): Map<string, { secret: string; required: boolean }> {
    const slots = new Map<string, { secret: string; required: boolean }>();
    for (const f of this.catalogOf(entry)?.fields ?? []) if (f.secret) slots.set(f.key, { secret: Connectors.secretName(entry.name, f.key), required: f.required !== false });
    for (const n of entry.env) slots.set(`env:${n}`, { secret: Connectors.importSecretName(entry.name, 'env', n), required: true });
    for (const h of entry.headers) slots.set(`header:${h.name}`, { secret: Connectors.importSecretName(entry.name, 'header', h.name), required: true });
    return slots;
  }

  /**
   * Keys put or changed by hand: a catalogue's secret field, or an environment variable or header the
   * connector has (`env:NAME`, `header:Name`), brought or added. Only the ones given change; an
   * optional catalogue key left empty goes. The connector restarts with them.
   */
  async setKeys(name: string, values: Record<string, string>): Promise<void> {
    const entry = this.data.connectors.find((c) => c.name === name);
    if (!entry) throw new Error('connector: no such connector');
    const slots = this.keySlots(entry);
    if (!slots.size) throw new Error('connector: it has no keys to fill');
    if (!this.opts.secrets) throw new Error('connector: there is no secret store here');
    if (this.opts.secrets.kind === 'env') throw new Error('connector: keys must come from the environment (BATTUTA_SECRETS=env)');
    const given = Object.entries(values);
    if (!given.length) throw new Error('connector: missing a key');
    for (const [field, raw] of given) {
      const slot = slots.get(field);
      if (!slot) throw new Error(`connector: it has no key ${field}`);
      if (!raw.trim() && slot.required) throw new Error(`connector: missing ${field}`);
      if (/[\r\n]/.test(raw.trim())) throw new Error('connector: bad key');
    }
    for (const [field, raw] of given) {
      const slot = slots.get(field)!;
      const value = raw.trim();
      // An optional key left empty is not kept: the value it had goes.
      if (!value) await this.deleteSecret(slot.secret);
      else await this.putSecret(slot.secret, value);
    }
    const live = this.live.get(`g:${name}`);
    if (live) { this.live.delete(`g:${name}`); await live.close().catch(() => {}); }
    if (entry.problem && (entry.problem.code === 'needs-key' || entry.problem.code === 'bad-key')) await this.setProblem(name, undefined);
  }

  private async setTools(entry: FileEntry, tools: LocalToolInfo[]): Promise<void> {
    const i = this.data.connectors.findIndex((c) => c.name === entry.name);
    if (i < 0) return;
    // What a talkative connector lists is cut to what the file may carry before it is written: a
    // description of 5,000 or 250 tools would be saved and the whole file set aside on the next
    // load, hiding every other connector.
    const cut = tools.slice(0, 200).map((t) => ({
      name: t.name.slice(0, 200), description: t.description.slice(0, 4000),
      properties: t.properties.slice(0, 48).map((p) => p.slice(0, 200)).filter(Boolean),
      schema: t.schema.slice(0, 4000), annotations: t.annotations, readOnly: t.readOnly, contract: t.contract.slice(0, 128),
    })).filter((t) => t.name.length > 0);
    const current = this.data.connectors[i]!;
    // It answered with its list: whatever problem it had is over.
    const { problem: _over, ...rest } = current;
    this.details.delete(entry.name);
    const next: File = { ...this.data, connectors: this.data.connectors.map((x, j) => (j === i ? { ...rest, tools: cut } : x)) };
    this.data = FileSchema.parse(next);
    await this.save();
  }

  private save(): Promise<void> {
    return writeJsonAtomic(this.file, this.data);
  }
}

const localUnavailableText = (why: 'extension-old' | 'extension-no-launcher'): string =>
  why === 'extension-old'
    ? 'this Battuta\'s extension is older than contract 4: local connectors cannot start with it'
    : 'this Battuta\'s extension does not start processes: local connectors cannot start with it';
