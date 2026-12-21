import type { z } from 'zod';
import type { BattutaTool } from '../../engine/engine.ts';
import type { DataStore, StoreSpaceSpec } from '../data-store.ts';
import type { Ctx, HttpError, octetStream, sendEmpty, sendJson } from '../../server/http.ts';
import type { HeldLimits } from '../../shared/session-limits.ts';
import type { Lang } from '../../shared/i18n/t.ts';
import type { ExportFormat } from '../../shared/export-formats.ts';
import type { ProjectErase } from '../project-erase/index.ts';
import type { IncomingMessage } from 'node:http';
import type { PageData, PageWarning } from '../../shared/pages/types.ts';
import type { PdfDocument, PdfResult } from '../pdf/index.ts';

/**
 * The app contract (docs/spec.md, «Aplicaciones»): an app lives outside the core, in a folder the
 * administrator of the installation names, and declares in one place what it brings. Its manifest
 * (`battuta-app.json`) is read without running any of its code; its server entry is called once with
 * the kit, the only door into the core it gets. Its code runs inside Battuta and its screens with the
 * person's credentials: installing an app is trusting it, as installing an extension is.
 */

export const APP_MANIFEST = 'battuta-app.json';

/** What a manifest says, checked (manifest.ts). */
export interface AppManifest {
  id: string;
  /** The contract it was made for (CONTRACT_VERSION): an app for a newer one does not load. */
  contract: number;
  names: Record<Lang, string>;
  descriptions: Record<Lang, string>;
  /** The icon of its rail entry: one of the core's icons (checked when the page is built). */
  icon: string;
  /** Its module switch: what it needs on, and whether each starting point turns it on. */
  module: { requires: string[]; profiles: { development: boolean; office: boolean } };
  /** Its entries, relative to its folder, each found inside it by its real path. */
  server?: string;
  page?: string;
  /** A folder with `es.json` and `en.json`: its texts, every top-level key starting with its id. */
  messages?: string;
  /**
   * Its page templates (AppPageTemplate): a module exporting `templates` and `texts`, taking nothing
   * from the core but types (it runs on the server, in the page and in the box), and `views`, a module
   * exporting `views` (each template's drawing by its name), taking only `@battuta/app-kit/page` and
   * preact. Both or neither.
   */
  templates?: string;
  views?: string;
  /**
   * The folder of the projects it owns, inside the projects folder (`Casos`, say): a fixed name that
   * never changes with the language. Absent: it owns no projects, and holds none to limits.
   */
  projectsFolder?: string;
}

/** A session of a project the app owns, as its tools and its note see it. */
export interface AppSession {
  id: string;
  projectPath: string;
  cwd: string;
  assistant: string;
  model: string | null;
  provider: string | null;
  planMode: boolean;
  createdAt: number;
}

/** A route of the app: under `/api/<id>/`, for the signed-in person only, gated by its module. */
export interface AppRoute {
  method: 'GET' | 'POST';
  path: string;
  prefix?: boolean;
  param?: RegExp;
  handler(c: Ctx): Promise<void>;
}

/** What the app's server entry returns: each part optional. */
export interface AppServer {
  routes?: AppRoute[];
  /** Battuta's tools for a session of a project it owns (only those sessions get them). */
  tools?(session: AppSession): BattutaTool[];
  /**
   * How far each of its tools reaches from a session held to limits (TOOL_REACH): `inside` or `held`
   * (a held tool keeps the limits itself). A tool not named here is refused to a held session.
   */
  reach?: Record<string, 'inside' | 'held'>;
  /** Its tools that only read or leave something the person decides on: no permission card. */
  freeTools?: string[];
  /** What a session of a project it owns is told at start, in English. */
  note?(session: AppSession): string | null;
  /**
   * The limits of a project it owns (null: none), asked at every launch and tool call, also with its
   * module off: they protect data. Throws when it cannot tell them (its store is down): fail closed.
   */
  limitsOf?(projectPath: string): Promise<HeldLimits | null>;
  /** Called once Battuta is up; a failure leaves the app not ready, and its projects fail closed. */
  start?(): Promise<void>;
  /** When Battuta stops; a failure is logged and does not stop the close. */
  stop?(): Promise<void>;
  /** A session closed or removed. */
  sessionGone?(id: string): void;
  /**
   * What a session of a project it owns did out there, the same for every assistant: each start of
   * its process (to its provider), and once each, a page it fetched, a search, a connector it called.
   */
  activity?(session: AppSession, a: AppActivity): void;
}

/** One thing a session did that left the computer (or its start), as an app hears it. */
export type AppActivity =
  | { kind: 'started'; model: string | null }
  | { kind: 'web-fetched'; url: string }
  | { kind: 'web-searched'; query: string }
  /** `arguments`: what it sent, as JSON, at most 1000 characters. */
  | { kind: 'connector-called'; connector: string; tool: string; arguments: string };

/**
 * The kit: everything the core gives an app's server code, passed to `createApp(kit)`. Its types are
 * imported with `import type` from the core the app is pinned to; nothing else of the core is.
 */
export interface AppKit {
  contract: number;
  id: string;
  person: { id: string; name: string };
  /** `<data>/<id>`: the app's own files, in the backup, out of reach of every session and panel. */
  dataFolder: string;
  /** The person's data store, limited to the app's spaces (`app.<id>.*`); null without one. */
  store: AppStore | null;
  projects: AppProjects;
  /** Tells the page (`app.<id>` event). */
  publish(data: unknown): void;
  /** Its texts in a language (its own keys; the core's too, read only). */
  t(lang: Lang, key: string, vars?: Record<string, string | number>): string;
  /** The language a request of its routes is answered in: the person's, as the core's own routes answer. */
  langOf(req: IncomingMessage): Lang;
  /**
   * What is wrong in a page's recipe, by the same rules `create_page` and the box use (every
   * template Battuta has, its own included): empty when it is a page Battuta draws.
   */
  checkPage(recipe: unknown): PageWarning[];
  /** Whether its module is on now. */
  on(): boolean;
  /** The limits of a project it owns changed: its sessions start again held to them once quiet. */
  limitsChanged(projectPath: string): void;
  now(): number;
  /** The core's zod, for its tools' shapes (one copy for every tool the sessions see). */
  z: typeof z;
  /** Battuta's sessions, only in the projects it owns. */
  sessions: AppSessions;
  /** Entregables, only for the projects it owns. */
  deliverables: AppDeliverables;
  /**
   * Erasing one of its projects for good (src/core/project-erase/), only inside its own projects
   * folder: the core fixes that folder, never the app. Null when it owns no projects folder, and
   * until Battuta can erase (it is there from its start on). Provisional: its shape follows
   * the journal of the first app that used it; one call, `eraseProject(path)`, is the general door once a second app needs it.
   */
  erase(): ProjectErase | null;
  /** A PDF's or an office document's text, by read_document's reader. Rejects with `busy` when too many wait: try later. */
  documentText(name: string, bytes: Uint8Array): Promise<string>;
  /** A Markdown or CSV file as Word or Excel, by «Descargar como…»'s converter. */
  convert(name: string, bytes: Uint8Array, to: ExportFormat): Promise<Uint8Array>;
  /**
   * A document as a PDF file, laid out and written by Battuta (src/core/pdf/): no browser, the same
   * on a computer, a server or a container. Too big: `HttpError(413, 'too-big', { why })`; a picture it
   * cannot read: `HttpError(422, 'image')`.
   */
  pdf(doc: PdfDocument): Promise<PdfResult>;
  /**
   * A page as one HTML file that opens with no network, as Entregables' «Descargar» makes it: its
   * recipe checked by the same rules (`HttpError(400, 'invalid', { at })`), drawn by the page engine
   * written inside (`HttpError(503, 'no-page-engine')` when the page was never built). `data`: what a
   * template that reads a source draws from (a panel's sheet); an app's own templates carry theirs in
   * the recipe. `neutral`: for a file that leaves without the product's mark, the engine's own texts
   * that name it say «el sistema» («the system») instead; the recipe's data stays as written.
   */
  pageFile(recipe: unknown, look: { lang: Lang; theme?: 'light' | 'dark' }, data?: PageData, o?: { neutral?: boolean }): Promise<string>;
  /**
   * The network, as captures need it: an address of this computer or its network is refused, as
   * written and as its name resolves; refused, it rejects with an error whose `code` is `address`.
   */
  fetch(url: string, init?: RequestInit): Promise<Response>;
  /** The person's mail: a draft left for them to send, never sent. */
  mail: AppMail;
  /** What its routes answer with: an `HttpError` thrown becomes `{ error, ...extra }` with its status. */
  http: { HttpError: typeof HttpError; sendJson: typeof sendJson; sendEmpty: typeof sendEmpty; octetStream: typeof octetStream };
}

export interface AppSessions {
  /** A session of a project it owns; null for any other. */
  view(id: string): AppSession | null;
  /**
   * Opens a session in a project it owns, as «Nuevo panel» does (default permissions, told it was
   * opened by Battuta), and sends it `text`. `context`: what the assistant is told after the person's
   * words, which the chat never shows in their bubble. Its id; an `HttpError` when it cannot start.
   */
  start(o: { cwd: string; name: string; text: string; context?: string }): Promise<string>;
}

export interface AppDeliverables {
  /**
   * Keeps a file of a project it owns in Entregables, as show_file keeps one but by no session: by the
   * app (`author`: one of its own names for it, so each keep of the same file is a new version). `off`:
   * Entregables is off and the file is only marked.
   */
  keep(o: { path: string; projectPath: string; caption: string; author?: string }): Promise<'kept' | 'off' | 'failed'>;
  /** The versions Entregables keeps of the files of a project it owns: each file's path, and its copy read. */
  versions(projectPath: string): { path: string; read(max: number): Promise<string | null> }[];
  /** Those files' versions for good, from Entregables and its trash. What could not, as codes. */
  erase(projectPath: string, paths: string[]): Promise<string[]>;
}

export interface AppMail {
  /** The person's accounts it may leave a draft in. Empty with Correo off. */
  accounts(): { id: string; address: string; name: string }[];
  /** A draft in one of them (`account`, or the only one): `HttpError(409, 'mail', { why })` when it cannot. */
  leaveDraft(o: { account?: string; to: string[]; subject: string; text: string }): Promise<{ id: string; account: string }>;
}

/** The data store as an app sees it: only spaces under `app.<id>.`. */
export type AppStore = Pick<DataStore, 'kind' | 'backups' | 'insert' | 'find' | 'count' | 'update' | 'delete' | 'trim' | 'batch' | 'checkpoint'> & {
  open(spec: StoreSpaceSpec): Promise<void>;
};

export interface AppProjects {
  /**
   * Makes a project it owns, without git, in its projects folder: `<projects>/<projectsFolder>/<folder>`.
   * Recorded as its own before the folder is made, so it is never a plain project, not even after a
   * stop in between.
   */
  create(title: string, folder: string): Promise<{ path: string; id: string }>;
  /** The projects it owns, as recorded. */
  owned(): string[];
  /** One of its projects changed (its name, one more or less): the lists are read again and every page told. */
  changed(): void;
}
