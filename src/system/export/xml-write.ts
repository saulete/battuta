/**
 * What every file Battuta writes as XML inside a ZIP (Word, Excel) shares: text made safe for XML,
 * the parts every package has, and the package's properties. Nothing personal goes in them: no
 * author, no machine, only the title and the time.
 */
export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/**
 * Characters XML 1.0 cannot hold (controls other than tab and line breaks, lone surrogates,
 * U+FFFE and U+FFFF) are dropped: a file with one of them does not open.
 */
// eslint-disable-next-line no-control-regex -- exactly the controls XML refuses
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
export const xmlSafe = (s: string) => s.replace(NOT_XML, '');

/** Text or an attribute value, escaped (quotes too, so the same works in both). */
export const esc = (s: string) => xmlSafe(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface Part { name: string; data: Buffer }
export const part = (name: string, xml: string): Part => ({ name, data: Buffer.from(XML_HEAD + xml, 'utf8') });

/** `[Content_Types].xml`: by extension for the common ones, by name for the rest. */
export function contentTypes(defaults: Record<string, string>, overrides: Record<string, string>): Part {
  const d = { rels: 'application/vnd.openxmlformats-package.relationships+xml', xml: 'application/xml', ...defaults };
  return part('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + Object.entries(d).map(([ext, type]) => `<Default Extension="${ext}" ContentType="${type}"/>`).join('')
    + Object.entries(overrides).map(([name, type]) => `<Override PartName="/${name}" ContentType="${type}"/>`).join('')
    + '</Types>');
}

export interface Rel { id: string; type: string; target: string; external?: boolean }
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties';

/** A part's relationships; `type` is the last word of the standard type (`styles`, `image`, `hyperlink`…). */
export function rels(name: string, list: Rel[]): Part {
  return part(name, '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + list.map((r) => `<Relationship Id="${r.id}" Type="${r.type === 'core-properties' ? PKG_REL : REL + r.type}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('')
    + '</Relationships>');
}

/** The package's own parts: its relationships to the main part and to its properties. */
export function packageParts(main: string, o: { title?: string; when?: Date }): { parts: Part[]; overrides: Record<string, string> } {
  const when = (o.when ?? new Date()).toISOString().replace(/\.\d{3}Z$/, 'Z');
  return {
    parts: [
      rels('_rels/.rels', [
        { id: 'rId1', type: 'officeDocument', target: main },
        { id: 'rId2', type: 'core-properties', target: 'docProps/core.xml' },
        { id: 'rId3', type: 'extended-properties', target: 'docProps/app.xml' },
      ]),
      part('docProps/core.xml', '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
        + (o.title ? `<dc:title>${esc(o.title)}</dc:title>` : '')
        + `<dcterms:created xsi:type="dcterms:W3CDTF">${when}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${when}</dcterms:modified></cp:coreProperties>`),
      part('docProps/app.xml', '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Battuta</Application></Properties>'),
    ],
    overrides: {
      'docProps/core.xml': 'application/vnd.openxmlformats-package.core-properties+xml',
      'docProps/app.xml': 'application/vnd.openxmlformats-officedocument.extended-properties+xml',
    },
  };
}

import type { ExportNoteCode as NoteCode, ExportNotes as Notes } from '../../shared/export-formats.ts';
export type { NoteCode, Notes };
export const note = (notes: Notes, code: NoteCode, n = 1) => { notes[code] = (notes[code] ?? 0) + n; };
