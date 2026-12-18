import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { BattutaTool } from '../engine/engine.ts';
import { Files, FilesError } from '../system/files.ts';
import { canonical, realSpelling } from '../system/fsinfo.ts';
import { ExportError, exportFormats, type Converted } from '../system/export/convert.ts';
import type { Exporter } from '../system/export/exporter.ts';
import { SHEET_LIMITS, toolSheets, type ToolSheet } from '../system/export/sheets.ts';
import { EXPORT_LIMITS } from '../system/export/limits.ts';
import { EXPORT_NOTE_CODES, type ExportNotes } from '../shared/export-formats.ts';
import { shownLine } from '../shared/show-file.ts';
import { KEPT_NOTE, SHOW_ERRORS, keptOf, showFile, type KeptResult } from './show-file.ts';
import { sha256, type ExportedFiles } from './exported-files.ts';

/**
 * «Entregar ya convertido» (spec 6): `export_file`, Battuta's tool for a session, a recipe or a
 * routine to hand over a Word or Excel file with nothing installed. It converts a Markdown or
 * CSV file of the session's folder or its project (as «Descargar como…» does), or the sheets it is
 * given (an Excel workbook with several), writes the result in the session's folder and hands it
 * over as `show_file` does: a card in the chat and a copy in Entregables.
 *
 * It writes, so it is held to more than show_file. Without asking anyone it only creates new files,
 * and only inside the session's folder: a name ending in the format's own extension (never `.sh`,
 * `.env` or any other), no name Windows reserves or cannot hold, nothing through a link out of the
 * folder (the folder of the file is checked as well as the file), never in `.git` or a forbidden
 * place, written aside and moved into place without replacing anything. `replace: true` only takes
 * a file the tool itself wrote and that is still as it wrote it (`ExportedFiles`); the version it
 * replaces goes to Battuta's trash first. Any other existing file is refused: the session picks
 * another name or asks the person. In plan mode it writes nothing.
 */
export const EXPORT_FILE_NOTE = 'When the user wants a Word or Excel file, write Markdown (documents) or CSV (single tables) and hand it over converted with Battuta\'s tool export_file (load it with ToolSearch "select:mcp__battuta__export_file" if it is not loaded): it needs nothing installed, and it also takes several sheets for one Excel workbook.';

const FORMATS = ['docx', 'xlsx'] as const;
type Format = typeof FORMATS[number];

const CELL_FORMS = 'a cell is a number, a text, true or false, null, { "date": "YYYY-MM-DD" } or { "formula": "SUM(B2:B9)" }';
// A text longer than Excel's cell is cut and said, as from a CSV; the call's own size bounds it.
const Cell = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.object({ formula: z.string().min(1).max(2000) }).strict(),
  z.object({ date: z.string().min(1).max(40) }).strict(),
], { error: CELL_FORMS });
const SheetSchema = z.object({ name: z.string().max(200), header: z.boolean().optional(), rows: z.array(z.array(Cell).max(EXPORT_LIMITS.cols)).max(EXPORT_LIMITS.rows) });
const Shape = {
  format: z.enum(FORMATS),
  path: z.string().min(1).max(4096),
  caption: z.string().max(300),
  source: z.string().min(1).max(4096).optional(),
  sheets: z.array(SheetSchema).min(1).max(SHEET_LIMITS.sheets).optional(),
  replace: z.boolean().optional(),
};
const Input = z.object(Shape);

/** Names Windows keeps for devices, with any extension: a file called so cannot be opened there. */
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;
// eslint-disable-next-line no-control-regex -- exactly the characters a file name cannot hold somewhere
const BAD_CHARS = /[<>:"|?*\u0000-\u001f]/;

/** A part of a path every system takes: what the person may open from Windows too. */
export function badName(part: string): boolean {
  if (!part || part === '.' || part === '..' || BAD_CHARS.test(part) || /[. ]$/.test(part) || Buffer.byteLength(part) > 255) return true;
  return RESERVED.test(part.split('.')[0]!.trim());
}

export type DestError = 'invalid' | 'extension' | 'name' | 'outside';

/** Where the file goes, as a path inside the session's folder (`/`), or why not: its name ends in `.<ext>`. */
export function destination(path: string, cwd: string, ext: string): { ok: true; rel: string } | { ok: false; error: DestError } {
  if (typeof path !== 'string' || !path.trim() || path.includes('\0') || path.length > 4096) return { ok: false, error: 'invalid' };
  const abs = resolve(cwd, path);
  const escapes = (r: string) => r === '' || r === '..' || r.startsWith(`..${sep}`) || isAbsolute(r);
  // The path as given and as it really is (a /var link on the Mac): inside under one spelling or another.
  const rel = [relative(cwd, abs), relative(canonical(cwd), abs), relative(canonical(cwd), realSpelling(abs))].find((r) => !escapes(r));
  if (rel === undefined) {
    // A part a name cannot hold can look like a drive on Windows («a:b.docx» is read as drive «a:»),
    // and the answer would say «outside» for a file that never left the folder: say the name instead.
    const given = path.split(/[\\/]/).filter((p) => p && p !== '.' && p !== '..');
    return { ok: false, error: !isAbsolute(path) && given.some(badName) ? 'name' : 'outside' };
  }
  const parts = rel.split(/[\\/]/);
  const name = parts[parts.length - 1]!;
  if (!name.toLowerCase().endsWith(`.${ext}`) || name.length === ext.length + 1) return { ok: false, error: 'extension' };
  if (name.startsWith('.') || parts.some(badName)) return { ok: false, error: 'name' };
  return { ok: true, rel: parts.join('/') };
}

const DEST_ERRORS: Record<DestError | 'exists' | 'not-ours' | 'forbidden' | 'not-folder', (format: string) => string> = {
  invalid: () => 'Not written: give `path`, the file to write, ending in .docx or .xlsx.',
  extension: (f) => `Not written: for format ${f} the file's name must end in .${f}.`,
  name: () => 'Not written: that name cannot be used (one of < > : " | ? *, a name Windows keeps such as CON or NUL, a name that starts with a dot, or one that ends in a dot or a space).',
  outside: () => 'Not written: export_file writes only inside this session\'s folder. Give a path inside it.',
  forbidden: () => 'Not written: that place is never written (git\'s own folder, Claude Code\'s folder or a credential store).',
  exists: () => 'Not written: a file with that name is already there. Choose another name; `replace: true` only writes again over a file export_file made.',
  'not-folder': () => 'Not written: a part of that path is a file, not a folder. Choose another path.',
  'not-ours': () => 'Not replaced: that file was not made by export_file, or it was changed since. Choose another name, or ask the user before writing over it.',
};

const CONVERT_ERRORS: Record<string, string> = {
  unsupported: 'Not written: export_file converts Markdown (.md) to docx, and CSV (.csv, .tsv) or `sheets` to xlsx.',
  'not-text': 'Not written: the source cannot be read as text.',
  'too-big': 'Not written: the source or the result is too big (Markdown up to 5 MB, CSV up to 20 MB, a result up to 50 MB).',
  'too-many-rows': 'Not written: more rows than Excel holds (1,048,576).',
  'too-many-columns': 'Not written: more columns than Excel holds (16,384).',
  'too-many-cells': 'Not written: too many cells at once (up to 2 million).',
  'too-many-blocks': 'Not written: the document is too long to convert at once.',
  busy: 'Not written: other conversions are running in Battuta. Try again in a moment.',
  timeout: 'Not written: the conversion took too long and was stopped.',
  failed: 'Not written: the conversion failed.',
};

const NOTE_TEXT: Record<typeof EXPORT_NOTE_CODES[number], (n: number) => string> = {
  'image-missing': (n) => ` ${n} picture(s) are not in the folder and were left as their text.`,
  'image-remote': (n) => ` ${n} picture(s) are on the internet, which is never fetched, and were left as their text.`,
  'image-unsupported': (n) => ` ${n} picture(s) are in a format Word does not show (only PNG, JPEG and GIF) and were left as their text.`,
  'cell-cut': (n) => ` ${n} cell(s) were cut to Excel's maximum of 32,767 characters.`,
};
const notesText = (n: ExportNotes) => EXPORT_NOTE_CODES.filter((c) => n[c]).map((c) => NOTE_TEXT[c](n[c]!)).join('');

export interface ExportFileDeps {
  where: () => { cwd: string; projectPath: string; permissionMode: string } | null;
  forbidden: string[];
  exporter: Exporter;
  registry: ExportedFiles;
  /** Battuta's trash folder for Files (where a replaced version is staged). */
  trashDir: string;
  /** The version a `replace` takes the place of, to Battuta's trash (with its entry, for «Restaurar»). */
  toTrash: (abs: string, root: string) => Promise<unknown>;
  /** Handed over as show_file does: a copy in Entregables (what it did). */
  deliver?: (shown: { abs: string; cwd: string; projectPath: string; caption: string }) => Promise<KeptResult>;
}

async function convertFrom(d: ExportFileDeps, w: { cwd: string; projectPath: string }, source: string, format: Format): Promise<Converted | string> {
  if (!exportFormats(source).includes(format)) return CONVERT_ERRORS.unsupported!;
  const found = await showFile({ path: source, cwd: w.cwd, projectPath: w.projectPath, forbidden: d.forbidden });
  if (!found.ok) return SHOW_ERRORS[found.error].replace(/^Not shown/, 'Not written: the source').replace('be shown', 'be read');
  const root = found.scope === 'session' ? w.cwd : w.projectPath;
  return d.exporter.export(new Files(root, d.trashDir, d.forbidden), found.path, format);
}

export function exportFileTool(d: ExportFileDeps): BattutaTool {
  return {
    name: 'export_file',
    description: [
      'Writes a Word (docx) or Excel (xlsx) file into this session\'s folder and shows it to the user in Battuta\'s chat as a card, keeping a copy in Entregables, as show_file does. Nothing needs to be installed.',
      '`format`: docx or xlsx. `path`: the file to write, inside the session\'s folder, ending in .docx or .xlsx; it must not exist yet. `caption`: one line on what it is.',
      'Either `source`, a Markdown file (.md, to docx: headings, lists, tables, links and pictures of the folder) or a CSV file (.csv or .tsv, to xlsx) of the session\'s folder or its project;',
      `or, for an Excel workbook with several sheets, \`sheets\`: [{ name, rows, header? }], each sheet with its own name, each row a list of cells: a number, a text (always text, whatever it starts with), true/false, null, { "date": "YYYY-MM-DD" } or { "formula": "SUM(B2:B9)" }; at most ${SHEET_LIMITS.cells} cells in one call (for more, write a CSV file and convert it with \`source\`).`,
      'Formulas: plain functions only (SUM, AVERAGE, COUNTIF, IF, ROUND, VLOOKUP, TODAY…), commas between arguments, references to cells and sheets of the same workbook; Excel calculates them when the file is opened.',
      '`replace: true` writes again over a file export_file made before (unchanged since); never over any other file.',
    ].join(' '),
    shape: Shape,
    run: async (args) => {
      const w = d.where();
      if (!w) return { text: 'Battuta cannot write files for this session right now.', isError: true };
      if (w.permissionMode === 'plan') return { text: 'Not written: this session is in plan mode, where nothing is written. Say in the plan that you will hand the file over with export_file.', isError: true };
      const parsed = Input.safeParse(args);
      if (!parsed.success) return { text: `Not written: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}.`, isError: true };
      const a = parsed.data;
      if (!!a.source === !!a.sheets) return { text: 'Not written: give either `source` (a Markdown or CSV file) or `sheets`, not both and not neither.', isError: true };
      if (a.sheets && a.format !== 'xlsx') return { text: 'Not written: `sheets` makes an Excel file; set `format` to xlsx.', isError: true };
      const dest = destination(a.path, w.cwd, a.format);
      if (!dest.ok) return { text: DEST_ERRORS[dest.error](a.format), isError: true };
      const files = new Files(w.cwd, d.trashDir, d.forbidden);
      // Is the name taken? By what? Checked before converting (nothing is spent on a refused call)
      // and again when writing (Files never writes over a file that appeared meanwhile).
      let replaces: { abs: string; sha: string } | null = null;
      try {
        // The name itself, never followed: a link there is somebody else's, whatever it points at.
        const at = await files.entryAt(dest.rel);
        if (at) {
          if (!at.plain || !a.replace) return { text: DEST_ERRORS.exists(a.format), isError: true };
          const current = await files.raw(dest.rel, EXPORT_LIMITS.outputBytes + 1).then(async (f) => { const parts: Buffer[] = []; for await (const c of f.stream) parts.push(c as Buffer); return Buffer.concat(parts); }).catch(() => null);
          if (!current || !d.registry.owns(at.abs, current)) return { text: DEST_ERRORS['not-ours'](a.format), isError: true };
          replaces = { abs: at.abs, sha: sha256(current) };
        }
      } catch (e) {
        if (e instanceof FilesError && (e.message === 'outside' || e.message === 'forbidden')) return { text: DEST_ERRORS[e.message](a.format), isError: true };
        throw e;
      }
      let out: Converted;
      let formulas = 0;
      try {
        if (a.sheets) {
          const checked = toolSheets(a.sheets as ToolSheet[]);
          if (!checked.ok) return { text: `Not written: ${checked.error}`, isError: true };
          formulas = checked.formulas;
          out = await d.exporter.exportSheets(checked.sheets, basename(dest.rel).replace(/\.[^.]*$/, ''));
        } else {
          const got = await convertFrom(d, w, a.source!, a.format);
          if (typeof got === 'string') return { text: got, isError: true };
          out = got;
        }
      } catch (e) {
        if (e instanceof ExportError) return { text: CONVERT_ERRORS[e.message] ?? CONVERT_ERRORS.failed!, isError: true };
        throw e;
      }
      const data = Buffer.from(out.data.buffer, out.data.byteOffset, out.data.byteLength);
      let written: string;
      let trashed = false;
      try {
        if (replaces) {
          // Checked again right before: the person may have saved a change while it was converting.
          const now = await files.raw(dest.rel, EXPORT_LIMITS.outputBytes + 1).then(async (f) => { const parts: Buffer[] = []; for await (const c of f.stream) parts.push(c as Buffer); return Buffer.concat(parts); }).catch(() => null);
          if (!now || sha256(now) !== replaces.sha) return { text: DEST_ERRORS['not-ours'](a.format), isError: true };
          // The version replaced goes to Battuta's trash, so «Restaurar» brings it back.
          await d.toTrash(replaces.abs, w.cwd);
          trashed = true;
        }
        written = await files.upload(dest.rel, data);
      } catch (e) {
        const inTrash = trashed ? ' The earlier version is in Battuta\'s trash: the user can restore it from there.' : '';
        if (e instanceof FilesError && (e.message === 'exists' || e.message === 'outside' || e.message === 'forbidden')) return { text: DEST_ERRORS[e.message](a.format) + inTrash, isError: true };
        // A part of the path that is a file, not a folder: said, never the error with its full path.
        if (['EEXIST', 'ENOTDIR', 'EISDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return { text: DEST_ERRORS['not-folder'](a.format) + inTrash, isError: true };
        if (trashed) return { text: `Not written: the file could not be written.${inTrash}`, isError: true };
        throw e;
      }
      // The registry keeps the real path; Entregables gets the path as the session spells its folder,
      // as show_file gives it (a folder reached through a link would not match otherwise).
      await d.registry.record(join(await files.realRoot(), written), data).catch((e: unknown) => console.error('exported-files:', e));
      const abs = join(w.cwd, written);
      const { as: kept, line: copied } = keptOf(d.deliver
        ? await d.deliver({ abs, cwd: w.cwd, projectPath: w.projectPath, caption: a.caption }).catch((e: unknown) => { console.error('deliverables:', e); return 'failed' as const; })
        : 'off', abs);
      const line = shownLine({ scope: 'session', path: written, kind: 'file', size: data.length });
      const calc = formulas ? ` Its ${formulas} formula(s) are calculated when the file is opened in Excel or LibreOffice.` : '';
      return `${line}${copied}\nWritten to ${written}${replaces ? ' (the earlier version is in Battuta\'s trash)' : ''} and shown to the user in Battuta's chat as a file card. No need to give its path again.${notesText(out.notes)}${calc}${KEPT_NOTE[kept]}`;
    },
  };
}
