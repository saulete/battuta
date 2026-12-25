import { hashOf, definitionOf } from './connector-support.ts';
import { FileSchema as ConnectorsFile } from './connector-schema.ts';
import type { KeyAgainView } from '../shared/api.ts';

/**
 * Where each saved key goes, read from the files a restore replaces (spec 4 «Copias de seguridad»).
 * A restore brings the connections back and leaves the keys that are here, so a connection that would
 * take its key anywhere but where it went right before keeps it held until it is typed again
 * (system/held-keys.ts). One that did not exist here, or that no longer does, is held too: nobody
 * knows where its key was for.
 *
 * Not here, because their destination does not come from a copy: the Claude key (Anthropic's address)
 * and the copies' password (never sent).
 */

/** The files that say where a key goes. */
export const KEY_FILES = ['providers.json', 'mail.json', 'connectors-v2.json', 'settings.json', 'access.json'] as const;
/** Each file's text; null when it is not there. */
export type KeyFiles = Record<string, string | null>;

/** `scopes`: the secret names held, each with every name under it (`mail.x` and `mail.x.oauth`). `again`: what to tell the person. */
export interface MovedKeys { scopes: string[]; again: KeyAgainView[] }
export interface KeyRules { files: readonly string[]; moved(before: KeyFiles, after: KeyFiles): MovedKeys }

/**
 * `to`: every place its key goes. `said`: what the person is told, for a connection that uses a key.
 * `twice`: more than one connection has its name, so which one takes the key is not known.
 */
interface Destination { to: string[]; said?: Pick<KeyAgainView, 'kind' | 'name'>; twice?: true }
type Destinations = Map<string, Destination>;
/** Connections by their key's name, never one hidden by another of the same name. */
function byName(all: [string, Destination][]): Destinations {
  const out: Destinations = new Map();
  for (const [name, d] of all) {
    const other = out.get(name);
    const said = other?.said ?? d.said;
    out.set(name, other ? { to: [...other.to, ...d.to], ...(said ? { said } : {}), twice: true } : d);
  }
  return out;
}
type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {});
const list = (v: unknown): Obj[] => {
  if (!Array.isArray(v)) throw new Error('not a list');
  return v.map(obj);
};
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A provider's key belongs to its origin, as when it is edited in Ajustes. */
const originOf = (url: string): string => { try { return new URL(url).origin; } catch { return url; } };
const server = (v: unknown): unknown => { const s = obj(v); return v === undefined ? null : [s.host, s.port, s.tls]; };

/** One reader per file: what it holds, by secret name. It throws on a file it does not understand. */
const READ: Record<(typeof KEY_FILES)[number], { prefix: string; read(file: Obj): Destinations }> = {
  'providers.json': {
    prefix: 'provider',
    read: (f) => byName(list(f.providers).map((p) => [`provider.${text(p.id)}`, {
      to: [hashOf([p.preset, originOf(text(p.baseUrl))])],
      ...(p.keyHint ? { said: { kind: 'provider', name: text(p.name) } } : {}),
    }])),
  },
  'mail.json': {
    prefix: 'mail',
    read: (f) => byName(list(f.accounts).map((a) => {
      const o = obj(a.oauth);
      return [`mail.${text(a.id)}`, {
        to: [hashOf([a.user, server(a.imap), server(a.smtp), server(a.pop), a.oauth === undefined ? null : [o.provider, o.clientId, o.tenant]])],
        said: { kind: 'mail', name: text(a.name) },
      }];
    })),
  },
  'connectors-v2.json': {
    prefix: 'connector',
    // Read as the connectors read it: a field a version did not write yet has its default.
    read: (f) => byName(ConnectorsFile.parse(f).connectors.map((c) => [`connector.${c.name}`, {
      // An enclosed connector without network takes its key nowhere: letting it out is another destination.
      to: [hashOf([definitionOf(c), c.enclosed, c.enclosedNetwork])],
      ...(c.auth !== 'none' || c.secretFields.length || c.env.length || c.headers.length ? { said: { kind: 'connector', name: c.label ?? c.name } } : {}),
    }])),
  },
  'settings.json': {
    prefix: 'tracing',
    read: (f) => {
      const t = obj(f.tracing);
      return new Map(text(t.url) ? [['tracing.headers', { to: [text(t.url)], ...(t.on === true ? { said: { kind: 'tracing', name: '' } } : {}) }]] : []);
    },
  },
  'access.json': {
    prefix: 'page-source',
    // A page's key is named by its sources' approvals: a web one's name carries its address already; a
    // program's goes to every program approved with it.
    read: (f) => {
      const out: Destinations = new Map();
      for (const g of list(f.grants)) {
        if (g.decision !== 'yes' || !Array.isArray(g.keys)) continue;
        const s = obj(g.subject);
        const to = s.kind === 'page-source-script' ? hashOf([s.id, s.tool, g.project, g.fingerprint]) : 'its own address';
        for (const at of g.keys.map(text)) {
          const one = out.get(at) ?? { to: [], said: { kind: 'page', name: at.split('.')[1] ?? at } };
          one.to.push(to);
          out.set(at, one);
        }
      }
      return out;
    },
  },
};

/** Null: the file is there and says nothing that can be trusted. */
function read(file: keyof typeof READ, content: string | null): Destinations | null {
  if (content === null) return new Map();
  try { return READ[file].read(obj(JSON.parse(content))); } catch { return null; }
}

export function movedKeys(before: KeyFiles, after: KeyFiles): MovedKeys {
  const scopes = new Set<string>();
  const again: KeyAgainView[] = [];
  for (const file of KEY_FILES) {
    if ((before[file] ?? null) === (after[file] ?? null)) continue;
    const was = read(file, before[file] ?? null);
    const is = read(file, after[file] ?? null);
    // One of the two cannot be read: no key of its kind has a known destination.
    if (!was || !is) scopes.add(READ[file].prefix);
    for (const [scope, d] of is ?? []) {
      const old = was?.get(scope);
      if (old && !old.twice && !d.twice && d.to.every((x) => old.to.includes(x))) continue;
      scopes.add(scope);
      const said = d.said ?? old?.said;
      if (said) again.push({ scope, ...said, why: old ? 'changed' : 'new' });
    }
    for (const scope of was?.keys() ?? []) if (!is?.has(scope)) scopes.add(scope);
  }
  return { scopes: [...scopes], again };
}

export const KEY_RULES: KeyRules = { files: KEY_FILES, moved: movedKeys };
