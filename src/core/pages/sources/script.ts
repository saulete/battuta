import { resolve, sep } from 'node:path';
import { canonical } from '../../../system/fsinfo.ts';
import { filesNamed, type NamedFiles } from '../../program-code.ts';
import { SECRET_REF, SOURCE_LIMITS, fillDates, scriptSecretsOf, type SourceDecl } from '../../../shared/pages/sources/index.ts';
import type { SourceData } from '../../../shared/pages/types.ts';
import { answered, approvedBy, earlierPrint, namedOf, printOf, short, type Approvals, type Approved, type Called, type CalledError, type Need, type Where } from './calls.ts';
import { programAt } from './program.ts';

/**
 * A program of the project read into a page's rows (spec 6, «Páginas»): Battuta runs its command
 * itself, no shell, in the page's folder, with the environment a routine's script gets, and what it
 * prints (JSON or CSV) is its answer. Up to 60 seconds and the size of a source. The person approves
 * it once on a card that says a program will run here; the approval is bound to the content of each
 * file of the project the command names, to the code around each one that is code (its folder's,
 * system/code-around.ts: what it imports without naming it; outside that folder, as node_modules, is
 * not watched, and the card says so) and to the keys it gets, so a changed program asks again (it
 * runs alone, with no AI, at its hour, so whoever can only write files must not turn a change into a
 * program that runs). When the program is code of the project (program.ts), it is approved by what
 * runs, the command up to that file, with any argument after it: another subcommand or another date
 * asks nothing, since the arguments go to the approved code. The files are read again just before it
 * runs, after its keys: one changed since the approval was checked does not run. Any other command (`sqlite3 db "…"`,
 * `make -f …`, an interpreter with `-c`) is approved exact, every argument in it: its arguments may be
 * what it runs. A session that could run the command itself approves that exact command only. A key
 * goes in `env` by its name only, kept in Battuta's secret store and given to the program in that
 * variable, never written in the recipe, the page or its download.
 */

export type ScriptError = 'no-scripts' | 'no-program' | 'script-failed' | 'missing' | 'forbidden' | 'no-secret' | 'too-big' | 'too-much-code' | 'outside-code' | CalledError;

export interface ScriptCalls {
  /** Runs the command in the page's folder with the person's scripts' environment and `env` on top: what it printed, or why not. */
  run(w: Where, command: string[], env: Record<string, string>, o: { timeoutMs: number; maxBytes: number; signal?: AbortSignal }): Promise<{ ok: true; text: string } | { ok: false; error: 'no-program' | 'failed' | 'timeout' | 'too-big' | 'cancelled'; detail?: string }>;
  /** A key the person keeps for the programs of pages, by its name; null when they keep none. */
  secret(name: string): Promise<string | null>;
}

export type ScriptRead = Called | { ok: false; error: ScriptError; detail?: string };

/** A program runs this long at most; a slow one keeps its last rows. */
export const SCRIPT_TIMEOUT_MS = 60_000;

/** Whether an absolute path is in the session's folder or its project, through its links and in any case (a disk may not tell case apart): there, a `#!` names a file anyone who writes files can change. */
const insideOf = (w: Where) => (abs: string): boolean => {
  const at = [resolve(abs), canonical(abs)].map((x) => x.toLowerCase());
  return [w.cwd, w.projectPath].some((root) => [resolve(root), canonical(root)].some((r) => {
    const base = (r.endsWith(sep) ? r : r + sep).toLowerCase();
    return at.some((x) => x === base.slice(0, -1) || x.startsWith(base));
  }));
};

const formatOf = (s: SourceDecl, text: string): 'json' | 'csv' | 'tsv' => s.rows?.format ?? (/^\s*[[{]/.test(text) ? 'json' : 'csv');

/** The variables its keys go in: part of what a program is approved with. */
const keyVars = (env: Record<string, string> | undefined) =>
  Object.fromEntries(Object.entries(env ?? {}).filter(([, v]) => typeof v === 'string' && new RegExp(SECRET_REF.source).test(v)));

/**
 * What a command is approved as: with any argument after the program of the project (`any`, what runs
 * up to it) or exact (every argument), each with its print. The two kinds never match each other.
 */
function approvalsOf(w: Where, command: string[], named: Pick<NamedFiles, 'files' | 'heads' | 'around'>, env: Record<string, string> | undefined) {
  const { files, heads } = named;
  // The code around the program (always some since a command that names no code watches its folder; kept conditional for a print with none).
  const around = Object.keys(named.around).length ? { around: named.around } : {};
  const at = programAt(command, files, heads, insideOf(w));
  const exact = printOf({ kind: 'script', exact: command, files, ...around, keys: keyVars(env) });
  return { at, exact, print: at < 0 ? exact : printOf({ kind: 'script', any: command.slice(0, at + 1), files, ...around, keys: keyVars(env) }) };
}

type Place = { forbidden: string[]; trashDir: string };
type ScriptNeed = { ok: true; need: Need; command: string[]; program: string } | { ok: false; error: ScriptError; detail?: string };

/** What a program's source needs approved: what runs and the content of the files it names, with the keys it gets. */
export async function scriptNeed(d: ScriptCalls | undefined, place: Place, w: Where, s: SourceDecl, o: { now: number; zone?: string }): Promise<ScriptNeed> {
  if (!d) return { ok: false, error: 'no-scripts' };
  const run = s.run;
  if (!run || !Array.isArray(run.command) || !run.command.length || run.command.some((x) => typeof x !== 'string' || !x)) return { ok: false, error: 'no-program', detail: '' };
  const named = await filesNamed(place.forbidden, place.trashDir, w, run.command);
  if (!named.ok) return named;
  const command = run.command.map((x) => String(fillDates(x, o.now, o.zone)));
  const names = scriptSecretsOf(run);
  const program = named.code?.file ?? run.command[0]!;
  const { at, exact, print } = approvalsOf(w, run.command, named, run.env);
  const keys = names.length ? { keys: names } : {};
  const exactWhat: Approved = { kind: 'script', id: program, tool: short(run.command.join(' '), 190), ...keys };
  const what: Approved = at < 0 ? exactWhat : { kind: 'script', id: program, tool: short(run.command.slice(0, at + 1).join(' '), 190), ...keys };
  return {
    ok: true, command, program,
    need: {
      what, print, command, exact: { what: exactWhat, print: exact },
      shown: async () => {
        const kept = new Map<string, boolean>();
        for (const n of names) kept.set(n, (await d.secret(n)) !== null);
        return {
          ...what, source: namedOf(s), ...(at < 0 ? {} : { anyArgs: true as const }),
          detail: { command, ...(run.env ? { env: run.env } : {}), ...(named.code ? { code: named.code } : {}) },
          secrets: names.map((name) => ({ name, kept: kept.get(name) ?? false })),
        };
      },
      // An earlier approval was of one whole command (its `tool`, cut at 190 characters): it covers
      // this one when that command, with the files as they are now, was approved (its earlier print)
      // and is approved today as this one is: the same program of the project with any argument, or,
      // for any other command, this very command. An exact one never widens.
      covers: async (e) => {
        if (e.print === undefined || e.tool.endsWith('…')) return false;
        const then = e.tool.split(' ');
        const files = await filesNamed(place.forbidden, place.trashDir, w, then);
        if (!files.ok) return false;
        return earlierPrint({ ...s, run: { ...run, command: then } }, files.files) === e.print && approvalsOf(w, then, files, run.env).print === print;
      },
    },
  };
}

/** `raw`: what the program printed, for create_page's `try_source` to show the session. */
export async function readScript(d: ScriptCalls | undefined, a: Approvals | undefined, place: Place, w: Where, s: SourceDecl, o: { zone?: string; now: number; known?: string; signal?: AbortSignal; raw?: (text: string) => void; last?: SourceData }): Promise<ScriptRead> {
  if (!d) return { ok: false, error: 'no-scripts' };
  const needed = await scriptNeed(d, place, w, s, o);
  if (!needed.ok) return needed;
  const run = s.run!;
  const { command, program } = needed;
  const yes = await approvedBy(a, w, needed.need);
  if (yes !== 'ok') return { ok: false, error: yes };
  // The keys, read again: the card may have kept them just now. Only what names one goes in the variables.
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(run.env ?? {})) {
    const m = typeof v === 'string' ? new RegExp(SECRET_REF.source).exec(v) : null;
    if (!m) continue;
    const key = await d.secret(m[1]!);
    if (key === null) return { ok: false, error: 'no-secret', detail: m[1]! };
    env[k] = key;
  }
  // The files as they are now, read again just before it runs: one changed since it was approved
  // (while the card waited, or the keys were read) asks again instead of running.
  const now = await filesNamed(place.forbidden, place.trashDir, w, run.command);
  if (!now.ok || approvalsOf(w, run.command, now, run.env).exact !== needed.need.exact?.print) return { ok: false, error: 'not-approved' };
  const r = await d.run(w, command, env, { timeoutMs: SCRIPT_TIMEOUT_MS, maxBytes: SOURCE_LIMITS.bytes, ...(o.signal ? { signal: o.signal } : {}) });
  if (!r.ok) {
    if (r.error === 'timeout') return { ok: false, error: 'timeout', detail: String(SCRIPT_TIMEOUT_MS / 1000) };
    if (r.error === 'too-big') return { ok: false, error: 'too-big' };
    if (r.error === 'no-program') return { ok: false, error: 'no-program', detail: r.detail ?? run.command[0]! };
    return { ok: false, error: 'script-failed', detail: short(r.error === 'cancelled' ? 'cancelled' : r.detail ?? '') };
  }
  o.raw?.(r.text);
  return answered(r.text, s, { kind: 'script', program }, { ...o, format: formatOf(s, r.text) });
}
