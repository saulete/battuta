import type { FileOpened } from './api.ts';
import type { Key } from '../../src/shared/i18n/t.ts';
import { looksLikeHtml } from './lib/formats/page.ts';
import { SHAPE, officeFormat, type OfficeFormat } from '../../src/shared/office/formats.ts';

type Opened = FileOpened;
/** How a text file can also be seen (spec 6): formatted markdown, a page, a table, an email, cards. */
export type Rendered = 'markdown' | 'page' | 'table' | 'mail' | 'calendar' | 'contact' | 'json' | 'xml' | 'rtf';
const RENDERED: [RegExp, Rendered][] = [
  [/\.(md|markdown)$/i, 'markdown'], [/\.(html?|xhtml)$/i, 'page'], [/\.(csv|tsv)$/i, 'table'],
  [/\.eml$/i, 'mail'], [/\.(ics|ical|ifb)$/i, 'calendar'], [/\.(vcf|vcard)$/i, 'contact'],
  [/\.(json|geojson|webmanifest)$/i, 'json'], [/\.rtf$/i, 'rtf'], [/\.(xml|plist|rss|atom|kml|gpx|xsd|xsl|xslt)$/i, 'xml'],
];
export const AS_LABEL: Record<Rendered, Key> = { markdown: 'files.asDocument', page: 'files.asPage', table: 'files.asTable', mail: 'files.asMail', calendar: 'files.asCalendar', contact: 'files.asContact', json: 'files.asTree', xml: 'files.asTree', rtf: 'files.asDocument' };
/**
 * What a file opens on (spec 6): media in the viewer, and a file with its own view
 * (markdown, page, table, email, cards, tree) in that view, changed or not; «Cambios» is one click
 * away. A plain text file opens on its changes when it was changed (by the chat or for git), and
 * on its text when it is new: all of a new file is an addition, so its changes say nothing.
 */
export function firstMode(f: Opened, chatChange: { before: string } | undefined, mark: 'M' | 'A' | 'D' | undefined): 'file' | 'changes' | 'doc' | 'view' {
  if (f.preview) return 'view';
  if (renderedAs(f)) return 'doc';
  if (f.text === null) return 'file';
  if (chatChange) return chatChange.before ? 'changes' : 'file';
  return mark === 'M' ? 'changes' : 'file';
}

/**
 * Word, Excel, PowerPoint and LibreOffice documents (spec 6): the old binary ones (doc, xls,
 * ppt, odg) are not shown here, so the panel says how to change them; the others have a reader.
 */
const OFFICE = /\.(docx|docm|dotx|dotm|doc|dot|xlsx|xlsm|xltx|xltm|xls|xlt|pptx|pptm|potx|potm|ppsx|ppt|pot|pps|odt|ott|ods|ots|odp|otp|odg)$/i;
export const isOffice = (path: string) => OFFICE.test(path);
/** An Office format with no reader here (doc, xls, ppt, odg): a .docx that is not a ZIP is not one. */
export const isOldOffice = (path: string) => OFFICE.test(path) && !officeFormat(path);

export function renderedAs(f: Opened): Rendered | null {
  const byName = RENDERED.find(([re]) => re.test(f.path))?.[1] ?? null;
  // An email and an RTF are read from their bytes, so they are shown even when too big to edit as text.
  if (byName === 'rtf') return !f.wrongType && (f.text !== null || f.tooBig) ? 'rtf' : null;
  if (byName === 'mail') return f.text !== null || f.tooBig ? 'mail' : null;
  if (byName) return f.text !== null ? byName : null;
  // A «PDF» that is really a web page (the site sent its error instead of the file).
  return f.wrongType && f.text !== null && looksLikeHtml(f.text) ? 'page' : null;
}

/**
 * Read by Battuta's own readers (spec 6): Word, Excel, PowerPoint, LibreOffice and epub,
 * when their bytes are a ZIP as the name says (an epub is listed as an archive too). RTF is a
 * rendered text view (`renderedAs`).
 */
export function officeOf(f: Opened): Exclude<OfficeFormat, 'rtf'> | null {
  const format = officeFormat(f.path);
  if (!format || format === 'rtf' || f.wrongType || f.sniffed) return null;
  if (format === 'epub') return f.preview === 'archive' ? 'epub' : null;
  // Binary, or past what is read as text (2 MB): either way its bytes are read from «Descargar».
  return !f.preview && f.text === null ? format : null;
}

/** What «Imprimir» prints a view as (spec 6), or null: never source code, nor views of their own (email, page, cards, sheets). */
export type Printable = 'markdown' | 'table' | 'office' | 'text';
export function printableAs(f: Opened, mode: 'file' | 'changes' | 'doc' | 'view', reader: Exclude<OfficeFormat, 'rtf'> | null): Printable | null {
  const rendered = renderedAs(f);
  if (mode === 'doc' && rendered === 'markdown') return 'markdown';
  if (mode === 'doc' && rendered === 'table') return 'table';
  if (mode === 'doc' && rendered === 'rtf') return 'office';
  if (reader && SHAPE[reader] === 'doc') return 'office';
  if (mode === 'file' && /\.txt$/i.test(f.path) && f.text !== null) return 'text';
  return null;
}
