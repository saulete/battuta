import type { Routine } from './routine-schema.ts';
import type { RoutineCodeView } from '../shared/api.ts';

/**
 * The code a «script» routine runs, as the person approved it (spec 6, «Rutinas»): its print, by the
 * rule of a page's program (program-code.ts `commandPrint`: the files its command names and the code
 * of their folders), with each file's own short print to tell which changed. Bound when the routine is
 * made, when its command really changes or when it becomes a script (the person accepted that
 * proposal; one that keeps the command keeps the approval as it was), when an accepted proposal moves
 * it to another project (a move by hand binds nothing), and checked before each run, in the folder it
 * runs in. A run whose code prints otherwise does not start: it fails with `code-changed`
 * (`code-unapproved` for a routine from before, which has no print yet) and waits in Te toca, where the
 * person approves the code as it is where it runs: the project's folder, or, for a new worktree, what
 * the refused run found there (`codeSeen`), so the next run from the same commit runs. With the owner's
 * «Confiar en lo que hago en mi ordenador» on (its one door, `Access.trusted`), a code that changed or
 * has no print yet does not stop the run: it is bound as it is and the run's log says so.
 */

/** What the rule reads of a command's code in a folder. */
export interface CodeView { print: string; parts?: Record<string, string>; files?: string[]; code?: { file: string; text: string } }
type CodeOf = ((r: Routine, cwd: string) => Promise<CodeView | { error: string }>) | undefined;
/**
 * The rule's ports: how a command's code reads in a folder, and «Confiar en lo que hago en mi
 * ordenador» (spec 6): whether the routine's owner lets its code as it is in `cwd` run without the card
 * (`Access.trusted`, the one door; absent: never).
 */
export interface CodePorts { codeOf?: CodeOf; codeTrusted?: ((r: Routine, cwd: string) => boolean) | undefined }

const bound = (v: CodeView, at: number): NonNullable<Routine['code']> => ({ print: v.print, at, ...(v.parts ? { parts: v.parts } : {}) });

/** The code of a script routine as it is in its project now, to bind it; none when it cannot be read. */
export async function scriptCode(codeOf: CodeOf, r: Routine, at: number): Promise<Routine['code']> {
  const now = r.kind === 'script' && codeOf ? await codeOf(r, r.projectPath).catch(() => null) : null;
  return now && 'print' in now ? bound(now, at) : undefined;
}

/**
 * After a change: bound again to a new command, or when it becomes a script; else as it was. Moved to
 * another project, its code is another folder's: an accepted proposal whose card said «Pasa al proyecto
 * …» (`approve`) binds it there, and so does the owner's trust (`codeTrusted`, asked only when the code
 * there can be watched); a move by hand without either (Ajustes, its «Deshacer», a save without a proposal) binds nothing and forgets the approval,
 * so the first run there asks for the card (`code-unapproved`).
 */
export async function rebound(d: CodePorts, before: Routine, r: Routine, at: number, approve = false): Promise<void> {
  if (r.kind !== 'script') return;
  const moved = before.projectPath !== r.projectPath;
  if (moved && !approve) {
    // Trust is asked only for code that can be watched: its door writes down what it lets pass.
    const now = d.codeTrusted && d.codeOf ? await d.codeOf(r, r.projectPath).catch(() => null) : null;
    delete r.codeSeen;
    if (now && 'print' in now && d.codeTrusted?.(r, r.projectPath)) r.code = bound(now, at);
    else delete r.code;
    return;
  }
  if (!moved && before.kind === 'script' && JSON.stringify(before.command ?? []) === JSON.stringify(r.command ?? [])) return;
  r.code = await scriptCode(d.codeOf, r, at);
  delete r.codeSeen;
}

/**
 * Whether a script routine's run may start in `cwd`: `refused` says why not (its code changed, it has
 * none approved, or it cannot be watched). With the owner's trust on, a changed or unapproved code that
 * can be watched is bound as «Permitir» binds it and runs (`codeTrusted`: its log says so); code that
 * cannot be watched never passes.
 */
export async function codeRefusal(d: CodePorts, r: Routine, cwd: string, at: number): Promise<{ refused?: string; codeTrusted?: true }> {
  if (r.kind !== 'script' || !d.codeOf) return {};
  const now = await d.codeOf(r, cwd).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
  if ('error' in now) return { refused: now.error };
  if (now.print === r.code?.print) return {};
  if (d.codeTrusted?.(r, cwd)) { r.code = bound(now, at); delete r.codeSeen; return { codeTrusted: true }; }
  // Not its project's folder (a new worktree): the card shows, and «Permitir» binds, what this run found.
  if (cwd !== r.projectPath) r.codeSeen = { print: now.print, ...(now.parts ? { parts: now.parts } : {}), files: (now.files ?? []).slice(0, 64), ...(now.code ? { code: { file: now.code.file, text: now.code.text.slice(0, 5000) } } : {}) };
  return { refused: r.code ? 'code-changed' : 'code-unapproved' };
}

/** What the card approves: what the refused run found in its worktree, or the project's code as it is now. */
const toApprove = async (codeOf: CodeOf, r: Routine): Promise<CodeView | { error: string } | null> =>
  r.where === 'worktree' && r.codeSeen ? r.codeSeen : codeOf ? codeOf(r, r.projectPath).catch(() => null) : null;

/** The person approves the code as their card showed it (`print`): bound only if it still prints so, else `changed`. */
export async function approvedCode(codeOf: CodeOf, r: Routine, print: string, at: number): Promise<NonNullable<Routine['code']>> {
  if (r.kind !== 'script') throw new Error('not-found');
  const now = await toApprove(codeOf, r);
  if (!now || !('print' in now) || now.print !== print) throw new Error('changed');
  delete r.codeSeen;
  return bound(now, at);
}

/** The files whose print differs from the approved one's (changed, new or gone), when both kept them. */
function changedParts(was: Record<string, string> | undefined, now: Record<string, string> | undefined): string[] | undefined {
  if (!was || !now) return undefined;
  return [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((k) => was[k] !== now[k]).sort().slice(0, 20);
}

/** The card of a script routine's code: what «Permitir» would bind, and which files changed since its approval. */
export async function codeCard(codeOf: CodeOf, r: Routine): Promise<RoutineCodeView> {
  const now = await toApprove(codeOf, r);
  if (!now) return { error: 'unreadable' };
  if ('error' in now) return now;
  const changed = changedParts(r.code?.parts, now.parts);
  return { print: now.print, files: now.files ?? [], ...(now.code ? { code: now.code } : {}), ...(changed ? { changed } : {}) };
}
