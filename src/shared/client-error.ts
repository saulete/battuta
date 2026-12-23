import { redactSecrets } from './startup.ts';

/**
 * A page error reported to the server's log (spec 4): only what tells where the page broke. Never a
 * chat's text, a file's path, an address with its query or anything shaped like a key: what is sent
 * is scrubbed in the page, and scrubbed and cut again in the server.
 */
export interface ClientErrorReport {
  message: string;
  stack?: string;
  /** The screen it broke on: its route name only, never its id or address. */
  screen: string;
  /** The page build the tab runs (AppState.page when it loaded): an old tab says so. */
  page?: string | null;
  /** Where it was caught. */
  source: 'boundary' | 'error' | 'rejection';
  at: number;
}

export const CLIENT_ERROR_MESSAGE_MAX = 500;
export const CLIENT_ERROR_STACK_MAX = 4000;
/** The screens a report may name; anything else is `other`. Same names as the page's routes. */
export const CLIENT_ERROR_SCREENS = ['your-turn', 'running', 'projects', 'project', 'routines', 'deliverables', 'library', 'recipes', 'new', 'search', 'settings', 'status', 'session', 'outside', 'usage', 'other'] as const;

/**
 * A text of a report with nothing of the person's: addresses lose their origin, query and hash (the
 * page's own script files stay by name); absolute paths outside the page, file:// addresses, long
 * quoted text (a parse error may quote a chat), long runs of letters and digits (ids, keys, hashes)
 * and the key shapes redactSecrets knows are hidden; then it is cut to `max`.
 */
export function scrubClientText(text: string, max: number): string {
  const out = String(text)
    .replace(/\bfile:\/\/[^\s)'"]*/g, '[ruta]')
    // An address: only its path stays (the page's script, «/app-XXXX.js:12:3»), without query or hash.
    .replace(/\bhttps?:\/\/[^\s/)'"]+(\/[^\s?#)'"]*)?(?:[?#][^\s)'"]*)?/g, (_m, path: string | undefined) => path ?? '')
    // A system path: the person's folders, temporary ones, a Windows drive.
    .replace(/(?:\b[A-Za-z]:\\|\/(?:Users|home|var|private|tmp|Volumes|mnt|root|opt|etc|srv|data|run|media)\/)[^\s:)'"]*/g, '[ruta]')
    .replace(/"[^"\n]{24,}"/g, '"…"')
    .replace(/'[^'\n]{24,}'/g, "'…'")
    .replace(/`[^`\n]{24,}`/g, '`…`')
    .replace(/[A-Za-z0-9_+/=-]{32,}/g, '…');
  const redacted = redactSecrets(out);
  return redacted.length > max ? `${redacted.slice(0, max - 1)}…` : redacted;
}

/** The screen as a report may name it: a known route name, or `other`. */
export const clientScreen = (s: unknown): string =>
  typeof s === 'string' && (CLIENT_ERROR_SCREENS as readonly string[]).includes(s) ? s : 'other';

/** A whole report made safe to send and to log: every text scrubbed and cut. */
export function scrubClientReport(r: { message?: unknown; stack?: unknown; screen?: unknown; page?: unknown; source?: unknown; at?: unknown }): ClientErrorReport {
  const source = r.source === 'boundary' || r.source === 'rejection' ? r.source : 'error';
  const stack = typeof r.stack === 'string' && r.stack ? scrubClientText(r.stack, CLIENT_ERROR_STACK_MAX) : undefined;
  const page = typeof r.page === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(r.page) ? r.page : null;
  return {
    message: scrubClientText(typeof r.message === 'string' ? r.message : 'error', CLIENT_ERROR_MESSAGE_MAX),
    ...(stack ? { stack } : {}),
    screen: clientScreen(r.screen),
    page,
    source,
    at: typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : 0,
  };
}
