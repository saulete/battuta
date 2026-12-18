/**
 * Office documents, epub and RTF built in code, for the tests and the demo: small,
 * real files with invented content only. No binary fixture comes from anywhere else.
 */
import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipItem { name: string; data: string | Uint8Array; store?: boolean; /** Lies about the inflated size (tests). */ claim?: number }

/** A ZIP archive: stored or deflated entries, with their central directory. */
/** `zip64`: its directory written the ZIP64 way (sizes and offsets in the extra field, the 64-bit end record). */
export function makeZip(items: ZipItem[], opts: { zip64?: boolean } = {}): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const it of items) {
    const raw = typeof it.data === 'string' ? Buffer.from(it.data, 'utf8') : Buffer.from(it.data);
    const packed = it.store ? raw : deflateRawSync(raw);
    const name = Buffer.from(it.name, 'utf8');
    const size = it.claim ?? raw.length;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x800, 6); head.writeUInt16LE(it.store ? 0 : 8, 8);
    head.writeUInt32LE(crc32(raw), 14); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(size, 22); head.writeUInt16LE(name.length, 26);
    locals.push(head, name, packed);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x800, 8); cen.writeUInt16LE(it.store ? 0 : 8, 10);
    cen.writeUInt32LE(crc32(raw), 16); cen.writeUInt32LE(packed.length, 20); cen.writeUInt32LE(size, 24); cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42);
    if (opts.zip64) {
      const extra = Buffer.alloc(28);
      extra.writeUInt16LE(1, 0); extra.writeUInt16LE(24, 2);
      extra.writeBigUInt64LE(BigInt(size), 4); extra.writeBigUInt64LE(BigInt(packed.length), 12); extra.writeBigUInt64LE(BigInt(offset), 20);
      cen.writeUInt32LE(0xffffffff, 20); cen.writeUInt32LE(0xffffffff, 24); cen.writeUInt32LE(0xffffffff, 42); cen.writeUInt16LE(extra.length, 30);
      central.push(cen, name, extra);
    } else central.push(cen, name);
    offset += 30 + name.length + packed.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(items.length, 8); end.writeUInt16LE(items.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  if (!opts.zip64) return Buffer.concat([...locals, cd, end]);
  const rec = Buffer.alloc(56);
  rec.writeUInt32LE(0x06064b50, 0); rec.writeBigUInt64LE(44n, 4); rec.writeUInt16LE(45, 12); rec.writeUInt16LE(45, 14);
  rec.writeBigUInt64LE(BigInt(items.length), 24); rec.writeBigUInt64LE(BigInt(items.length), 32); rec.writeBigUInt64LE(BigInt(cd.length), 40); rec.writeBigUInt64LE(BigInt(offset), 48);
  const loc = Buffer.alloc(20);
  loc.writeUInt32LE(0x07064b50, 0); loc.writeBigUInt64LE(BigInt(offset + cd.length), 8); loc.writeUInt32LE(1, 16);
  end.writeUInt16LE(0xffff, 8); end.writeUInt16LE(0xffff, 10); end.writeUInt32LE(0xffffffff, 12); end.writeUInt32LE(0xffffffff, 16);
  return Buffer.concat([...locals, cd, rec, loc, end]);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rels = (list: [string, string, string, boolean?][]) => `${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target, ext]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${esc(target)}"${ext ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;
const types = (main: string, kind: string) => `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/${main}" ContentType="${kind}"/></Types>`;

// ---------- Word ----------

export type DocPart =
  | { h: number; text: string }
  | { p: (string | { text: string; b?: boolean; i?: boolean; u?: boolean; link?: string })[] }
  | { bullet: string; level?: number }
  | { number: string; level?: number }
  | { table: string[][] }
  | { image: true; alt: string };

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const wRun = (text: string, pr = '') => `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;

/** A Word document with headings, formatted runs, links, lists (bullets and numbers), tables and a picture. */
export function makeDocx(parts: DocPart[], picture?: Uint8Array, extra: { body?: string } = {}): Buffer {
  const links: [string, string, string, boolean][] = [];
  const body = parts.map((x) => {
    if ('h' in x) return `<w:p><w:pPr><w:pStyle w:val="Heading${x.h}"/></w:pPr>${wRun(x.text)}</w:p>`;
    if ('p' in x) return `<w:p>${x.p.map((r) => {
      if (typeof r === 'string') return wRun(r);
      const pr = `${r.b ? '<w:b/>' : ''}${r.i ? '<w:i/>' : ''}${r.u ? '<w:u w:val="single"/>' : ''}`;
      if (!r.link) return wRun(r.text, pr);
      const id = `rLink${links.length + 1}`;
      links.push([id, 'hyperlink', r.link, true]);
      return `<w:hyperlink r:id="${id}">${wRun(r.text, pr)}</w:hyperlink>`;
    }).join('')}</w:p>`;
    if ('bullet' in x) return `<w:p><w:pPr><w:numPr><w:ilvl w:val="${x.level ?? 0}"/><w:numId w:val="1"/></w:numPr></w:pPr>${wRun(x.bullet)}</w:p>`;
    if ('number' in x) return `<w:p><w:pPr><w:numPr><w:ilvl w:val="${x.level ?? 0}"/><w:numId w:val="2"/></w:numPr></w:pPr>${wRun(x.number)}</w:p>`;
    if ('table' in x) return `<w:tbl><w:tblPr/><w:tblGrid/>${x.table.map((r) => `<w:tr>${r.map((c) => `<w:tc><w:tcPr/><w:p>${wRun(c)}</w:p></w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;
    return `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="Imagen 1" descr="${esc(x.alt)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rImg1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  }).join('');
  const styles = `${X}<w:styles ${W}>${[1, 2, 3].map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:pPr><w:outlineLvl w:val="${n - 1}"/></w:pPr></w:style>`).join('')}</w:styles>`;
  const numbering = `${X}<w:numbering ${W}>`
    + `<w:abstractNum w:abstractNumId="10"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val=""/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/><w:lvlText w:val="o"/></w:lvl></w:abstractNum>`
    + `<w:abstractNum w:abstractNumId="20"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1.%2)"/></w:lvl></w:abstractNum>`
    + '<w:num w:numId="1"><w:abstractNumId w:val="10"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="20"/></w:num></w:numbering>';
  const doc = `${X}<w:document ${W}><w:body>${body}${extra.body ?? ''}<w:sectPr/></w:body></w:document>`;
  return makeZip([
    { name: '[Content_Types].xml', data: types('word/document.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml') },
    { name: '_rels/.rels', data: rels([['rId1', 'officeDocument', 'word/document.xml']]) },
    { name: 'word/document.xml', data: doc },
    { name: 'word/styles.xml', data: styles },
    { name: 'word/numbering.xml', data: numbering },
    { name: 'word/_rels/document.xml.rels', data: rels([['rSt', 'styles', 'styles.xml'], ['rNum', 'numbering', 'numbering.xml'], ['rImg1', 'image', 'media/image1.png'], ...links]) },
    ...(picture ? [{ name: 'word/media/image1.png', data: picture, store: true }] : []),
  ]);
}

// ---------- Excel ----------

/** `hours`: a duration in days, with the `[h]:mm:ss` format. */
export type SheetValue = string | number | boolean | { date: string } | { hours: number } | null;

const colName = (i: number) => { let s = ''; let n = i + 1; while (n > 0) { n--; s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26); } return s; };
const serial = (iso: string) => (Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000;

/** A workbook: each sheet a name and its rows; strings shared, numbers stored, dates with a date style. */
export function makeXlsx(sheets: { name: string; rows: SheetValue[][] }[]): Buffer {
  const strings: string[] = [];
  const sid = (s: string) => { let i = strings.indexOf(s); if (i < 0) { i = strings.length; strings.push(s); } return i; };
  const sheetXml = (rows: SheetValue[][]) => `${X}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${colName(Math.max(0, ...rows.map((r) => r.length - 1)))}${rows.length}"/><sheetData>${rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
    const ref = `${colName(ci)}${ri + 1}`;
    if (v === null) return '';
    if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
    if (typeof v === 'boolean') return `<c r="${ref}" t="b"><v>${v ? 1 : 0}</v></c>`;
    if (typeof v === 'object' && 'hours' in v) return `<c r="${ref}" s="2"><v>${v.hours}</v></c>`;
    if (typeof v === 'object') return `<c r="${ref}" s="1"><v>${serial(v.date)}</v></c>`;
    return `<c r="${ref}" t="s"><v>${sid(v)}</v></c>`;
  }).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const parts = sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s.rows) }));
  const wb = `${X}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rS${i + 1}"/>`).join('')}</sheets></workbook>`;
  const shared = `${X}<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>`;
  const styles = `${X}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="170" formatCode="[h]:mm:ss"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="170" applyNumberFormat="1"/></cellXfs></styleSheet>`;
  return makeZip([
    { name: '[Content_Types].xml', data: types('xl/workbook.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml') },
    { name: '_rels/.rels', data: rels([['rId1', 'officeDocument', 'xl/workbook.xml']]) },
    { name: 'xl/workbook.xml', data: wb },
    { name: 'xl/_rels/workbook.xml.rels', data: rels([...sheets.map((_, i): [string, string, string] => [`rS${i + 1}`, 'worksheet', `worksheets/sheet${i + 1}.xml`]), ['rSS', 'sharedStrings', 'sharedStrings.xml'], ['rSt', 'styles', 'styles.xml']]) },
    { name: 'xl/sharedStrings.xml', data: shared },
    { name: 'xl/styles.xml', data: styles },
    ...parts,
  ]);
}

// ---------- PowerPoint ----------

/** `table`: its first row's first cell spans two columns (the second is covered by the merge). */
export interface SlideSpec { title: string; bullets?: string[]; image?: { alt: string }; chart?: boolean; table?: string[][] }
const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/** A presentation: a title and bullets per slide, a picture or a chart where asked. */
export function makePptx(slides: SlideSpec[], picture?: Uint8Array): Buffer {
  const slideXml = (s: SlideSpec) => `${X}<p:sld ${P}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>`
    + `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="es-ES"/><a:t>${esc(s.title)}</a:t></a:r></a:p></p:txBody></p:sp>`
    + (s.bullets ? `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/>${s.bullets.map((b) => `<a:p><a:r><a:t>${esc(b)}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>` : '')
    + (s.image ? `<p:pic><p:nvPicPr><p:cNvPr id="4" name="Imagen" descr="${esc(s.image.alt)}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rImg"/></p:blipFill><p:spPr/></p:pic>` : '')
    + (s.table ? `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name="Tabla"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid/>${s.table.map((r, ri) => `<a:tr>${r.map((c, ci) => `<a:tc${ri === 0 && ci === 0 ? ' gridSpan="2"' : ri === 0 && ci === 1 ? ' hMerge="1"' : ''}><a:txBody><a:bodyPr/><a:p><a:r><a:t>${esc(c)}</a:t></a:r></a:p></a:txBody></a:tc>`).join('')}</a:tr>`).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>` : '')
    + (s.chart ? '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"/></a:graphic></p:graphicFrame>' : '')
    + '</p:spTree></p:cSld></p:sld>';
  const pres = `${X}<p:presentation ${P}><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rS${i + 1}"/>`).join('')}</p:sldIdLst></p:presentation>`;
  return makeZip([
    { name: '[Content_Types].xml', data: types('ppt/presentation.xml', 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml') },
    { name: '_rels/.rels', data: rels([['rId1', 'officeDocument', 'ppt/presentation.xml']]) },
    { name: 'ppt/presentation.xml', data: pres },
    { name: 'ppt/_rels/presentation.xml.rels', data: rels(slides.map((_, i): [string, string, string] => [`rS${i + 1}`, 'slide', `slides/slide${i + 1}.xml`])) },
    ...slides.flatMap((s, i) => [
      { name: `ppt/slides/slide${i + 1}.xml`, data: slideXml(s) },
      { name: `ppt/slides/_rels/slide${i + 1}.xml.rels`, data: rels(s.image ? [['rImg', 'image', '../media/image1.png']] : []) },
    ]),
    ...(picture ? [{ name: 'ppt/media/image1.png', data: picture, store: true }] : []),
  ]);
}

// ---------- OpenDocument ----------

const ODF = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" office:version="1.3"';
const odf = (mime: string, content: string, picture?: Uint8Array) => makeZip([
  { name: 'mimetype', data: mime, store: true },
  { name: 'META-INF/manifest.xml', data: `${X}<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="${mime}"/></manifest:manifest>` },
  { name: 'content.xml', data: content },
  { name: 'styles.xml', data: `${X}<office:document-styles ${ODF}><office:styles/></office:document-styles>` },
  ...(picture ? [{ name: 'Pictures/image1.png', data: picture, store: true }] : []),
]);
const odfStyles = '<office:automatic-styles><style:style style:name="T1" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style><style:style style:name="T2" style:family="text"><style:text-properties fo:font-style="italic"/></style:style><text:list-style style:name="L1"><text:list-level-style-bullet text:level="1" text:bullet-char="•"/></text:list-style><text:list-style style:name="L2"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="."/></text:list-style></office:automatic-styles>';

/** A Writer document with the same kinds of content as `makeDocx`. */
export function makeOdt(parts: DocPart[], picture?: Uint8Array): Buffer {
  const body = parts.map((x) => {
    if ('h' in x) return `<text:h text:outline-level="${x.h}">${esc(x.text)}</text:h>`;
    if ('p' in x) return `<text:p>${x.p.map((r) => (typeof r === 'string' ? esc(r) : r.link ? `<text:a xlink:type="simple" xlink:href="${esc(r.link)}">${esc(r.text)}</text:a>` : `<text:span text:style-name="${r.b ? 'T1' : 'T2'}">${esc(r.text)}</text:span>`)).join('')}</text:p>`;
    if ('bullet' in x) return `<text:list text:style-name="L1"><text:list-item><text:p>${esc(x.bullet)}</text:p></text:list-item></text:list>`;
    if ('number' in x) return `<text:list text:style-name="L2"><text:list-item><text:p>${esc(x.number)}</text:p></text:list-item></text:list>`;
    if ('table' in x) return `<table:table table:name="T"><table:table-column table:number-columns-repeated="${x.table[0]?.length ?? 1}"/>${x.table.map((r) => `<table:table-row>${r.map((c) => `<table:table-cell office:value-type="string"><text:p>${esc(c)}</text:p></table:table-cell>`).join('')}</table:table-row>`).join('')}</table:table>`;
    return `<text:p><draw:frame draw:name="Imagen"><draw:image xlink:href="Pictures/image1.png"/><svg:desc>${esc(x.alt)}</svg:desc></draw:frame></text:p>`;
  }).join('');
  return odf('application/vnd.oasis.opendocument.text', `${X}<office:document-content ${ODF}>${odfStyles}<office:body><office:text>${body}</office:text></office:body></office:document-content>`, picture);
}

/** A Calc spreadsheet; a trailing empty row repeated a million times, as LibreOffice writes them. */
export function makeOds(sheets: { name: string; rows: SheetValue[][] }[]): Buffer {
  const cell = (v: SheetValue) => {
    if (v === null) return '<table:table-cell/>';
    if (typeof v === 'number') return `<table:table-cell office:value-type="float" office:value="${v}"><text:p>${v}</text:p></table:table-cell>`;
    if (typeof v === 'boolean') return `<table:table-cell office:value-type="boolean" office:boolean-value="${v}"><text:p>${v ? 'VERDADERO' : 'FALSO'}</text:p></table:table-cell>`;
    if (typeof v === 'object' && 'hours' in v) return `<table:table-cell office:value-type="time"><text:p>${v.hours}</text:p></table:table-cell>`;
    if (typeof v === 'object') return `<table:table-cell office:value-type="date" office:date-value="${v.date}"><text:p>${v.date}</text:p></table:table-cell>`;
    return `<table:table-cell office:value-type="string"><text:p>${esc(v)}</text:p></table:table-cell>`;
  };
  const tables = sheets.map((s) => `<table:table table:name="${esc(s.name)}">${s.rows.map((r) => `<table:table-row>${r.map(cell).join('')}<table:table-cell table:number-columns-repeated="16380"/></table:table-row>`).join('')}<table:table-row table:number-rows-repeated="1048000"><table:table-cell table:number-columns-repeated="16384"/></table:table-row></table:table>`).join('');
  return odf('application/vnd.oasis.opendocument.spreadsheet', `${X}<office:document-content ${ODF}><office:body><office:spreadsheet>${tables}</office:spreadsheet></office:body></office:document-content>`);
}

/** An Impress presentation, like `makePptx`. */
export function makeOdp(slides: SlideSpec[], picture?: Uint8Array): Buffer {
  const pages = slides.map((s, i) => `<draw:page draw:name="page${i + 1}">`
    + `<draw:frame presentation:class="title"><draw:text-box><text:p>${esc(s.title)}</text:p></draw:text-box></draw:frame>`
    + (s.bullets ? `<draw:frame presentation:class="outline"><draw:text-box><text:list>${s.bullets.map((b) => `<text:list-item><text:p>${esc(b)}</text:p></text:list-item>`).join('')}</text:list></draw:text-box></draw:frame>` : '')
    + (s.table ? `<draw:frame><table:table>${s.table.map((r, ri) => `<table:table-row>${r.map((c, ci) => (ri === 0 && ci === 1 ? '<table:covered-table-cell/>' : `<table:table-cell${ri === 0 && ci === 0 ? ' table:number-columns-spanned="2"' : ''}><text:p>${esc(c)}</text:p></table:table-cell>`)).join('')}</table:table-row>`).join('')}</table:table></draw:frame>` : '')
    + (s.image ? `<draw:frame><draw:image xlink:href="Pictures/image1.png"/><svg:title>${esc(s.image.alt)}</svg:title></draw:frame>` : '')
    + '</draw:page>').join('');
  return odf('application/vnd.oasis.opendocument.presentation', `${X}<office:document-content ${ODF}><office:body><office:presentation>${pages}</office:presentation></office:body></office:document-content>`, picture);
}

// ---------- epub ----------

/** An EPUB 3 book: chapters of XHTML, a stylesheet, a navigation document and a picture. */
export function makeEpub(title: string, chapters: { title: string; html: string }[], picture?: Uint8Array): Buffer {
  const xhtml = (t: string, body: string) => `${X}<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${esc(t)}</title><link rel="stylesheet" type="text/css" href="../styles/book.css"/></head><body>${body}</body></html>`;
  const nav = xhtml(title, `<nav epub:type="toc"><ol>${chapters.map((c, i) => `<li><a href="ch${i + 1}.xhtml">${esc(c.title)}</a></li>`).join('')}</ol></nav>`);
  const opf = `${X}<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:00000000-0000-4000-8000-000000000000</dc:identifier><dc:title>${esc(title)}</dc:title><dc:language>es</dc:language></metadata><manifest><item id="nav" href="text/nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="css" href="styles/book.css" media-type="text/css"/>${chapters.map((_, i) => `<item id="c${i + 1}" href="text/ch${i + 1}.xhtml" media-type="application/xhtml+xml"/>`).join('')}${picture ? '<item id="img" href="images/figura.png" media-type="image/png"/>' : ''}</manifest><spine>${chapters.map((_, i) => `<itemref idref="c${i + 1}"/>`).join('')}</spine></package>`;
  return makeZip([
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    { name: 'META-INF/container.xml', data: `${X}<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>` },
    { name: 'OEBPS/content.opf', data: opf },
    { name: 'OEBPS/text/nav.xhtml', data: nav },
    { name: 'OEBPS/styles/book.css', data: 'body { font-family: serif; line-height: 1.5; } h1 { font-size: 1.6em; }' },
    ...chapters.map((c, i) => ({ name: `OEBPS/text/ch${i + 1}.xhtml`, data: xhtml(c.title, c.html) })),
    ...(picture ? [{ name: 'OEBPS/images/figura.png', data: picture, store: true }] : []),
  ]);
}

// ---------- RTF ----------

/** An RTF document as Word writes the basics: fonts, a heading, bold and italics, accents, a table. */
export function makeRtf(lang: 'es' | 'en' = 'es'): string {
  if (lang === 'en') return [
    '{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0\\fswiss Helvetica;}{\\f1\\fnil\\fcharset2 Symbol;}}',
    '{\\colortbl;\\red0\\green0\\blue0;}{\\*\\generator Battuta demo;}{\\info{\\title Note}}',
    '\\pard\\outlinelevel0\\b\\fs32 Note for the team\\b0\\fs24\\par',
    '\\pard Tomorrow we go over the \\b budget\\b0  and the \\i design\\i0  proposal at the caf\\\'e9.\\par',
    '\\pard Price: 12\\u8364?\\line second line\\par',
    '{\\listtext\\f1\\\'b7\\tab}\\pard First point\\par',
    '{\\field{\\*\\fldinst HYPERLINK "https://example.com/plan"}{\\fldrslt the plan}}\\par',
    '\\trowd\\cellx2000\\cellx4000\\pard\\intbl Item\\cell Amount\\cell\\row',
    '\\trowd\\cellx2000\\cellx4000\\pard\\intbl Oven\\cell 706\\cell\\row',
    '\\pard The end.\\par}',
  ].join('\n');
  return [
    '{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0\\fswiss Helvetica;}{\\f1\\fnil\\fcharset2 Symbol;}}',
    '{\\colortbl;\\red0\\green0\\blue0;}{\\*\\generator Battuta demo;}{\\info{\\title Nota}}',
    '\\pard\\outlinelevel0\\b\\fs32 Nota para el equipo\\b0\\fs24\\par',
    '\\pard Ma\\\'f1ana revisamos el \\b presupuesto\\b0  y la \\i propuesta\\i0  de dise\\\'f1o.\\par',
    '\\pard Precio: 12\\u8364?\\line segunda l\\\'ednea\\par',
    '{\\listtext\\f1\\\'b7\\tab}\\pard Primer punto\\par',
    '{\\field{\\*\\fldinst HYPERLINK "https://example.com/plan"}{\\fldrslt el plan}}\\par',
    '\\trowd\\cellx2000\\cellx4000\\pard\\intbl Concepto\\cell Importe\\cell\\row',
    '\\trowd\\cellx2000\\cellx4000\\pard\\intbl Horno\\cell 706\\cell\\row',
    '\\pard Fin.\\par}',
  ].join('\n');
}

/** The demo's documents (invented content), by path: one of each kind the viewer reads. */
export function demoDocuments(chart: Uint8Array, lang: 'es' | 'en' = 'es'): Record<string, Buffer | string> {
  if (lang === 'en') return demoDocumentsEn(chart);
  const months: [string, number, number][] = [['Julio', 38_400, 1_090], ['Agosto', 35_100, 1_010], ['Septiembre', 41_200, 1_180], ['Octubre', 48_900, 1_342]];
  return {
    'documentos/acta-reunion.docx': makeDocx([
      { h: 1, text: 'Acta de la reunión de octubre' },
      { p: ['Asisten ', { text: 'Ana, Luis y Marta', b: true }, '. Se revisan las ventas del trimestre y la ', { text: 'campaña de otoño', i: true }, '.'] },
      { h: 2, text: 'Acuerdos' },
      { number: 'Adelantar la campaña de abrigos al 10 de noviembre.' },
      { number: 'Revisar los precios de envío:' },
      { number: 'Península, sin cambios.', level: 1 },
      { number: 'Islas, de 9,90 € a 7,90 €.', level: 1 },
      { number: 'Preparar el informe mensual para el equipo.' },
      { h: 2, text: 'Ventas por mes' },
      { table: [['Mes', 'Ventas', 'Pedidos'], ...months.map(([m, v, p]) => [m, `${v.toLocaleString('es-ES')} €`, String(p)])] },
      { image: true, alt: 'Ventas por mes' },
      { h: 2, text: 'Pendiente' },
      { bullet: 'Fotos nuevas de la tienda.' },
      { bullet: 'Textos de la web en inglés.' },
      { p: ['Más detalles en ', { text: 'el plan de la campaña', link: 'https://example.com/plan-otono' }, '.'] },
    ], chart),
    'documentos/presupuesto.xlsx': makeXlsx([
      { name: 'Presupuesto', rows: [['Concepto', 'Importe', 'Fecha', 'Pagado'], ['Horno', 706, { date: '2026-10-05' }, true], ['Mesa de trabajo', 1_240.5, { date: '2026-10-12' }, false], ['Señal de obra', 1_500, { date: '2026-09-28' }, true], ['Total', 3_446.5, null, null]] },
      { name: 'Ventas', rows: [['Mes', 'Ventas', 'Pedidos'], ...months.map(([m, v, p]) => [m, v, p])] },
      { name: 'Notas', rows: [['Los importes llevan IVA.'], ['Revisar en diciembre.']] },
    ]),
    'documentos/plan-otono.pptx': makePptx([
      { title: 'Plan de otoño', bullets: ['Campaña de abrigos desde el 10 de noviembre', 'Envío a islas más barato', 'Informe mensual para el equipo'] },
      { title: 'Ventas del trimestre', image: { alt: 'Ventas por mes' }, chart: true },
      { title: 'Siguientes pasos', bullets: ['Fotos nuevas', 'Textos en inglés', 'Revisión en diciembre'] },
    ], chart),
    'documentos/aviso-vecinos.odt': makeOdt([
      { h: 1, text: 'Aviso a los vecinos' },
      { p: ['El ', { text: 'martes 17', b: true }, ' se corta el agua de ', { text: '9:00 a 13:00', i: true }, ' por obras en la calle.'] },
      { bullet: 'Llenad algún cubo la noche antes.' },
      { bullet: 'Cerrad la llave de paso si os vais.' },
      { table: [['Hora', 'Zona'], ['9:00', 'Portales 1 a 4'], ['11:00', 'Portales 5 a 8']] },
      { p: ['La comunidad.'] },
    ]),
    'documentos/gastos.ods': makeOds([{ name: 'Gastos', rows: [['Concepto', 'Importe', 'Fecha'], ['Pintura', 320, { date: '2026-10-02' }], ['Ascensor', 1_180, { date: '2026-10-15' }], ['Limpieza', 240, { date: '2026-10-30' }]] }]),
    'documentos/campana.odp': makeOdp([
      { title: 'Campaña de otoño', bullets: ['Abrigos y chaquetas', 'Del 10 al 30 de noviembre'] },
      { title: 'Cómo nos fue en octubre', image: { alt: 'Ventas por mes' } },
    ], chart),
    'documentos/cuentos.epub': makeEpub('Cuentos de otoño', [
      { title: 'La castaña', html: '<h1>La castaña</h1><p>Había una vez una castaña que no quería caer del árbol. Cada mañana miraba el suelo, lleno de hojas, y decía: «todavía no».</p><p>Un día el viento sopló más fuerte que nunca.</p><figure><img src="../images/figura.png" alt="Ventas por mes"/><figcaption>Una figura del libro.</figcaption></figure>' },
      { title: 'El viento del norte', html: '<h1>El viento del norte</h1><p>El viento del norte llegaba siempre de noche y se iba antes del desayuno.</p>' },
      { title: 'La última hoja', html: '<h1>La última hoja</h1><p>Quedaba una sola hoja en la rama más alta.</p>' },
    ], chart),
    'documentos/nota.rtf': makeRtf(),
  };
}

/** The same documents, in English (`demo.ts build --lang en`). */
function demoDocumentsEn(chart: Uint8Array): Record<string, Buffer | string> {
  const months: [string, number, number][] = [['July', 38_400, 1_090], ['August', 35_100, 1_010], ['September', 41_200, 1_180], ['October', 48_900, 1_342]];
  return {
    'documents/meeting-minutes.docx': makeDocx([
      { h: 1, text: 'October meeting minutes' },
      { p: ['Present: ', { text: 'Ana, Luis and Marta', b: true }, '. We went over the quarter\'s sales and the ', { text: 'autumn campaign', i: true }, '.'] },
      { h: 2, text: 'Decisions' },
      { number: 'Bring the coat campaign forward to November 10.' },
      { number: 'Review shipping prices:' },
      { number: 'Mainland, unchanged.', level: 1 },
      { number: 'Islands, from €9.90 to €7.90.', level: 1 },
      { number: 'Prepare the monthly report for the team.' },
      { h: 2, text: 'Sales by month' },
      { table: [['Month', 'Sales', 'Orders'], ...months.map(([m, v, p]) => [m, `€${v.toLocaleString('en-US')}`, String(p)])] },
      { image: true, alt: 'Sales by month' },
      { h: 2, text: 'Open items' },
      { bullet: 'New photos of the shop.' },
      { bullet: 'Website copy in Spanish.' },
      { p: ['More details in ', { text: 'the campaign plan', link: 'https://example.com/autumn-plan' }, '.'] },
    ], chart),
    'documents/budget.xlsx': makeXlsx([
      { name: 'Budget', rows: [['Item', 'Amount', 'Date', 'Paid'], ['Oven', 706, { date: '2026-10-05' }, true], ['Workbench', 1_240.5, { date: '2026-10-12' }, false], ['Premises deposit', 1_500, { date: '2026-09-28' }, true], ['Total', 3_446.5, null, null]] },
      { name: 'Sales', rows: [['Month', 'Sales', 'Orders'], ...months.map(([m, v, p]) => [m, v, p])] },
      { name: 'Notes', rows: [['Amounts include VAT.'], ['Review in December.']] },
    ]),
    'documents/autumn-plan.pptx': makePptx([
      { title: 'Autumn plan', bullets: ['Coat campaign from November 10', 'Cheaper shipping to the islands', 'Monthly report for the team'] },
      { title: 'Quarterly sales', image: { alt: 'Sales by month' }, chart: true },
      { title: 'Next steps', bullets: ['New photos', 'Spanish copy', 'Review in December'] },
    ], chart),
    'documents/residents-notice.odt': makeOdt([
      { h: 1, text: 'Notice to residents' },
      { p: ['On ', { text: 'Tuesday the 17th', b: true }, ' the water will be off from ', { text: '9 am to 1 pm', i: true }, ' for street works.'] },
      { bullet: 'Fill a bucket or two the night before.' },
      { bullet: 'Close the stopcock if you go away.' },
      { table: [['Time', 'Area'], ['9:00', 'Entrances 1 to 4'], ['11:00', 'Entrances 5 to 8']] },
      { p: ['The residents\' association.'] },
    ]),
    'documents/expenses.ods': makeOds([{ name: 'Expenses', rows: [['Item', 'Amount', 'Date'], ['Painting', 320, { date: '2026-10-02' }], ['Lift', 1_180, { date: '2026-10-15' }], ['Cleaning', 240, { date: '2026-10-30' }]] }]),
    'documents/campaign.odp': makeOdp([
      { title: 'Autumn campaign', bullets: ['Coats and jackets', 'November 10 to 30'] },
      { title: 'How October went', image: { alt: 'Sales by month' } },
    ], chart),
    'documents/autumn-tales.epub': makeEpub('Autumn tales', [
      { title: 'The chestnut', html: '<h1>The chestnut</h1><p>Once upon a time there was a chestnut that did not want to fall from the tree. Every morning it looked at the ground, covered in leaves, and said: “not yet”.</p><p>One day the wind blew harder than ever.</p><figure><img src="../images/figura.png" alt="Sales by month"/><figcaption>A picture from the book.</figcaption></figure>' },
      { title: 'The north wind', html: '<h1>The north wind</h1><p>The north wind always came at night and left before breakfast.</p>' },
      { title: 'The last leaf', html: '<h1>The last leaf</h1><p>Only one leaf was left on the highest branch.</p>' },
    ], chart),
    'documents/note.rtf': makeRtf('en'),
  };
}

/** A small PNG (a 2×2 picture), for documents that carry one. */
export function tinyPng(): Uint8Array {
  return Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNk+M/AwMDAxMDAwMDAAAANHQEDK+mmyAAAAABJRU5ErkJggg==', 'base64'));
}
