import { createHash } from 'node:crypto';
import type { SourceDecl } from '../../../shared/pages/sources/index.ts';
import type { SourceData, SourceOrigin } from '../../../shared/pages/types.ts';
import { mapRows, type RowsError } from './rows.ts';
import { shellLine } from '../../permissions.ts';
import type { Trusted } from '../../access.ts';

/**
 * What every source that calls out shares (spec 6, «Páginas»): a connector's tool, a web address or a program,
 * read by Battuta itself with no session and no AI. The person approves what it reads, not each call:
 * a connector's tool with any arguments, a web origin's GET with any path (a POST by its whole
 * request), a program of the project by what runs and its content, with any arguments only when they
 * go to code of the project (program.ts; any other command, exact). A page's new sources go on one
 * card (ask.ts). The approval is bound to that
 * print, so a recipe that changes what is read asks again, and how its answer becomes rows is not part
 * of it. Its answer is outside content: rows by the recipe's paths, never instructions. No rows is an
 * answer, never a failure.
 */

/** Where the page lives: its project's connectors and its folder. */
export interface Where { cwd: string; projectPath: string }

/**
 * What the person approves: a connector's tool, a web origin's GET (`GET`) or another method on one
 * path (`POST /path`), or a program (its file, and what runs: `sh scripts/x.sh`). `keys`: the keys it
 * names, which go when the last approval naming them does.
 */
export interface Approved { kind: 'connector' | 'http' | 'script'; id: string; tool: string; keys?: string[] }

/** A source of the page as the card names it: in the recipe's words. */
export interface Named { label: string; says: string; system?: string }

/**
 * What the card shows of one approval: what it reads, every source of the page that reads through it
 * (a program five sources run appears once), then the first one's call folded.
 */
export interface Asked extends Approved {
  sources: Named[];
  /** The call with its dates filled (a connector's arguments; a request's address, headers by name and body; a program's command, variables by name and the start of its file). */
  detail: Record<string, unknown>;
  /** The keys it names, and whether the person already keeps each one (for this origin, or for programs). */
  secrets?: { name: string; kept: boolean }[];
  /** A program of the project approved with any argument: the card says its arguments are the program's to use. */
  anyArgs?: true;
}

/** An approval the person keeps for the same thing (its kind and id, in this project), perhaps under an earlier rule. */
export interface Earlier { id: string; tool: string; print?: string; keys: string[] }

export interface Approvals {
  /** This source's approval, bound to its print: yes, not yet (`ask`), or refused. */
  approval(w: Where, what: Approved, print: string): 'yes' | 'ask' | 'no';
  /** `replaces`: earlier approvals this one takes the place of; they go, and the keys they name pass to it. */
  approve(w: Where, what: Approved, print: string, replaces?: string[]): Promise<void>;
  /** The person's own approvals of the same kind and id in this project, to find one an earlier rule kept. */
  earlier?(w: Where, what: Approved): Earlier[];
  /**
   * The one card a session shows the person for a page's new sources, where one can answer
   * (create_page, try_source): absent when nobody can (opening a page, a routine), where a source not
   * approved is said and its last rows stay.
   */
  card?: (asked: Asked[]) => Promise<'allow' | 'deny' | 'cancelled'>;
  /**
   * The session making the page, when it could run a command itself without asking (bypass, or a
   * «Permitir siempre» rule that covers it, and nothing that would refuse it, such as a project held
   * without the web): that exact command, of a program that names no key, is approved as it is now, with no
   * card, and said in that session's Activity.
   */
  session?: { canRun(command: string[]): Promise<boolean>; approved(asked: Asked): void };
  /**
   * «Confiar en lo que hago en mi ordenador» (spec 6): whether the person lets a source that is not
   * approved be read without their yes. The person's access core answers (`Access.trusted`); absent: never.
   */
  trusted?: (what: Trusted) => boolean;
}

export type CalledError = 'not-approved' | 'denied' | 'timeout';
export type Called =
  | { ok: true; changed: false }
  | { ok: true; changed: true; data: SourceData }
  | { ok: false; error: RowsError; column?: string; keys?: string[]; sample?: string };

/** A call out waits this long; a slow one keeps its last rows. */
export const CALL_TIMEOUT_MS = 30_000;

const canonical = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canonical)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])]))
      : v;

/** The print of what is approved: never a source's name, its sentence or its rows; a key by its name, never its value. */
export const printOf = (what: unknown): string => createHash('sha256').update(JSON.stringify(canonical(what))).digest('hex');

/**
 * The print approvals were bound to before they were by what is read (a source's whole call, request
 * or command): only to recognise one the person kept then, which today's rule may cover.
 */
export function earlierPrint(s: Partial<SourceDecl>, files?: Record<string, string>): string {
  const what = s.kind === 'http' ? { kind: s.kind, request: s.request ?? null, pages: s.pages ?? null }
    : s.kind === 'script' ? { kind: s.kind, run: s.run ?? null, files: files ?? {} }
      : { kind: s.kind, call: s.call ?? null };
  return printOf(what);
}

/**
 * What one source needs approved: what it reads and its print; its part of the card, built only when
 * asked; whether an earlier approval covers it; and, for a program, its command as a session would run it.
 */
export interface Need {
  what: Approved;
  print: string;
  shown: () => Promise<Omit<Asked, 'sources'> & { source: Named }>;
  covers: (e: Earlier) => Promise<boolean>;
  command?: string[];
  /** A connector's tool that reads only by the person's mark and that they set to «Preguntar»: trust never lets it through. */
  asks?: boolean;
  /**
   * A program's approval of its exact command, every argument in it: the only one a session gives
   * with no card (it could run that command, not every other). The same as the need's own when the
   * program is approved exact; another, narrower, when it is approved with any argument.
   */
  exact?: { what: Approved; print: string };
}

/** The card's words of a source. */
export const namedOf = (s: Pick<SourceDecl, 'id' | 'label' | 'says' | 'system'>): Named => ({ label: s.label ?? s.id, says: s.says ?? '', ...(s.system ? { system: s.system } : {}) });

/**
 * An approval the person kept for the same thing that today's rule covers (an earlier rule's, bound
 * to one call): it becomes one approval of today's, in its place and the others it covers, so taking
 * it away in Ajustes takes the program, the tool or the origin away whole.
 */
export async function carriedOver(a: Approvals, w: Where, need: Need): Promise<boolean> {
  const covered: string[] = [];
  for (const e of a.earlier?.(w, need.what) ?? []) if (e.print !== need.print && await need.covers(e).catch(() => false)) covered.push(e.id);
  if (!covered.length) return false;
  await a.approve(w, need.what, need.print, covered);
  return true;
}

/**
 * What trust is asked about a source: a connector's tool reads (one that writes is never a source), a
 * web address by its method, a program by its command in the page's folder; each with the keys it names.
 */
function trustOf(w: Where, need: Need): Trusted {
  const { kind, id, tool } = need.what;
  const keys = !!need.what.keys?.length;
  if (kind === 'connector') return { kind: 'connector-tool', readOnly: !need.asks, said: `${id} · ${tool}` };
  if (kind === 'http') return { kind: 'web', method: tool.split(' ')[0] ?? tool, keys, said: `${id} · ${tool}` };
  return { kind: 'command', command: need.command ? shellLine(need.command) : tool, cwd: w.cwd, roots: [...new Set([w.cwd, w.projectPath])], keys, said: tool };
}

/**
 * A source's approval: its own, or the one of its exact command (a session's, with no card); a `no` of
 * its own wins. Not approved yet, the person's trust may let it through, never written as an approval.
 */
export function approvalOf(a: Approvals, w: Where, need: Need): 'yes' | 'ask' | 'no' {
  const said = a.approval(w, need.what, need.print);
  const own = said !== 'ask' || !need.exact || need.exact.print === need.print ? said
    : a.approval(w, need.exact.what, need.exact.print) === 'yes' ? 'yes' : 'ask';
  return own === 'ask' && a.trusted?.(trustOf(w, need)) ? 'yes' : own;
}

/** The person's yes for this source when it is read: kept (or kept under an earlier rule), or missing. The card was asked before (ask.ts). */
export async function approvedBy(a: Approvals | undefined, w: Where, need: Need): Promise<'ok' | CalledError> {
  if (!a) return 'not-approved';
  const said = approvalOf(a, w, need);
  if (said !== 'ask') return said === 'yes' ? 'ok' : 'denied';
  return (await carriedOver(a, w, need)) ? 'ok' : 'not-approved';
}

export const short = (s: string, n = 400) => (s.length > n ? `${s.slice(0, n)}…` : s);

/**
 * An answer turned into the source's rows. `known`: the hash of the answer read last time, so the
 * same answer makes no new version; `last`: the rows read before, whose columns an empty answer keeps.
 */
export function answered(text: string, s: SourceDecl, origin: Omit<SourceOrigin, 'readAt' | 'sha256'>, o: { now: number; zone?: string; known?: string; last?: SourceData; format?: 'json' | 'csv' | 'tsv' }): Called {
  const hash = createHash('sha256').update(text).digest('hex');
  if (o.known && o.known === hash) return { ok: true, changed: false };
  // No rows is an answer: «sin datos en este periodo», never a failure.
  const rows = mapRows(text, s.rows ?? {}, { format: o.format ?? 'json', ...(o.zone ? { zone: o.zone } : {}), empty: o.last ? 'missing' : 'list', ...(o.last ? { columns: o.last.columns } : {}) });
  if (!rows.ok) { const { ok: _ok, ...p } = rows; return { ok: false, ...p }; }
  return { ok: true, changed: true, data: { origin: { ...origin, readAt: new Date(o.now).toISOString(), sha256: hash }, columns: rows.columns, rows: rows.rows } };
}
