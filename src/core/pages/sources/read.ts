import { knownTimeZone } from '../../../shared/pages/check.ts';
import { isObj } from '../../../shared/pages/check.ts';
import { callsOut, dayFirstFor, maxAgeOf, sameDay, sourcesOf, type SourceDecl } from '../../../shared/pages/sources/index.ts';
import type { PageData, SourceData } from '../../../shared/pages/types.ts';
import { readConnector, type ConnectorRead } from './connector.ts';
import { readWeb, type WebRead } from './http.ts';
import { readScript, type ScriptRead } from './script.ts';
import { readFile, type FileRead, type SourceDeps, type SourceError } from './file.ts';
import { askOnce, refusal } from './ask.ts';
import type { Approvals } from './calls.ts';

/**
 * Every source of a page read, each on its own: what changed comes in, what did not stays as it was,
 * and one that cannot be read keeps its last rows and says why. One source failing never stops the
 * others. A source that calls out (a connector) is read again only after its `max_age`, unless the
 * person asks for it now (`force`) or its day has changed; up to four are read at a time. Where a
 * session can ask the person, the page's new sources are asked first, on one card (ask.ts), and then
 * read with no card.
 */

export interface SourceProblem { error: SourceError; sheets?: string[]; column?: string; keys?: string[]; sample?: string; detail?: string }

export interface SourcesRead {
  /** The page's data now: each source's new rows, or its last ones. */
  data: PageData;
  /** Whether any source brought new rows. */
  changed: boolean;
  /** The sources that could not be read, by id. */
  problems: Record<string, SourceProblem>;
}

export interface ReadOptions {
  /** Read every source that calls out now, whatever its age: «Poner al día ahora», a routine. */
  force?: boolean;
  /**
   * When each source that calls out was last asked, by `<page>#<id>`: an answer that had not changed
   * leaves its rows (and their time) as they were, and is not asked again before its `max_age`.
   */
  asked?: Map<string, number>;
  /** The page's own key in `asked`: its path. */
  page?: string;
  signal?: AbortSignal;
  /** What each source that calls out answered, by id: create_page's `try_source` shows it. */
  raw?: (id: string, text: string) => void;
}

/** Sources read at a time: a page of eight does not call eight servers at once. */
const AT_ONCE = 4;

/** The zone a source's instants are read in: its own, the page's, or UTC. */
const zoneOf = (s: SourceDecl, recipe: unknown): string | undefined => {
  const own = typeof s.time_zone === 'string' && knownTimeZone(s.time_zone) ? s.time_zone : undefined;
  const page = isObj(recipe) && typeof recipe.time_zone === 'string' && knownTimeZone(recipe.time_zone) ? recipe.time_zone : undefined;
  return own ?? page;
};

/** Whether a source that calls out is young enough to leave as it is: read or asked within its `max_age`, on this same day. */
function young(s: SourceDecl, last: SourceData | undefined, now: number, today: boolean, o: ReadOptions): boolean {
  if (o.force || !last || !today || last.origin.kind !== s.kind) return false;
  const asked = o.asked?.get(`${o.page ?? ''}#${s.id}`);
  const at = Math.max(Date.parse(last.origin.readAt) || 0, asked ?? 0);
  return now - at < maxAgeOf(s) * 60_000;
}

async function readOne(d: SourceDeps, w: { cwd: string; projectPath: string }, s: SourceDecl, recipe: unknown, last: SourceData | undefined, o: ReadOptions): Promise<FileRead | ConnectorRead | WebRead | ScriptRead | null> {
  const zone = zoneOf(s, recipe);
  const now = d.now();
  // «Today» and «this month» are counted from the day a source was read (PanelQuery.today): on another
  // day the same answer comes in as new, once, so that day moves and yesterday is never called today.
  const today = !!last && sameDay(Date.parse(last.origin.readAt), now, zone);
  if (s.kind === 'file') {
    if (typeof s.file !== 'string') return null;
    // A source whose path or sheet changed in the recipe is read as new, never matched to what was read before.
    const same = last && last.origin.kind === 'file' && last.origin.file === s.file && (s.sheet === undefined || last.origin.sheet === s.sheet);
    // An undecided `05/06/2026` is the 5th of June in Spanish or in Europe: the source's zone, the page's, else this computer's.
    const dayFirst = dayFirstFor(d.lang?.(), zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
    return readFile(d, w, { file: s.file, ...(s.sheet ? { sheet: s.sheet } : {}), ...(s.rows ? { rows: s.rows } : {}), ...(zone ? { zone } : {}), dayFirst }, same && today ? last.origin : undefined);
  }
  if (young(s, last, now, today, o)) return { ok: true, changed: false };
  // The same call answered the same: its rows stay, and it is not asked again before its max_age.
  const same = !!last && last.origin.kind === s.kind && (s.kind !== 'connector' || (last.origin.connector === s.call?.connector && last.origin.tool === s.call?.tool));
  const raw = o.raw;
  const opts = { now, ...(zone ? { zone } : {}), ...(same && today && last.origin.sha256 ? { known: last.origin.sha256 } : {}), ...(o.signal ? { signal: o.signal } : {}), ...(raw ? { raw: (text: string) => raw(s.id, text) } : {}), ...(same ? { last } : {}) };
  const r = s.kind === 'http' ? await readWeb(d.web, d.approvals, w, s, opts)
    : s.kind === 'script' ? await readScript(d.scripts, d.approvals, d, w, s, opts)
      : await readConnector(d.connectors, d.approvals, w, s, opts);
  if (r.ok) o.asked?.set(`${o.page ?? ''}#${s.id}`, now);
  return r;
}

/** The approvals a read uses after the card: what it refused is refused, and nothing asks again. */
function afterCard(a: Approvals, refused: Set<string>): Approvals {
  const { card: _card, session: _session, ...rest } = a;
  return { ...rest, approval: (w, what, print) => (refused.has(refusal({ what, print })) ? 'no' : a.approval(w, what, print)) };
}

export async function readSources(d: SourceDeps, w: { cwd: string; projectPath: string }, recipe: unknown, known: PageData = {}, o: ReadOptions = {}): Promise<SourcesRead> {
  const list = sourcesOf(recipe);
  if (d.approvals && (d.approvals.card || d.approvals.session)) {
    const refused = await askOnce(d, w, recipe, (s) => zoneOf(s, recipe));
    d = { ...d, approvals: afterCard(d.approvals, refused) };
  }
  const reads: (FileRead | ConnectorRead | WebRead | ScriptRead | null)[] = new Array(list.length).fill(null);
  // Files first, one after another (they are this computer's); then the ones that call out, four at a time.
  let next = 0;
  const order = [...list.keys()].sort((a, b) => Number(callsOut(list[a]!)) - Number(callsOut(list[b]!)));
  const worker = async () => {
    while (next < order.length) {
      const i = order[next++]!;
      reads[i] = await readOne(d, w, list[i]!, recipe, known.sources?.[list[i]!.id], o);
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, list.length) }, worker));
  const sources: Record<string, SourceData> = {};
  const problems: Record<string, SourceProblem> = {};
  let changed = false;
  list.forEach((s, i) => {
    const last = known.sources?.[s.id];
    const r = reads[i];
    if (!r) return;
    if (!r.ok) {
      const { ok: _ok, ...p } = r;
      problems[s.id] = p;
      if (last) sources[s.id] = last;
      return;
    }
    if (r.changed) { sources[s.id] = r.data; changed = true; } else if (last) sources[s.id] = last;
  });
  return { data: { sources }, changed, problems };
}
