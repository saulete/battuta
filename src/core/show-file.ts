import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { Files, FilesError } from '../system/files.ts';
import { canonical, realSpelling, realSpellingNative } from '../system/fsinfo.ts';
import type { BattutaTool } from '../engine/engine.ts';
import { KEPT_NOTE, REPLACED_LINE, REPLACED_TAIL, copyLine, shownLine, whereLine, type KeptAs } from '../shared/show-file.ts';
import { plainName } from '../shared/version-name.ts';

/**
 * «Enseñar un fichero»: a session shows a file of its folder or its project in the
 * chat. Only there, with the Files viewer's own checks (symlinks resolved, never .git, nothing of
 * Claude Code's folder or the credential stores: spec 2). A picture is drawn in the card; any
 * other file, as its name with «Abrir» in Ficheros.
 */
export type Shown =
  | { ok: true; scope: 'session' | 'project'; path: string; kind: 'image' | 'pdf' | 'file'; size: number }
  | { ok: false; error: 'invalid' | 'outside' | 'forbidden' | 'not-found' | 'not-a-file' };

const escapes = (rel: string) => rel === '' || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel);
/** A path as seen from the first of `roots` that holds it, with forward slashes; null when none does. */
const insideAny = (abs: string, roots: string[]) => { for (const root of roots) { const r = relative(root, abs); if (!escapes(r)) return r.split(sep).join('/'); } return null; };

export async function showFile(o: { path: string; cwd: string; projectPath: string; forbidden: string[] }): Promise<Shown> {
  if (typeof o.path !== 'string' || !o.path.trim() || o.path.includes('\0') || o.path.length > 4096) return { ok: false, error: 'invalid' };
  const abs = resolve(o.cwd, o.path);
  // The path as given and as it really is: a root or a path behind a symlink (/var → /private/var)
  // is inside under one spelling or the other.
  const absReal = realSpelling(abs);
  const absCanon = canonical(abs);
  const absNative = realSpellingNative(abs);
  const roots: ['session' | 'project', string][] = [['session', o.cwd]];
  if (resolve(o.projectPath) !== resolve(o.cwd)) roots.push(['project', o.projectPath]);
  for (const [scope, root] of roots) {
    const real = canonical(root);
    // The system's own real path too: on Windows only that one expands a short name (`RUNNER~1`),
    // and the file or the root may be spelt with it.
    const realNative = realSpellingNative(root);
    // The path as given, as it really is, and through its links: a root or a path behind a symlink
    // is inside under one spelling or another (Windows may spell one part short and another in full).
    const rels = [...new Set([
      relative(root, abs), relative(root, absReal), relative(root, absNative),
      relative(real, abs), relative(real, absReal), relative(real, absCanon), relative(real, absNative),
      relative(realNative, abs), relative(realNative, absReal), relative(realNative, absCanon), relative(realNative, absNative),
    ])].filter((r) => !escapes(r));
    for (const rel of rels) {
      try {
        const f = await new Files(root, '', o.forbidden).shown(rel);
        return { ok: true, scope, path: f.path, kind: f.preview === 'image' ? 'image' : f.preview === 'pdf' ? 'pdf' : 'file', size: f.size };
      } catch (e) {
        // Through a symlink out of this root: another spelling, or the project, may still hold it.
        if (e instanceof FilesError && e.message === 'outside') continue;
        if (e instanceof FilesError && (e.message === 'forbidden' || e.message === 'not-found' || e.message === 'not-a-file')) return { ok: false, error: e.message };
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, error: 'not-found' };
        throw e;
      }
    }
  }
  return { ok: false, error: 'outside' };
}

export const SHOW_ERRORS: Record<Exclude<Shown, { ok: true }>['error'], string> = {
  'invalid': 'Not shown: give the path of one file.',
  'outside': 'Not shown: the file is outside this session\'s folder and its project. Only files inside them can be shown; copy it there first if the user wants to see it.',
  'forbidden': 'Not shown: that place is never shown (git\'s own folder, Claude Code\'s folder or a credential store).',
  'not-found': 'Not shown: there is no file at that path.',
  'not-a-file': 'Not shown: that is a folder, not a file.',
};
const KIND = { image: 'an image', pdf: 'a PDF card', file: 'a file card' } as const;

/**
 * Tells every Battuta session it can show what it made, and that it is the only thing kept (the
 * note of spec 6).
 */
export const SHOW_FILE_NOTE = 'Anything the user may want to read or keep (a report, an analysis, a plan, a screenshot or a chart to show) must be handed over with Battuta\'s tool show_file (load it with ToolSearch "select:mcp__battuta__show_file" if it is not loaded): it is the only thing Battuta keeps, in Entregables, even after the project folder or its worktree is gone. Give the path of a file inside this session\'s folder or its project and a one-line caption. A Markdown or HTML document keeps with its copy the pictures (and, for HTML, the style sheets) it links with a relative path inside this folder or the project: up to 30, 10 MB each, 50 MB in all; not what a style sheet names inside, nor a srcset or a style\'s url(). The user also sees it on the phone, where a path alone shows nothing. Show a document when it is ready to read. To improve it, rewrite the same file: Battuta keeps every version shown and follows later changes. Never make copies like report-v2.md or report-final.md. If a new document replaces an earlier one with another name, say so with `replaces` (the earlier one\'s path): Battuta moves it to «Superados».';

// What Entregables did with a file shown, and how the answer says it: shared, so the card reads it back.
export { KEPT_NOTE, type KeptAs };
/** What the one that hands it over says: with a copy kept, which record it is, for the card. */
export type KeptResult = KeptAs | { kept: 'kept'; id: string };
/**
 * What was done, and the lines after the first: the one naming the copy (`copyLine`) when there is
 * one to name, then where the file is, whole (`whereLine`), so the card never depends on the
 * session's folder of later.
 */
export function keptOf(r: KeptResult | 'failed', abs: string): { as: KeptAs | 'failed'; line: string } {
  const where = `\n${whereLine(abs)}`;
  return typeof r === 'string' ? { as: r, line: where } : { as: r.kept, line: `\n${copyLine(r.id)}${where}` };
}

/** What `replaces` did. */
export type Replaced = 'replaced' | 'not-found' | 'same';

/**
 * The ways `replaces` can be spelt as the rows spell their paths: from the session's folder and from
 * its project, as given, and, for an absolute path reached through a link (a system folder that is a
 * link to another, a linked home), as it would be under each folder's own spelling. One that climbs out of both is
 * looked for as given and matches nothing: only this project's rows count.
 */
export function replacesSpellings(given: string, cwd: string, projectPath: string): string[] {
  const out = new Set<string>();
  const roots = [cwd, projectPath];
  if (!isAbsolute(given)) { for (const root of roots) out.add(resolve(root, given)); return [...out]; }
  const abs = resolve(given);
  out.add(abs);
  for (const spelt of new Set([abs, realSpelling(abs)])) {
    for (const root of roots) {
      for (const as of new Set([resolve(root), canonical(root)])) {
        const rel = relative(as, spelt);
        if (!escapes(rel)) out.add(join(root, rel));
      }
    }
  }
  return [...out];
}

/** Its line in the answer; the card reads «Replaced in Entregables: <path> is now…» (`shownFileOf`). */
const REPLACED_NOTE: Record<Replaced | 'failed' | 'not-kept', (p: string) => string> = {
  replaced: (p) => `${REPLACED_LINE}${p}${REPLACED_TAIL}`,
  'not-kept': () => 'Not replaced: the file shown was not kept in Entregables, so it replaces nothing there.',
  'not-found': (p) => `Not replaced: no earlier deliverable of this project at ${p}. Give the path of a file shown before, in this project.`,
  same: () => 'Not replaced: `replaces` names the file shown itself.',
  failed: () => 'Not replaced: Battuta could not change Entregables.',
};

/**
 * The tool, bound to the session that calls it. Read only for the project: it passes without asking
 * (spec 6). `onShown`: a file the tool accepted, with its absolute path (spelt from the folder it
 * was found in) and its caption; Entregables keeps a copy and marks it (spec 6), before the answer.
 * `onReplaces`: with `replaces`, the ways that path can be spelt (from the
 * session's folder and from its project), the file shown and the project: the earlier document of
 * this project goes to «Superados». A refused call reaches nothing.
 */
export function showFileTool(
  where: () => { cwd: string; projectPath: string } | null, forbidden: string[],
  onShown?: (shown: { abs: string; cwd: string; projectPath: string; caption: string }) => Promise<KeptResult>,
  onReplaces?: (x: { replaces: string[]; by: string; projectPath: string }) => Promise<Replaced>,
  onVersionOf?: (x: { abs: string; projectPath: string }) => string | null | Promise<string | null>,
): BattutaTool {
  return {
    name: 'show_file',
    description: 'Shows the user a file in Battuta\'s chat, as a card: a picture is drawn in it; any other file (a PDF, a report, a spreadsheet) shows its name and opens in Battuta\'s file viewer. Battuta keeps a copy in Entregables, so it can still be opened after the original is gone, and keeps every later version of that same file. Use it for anything the user may want to read or keep, once it is ready to read; to improve a document, rewrite the same file and show it again, never a copy named -v2 or -final. `path`: absolute or relative to the session\'s folder, inside that folder or its project. `caption`: one line on what it is. `replaces` (optional): the path of an earlier document, shown before, that this one replaces; Battuta moves it to «Superados», where the user can bring it back. It changes nothing in the project.',
    // No control characters in `replaces`: it is said back in the answer, line by line.
    shape: { path: z.string().min(1).max(4096), caption: z.string().max(300), replaces: z.string().min(1).max(4096).regex(/^[^\u0000-\u001f\u007f]+$/).optional() },
    readOnly: true,
    run: async (args) => {
      const w = where();
      if (!w) return { text: 'Battuta cannot show files right now.', isError: true };
      const r = await showFile({ path: String(args.path ?? ''), cwd: w.cwd, projectPath: w.projectPath, forbidden });
      if (!r.ok) return { text: SHOW_ERRORS[r.error], isError: true };
      const abs = join(r.scope === 'session' ? w.cwd : w.projectPath, r.path);
      // Kept as a deliverable; a failure to keep it never takes the card away from the chat.
      const { as: kept, line: copied } = keptOf(onShown
        ? await onShown({ abs, cwd: w.cwd, projectPath: w.projectPath, caption: String(args.caption ?? '') })
          .catch((e: unknown) => { console.error('deliverables:', e); return 'failed' as const; })
        : 'off', abs);
      // «Sustituye a»: only with a copy kept (a document of Entregables), and never a failure that takes the card away.
      const given = typeof args.replaces === 'string' && args.replaces.trim() ? args.replaces.trim() : null;
      let replaced = '';
      // Option B: it looks like a version of another document, and nothing was said.
      if (!given && onVersionOf && kept === 'kept') {
        const of = await Promise.resolve(onVersionOf({ abs, projectPath: w.projectPath })).catch(() => null);
        if (of) {
          const rel = plainName(insideAny(of, [w.cwd, w.projectPath]) ?? of);
          replaced = `\nIt looks like a version of ${rel}. To improve a document, rewrite it itself. If this one replaces it, call show_file again with replaces: ${rel}.`;
        }
      }
      if (given && onReplaces && kept !== 'kept') replaced = `\n${REPLACED_NOTE['not-kept'](given)}`;
      else if (given && onReplaces) {
        const how = await onReplaces({ replaces: replacesSpellings(given, w.cwd, w.projectPath), by: abs, projectPath: w.projectPath })
          .catch((e: unknown) => { console.error('deliverables: replaces:', e); return 'failed' as const; });
        replaced = `\n${REPLACED_NOTE[how](given)}`;
      }
      // The first line tells the card where the file is and what it is (`shownLine`): only the text
      // of a tool result survives in the transcript. Then the copy kept of this version and where
      // the file was, whole (`keptOf`).
      return `${shownLine(r)}${copied}\nShown to the user in Battuta's chat as ${KIND[r.kind]}: ${r.path}. No need to give its path again.${KEPT_NOTE[kept]}${replaced}`;
    },
  };
}
