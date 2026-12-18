import { signal } from '@preact/signals';
import { CONNECTOR_PROBLEMS, type ConnectorProblemCode, type ConnectorView, type ConnectorsView } from '../../src/shared/connectors.ts';
import { catalogKey, type Key } from '../../src/shared/i18n/t.ts';
import { ApiError } from './api.ts';
import { fieldsOf } from './builder/server-fields.ts';
import { t } from './store.ts';

/**
 * Something changed in the connectors (this page or another one, or an account came back): the
 * screens that show them read again. The event carries the whole view, but a project's switch needs
 * the same view asked with that project, so the page asks again instead of keeping one.
 */
export const connectorsTick = signal(0);

/** What a connector is called on screen: the person's name for it, the catalogue's, or its id. */
export function connectorName(c: ConnectorView, view: ConnectorsView): string {
  if (c.label) return c.label;
  const entry = c.catalog ? view.catalog.find((x) => x.id === c.catalog) : undefined;
  return entry ? t.value(catalogKey(entry.nameKey)) : c.name;
}

/**
 * The problem the screen says for a connector, or null. A sign-in and a new version have their own
 * banner and chip already (`needsSignIn`, `update`): the same problem is not said twice.
 */
export function connectorTrouble(c: ConnectorView): ConnectorProblemCode | null {
  const code = c.problem?.code;
  if (!code) return null;
  if (code === 'needs-sign-in' && (c.needsSignIn || c.signedIn)) return null;
  if (code === 'update' && c.update) return null;
  return code;
}

/** Its plain words: a title and what to do. */
export function troubleText(code: ConnectorProblemCode): { title: string; body: string } {
  return { title: t.value(`connectors.trouble.${code}.title` as Key), body: t.value(`connectors.trouble.${code}.body` as Key) };
}

/**
 * The way out of a problem: sign in, put the key, check the command or the address (only with the
 * development tools: they are technical), accept the version, or try again.
 */
export function troubleAction(code: ConnectorProblemCode, technical: boolean): 'sign-in' | 'key' | 'edit' | 'update' | 'retry' {
  if (code === 'needs-sign-in') return 'sign-in';
  if (code === 'needs-key' || code === 'bad-key') return 'key';
  if ((code === 'not-found' || code === 'bad-address') && technical) return 'edit';
  if (code === 'update') return 'update';
  return 'retry';
}

/** Where it is on, in words; project folders by their last name. */
export function scopeText(c: ConnectorView): string {
  const tr = t.value;
  const s = c.scope;
  if (!s) return '';
  const names = (list: string[]) => list.map((p) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p).join(', ');
  if (s.all) return s.off.length ? tr('connectors.whereAllBut', { list: names(s.off) }) : tr('connectors.whereAll');
  return s.projects.length ? tr('connectors.whereOnly', { list: names(s.projects) }) : tr('connectors.whereNone');
}

/**
 * One line of what it does, the same for everyone: the catalogue's description, or what kind it is.
 * A local command and a server's address are technical and stay in the detail; the list never says
 * either (and never the word MCP).
 */
export function connectorWhat(c: ConnectorView, view: ConnectorsView): string {
  const entry = c.catalog ? view.catalog.find((x) => x.id === c.catalog) : undefined;
  if (entry) return t.value(catalogKey(entry.descriptionKey));
  if (c.source === 'project') return t.value('connectors.whatProject');
  return t.value(c.kind === 'remote' ? 'connectors.whatRemote' : 'connectors.whatLocal');
}

/** A command as a person reads it: a value with spaces or quotes goes quoted, one argument per line. */
export function commandLine(command: readonly string[]): string {
  return command.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : JSON.stringify(a))).join(' ');
}

/**
 * A command typed as one line, for «Orden local»: spaces split arguments, single or double quotes
 * keep them, and a backslash escapes the next character. A JSON array of strings is taken too (what
 * another assistant's file looks like); anything else that starts with `[` is refused.
 */
export function parseCommandLine(text: string): string[] | null {
  const s = text.trim();
  if (!s) return null;
  if (s.startsWith('[')) {
    try {
      const v: unknown = JSON.parse(s);
      return Array.isArray(v) && v.length && v.every((x) => typeof x === 'string' && x.length > 0) ? v : null;
    } catch { return null; }
  }
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let started = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < s.length) { cur += s[++i]; started = true; }
      else { cur += ch; started = true; }
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue; }
    if (/\s/.test(ch)) { if (started) { out.push(cur); cur = ''; started = false; } continue; }
    if (ch === '\\' && i + 1 < s.length) { cur += s[++i]; started = true; continue; }
    cur += ch;
    started = true;
  }
  if (quote) return null;
  if (started) out.push(cur);
  return out.length ? out : null;
}

/** What the server's refusal means in this language; the message itself when it is not a known one. */
export function connectorWhy(message: string): string {
  const tr = t.value;
  if ((CONNECTOR_PROBLEMS as readonly string[]).includes(message)) return troubleText(message as ConnectorProblemCode).title;
  const known: [RegExp, Key][] = [
    [/^already there$/i, 'connectors.why.already'],
    [/^bad name$/i, 'connectors.why.badName'],
    [/^bad command$/i, 'connectors.why.badCommand'],
    [/^bad url$/i, 'connectors.why.badUrl'],
    [/^that address is in a private network$/i, 'connectors.why.private'],
    [/a key never goes in an argument/i, 'connectors.why.keyArgument'],
    [/a key never goes in the url/i, 'connectors.why.keyUrl'],
    [/^missing/i, 'connectors.why.missing'],
    [/no secret store here/i, 'connectors.why.noSecrets'],
    [/BATTUTA_SECRETS=env/i, 'connectors.why.envOnly'],
    [/that folder is Battuta's/i, 'connectors.why.dataFolder'],
    [/that folder contains Battuta's data/i, 'connectors.why.containsData'],
    [/^that folder is forbidden$/i, 'connectors.why.forbidden'],
    [/^the folder must be absolute$/i, 'connectors.why.absolute'],
    [/^no such catalogue entry$/i, 'connectors.why.noCatalog'],
    [/^no such connector$/i, 'connectors.why.noConnector'],
    [/^no-such-source$/i, 'connectors.why.noSource'],
    [/^bad-folder$/i, 'connectors.why.absolute'],
    [/does not cover.*Encerrada/i, 'connectors.why.enclosure'],
    [/local connectors are not available/i, 'connectors.why.localUnavailable'],
    [/not one the secret store can keep/i, 'connectors.why.badSecret'],
    [/^changed$/i, 'connectors.why.changed'],
    [/^bad label$/i, 'connectors.why.badLabel'],
    [/^bad key$/i, 'connectors.why.badKey'],
    [/is not a header name$|is not a header a key goes in$/i, 'connectors.why.badHeader'],
    [/keeps its (address|command)|way in comes from its catalogue/i, 'connectors.why.catalogKeeps'],
  ];
  const hit = known.find(([re]) => re.test(message));
  return hit ? tr(hit[1]) : message || tr('connectors.failed');
}

/** The whole refusal, with the status's own words when it has none. */
export function connectorError(e: unknown): string {
  if (e instanceof ApiError) return connectorWhy(e.message);
  return e instanceof Error && e.message ? connectorWhy(e.message) : t.value('connectors.failed');
}

/** A failure that names fields the screen can mark: its footer leaves the message to them. */
export const hasFieldErrors = (e: unknown): boolean => fieldsOf(e).length > 0;

/** What the system covers for «Encerrada», in the screen's words. */
export function coverageText(view: ConnectorsView): string {
  const c = view.enclosure.coverage;
  if (!view.enclosure.available || !c) return t.value('connectors.coverage.none');
  const parts: string[] = [];
  if (c.reads) parts.push(t.value('connectors.coverage.reads'));
  if (c.writes) parts.push(t.value('connectors.coverage.writes'));
  if (c.network) parts.push(t.value('connectors.coverage.network'));
  return parts.length ? parts.join(', ') : t.value('connectors.coverage.none');
}

/** Why «Encerrada» is not offered here; the reason itself when it is not a known one. */
export function enclosureWhy(view: ConnectorsView): string {
  const tr = t.value;
  const reason = view.enclosure.reason ?? '';
  if (reason === 'not-covered' || reason === '') return tr('connectors.enclosureWhy.not-covered');
  if (reason === 'nested-sandbox') return tr('connectors.enclosureWhy.nested-sandbox');
  if (reason === 'failed') return tr('connectors.enclosureWhy.failed');
  return reason;
}

/** Why an account cannot be saved here. */
export function signInWhy(c: ConnectorView): string {
  return t.value(c.canSignInReason === 'extension-old' ? 'connectors.signInWhy.extension-old' : 'connectors.signInWhy.env-only');
}

/**
 * What needs the person first: a sign-in or a problem, then a new version, then an unapproved project
 * definition; the rest by name. A stable order, so a list that changes does not jump.
 */
export function connectorRank(c: ConnectorView, view: ConnectorsView): number {
  if (c.needsSignIn || connectorTrouble(c)) return 0;
  if (c.update) return 1;
  if (c.source === 'project' && c.approved === false) return 2;
  return 3;
}

export const sortConnectors = (list: readonly ConnectorView[], view: ConnectorsView): ConnectorView[] =>
  [...list].sort((a, b) => connectorRank(a, view) - connectorRank(b, view) || connectorName(a, view).localeCompare(connectorName(b, view)));
