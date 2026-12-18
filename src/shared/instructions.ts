/**
 * The project's instructions for any assistant: which file of the folder's root each
 * assistant reads, and how the «Instrucciones» tab tells what a folder has. Its own table, not the
 * capability one: the tab asks this table, never the assistant's name. Pure data and functions.
 *
 * `AGENTS.md` is the common file: Claude Code reads it when there is no `CLAUDE.md` (since its
 * version 2.1.277; Battuta accepts 2.1.329 and later), and OpenCode reads it when it is a plain file,
 * never a link. A `CLAUDE.md` holding only `@AGENTS.md` imports it: Claude Code then reads the common
 * file too, which is how the two are «linked» (never a symbolic link).
 */
import { KNOWN_ASSISTANTS, type AssistantId } from './assistants.ts';

export const INSTRUCTIONS_NAMES = ['AGENTS.md', 'CLAUDE.md'] as const;
export type InstructionsName = (typeof INSTRUCTIONS_NAMES)[number];
/** The file every assistant of the table reads. */
export const COMMON_INSTRUCTIONS: InstructionsName = 'AGENTS.md';
/** The older file, Claude Code's own. */
export const OWN_INSTRUCTIONS: InstructionsName = 'CLAUDE.md';
/** What «Pasar a AGENTS.md» leaves in the older file: an import of the common one. */
export const IMPORT_COMMON = '@AGENTS.md\n';

/** The files each assistant reads, in its order of preference: it reads only the first one there. */
export const INSTRUCTIONS_FILE: Record<AssistantId, readonly InstructionsName[]> = {
  'claude-code': ['CLAUDE.md', 'AGENTS.md'],
  opencode: ['AGENTS.md'],
};
/** Whether the assistant reads its file when it is a symbolic link. */
export const INSTRUCTIONS_LINKS_READ: Record<AssistantId, boolean> = { 'claude-code': true, opencode: false };

/** The files an assistant reads; none for one this Battuta does not know. */
export function instructionsFilesOf(id: string): readonly InstructionsName[] {
  return (INSTRUCTIONS_FILE as Record<string, readonly InstructionsName[] | undefined>)[id] ?? [];
}
const readsLinks = (id: string): boolean => (INSTRUCTIONS_LINKS_READ as Record<string, boolean | undefined>)[id] === true;

/**
 * The assistants the person can start sessions with, from what the server says it can do: Claude
 * Code always, OpenCode while it is on for the person (`opencode.on` in the state).
 */
export function assistantsOn(caps: { opencode?: boolean } | undefined): AssistantId[] {
  return KNOWN_ASSISTANTS.filter((a) => a === 'claude-code' || (a === 'opencode' && !!caps?.opencode));
}

/** A text that only imports the common file: `@AGENTS.md` or `@./AGENTS.md`, with blanks around. */
export function importsCommon(text: string | null): boolean {
  return text !== null && /^\s*@(?:\.\/)?AGENTS\.md\s*$/.test(text);
}

/**
 * One of the two files as the folder has it. `none`: not there; `file`: a plain file; `imports`:
 * the older file holding only the import of the common one; `link`: a symbolic link; `other`: a
 * folder or anything else with that name. `text` and `etag` when it can be shown: a link is read
 * through only while it stays inside the folder; a binary or too big file has none. `unread`: why a
 * link's text is not shown.
 */
export interface InstructionsFileView {
  name: InstructionsName;
  kind: 'none' | 'file' | 'imports' | 'link' | 'other';
  text: string | null;
  etag: string | null;
  unread?: LinkUnread;
}
/**
 * Why a link's text is not shown: it leads out of the folder, to nothing, to a folder, into .git or a
 * forbidden place, or to a file that is not text or too big.
 */
export type LinkUnread = 'outside' | 'missing' | 'folder' | 'forbidden' | 'not-text';
/**
 * A link «Sustituirlo por una copia» can replace: one whose text it copies, or one whose target is
 * never read (out of the folder, to nothing, forbidden), which becomes an empty file. A link to a
 * folder, or to a file that is not text, cannot.
 */
export const linkCopiable = (f: InstructionsFileView): boolean =>
  f.kind === 'link' && (f.text !== null || f.unread === 'outside' || f.unread === 'missing' || f.unread === 'forbidden');
export interface InstructionsView { writable: boolean; files: InstructionsFileView[] }

/**
 * What the folder has, as the tab shows it: `common` only AGENTS.md (1), `own` only CLAUDE.md (2),
 * `linked` CLAUDE.md importing AGENTS.md (3), `both` each with its own text (4), `none` (5), and
 * `symlink` when either is a symbolic link (6). An import with no common file is `none`: creating
 * the common file is what it lacks.
 */
export type InstructionsState = 'common' | 'own' | 'linked' | 'both' | 'none' | 'symlink';

export const fileOf = (files: InstructionsFileView[], name: InstructionsName): InstructionsFileView =>
  files.find((f) => f.name === name) ?? { name, kind: 'none', text: null, etag: null };
const present = (f: InstructionsFileView) => f.kind === 'file' || f.kind === 'imports';

export function instructionsState(files: InstructionsFileView[]): InstructionsState {
  const common = fileOf(files, COMMON_INSTRUCTIONS);
  const own = fileOf(files, OWN_INSTRUCTIONS);
  if (common.kind === 'link' || own.kind === 'link') return 'symlink';
  if (own.kind === 'imports') return present(common) ? 'linked' : 'none';
  if (present(own) && present(common)) return 'both';
  if (present(common)) return 'common';
  if (present(own)) return 'own';
  return 'none';
}

/**
 * The file whose text an assistant ends up with in this folder, or null: the first of its list that
 * is there (a link only if it reads links; one it does not read is not skipped for the next), and the
 * common file when that one only imports it.
 */
export function textReadBy(id: string, files: InstructionsFileView[]): InstructionsName | null {
  for (const name of instructionsFilesOf(id)) {
    const f = fileOf(files, name);
    if (f.kind === 'none' || f.kind === 'other') continue;
    if (f.kind === 'link') return readsLinks(id) ? name : null;
    if (f.kind === 'imports') return present(fileOf(files, COMMON_INSTRUCTIONS)) ? COMMON_INSTRUCTIONS : null;
    return name;
  }
  return null;
}

/** Of these assistants, those that end up with this file's text. */
export const readersOf = (name: InstructionsName, files: InstructionsFileView[], assistants: readonly string[]): string[] =>
  assistants.filter((a) => textReadBy(a, files) === name);

/** Of these assistants, those that would not read a symbolic link with this name. */
export const linkNotReadBy = (name: InstructionsName, assistants: readonly string[]): string[] =>
  assistants.filter((a) => instructionsFilesOf(a).includes(name) && !readsLinks(a));
