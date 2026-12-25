import type { CatalogEntry } from '../mcp/catalog.ts';

/**
 * What the connector routes send the page (and what a preview of another assistant's file sends):
 * the page's types, so it never reaches into the core or the system layer for them. Nothing here
 * carries a value: a key is only said to be kept, and an imported definition lists the names of its
 * environment variables and headers.
 */
export interface ConnectorToolView {
  name: string;
  description: string;
  parameters: string;
  /** It only reads: its connector says so, or the person marked it. */
  readOnly: boolean;
  /**
   * Only on a tool whose connector does not say whether it only reads: whether the person marked it
   * «Solo lectura» (`changed`: they did, and the tool is no longer the one they marked, so it asks),
   * and the print their click sends back.
   */
  mark?: { state: 'none' | 'on' | 'changed'; print: string };
  decision: 'yes' | 'ask' | 'no';
  approved: boolean;
  /**
   * Its «Permitir siempre» rules that answer it now, each with the order's id («Quitar regla») and the
   * project it is bound to (empty: every project). Never anything secret.
   */
  always?: { id: string; project: string }[];
}

/** The groups of the connector catalogue, in the order the screen shows them. */
/** A connector's name, as Battuta gives and takes it. */
export const CONNECTOR_NAME = /^[a-z][a-z0-9-]{0,40}$/;

export const CATALOG_CATEGORIES = ['work', 'dev', 'data', 'payments', 'design', 'search', 'files'] as const;
export type CatalogCategory = typeof CATALOG_CATEGORIES[number];

/**
 * Why a connector does not work, as a code the screen says in plain words with its way out: sign in,
 * put a key, check the command or the address, accept the new version, or just try again.
 */
export const CONNECTOR_PROBLEMS = ['needs-sign-in', 'needs-key', 'bad-key', 'unreachable', 'not-found', 'bad-address', 'update', 'enclosed', 'unavailable', 'failed'] as const;
export type ConnectorProblemCode = typeof CONNECTOR_PROBLEMS[number];

export interface ConnectorProblem {
  code: ConnectorProblemCode;
  /** When it was seen (ms); absent when the view works it out without starting anything. */
  at?: number;
  /** The raw message, for a folded «Detalles»: never the main text, never a key. */
  detail?: string;
}

export interface ConnectorView {
  name: string;
  /** The name the person gave it on screen, when they gave one. */
  label?: string;
  /** Its last problem, kept until it works again. */
  problem?: ConnectorProblem;
  /** Where it is on: every project (except `off`), or only `projects`. Absent for a project's own. */
  scope?: { all: boolean; projects: string[]; off: string[] };
  kind: 'local' | 'remote';
  source: 'added' | 'catalog' | 'project';
  /** What starts or where it goes: the screen shows it before anything is approved. */
  command?: string[];
  url?: string;
  version?: string;
  catalog?: string;
  auth: 'none' | 'oauth' | 'key';
  /** An OAuth connector with a refresh token kept. */
  signedIn?: boolean;
  /** An OAuth connector that has to be signed in before its tools can run. */
  needsSignIn?: boolean;
  /** Whether a sign-in can save its result here (`BATTUTA_SECRETS=env` cannot, nor an old extension). */
  canSignIn?: boolean;
  canSignInReason?: 'extension-old' | 'env-only';
  /** The catalogue brings a new version: it is offered until the person accepts it. */
  update?: { version: string };
  /** Its catalogue key fields, and whether a value is kept for each (never the value). */
  keys?: { field: string; set: boolean }[];
  /** Where its key travels, for the screen: the header and the prefix in use, never the value. */
  key?: { header: string; prefix: string };
  /** «Encerrada»: kept to a folder, and its network all or nothing. */
  enclosed: boolean;
  enclosedNetwork: boolean;
  /** Null when no project was asked for. */
  onInProject: boolean | null;
  mode: 'ask' | 'all' | 'choose';
  running: boolean;
  tools: ConnectorToolView[];
  file?: string;
  fingerprint?: string;
  approved?: boolean;
  ignored?: { name: string; reason: string }[];
  error?: string;
}

/** What `POST /api/connectors/:name/edit` changes: only what is given. */
export interface ConnectorEdit {
  /** The name on screen; empty goes back to its own. */
  label?: string;
  url?: string;
  command?: string[];
  /** How it enters (a remote not from the catalogue). `key` needs `key` unless one is kept. */
  auth?: 'none' | 'oauth' | 'key';
  key?: { header?: string; prefix?: string; value: string };
  /** On in every project; each project can turn it off again with its switch. */
  global?: true;
  /** Off in every project, keeping its definition, its keys and its permissions. */
  off?: true;
  /** Where it is on, as it was: «Deshacer» of a change of where it is on. */
  scope?: { all: boolean; projects: string[]; off: string[] };
}

export interface ConnectorsView {
  catalog: readonly CatalogEntry[];
  connectors: ConnectorView[];
  /** What this system covers for «Encerrada», checked at start with a real run. */
  enclosure: { available: boolean; kind?: string; reason?: string; coverage?: { reads: boolean; writes: boolean; network: boolean } };
  /** Project definitions left out, and why (a key, a remote address, a name already taken). */
  ignored?: { name: string; reason: string }[];
  local?: 'extension-old' | 'extension-no-launcher';
}

/** The other assistant's configurations Battuta can read, on request. */
export type ConnectorImportSource = 'claude-code' | 'opencode';

export interface ConnectorImportCandidate {
  /** The name Battuta will use, normalized and unique in this preview. */
  name: string;
  /** The name in the other assistant's file. */
  sourceName: string;
  kind: 'local' | 'remote';
  command?: string[];
  url?: string;
  /** Names only: the values stay out of the preview. */
  env: string[];
  headers: string[];
  scope: 'global' | { project: string };
  /** Why it cannot be brought, when it cannot. */
  problem?: 'key-argument' | 'key-url' | 'unsafe-url' | 'no-command' | 'both' | 'disabled' | 'env-reference';
  /** What the person saw: the import must send it back and match, or it is refused as changed. */
  fingerprint: string;
}

export interface ConnectorImportPreview {
  source: ConnectorImportSource;
  /** The first file that was read, or null when none is there. */
  file: string | null;
  connectors: ConnectorImportCandidate[];
  ignored: { name: string; reason: string }[];
}
