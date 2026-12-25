/**
 * «Vienes de» (4C), only the address's part: the origin of a session as it goes in `?from=` and as
 * it is read back. It has no imports so that both the page's store and the screens can read it
 * without a cycle: the rest of the origin (its section and its way back) needs the page's state and
 * lives in `session-origin.ts`.
 */
export type SessionOrigin =
  /** A list of the Bandeja (Te toca): not a section outside it, but its own list beside. */
  | { kind: 'inbox'; projectId?: string }
  /** «Todas las sesiones» (`#/sessions/all`): a page of Sesiones, whose column stays beside the session. */
  | { kind: 'sessions' }
  | { kind: 'routines'; key: string }
  /** «Nuevo flujo»: a session that writes a flow, with its drawing beside the chat. */
  | { kind: 'flows' }
  | { kind: 'recipes'; name: string }
  | { kind: 'library'; name: string }
  | { kind: 'deliverables'; id: string }
  | { kind: 'project'; id: string };

/** An origin as it goes in the address, after `from=`: `routines:r-a`. */
export const originParam = (o: SessionOrigin): string => {
  switch (o.kind) {
    case 'inbox': return o.projectId ? `inbox:${o.projectId}` : 'inbox';
    case 'sessions': return 'sessions';
    // A section with no piece (the piece does not exist yet, «✦ Nueva …»): its section alone.
    case 'routines': return o.key ? `routines:${o.key}` : 'routines';
    case 'flows': return 'flows';
    case 'recipes': return o.name ? `recipes:${o.name}` : 'recipes';
    case 'library': return o.name ? `library:${o.name}` : 'library';
    case 'deliverables': return `deliverables:${o.id}`;
    case 'project': return `project:${o.id}`;
  }
};

const KINDS = new Set<SessionOrigin['kind']>(['routines', 'recipes', 'library', 'deliverables', 'project']);
/** A piece's id or name never needs to be longer; a longer value is not one of ours. */
const MAX_VALUE = 512;

/**
 * Reads `?from=`. Anything unknown or malformed (a kind that is not ours, no value, a 5 kB string)
 * is no origin, as if it were not there.
 */
export function parseOrigin(raw: string | null | undefined): SessionOrigin | null {
  if (!raw || raw.length > MAX_VALUE + 16) return null;
  if (raw === 'inbox') return { kind: 'inbox' };
  if (raw === 'sessions') return { kind: 'sessions' };
  // A section with no piece: «‹ Skills» goes to Skills, without a name in the address.
  if (raw === 'library') return { kind: 'library', name: '' };
  if (raw === 'routines') return { kind: 'routines', key: '' };
  if (raw === 'flows') return { kind: 'flows' };
  if (raw === 'recipes') return { kind: 'recipes', name: '' };
  const at = raw.indexOf(':');
  if (at <= 0) return null;
  const kind = raw.slice(0, at) as SessionOrigin['kind'];
  const value = raw.slice(at + 1);
  // The Bandeja names the project it is filtered by, never a piece.
  if (kind === 'inbox') return value && value.length <= MAX_VALUE && !/[\u0000-\u001f\u007f]/.test(value) ? { kind, projectId: value } : null;
  if (!KINDS.has(kind) || !value || value.length > MAX_VALUE || /[\u0000-\u001f\u007f]/.test(value)) return null;
  switch (kind) {
    case 'routines': return { kind, key: value };
    case 'recipes': return { kind, name: value };
    case 'library': return { kind, name: value };
    case 'deliverables': return { kind, id: value };
    case 'project': return { kind, id: value };
    // «flows» and «sessions» have no piece: only the bare word above.
    case 'flows':
    case 'sessions': return null;
  }
}
