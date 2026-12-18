import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { Files, FilesError } from '../system/files.ts';
import { canonical, danglingLink, foldCase, realSpelling, withinFolded } from '../system/fsinfo.ts';
import { realOrNull } from '../system/worktree-marker.ts';
import type { ToolCallView } from '../shared/events.ts';
import { readOnlyCommand } from './read-only-command.ts';

/**
 * «Aceptar ediciones» for an assistant whose tool kinds Battuta does not set itself (an ACP agent,
 * spec 5): an `edit` passes without asking only if every file it names is inside the session's
 * folder by the same checks as show_file and Ficheros (symlinks resolved, also for a file that does not
 * exist yet), none is git's folder, an assistant's own configuration or a forbidden place, and it runs
 * no command. A terminal command passes only when it plainly reads inside the folder
 * (read-only-command.ts) and names no assistant's configuration. Whatever does not fit asks. The
 * answer is a yes to what the agent describes: only an isolation of the system would stop it from
 * writing elsewhere.
 */

/** At most so many files per request are looked at; more asks. */
export const EDIT_PATHS_MAX = 20;

/**
 * An assistant's own configuration and what runs by itself (git's hooks, CI, the editor's tasks):
 * always asked, even inside the folder.
 */
const ASSISTANT_DIRS = new Set(['.git', '.claude', '.battuta-worktrees', '.opencode', '.agents', '.codex', '.gemini', '.cursor', '.githooks', '.github', '.vscode', '.idea', '.husky', '.devcontainer', '.cargo']);
const ASSISTANT_FILES = new Set(['opencode.json', 'opencode.jsonc', 'agents.md', 'claude.md', 'claude.local.md', 'gemini.md', '.mcp.json', '.claude.json', '.envrc', '.gitmodules', '.gitattributes', '.pre-commit-config.yaml', '.gitlab-ci.yml']);
/** npm and yarn configuration (`.yarnrc`, `.yarnrc.yml`…): a registry and its token, a script hook. */
const isPackageManagerConfig = (name: string) => name === '.npmrc' || name.startsWith('.yarnrc');
/** Environment files (`.env`, `.env.local`…): secrets and what a shell loads by itself. */
const isEnvFile = (name: string) => name === '.env' || name.startsWith('.env.');
/** A name as Windows reads it: trailing dots and spaces, and an NTFS stream after `:`, do not count (`.claude.` and `.claude::$INDEX_ALLOCATION` are `.claude`). */
const asRead = (part: string) => part.split(':')[0]!.toLowerCase().replace(/[. ]+$/, '');

/**
 * A path below the folder (`rel`) in an assistant's own place, or an environment or package manager's
 * configuration. Also what «Confiar en lo que hago en mi ordenador» never lets a command write (trust/places.ts).
 */
export function assistantOwn(rel: string): boolean {
  if (rel.split(/[\\/]/).some((part) => ASSISTANT_DIRS.has(asRead(part)))) return true;
  const name = asRead(basename(rel));
  return ASSISTANT_FILES.has(name) || isPackageManagerConfig(name) || isEnvFile(name);
}

const escapes = (rel: string) => rel === '' || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel);

/**
 * The files a change (an edit, a deletion, a move) names outside the session's folder, as absolute
 * paths: links and `..` resolved, also for a file not there yet; a link that leads nowhere
 * counts as outside (writing through it may create the file anywhere). Compared without case, as the
 * forbidden check does. Historial keeps no version of them, so the card says so before the person
 * answers. At most EDIT_PATHS_MAX looked at.
 */
export function outsidePaths(view: ToolCallView, cwd: string): string[] {
  if (view.kind !== 'edit' && view.kind !== 'delete' && view.kind !== 'move') return [];
  const root = realSpelling(cwd);
  return editPaths(view).slice(0, EDIT_PATHS_MAX).filter((p) => !p.includes('\0')).map((p) => resolve(cwd, p))
    .filter((abs) => danglingLink(abs) || !withinFolded(realSpelling(abs), root));
}


/** The files an edit names: its locations and the paths of its changes, once each. */
export function editPaths(view: ToolCallView): string[] {
  return [...new Set([...(view.locations ?? []).map((l) => l.path), ...(view.content ?? []).map((c) => c.path)])].filter((p) => typeof p === 'string' && p !== '');
}

/**
 * The paths of `view` that pass, as real absolute paths; null when any of them does not (then nothing
 * of it is trusted). Also what Historial keeps a version of before such an edit.
 */
export async function checkedEditPaths(view: ToolCallView, cwd: string, forbidden: string[]): Promise<string[] | null> {
  const paths = editPaths(view);
  if (!paths.length || paths.length > EDIT_PATHS_MAX) return null;
  const files = new Files(cwd, '', forbidden);
  const root = canonical(cwd);
  const out: string[] = [];
  for (const p of paths) {
    if (p.includes('\0') || p.length > 4096) return null;
    const abs = resolve(cwd, p);
    // As given or as it really is (/var → /private/var): inside under one spelling or the other.
    const rels = [...new Set([relative(cwd, abs), relative(root, abs), relative(cwd, realSpelling(abs)), relative(root, realSpelling(abs))])].filter((r) => !escapes(r));
    let real: string | null = null;
    for (const rel of rels) {
      try { real = await files.writable(rel); break; } catch (e) {
        if (e instanceof FilesError && e.message === 'outside') continue;
        if (e instanceof FilesError) return null;
        throw e;
      }
    }
    if (!real) return null;
    if (assistantOwn(relative(root, real))) return null;
    out.push(real);
  }
  return out;
}

/**
 * The files Historial keeps a version of before a change the agent was allowed to make (by the
 * person or by a mode): each one inside the folder by the same checks (no dangling link, never .git
 * or a forbidden place), the others left out one by one; an assistant's configuration is kept too
 * (it is what most deserves a version). At most EDIT_PATHS_MAX.
 */
export async function historyEditPaths(view: ToolCallView, cwd: string, forbidden: string[]): Promise<string[]> {
  const files = new Files(cwd, '', forbidden);
  const root = canonical(cwd);
  const out: string[] = [];
  for (const p of editPaths(view).slice(0, EDIT_PATHS_MAX)) {
    if (p.includes('\0') || p.length > 4096) continue;
    const abs = resolve(cwd, p);
    const rels = [...new Set([relative(cwd, abs), relative(root, abs), relative(cwd, realSpelling(abs)), relative(root, realSpelling(abs))])].filter((r) => !escapes(r));
    for (const rel of rels) {
      try { out.push(await files.writable(rel)); break; } catch (e) {
        if (e instanceof FilesError) continue;
        throw e;
      }
    }
  }
  return out;
}

/**
 * Whether «Aceptar ediciones» lets this request through without asking. `input` is the agent's raw
 * input: a terminal command is read from it, never from the card alone.
 */
export async function acceptEditsAllows(view: ToolCallView, cwd: string, forbidden: string[], input?: unknown): Promise<boolean> {
  if (view.kind === 'execute') {
    const reads = await readOnlyCommand(view, input, cwd, forbidden);
    if (!reads) return false;
    const root = await realOrNull(cwd);
    return !!root && !reads.some((real) => assistantOwn(relative(foldCase(root), foldCase(real))));
  }
  if (view.kind !== 'edit' || view.detail?.command !== undefined) return false;
  return (await checkedEditPaths(view, cwd, forbidden)) !== null;
}
