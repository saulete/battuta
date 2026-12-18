import { resolve } from 'node:path';
import { changedFiles, forbiddenRoots, namedFileTime, namedAllowed, inSpans, posixRel, type ScanLimits, type Span } from '../system/changed-files.ts';
import { pathsIn, DEFAULT_LIMITS } from './generated.ts';

/**
 * What a routine's run said and left: when a run ends, the files that appeared or
 * changed in its folder during its window (the changed-files detection) and the paths its log or last
 * message names. Named wins over found: when the run names files it changed, those are what it left,
 * and another program's files of the same minutes stay out. Only metadata is read: a cloud
 * placeholder is never downloaded, and a big folder stops at that detection's limits.
 */

/** Files kept with one run: a run that writes hundreds of files is shown by its first ones. */
export const RUN_FILES_MAX = 20;
/** Lines of a log kept as «lo que dijo», and the length of each. */
const SAID_LINES = 3;
const LINE_MAX = 160;

export interface RunFile { path: string; at: number }
export interface RunLook { files: RunFile[]; partial: boolean }

/**
 * The files a run left in `cwd` (the folder it ran in: the project, or its worktree) between `start`
 * and `end`, as paths relative to `cwd`, newest first. `text` is its log's end or its last message.
 * Nothing older than `start` counts, so another program's file of a moment before stays out.
 */
export async function runResults(o: { cwd: string; start: number; end: number; text: string; limits?: ScanLimits; slackMs?: number; forbidden?: string[] }): Promise<RunLook> {
  const slack = o.slackMs ?? 2000;
  // The slack only after the end (a coarse clock rounds a late write): nothing from before the run
  // started counts, also not the files a worktree's checkout wrote just before (inSpans adds it both sides).
  const spans: Span[] = [[o.start + slack, Math.max(o.start + slack, o.end)]];
  const named = new Map<string, number>();
  const cwd = resolve(o.cwd);
  // Once for the whole look, the named paths and the walk.
  const forbidden = await forbiddenRoots(o.forbidden ?? []);
  for (const p of pathsIn(o.text)) {
    const abs = resolve(cwd, p);
    // The walk's rules hold for what is named too: no hidden folders, noise or forbidden roots.
    if (!(await namedAllowed(abs, cwd, forbidden))) continue;
    const at = await namedFileTime(abs, o.cwd);
    if (at !== null && inSpans(at, spans, slack)) named.set(abs, at);
  }
  const pick = (m: Iterable<[string, number]>) => [...m].map(([abs, at]) => ({ path: posixRel(abs, o.cwd), at })).sort((a, b) => b.at - a.at).slice(0, RUN_FILES_MAX);
  // What it names is what it left: no walk needed, and nothing is missing.
  if (named.size) return { files: pick(named), partial: false };
  const walk = await changedFiles(o.cwd, spans, { limits: o.limits ?? DEFAULT_LIMITS, slackMs: slack, forbidden }).catch(() => ({ files: [], partial: false }));
  return { files: pick(walk.files.map((f) => [f.abs, f.at] as [string, number])), partial: walk.partial };
}

/** «Lo que dijo» a script: the last lines of its log, each short; nothing if it printed nothing. */
export function saidOf(lines: string[]): string | undefined {
  const last = lines.map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-SAID_LINES).map((l) => (l.length > LINE_MAX ? `${l.slice(0, LINE_MAX - 1)}…` : l));
  return last.length ? last.join('\n') : undefined;
}

/** «Lo que dijo» a run with AI: its last message, short. */
export const SAID_MAX = 500;
export const shortSaid = (text: string | null | undefined): string | undefined => {
  const t = text?.trim();
  if (!t) return undefined;
  return t.length > SAID_MAX ? `${t.slice(0, SAID_MAX - 1)}…` : t;
};
